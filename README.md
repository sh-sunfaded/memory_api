# memory_api

AIのための記憶API。決定・事実・制約・好み・TODOを、開けることのできる根拠と取り消し履歴付きで読み書きする。仕様は仕様書v0.3 (6週判定ゲート型)、検索エンジンの実装設計は [docs/design/](docs/design/)、設計判断は [docs/adr/](docs/adr/) を参照。

**稼働状況 (2026-12-09以降)**: さくらのVPS 1GB (Rocky Linux 10 + PostgreSQL 18 + pgvector + node 22) の1台構成で本番稼働中。生存確認は `https://memory-api-jp.duckdns.org/healthz` (`{"status":"ok","db":"ok"}`)。nodeプロセスのメモリ使用の山は60MB台 (systemd計上)。CI 251検査が緑の状態で切替した。旧構成 (Vercel + Neon) のdeploy手順も本READMEに残している。

```
[人] → GitHub issueフォーム → 同期bot ┐
[AI] → MCP 工具4本 ──────────────────├→ [HTTP API (Hono, 1ファイル)] → [PostgreSQL + pgvector]
[人] → Slack /why (検索口) ─────────┘            ↑
                                        [Gemini埋め込みadapter] (1536次元へ強制)
```

## Quickstart (3 step)

```bash
# 1. clone と schema
git clone https://github.com/sh-sunfaded/memory_api.git
cd memory_api && npm install
cp .env.example .env          # DATABASE_URL (PostgreSQL + pgvector) を書く
npm run db:push               # スキーマ作成
psql $DATABASE_URL -f sql/001_indexes.sql   # HNSW / trigram 索引

# 2. トークン発行 (secretは一度しか表示されない)
npm run token -- ai-writer write

# 3. seed (任意) と検索 1本
EMBEDDING_BASE_URL=https://memory-api-jp.duckdns.org/api \
EMBEDDING_API_KEY=<Geminiキー> EMBEDDING_MODEL=gemini-embedding-001 npm run db:seed
curl -X POST http://localhost:3000/memory/search \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"scope":{"type":"project","id":"memory_api"},"q":"なぜNeonなのか"}'
```

PostgreSQLは`VPS`内でもNeonでも同じ手順 ([セットアップ](#セットアップ-postgresql) と [Vercelへのdeploy](#vercelへのdeploy-旧構成) を参照)。埋め込みは本番のadapter (`/api/embeddings`) を指せば、ローカルのseed/evalでもそのまま動く (ADR-0007)。

## 成分

- **API**: TypeScript + Hono (routing素体, ADR-0011。入力検査は zod、型は zod に一本化)。server本体は `api/[...path].ts` の1ファイル (self-contained, ADR-0007)
- **DB**: PostgreSQL + pgvector (本番は`VPS`内のPostgreSQL 18、drizzle / テーブル: memories, memory_revisions, api_tokens, idempotency_keys, ratelimits, reference_logs + 補助表5つ)。schemaは `vector(1536)` 固定
- **host (本番)**: さくらのVPS 1GB。systemd service (常駐・自動再起動) + systemd timer 3本 (cron相当: 毎時の掃除 / 10分毎の統合 / 日次の監査)。TLS終端はCaddy 2.11 (DuckDNSのサブドメインへHTTP-01で発行、自動更新)
- **host (旧構成)**: Vercel (Node Functions, cron 2本)。GitHub連携deployのみ ([Vercelへのdeploy](#vercelへのdeploy-旧構成))
- **埋め込み**: Gemini `gemini-embedding-001` → `api/embeddings.ts` adapterが1536次元に縮小して`OpenAI`型で供給 (ADR-0007)。二重索引 (比較用の次索引) は `EMBEDDING_BASE_URL_NEXT` 等の別変数
- **検索エンジン** ([docs/design/0004](docs/design/0004-implementation-design.md)): 合成スコア (composite-v1+rrf) + 粒度RRF融合 + 根拠カード + 相対時刻解釈 + 表記ゆれ補正 + 空振り書き直し + 二重索引 + 整理層 (提案のみ・適用は人) + 較正レジストリ
- **書き口**: GitHub issueフォーム (`.github/ISSUE_TEMPLATE/memory.yml`) → 同期bot (webhook, 片方向 GitHub→API)
- **読み口**: MCP (`POST /mcp`、streamable HTTP 2025-06-18・stateless, ADR-0014。工具4本の広告は server 本体が正本で、`npm run mcp` で tools.json をも生成) と Slack /why
- **test**: vitest 251件。unit層はDB不要、`*.db.test.ts` 規約で分離 ([test の実行](#test-の実行-db-要否の分離))

## セットアップ (PostgreSQL)

1. PostgreSQL (18系を推奨) + [pgvector](https://github.com/pgvector/pgvector) を用意。Neonを使う場合は **POOLED** 接続文字列をコピー
2. SQLで拡張を有効化:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
```

3. `.env` に DATABASE_URL を設定して:

```bash
npm install
npm run db:push          # スキーマ作成
psql $DATABASE_URL -f sql/001_indexes.sql   # HNSW / trigram 索引 (PG内で実行)
```

### トークン発行 (secretは一度しか表示されない)

```bash
npm run token -- memory-admin admin    # 人間・削除用
npm run token -- ai-writer write        # AI書込用
npm run token -- slack-read read        # 検索用
```

トークンはSHA-256のハッシュでのみ保存する (保存場所から読まれてもそのままでは使えない)。

## 本番: さくらのVPS 1台構成

Rocky Linux 10 + PostgreSQL 18 + pgvector 1.0 + node 22。API本体は `npm run dev` と同じ起動口 (`src/serve.ts`、素の`node`の`http` `server`) を`systemd`で常駐させる。埋め込み`adapter`の `/api/embeddings` はこの起動口が横取りして載せる (Vercelはファイルシステムルーティングが自動で載せるが、素のnode:httpはそれを持たないため。2026-12-09の`cutover`で実測)。

```ini
# /etc/systemd/system/memory-api.service
[Unit]
Description=memory_api
After=network.target postgresql.service

[Service]
WorkingDirectory=/home/<user>/memory_api
EnvironmentFile=/home/<user>/memory_api/.env
Environment=PORT=3000
ExecStart=/usr/bin/npx tsx src/serve.ts
Restart=always
User=<user>

[Install]
WantedBy=multi-user.target
```

時間駆動はtimer 3本。決まった時刻に自サーバーのcron窓へHTTPリクエストを送るだけ (窓は `CRON_SECRET` のBearerで保護):

| timer | schedule | 窓 | 役割 |
| --- | --- | --- | --- |
| 掃除 | 毎時 | `/cron/ttl-sweep` | 期限切れの記憶の後始末と帳簿の掃除 |
| 統合 | 10分毎 | `/cron/consolidate` | 近い記憶を束ねる提案を作る (適用は人) |
| 監査 | 日次 06:00 | `/cron/audit-export` | 帳簿を外へ書き出し、直近7日の指標を返す |

TLS終端はCaddy 2.11 (公式バイナリ)。DuckDNSの無料サブドメインへHTTP-01で証明書を発行し、自動更新に任せる。外からは `https://memory-api-jp.duckdns.org/healthz` が生存確認の窓。

## Vercelへのdeploy (旧構成)

本番: **https://memoryapi-o9h1.vercel.app** (project: `apps-builder-lab/memory_api-o9h1`。さくら切替後は温存の戻し先)

- **ビルドステップなし**。repoにpushした形のままdeployする (ADR-0007)
- **deployはGitHub連携のみ**: mainへのpushで自動ビルドされる。CLIで出す場合は Git ビルドの `vercel redeploy <deployment URL>` のみ使う。作業ツリーからの `vercel deploy` は、未pushのコミットと `ignore` 外の秘密値が同梱される事故 (2026-11-24) により**禁止** (事故の全容と再発防止は [ADR-0012](docs/adr/0012-deploy-github-integration-only.md))
- deploy 同梱物は `.vercelignore` (許可リスト形式) で api/・vercel.json・package.json に限定される (ADR-0012)
- Environment Variables に `.env.example` の一式を設定 (CRON_SECRET も)。埋め込み3点:
  - `EMBEDDING_API_KEY` = AI Studio で発行したキー (ASCIIのみ)
  - `EMBEDDING_BASE_URL` = `https://<本番host>/api` (自`deployment`の`adapter`)
  - `EMBEDDING_MODEL` = `gemini-embedding-001` (1536次元で vector(1536) と一致)
- `vercel.json` の crons 2本 (ttl-sweep毎時 / audit-export日次) が自動で登録される。functions設定は `api/*.ts` / maxDuration 60 / memory 1024 (ADR-0003 注記参照)

## 検索エンジン ([docs/design/0004](docs/design/0004-implementation-design.md))

- **合成スコア**: 類似度と型・根拠・鮮度の重みの合成 (`rank.basis: composite-v1+rrf`)。重みは較正レジストリ (`CALIBRATION`) で1箇所管理し、golden 30問の格子較正で有意な勝者が無ければ据え置く (現行 `w_sim=1`・他0)
- **粒度RRF融合**: 検索引きの粒度 (fixed / section / untagged) ごとの近傍候補をRRF (k=60) で融合
- **根拠カード**: 各結果に evidence の要約カードと `explain` (順位の根拠) を付ける
- **相対時刻解釈**: 「今日」「先週」「N日前」等の相対時刻を検索時の Asia/Tokyo 暦で解き、結果に `relative_time` として載せる (本文は書き換えない)
- **表記ゆれ補正**: `QUERY_NORMALIZE=off` で無効化できる (2026-12-09から既定で有効)
- **空振り書き直し (第一段・規則ベース)**: 0件か首位類似度 < 0.55 のとき、問いから助詞や疑問の定型句を剥がした語列で再検索し、元の結果とRRF融合する。`QUERY_REWRITE=on` で有効 (既定off)
- **二重索引**: 埋め込みモデルの差し替え比較用に `EMBEDDING_BASE_URL_NEXT` / `EMBEDDING_API_KEY_NEXT` / `EMBEDDING_MODEL_NEXT` と次索引 (`memory_embeddings_next`, HNSW付き) を持つ。`npm run reindex` で次索引へ全再埋め込みし、`npm run eval:compare` で現行と縮小ペア比較、有意に勝てば `INDEX_SWITCH.active` を `next` へ (巻き戻しは `primary` へ戻すのみ)
- **整理層 (提案のみ・適用は人)**: `/cron/consolidate` が統合と忘却の提案を作る。一覧・適用・却下は admin: `GET /admin/ops`、`POST /admin/ops/:id/apply`、`POST /admin/ops/:id/dismiss`
- **較正・観測道具**: `npm run calibrate` (重み格子) / `simdistr` (類似度分布) / `probe` (移植前プローブ) / `ops:window` (整理の提案窓)

## bots

### GitHub (書き口)

1. Issueを作る → Settings → Webhooks → `https://memory-api-jp.duckdns.org/hooks/github`
2. secret = GITHUB_WEBHOOK_SECRET (content type: application/json)
3. issueに `memory` ラベル + `type:decision` 等を付けると取り込まれる
4. 409類似が出た場合は `memory:conflict` ラベルが付く (GITHUB_TOKEN設定時)

### Slack (検索口)

1. Slack App で slash command `/why` を作る → Request URL: `https://memory-api-jp.duckdns.org/hooks/slack`
2. Signing Secret = SLACK_SIGNING_SECRET

### MCP (AI工具口, ADR-0014)

1. endpoint: `POST https://memory-api-jp.duckdns.org/mcp`。streamable HTTP 改訂 2025-06-18・stateless (セッション発行なし・GET は 405・通知は 202)
2. 認証: `Authorization: Bearer <token>` (RBAC は階層実装なので、write 権 1 本で読み書き両方の工具が使える)
3. 工具4本: `memory_search` / `memory_context` / `memory_write` (dry_run・idempotency_key 対応) / `memory_correct` (訂正対象 `id` が必須)。広告 (tools/list) と `mcp/tools.json` は server 本体の `buildMcpTools` が単一正本
4. tools/call の実行は内部転送で既存ルートを回すため、rate limit の窓と reference_logs の計上が MCP 経由でもそのまま載る。書込で 409 になった場合は `isError: true` で candidates/next_actions ごと工具結果に返る
5. Custom MCP Connector への登録: API Token 認証で上記 URL と write 権トークンを設定
6. CORS: `MCP_ALLOWED_ORIGINS` (カンマ区切り) を設定すると、許可リスト内の Origin だけを `echo` する (未設定なら従来どおり `*`。サーバ間の工具呼び出しは Origin 無しで影響を受けない)

### 会話内循環 (接続したらの規約)

MCPで会話に繋いだら、次の循環を規約として使う:

1. 会話の冒頭で `memory_context` で前提 (制約と直近の決定) を引く
2. 設計判断の前に検索を最低1回回す
3. 書くべきことがあれば (型と根拠を) 宣言してから書く。書きたくなったら既存の近似を疑う

## API窓口の一覧

| method | path | 権限 | 役割 |
| --- | --- | --- | --- |
| GET | /healthz | 無 | 生存確認のみ |
| GET | /healthz/detail | read | 件数・埋め込みモデル整合・索引の診断 |
| POST | /memory | write | 書込 (予行演習 `dry_run` と冪等 `idempotency-key` 付き) |
| POST | /memory/search | read | 意味検索 |
| GET | /memory | read | 一覧 (絞り込みとページ送り) |
| GET | /memory/context | read | 前提の要約 (制約と直近の決定) |
| GET | /memory/:id | read | 1件の照会 |
| GET | /memory/:id/history | read | 変更履歴 (snapshot 付き) |
| PATCH | /memory/:id | write | 訂正 (snapshot を残す) |
| DELETE | /memory/:id | admin | 論理削除 |
| POST | /memory/:id/restore | admin | 復活 |
| GET | /admin/ops | admin | 整理の提案の一覧 |
| POST | /admin/ops/:id/apply, /admin/ops/:id/dismiss | admin | 提案の適用・却下 |
| GET/POST | /cron/ttl-sweep, /cron/consolidate, /cron/audit-export | cron秘密値 | 時間駆動 |
| POST | /hooks/github, /hooks/slack | 署名検査 | 人間の書き口と読み口 |
| POST | /mcp | read | MCP (JSON-RPC、工具4本) |

レート制限は固定1時間窓で、read/write/hook別に数える (既定で書込60、読み取り240、hook 60。`RATE_LIMIT_PER_HOUR` 等)。

## 動作確認

```bash
# 書込 (decision は evidence+reason が必須)
curl -X POST https://memory-api-jp.duckdns.org/memory \
  -H "Authorization: Bearer $AI_WRITER_TOKEN" -H "content-type: application/json" \
  -d '{"type":"decision","scope":{"type":"project","id":"memory_api"},"title":"...","content":"...","reason":"...","evidence":[{"kind":"document","ref":"https://..."}]}'

# 類似0.85超の書込 → 409 + candidates が返る (ADR-0004)

# 検索
curl -X POST https://memory-api-jp.duckdns.org/memory/search \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"scope":{"type":"project","id":"memory_api"},"q":"なぜNeonなのか"}'

# 前提の要約 (制約+決定)
curl "https://memory-api-jp.duckdns.org/memory/context?scope_id=memory_api" \
  -H "Authorization: Bearer $TOKEN"

# MCP (ADR-0014): initialize → tools/list → tools/call
curl -X POST https://memory-api-jp.duckdns.org/mcp \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}'
curl -X POST https://memory-api-jp.duckdns.org/mcp \
  -H "Authorization: Bearer $WRITE_TOKEN" -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"memory_search","arguments":{"scope":{"type":"project","id":"memory_api"},"q":"なぜNeonなのか"}}}'
```

## test の実行 (DB 要否の分離)

- `npm test`: DB が無い環境でも通る **unit 層**のみを回す (`vitest.unit.config.ts`)
- `npm run test:all`: 全テスト (DB 必須。CI と同じ)。`npm run test:db` は DB 準備 (prepare-db → db:push → apply-indexes) の後に全テストを走らせる
- **DB が要るテストはファイル名を `*.db.test.ts` にする** 規約。unit 層に DB 触る検査を混ぜると CI の unit step (DATABASE_URL 無しで実行) が赤くなって検出される
- CI は install (npm ci 固定・lockfile保護) / typecheck / lint / unit / db / tests の全 step を回す (report は ci-reports ブランチ)

## golden評価

```bash
DATABASE_URL="<DB POOLED URL>" \
EMBEDDING_BASE_URL=https://memory-api-jp.duckdns.org/api \
EMBEDDING_API_KEY=... EMBEDDING_MODEL=gemini-embedding-001 npm run eval
```

質問と期待する記憶の対をCSVで30問持ち、top-1が0.7、top-3が0.9を下回れば検収し直し (ADR-0001)。30件未満は参考値表示。現在の実績: **top-1 28/30・top-3 30/30 (GATE PASS、0004反映後)**。`npm run eval:json` で機械可読、`npm run eval:compare` で新旧2構成の縮小ペア比較 (t検定・必要問い数)。

直近7日の指標 (`writes_7d` / `reads_7d` / `zero_rate_7d`) は日次の `audit-export` の応答にも載る。数値は`journal`に日次で残る。

## 6週判定の実測 (reference_logs)

```sql
-- 書けているか (週次)
SELECT count(*) FROM reference_logs WHERE kind='write' AND created_at > now() - interval '7 days';
-- 読まれているか
SELECT count(*) FROM reference_logs WHERE kind IN ('search','context') AND created_at > now() - interval '7 days';
-- 検索に当たっているか (0件応答率)
SELECT count(*) FILTER (WHERE result_count=0)::float / count(*) FROM reference_logs WHERE kind='search';
```

## 運用の固定文言

- 個人情報・顧客機密を書かない (ADR-0006)
- type=constraint はTTL禁止、type=todo はTTL必須 (仕様書 §5.1)
- 削除は admin (人間) のみ。`DELETE /memory/:id` は `status` を `deleted` に遷移させるだけで、本文は `revision` の `snapshot` として残る (応答は 204 で本文を返さないので、この意味は文書で明示する)
- read 権限は削除済み (expired/deleted) の記憶も一覧・履歴経由で読める (snapshot 保全が §5.1 の設計である以上 本文の完全秘匿は無い)。read トークンを渡す相手はこの前提で選ぶ (改訂4 M4 の方針)

## エラー型一覧

エラー応答の `type` はこの一覧を指す (問題報告書第1報 L3、2026-11-24)。機械種の収まる先は `status` により分かれる: 400/401/404/429/500 では `title`、409 では `subtype` に入る (409 の `title` は固定文言 `similar memories exist`。改訂4 L12 是正)。追加文脈は `detail`。

| status | 機械種 (収まる先と値) | 意味 |
| --- | --- | --- |
| 400 | `title`: `validation` | 入力が zod 検査・規則検査に落ちる。`detail` は `{path, message}[]` 形式 (第1報 L9 の契約) |
| 401 | `title`: `unauthorized` | トークンが無い/無効 |
| 404 | `title`: `not-found` | 対象が無い (id の形式が違う場合も同じ扱い) |
| 409 | `subtype`: `similar-actives` | 0.85超の近似 active 記憶がある (ADR-0004) |
| 409 | `subtype`: `duplicate-id` | 明示 id の衝突 |
| 409 | `subtype`: `target-not-active` / `target-missing` | 訂正・削除・復活の対象が active でない / 無い |
| 409 | `subtype`: `invalid-transition` | status に対して不許可のイベント (仕様書 §3.2) |
| 409 | `subtype`: `superseder-active` | 置換連鎖のどこかに active な後継が残る |
| 409 | `subtype`: `supersedes-target-not-active` | 置換対象が active でない |
| 409 | `subtype`: `supersedes-scope-mismatch` | 置換対象が書込先と別 scope に属する |
| 409 | `subtype`: `stale-write` | 読み取りの後に他の変更が通った (PATCH 楽観ロック) |
| 429 | `title`: `rate-limit` | 読み取り/書込の窓を超えた |
| 500 | `title`: `internal` | 内部エラー (detail には乗せずログへ。N-4) |

## コード規約 (lint で強制)

- **function 宣言は使わない。`const` のアロー関数で書く** (ESLint `func-style`)
- **interface は使わない。`type` で書く** (ESLint `@typescript-eslint/consistent-type-definitions`)

CI (`npx eslint .`) が `api/**` と `src/**` の `TypeScript` に適用する (問題報告書第1報 L6、2026-11-24)。

## License

MPL-2.0

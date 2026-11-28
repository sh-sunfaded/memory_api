# memory_api

AIのための記憶API。決定・事実・制約・好み・TODOを、根拠と履歴付きで読み書きする。
仕様は仕様書v0.3（proposal v3「6週判定ゲート型」）に基づく。設計判断は [docs/adr/](docs/adr/) を参照。

```
[人] → GitHub issueフォーム → 同期bot ┐
[AI] → MCP/Function Calling ─────────├→ [HTTP API (Hono)] → [Neon PostgreSQL + pgvector]
[人] → Slack /why（検索口） ──────────┘
```

## 成分

- **API**: TypeScript + Hono（routing素体, ADR-0011。入力検査は zod、型は zod に一本化）。server本体は `api/[...path].ts` の1ファイル（self-contained、ADR-0007）。Effect 4 (Schema/service核) からの移行は 2026-11-24 に撤回し、zod + 素の実装へ戻した（ADR-0013）
- **DB**: Neon PostgreSQL + pgvector（drizzle / テーブル: memories, memory_revisions, api_tokens, idempotency_keys, ratelimits, reference_logs）
- **host**: Vercel（Node Functions, cron 2本: ttl-sweep毎時 / audit-export日次）
- **書き口**: GitHub issueフォーム（`.github/ISSUE_TEMPLATE/memory.yml`）→ 同期bot（webhook, 片方向 GitHub→API）
- **読み口**: MCP（`POST /mcp`、streamable HTTP 2025-06-18・stateless、ADR-0014。工具4本の広告は server 本体が正本で、`npm run mcp` で tools.json をも生成）と Slack /why
- **埋め込み**: Gemini `gemini-embedding-001` → `api/embeddings.ts` adapterが1536次元に縮小してOpenAI型で供給（ADR-0007）
- **test**: vitest 5（埋め込みは決定論的なローカルモック `src/test/embedding-mock.ts` で検査。ADR-0010 の Effect 化は撤回、ADR-0013）

## セットアップ

### 1. Neon

1. [neon.tech](https://neon.tech) でプロジェクト作成、**POOLED** 接続文字列をコピー
2. SQLエディタで:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
```

3. `.env` に DATABASE_URL（pooled）を設定して:

```bash
npm install
npm run db:push          # スキーマ作成
# Neon SQLエディタで sql/001_indexes.sql を実行（HNSW/trigram索引）
```

### 2. トークン発行（secretは一度しか表示されない）

```bash
npm run token -- memory-admin admin    # 人間・削除用
npm run token -- ai-writer write        # AI書込用
npm run token -- slack-read read        # 検索用
```

### 3. seed（任意。設計対話の決定が正本化される）

```bash
EMBEDDING_BASE_URL=https://memoryapi-o9h1.vercel.app/api \
EMBEDDING_API_KEY=<Geminiキー> EMBEDDING_MODEL=gemini-embedding-001 npm run db:seed
```

本番のadapter（`/api/embeddings`）を指せば、ローカルのseed/evalでもそのまま動く（ADR-0007）。

## Vercel へのdeploy

本番: **https://memoryapi-o9h1.vercel.app** （project: `apps-builder-lab/memory_api-o9h1`）

- **ビルドステップなし**。repoにpushした形のままdeployする（ADR-0007）
- **deployはGitHub連携のみ**: mainへのpushで自動ビルドされる。CLIで出す場合は Git ビルドの `vercel redeploy <deployment URL>` のみ使う。作業ツリーからの `vercel deploy` は、未pushのコミットと ignore 外の秘密値が同梱される事故 (2026-11-24) により**禁止**（事故の全容と再発防止は [ADR-0012](docs/adr/0012-deploy-github-integration-only.md)）
- deploy 同梱物は `.vercelignore`（許可リスト形式）で api/・vercel.json・package.json に限定される（ADR-0012）
- Environment Variables に `.env.example` の一式を設定（CRON_SECRET も）。Gemini運用時の埋め込み3点:
  - `EMBEDDING_API_KEY` = AI Studio (aistudio.google.com/apikey) で発行したキー（`AIza...`、ASCIIのみ）
  - `EMBEDDING_BASE_URL` = `https://<本番host>/api`（自deploymentのadapter）
  - `EMBEDDING_MODEL` = `gemini-embedding-001`（1536次元でvector(1536)と一致）
- `vercel.json` の crons が自動で登録される。functions設定は `api/*.ts` / maxDuration 60 / memory 1024（ADR-0003 注記参照）

## bots

### GitHub（書き口）

1. Issueを作る → Settings → Webhooks → `https://memoryapi-o9h1.vercel.app/hooks/github`
2. secret = GITHUB_WEBHOOK_SECRET（content type: application/json）
3. issueに `memory` ラベル + `type:decision` 等を付けると取り込まれる
4. 409類似が出た場合は `memory:conflict` ラベルが付く（GITHUB_TOKEN設定時）

### Slack（検索口）

1. Slack App で slash command `/why` を作る → Request URL: `https://memoryapi-o9h1.vercel.app/hooks/slack`
2. Signing Secret = SLACK_SIGNING_SECRET

### MCP（AI工具口, ADR-0014）

1. endpoint: `POST https://memoryapi-o9h1.vercel.app/mcp`。streamable HTTP 改訂 2025-06-18・stateless（セッション発行なし・GET は 405・通知は 202）
   （`/api/mcp` からでも正規化で同一 routing に届く。表記は `/mcp` に統一する。2026-11-28 実機確認、ADR-0014 訂正注記）
2. 認証: `Authorization: Bearer <token>`（RBAC は階層実装なので、write 権 1 本で読み書き両方の工具が使える）
3. 工具4本: `memory_search` / `memory_context` / `memory_write`（dry_run・idempotency_key 対応）/ `memory_correct`（訂正対象 `id` が必須）。広告 (tools/list) と `mcp/tools.json` は server 本体の `buildMcpTools` が単一正本
4. tools/call の実行は内部転送で既存ルートを回すため、rate limit の窓と reference_logs の計上が MCP 経由でもそのまま載る。書込で 409 になった場合は `isError: true` で candidates/next_actions ごと工具結果に返る
5. Custom MCP Connector への登録: API Token 認証で上記 URL と write 権トークンを設定（さくら cutover 時は URL 差し替えのみ）
6. CORS: `MCP_ALLOWED_ORIGINS`（カンマ区切り）を Vercel env に設定すると、許可リスト内の Origin だけを echo する（未設定なら従来どおり `*`。サーバ間の工具呼び出しは Origin 無しで影響を受けない）

## 動作確認

```bash
# 書込（decision は evidence+reason が必須）
curl -X POST https://memoryapi-o9h1.vercel.app/memory \
  -H "Authorization: Bearer $AI_WRITER_TOKEN" -H "content-type: application/json" \
  -d '{"type":"decision","scope":{"type":"project","id":"memory_api"},"title":"...","content":"...","reason":"...","evidence":[{"kind":"document","ref":"https://..."}]}'

# 類似0.85超の書込 → 409 + candidates が返る（ADR-0004）

# 検索
curl -X POST https://memoryapi-o9h1.vercel.app/memory/search \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"scope":{"type":"project","id":"memory_api"},"q":"なぜNeonなのか"}'

# 前提の要約（制約+決定）
curl "https://memoryapi-o9h1.vercel.app/memory/context?scope_id=memory_api" \
  -H "Authorization: Bearer $TOKEN"

# MCP (ADR-0014): initialize → tools/list → tools/call
curl -X POST https://memoryapi-o9h1.vercel.app/mcp \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}'
curl -X POST https://memoryapi-o9h1.vercel.app/mcp \
  -H "Authorization: Bearer $WRITE_TOKEN" -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"memory_search","arguments":{"scope":{"type":"project","id":"memory_api"},"q":"なぜNeonなのか"}}}'
```

## test の実行（DB 要否の分離、2026-11-28）

- `npm test`: DB が無い環境でも通る **unit 層**のみを回す（`vitest.unit.config.ts`）。対象は DB に触らない純粋ロジックの検査（現状は `input-dates.test.ts` と `schema-ads.test.ts`）
- `npm run test:all`: 全テスト（DB 必須。CI と同じ）。`npm run test:db` は DB 準備（prepare-db → db:push → apply-indexes）の後に全テストを走らせる
- **DB が要るテストはファイル名を `*.db.test.ts` にする**規約。unit 層に DB 触る検査を混ぜると CI の unit step（DATABASE_URL 無しで実行）が赤くなって検出される
- CI は install / typecheck / lint / unit / db / tests の全 step を回す（report は ci-reports ブランチ）

## golden評価（Neonブランチで）

```bash
neonctl branches create --name eval
DATABASE_URL="<eval branch POOLED URL>" npm run db:push
DATABASE_URL="<eval branch POOLED URL>" EMBEDDING_BASE_URL=https://memoryapi-o9h1.vercel.app/api EMBEDDING_API_KEY=... EMBEDDING_MODEL=gemini-embedding-001 npm run db:seed
DATABASE_URL="<eval branch POOLED URL>" EMBEDDING_BASE_URL=https://memoryapi-o9h1.vercel.app/api EMBEDDING_API_KEY=... EMBEDDING_MODEL=gemini-embedding-001 npm run eval
```

30件未満は参考値表示。30件以上でゲート判定（top-1 0.7 / top-3 0.9、ADR-0001）。

上の3指標は日次 cron `audit-export` の応答にも `metrics`（直近7日窓の `writes_7d` / `reads_7d` / `zero_rate_7d`）として載る（2026-11-28、改善提案書 P7）。数値は Vercel の cron 実行ログに日次で残り、判定会では直近の応答を参照する。schema・集計表の追加は無し。

## 6週判定の実測（reference_logs）

```sql
-- 書けているか（週次）
SELECT count(*) FROM reference_logs WHERE kind='write' AND created_at > now() - interval '7 days';
-- 読まれているか
SELECT count(*) FROM reference_logs WHERE kind IN ('search','context') AND created_at > now() - interval '7 days';
-- 検索に当たっているか（0件応答率）
SELECT count(*) FILTER (WHERE result_count=0)::float / count(*) FROM reference_logs WHERE kind='search';
```

## 運用の固定文言

- 個人情報・顧客機密を書かない（ADR-0006）
- type=constraint はTTL禁止、type=todo はTTL必須（仕様書 §5.1）
- 削除は admin（人間）のみ。`DELETE /memory/:id` は status を deleted に遷移させるだけで、本文は revision の snapshot として残る（応答は 204 で本文を返さないので、この意味は文書で明示する）。
- read 権限は削除済み（expired/deleted）の記憶も一覧・履歴経由で読める（snapshot 保全が §5.1 の設計である以上 本文の完全秘匿は無い）。read トークンを渡す相手はこの前提で選ぶ（改訂4 M4 の方針）

## エラー型一覧

エラー応答の `type` はこの一覧を指す（問題報告書第1報 L3、2026-11-24）。機械種の収まる先は status により分かれる: 400/401/404/429/500 では `title`、409 では `subtype` に入る（409 の `title` は固定文言 `similar memories exist`。改訂4 L12 是正）。追加文脈は `detail`。

| status | 機械種（収まる先と値） | 意味 |
| --- | --- | --- |
| 400 | `title`: `validation` | 入力が zod 検査・規則検査に落ちる。`detail` は `{path, message}[]` 形 (第1報 L9 の契約。素の zod issue ではなく正規化したもの) |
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

## コード規約（lint で強制）

- **function 宣言は使わない。`const` のアロー関数で書く**（ESLint `func-style`）
- **interface は使わない。`type` で書く**（ESLint `@typescript-eslint/consistent-type-definitions`）

CI (`npx eslint .`) が `api/**` と `src/**` の TypeScript に適用する（問題報告書第1報 L6、2026-11-24）。出典は tech-profile 2026-11-20 のコミット是正。

## License

MPL-2.0

# memory_api

AIに「記憶」を持たせるためのAPIです。

チームで決めたこと、確認した事実、守るべき制約、好み、やることリスト。こうした情報を、**なぜそうなったのか（根拠）** と **いつ誰がどう直したのか（履歴）** と一緒に保存し、AIからも人からも読み書きできるようにしています。根拠はリンクとして実際に開けるものに限り、訂正しても前の版は消えません。

もう少し詳しい資料はこちらです。

- 仕様: 仕様書 v0.3（6週ごとに続けるかどうかを判定する進め方）
- 検索エンジンの実装設計: [docs/design/](docs/design/)
- 設計判断の記録 (ADR): [docs/adr/](docs/adr/)

## いまの稼働状況

2026-12-09 から、さくらのVPS（メモリ1GB）1台で本番運用しています。中身は Rocky Linux 10 + PostgreSQL 18 + pgvector + Node.js 22 です。

- 生存確認: `https://memory-api-jp.duckdns.org/healthz` が `{"status":"ok","db":"ok"}` を返せば正常です
- メモリ使用量はサービス全体 (tsx と node) のピークで約110MB、node プロセス単体では60MB台に収まっています（systemd の計測値）
- 251件のCIテストがすべて通った状態で切り替えました
- 2026-12-11 に検索側の埋め込みをさくらのAI Engine（`preview/Qwen3-Embedding-4B-FP16`、次索引 `halfvec(2560)`）へ切り替えました（本番は `INDEX_SWITCH_ACTIVE=next`。切替前の比較は下記）

それ以前は Vercel + Neon で動かしていました。その手順も戻し先として下のほうに残してあります。

## 全体像

```
[人] → GitHub の issue フォーム → 同期bot ┐
[AI] → MCP ツール（4種類） ──────────────├→ [HTTP API (Hono, 1ファイル)] → [PostgreSQL + pgvector]
[人] → Slack の /why（検索用）──────────┘            ↑
                    書込時: [Gemini 埋め込みアダプタ]（1536次元にそろえる）
                    検索時: [さくらのAI Engine] `preview/Qwen3-Embedding-4B-FP16`（次索引 `halfvec(2560)`、`index=next`）
```

書き込みは主に GitHub の issue から、読み出しは AI なら MCP 経由、人なら Slack の `/why` コマンドから、という分担です。

## まず動かしてみる（3ステップ）

```bash
# 1. 取得とスキーマ作成
git clone https://github.com/sh-sunfaded/memory_api.git
cd memory_api && npm install
cp .env.example .env          # DATABASE_URL（PostgreSQL + pgvector）を書き込む
npm run db:push               # テーブルを作る
psql $DATABASE_URL -f sql/001_indexes.sql   # HNSW / trigram の索引を作る

# 2. トークンを発行（secret は一度しか表示されないので控えておく）
npm run token -- ai-writer write

# 3. サンプルデータの投入（任意）と、検索を1回
EMBEDDING_BASE_URL=https://memory-api-jp.duckdns.org/api \
EMBEDDING_API_KEY=<Geminiキー> EMBEDDING_MODEL=gemini-embedding-001 npm run db:seed
curl -X POST http://localhost:3000/memory/search \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"scope":{"type":"project","id":"memory_api"},"q":"なぜNeonなのか"}'
```

PostgreSQL は VPS 上のものでも Neon でも手順は同じです（詳しくは[データベースの準備](#データベースの準備-postgresql)と[Vercel へのデプロイ](#vercel-へのデプロイ旧構成)を参照）。埋め込みは本番のアダプタ（`/api/embeddings`）を指定すれば、手元でのデータ投入や評価もそのまま動きます（ADR-0007）。

## 使っている技術

- **API**: TypeScript + Hono（ADR-0011）。入力チェックと型定義は zod に一本化しています。サーバー本体は `api/[...path].ts` の1ファイルに収まっていて、ほかに依存しません（ADR-0007）
- **データベース**: PostgreSQL + pgvector。本番は VPS 上の PostgreSQL 18 です。ORM は drizzle で、主なテーブルは memories, memory_revisions, api_tokens, idempotency_keys, ratelimits, reference_logs と補助テーブル5つ。ベクトルは `vector(1536)` で固定しています（モデル比較用の次索引 `memory_embeddings_next` は `halfvec(2560)`・0005決定15）
- **本番ホスト**: さくらのVPS 1GB。API は systemd のサービスとして常駐し、落ちても自動で再起動します。定期処理は systemd timer 5本（毎時の掃除、10分ごとの統合、毎日の監査、毎時の再埋め込み、毎日のバックアップ）。HTTPS は Caddy 2.11 が受け持ち、DuckDNS のサブドメインに証明書を自動で発行・更新しています。API の 3000 番はパケットフィルタ/firewalld で閉じており、外から届くのは Caddy の 443 番（と証明書取得の 80 番）だけです
- **旧ホスト**: Vercel（Node Functions、cron 2本）。GitHub 連携でのデプロイのみ使います（[Vercel へのデプロイ](#vercel-へのデプロイ旧構成)）
- **埋め込み**: 書込側は Gemini の `gemini-embedding-001` を `api/embeddings.ts` のアダプタで1536次元に縮めて使っています（ADR-0007）。検索側は 2026-12-11 からさくらのAI Engine の `preview/Qwen3-Embedding-4B-FP16` です（次索引 `memory_embeddings_next` は `halfvec(2560)`、本番は `INDEX_SWITCH_ACTIVE=next`）。切替前の比較には `EMBEDDING_BASE_URL_NEXT` などの別の環境変数を使います
- **検索エンジン**（[docs/design/0004](docs/design/0004-implementation-design.md)）: 複数の指標を合わせたスコアリング、粒度ごとの結果の融合、根拠カード、「先週」などの相対時刻の解釈、表記ゆれの補正、ヒットしなかったときの再検索、2つの索引の比較、記憶の整理提案（適用は人が判断）、重みの較正。詳しくは[検索エンジン](#検索エンジン)の節で
- **書き込みの入口**: GitHub の issue フォーム（`.github/ISSUE_TEMPLATE/memory.yml`）→ 同期bot（webhook。GitHub → API の一方向）
- **読み出しの入口**: MCP（`POST /mcp`。streamable HTTP 2025-06-18、ステートレス。ADR-0014）と Slack の `/why`。MCP のツール定義はサーバー本体が正で、`npm run mcp` で tools.json も生成できます
- **テスト**: vitest で251件。DB 不要の unit テストと DB が必要なテストはファイル名で分けています（[テストの実行](#テストの実行)）

## データベースの準備 (PostgreSQL)

1. PostgreSQL（18系がおすすめ）と [pgvector](https://github.com/pgvector/pgvector) を用意します。Neon を使う場合は **POOLED** の接続文字列をコピーしてください
2. SQL で拡張機能を有効にします。

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
```

3. `.env` に DATABASE_URL を書いてから、次を実行します。

```bash
npm install
npm run db:push          # テーブルを作る
psql $DATABASE_URL -f sql/001_indexes.sql   # HNSW / trigram の索引（PostgreSQL 上で実行）
```

### トークンの発行

secret は発行時に一度しか表示されません。必ず控えておいてください。

```bash
npm run token -- memory-admin admin    # 人間用。削除などの管理操作
npm run token -- ai-writer write        # AI の書き込み用
npm run token -- slack-read read        # 検索用
```

データベースにはトークンの SHA-256 ハッシュしか保存しないので、万一中身を読まれてもそのままでは使えません。

## 本番環境: さくらのVPS 1台構成

Rocky Linux 10 + PostgreSQL 18 + pgvector 1.0 + Node.js 22 です。API は `npm run dev` と同じ起動スクリプト（`src/serve.ts`。Node 標準の `http` サーバー）を systemd で常駐させています。

埋め込みアダプタの `/api/embeddings` も、この起動スクリプトがまとめて受け持ちます。Vercel ではファイルの配置から自動でルーティングされますが、素の Node の http サーバーにはその仕組みがないためです（2026-12-09 の切り替え作業で、実際にここでつまずきました）。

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

定期処理は timer 5本です。掃除・統合・監査の3本は、決まった時刻に自分自身の cron 用エンドポイントへ HTTP リクエストを送るだけのシンプルな作りです（エンドポイントは `CRON_SECRET` の Bearer トークンで保護しています）。残り2本（再埋め込み、バックアップ）は VPS の運用で足したもので、API のエンドポイントは使いません。

| timer | 実行タイミング | 実行方法 | やること |
| --- | --- | --- | --- |
| 掃除 | 毎時 | `/cron/ttl-sweep` | 期限切れの記憶の後始末と、ログ類の掃除 |
| 統合 | 10分ごと | `/cron/consolidate` | 似た記憶をまとめる提案を作る（適用は人が判断） |
| 監査 | 毎日 06:00 | `/cron/audit-export` | ログを外部に書き出し、直近7日の指標を返す |
| 再埋め込み | 毎時 | `npm run reindex` を直接実行 | 次索引（`index=next`）に無い記憶だけ埋め込み直す（反映まで最大1時間） |
| バックアップ | 毎日 03:30頃 | `pg_dump` を直接実行 | DB 全体をダンプしサーバー上に7日分保持。手元PCが毎日04:00に最新分を取得（systemd ユーザータイマー） |

HTTPS は Caddy 2.11（公式バイナリ）で終端しています。DuckDNS の無料サブドメインに HTTP-01 で証明書を発行し、更新も自動です。外から動いているか確かめるには `https://memory-api-jp.duckdns.org/healthz` を叩いてください。

なお node は既定で全インターフェースの 3000 番を開けますが、さくらのVPS のパケットフィルタ（または firewalld）で 3000 番を閉じ、外から届くのを Caddy の 443 番（と証明書取得の 80 番）だけにしています。閉じないと TLS を通らない平文の HTTP で API に届いてしまうためです。

## Vercel へのデプロイ（旧構成）

URL: **https://memoryapi-o9h1.vercel.app**（project: `apps-builder-lab/memory_api-o9h1`）。さくらに切り替えた今は、何かあったときの戻し先として残しています。

- **ビルド工程はありません**。リポジトリに push した状態がそのままデプロイされます（ADR-0007）
- **デプロイは GitHub 連携だけで行います**。main に push すると自動でビルドされます。CLI を使う場合も、Git 由来のビルドを `vercel redeploy <deployment URL>` で出し直すだけにしてください。作業中のディレクトリから `vercel deploy` するのは**禁止**です。2026-11-24 に、未 push のコミットや ignore されていない秘密情報まで一緒にアップロードされる事故が起きたためです（経緯と再発防止策は [ADR-0012](docs/adr/0012-deploy-github-integration-only.md)）
- デプロイに含めるファイルは `.vercelignore`（許可したものだけを含める形式）で api/・vercel.json・package.json に絞っています（ADR-0012）
- Environment Variables には `.env.example` の項目をひと通り設定します（CRON_SECRET も含む）。埋め込みに関わるのは次の3つです。
  - `EMBEDDING_API_KEY` = AI Studio で発行したキー（ASCII 文字のみ）
  - `EMBEDDING_BASE_URL` = `https://<本番ホスト>/api`（自分のデプロイのアダプタ）
  - `EMBEDDING_MODEL` = `gemini-embedding-001`（1536次元で vector(1536) と一致）
- `vercel.json` に書いた cron 2本（ttl-sweep を毎時、audit-export を毎日）は自動で登録されます。functions の設定は `api/*.ts` / maxDuration 60 / memory 1024 です（ADR-0003 の注記を参照）

## 検索エンジン

設計の詳細は [docs/design/0004](docs/design/0004-implementation-design.md) にあります。ここでは何をしているかをざっくり紹介します。

- **合成スコア**: 意味の近さに加えて、記憶の種類・根拠の有無・新しさを重み付けして順位を決めます（`rank.basis: composite-v1+rrf`）。重みは較正レジストリ（`CALIBRATION`）の1か所で管理しています。ゴールデンセット30問で重みの組み合わせを総当たりし、はっきり良くなる組み合わせがなければ変えません（現在は `w_sim=1`、ほかは0）
- **粒度ごとの融合**: 検索対象の粒度（fixed / section / untagged）ごとに候補を集め、RRF（k=60）でひとつの順位にまとめます
- **根拠カード**: 各結果に根拠の要約カードと、なぜその順位なのかの説明（`explain`）を付けます
- **相対時刻の解釈**: 「今日」「先週」「N日前」といった表現を、検索した時点の日本時間で具体的な日付に読み替え、`relative_time` として結果に付けます（本文は書き換えません）
- **表記ゆれの補正**: 2026-12-09 から標準で有効です。`QUERY_NORMALIZE=off` で止められます
- **ヒットしなかったときの再検索（現在はルールベース）**: 結果が0件、または最上位の類似度が0.55未満のとき、質問文から助詞や「〜とは？」のような定型句を取り除いて検索し直し、元の結果と RRF でまとめます。`QUERY_REWRITE=on` で有効になります（標準では無効）
- **再検索の第2段（LLM による言い換え）**: 同じ発火条件（0件、または最上位の類似度が0.55未満）のとき、OpenAI 互換の Chat Completions に問いだけを送り、言い換えた語列でもう一度検索します。元の結果・ルールベースの結果・LLM の結果を RRF でまとめます。`QUERY_REWRITE_LLM=on` で有効化（標準では無効）。接続先は `REWRITE_LLM_BASE_URL` / `REWRITE_LLM_API_KEY` / `REWRITE_LLM_MODEL`（既定はさくらのAI Engine `https://api.ai.sakura.ad.jp/v1` と `gpt-oss-120b`）、応答待ち上限は `REWRITE_LLM_TIMEOUT_MS`（既定 5000ms）です。タイムアウト・レート制限・空応答・壊れた応答のときは、この段が無かったものとして扱い、検索全体は落としません
- **2つの索引による比較**: 埋め込みモデルを差し替える前に比べられるよう、`EMBEDDING_BASE_URL_NEXT` / `EMBEDDING_API_KEY_NEXT` / `EMBEDDING_MODEL_NEXT` と、もうひとつの索引（`memory_embeddings_next`、HNSW 付き）を用意しています。次索引の列は `halfvec(2560)` 固定です（0005決定15。`preview/Qwen3-Embedding-4B-FP16` は `dimensions` 指定を無視して2560次元を返す実測のため。また pgvector の `vector` 型は HNSW 索引を 2000 次元までしか作れないため、半精度 `halfvec` で格納します。embeddingsリクエストの `dimensions` は `EMBEDDING_DIMENSIONS_NEXT`（既定2560）で、MRL 可否は `src/eval/probe.ts` の `PROBE_DIMENSIONS` で実測できます）。`npm run reindex` で新しい索引に全件を埋め込み直し、`npm run eval:compare` で今の索引と比べます。切替は環境変数 `INDEX_SWITCH_ACTIVE=next` で行います (未設定なら `primary`。2026-12-11改訂)。戻すときは未設定へ戻すだけです
- **記憶の整理（提案まで。適用は人が判断）**: `/cron/consolidate` が「この記憶はまとめられそう」「これは忘れてよさそう」という提案を作ります。一覧・適用・却下は管理者が `GET /admin/ops`、`POST /admin/ops/:id/apply`、`POST /admin/ops/:id/dismiss` で行います
- **較正・観察用のツール**: `npm run calibrate`（重みの総当たり）、`simdistr`（類似度の分布）、`probe`（移行前の事前チェック）、`ops:window`（整理提案の確認）

## 外部サービスとの連携

### GitHub（書き込み用）

1. リポジトリの Settings → Webhooks で `https://memory-api-jp.duckdns.org/hooks/github` を登録します
2. secret には GITHUB_WEBHOOK_SECRET を設定します（content type は application/json）
3. issue に `memory` ラベルと `type:decision` などの種類ラベルを付けると取り込まれます
4. よく似た記憶がすでにあって登録が止まった（409）場合は、issue に `memory:conflict` ラベルが付きます（GITHUB_TOKEN を設定している場合）

### Slack（検索用）

1. Slack App でスラッシュコマンド `/why` を作り、Request URL に `https://memory-api-jp.duckdns.org/hooks/slack` を指定します
2. Signing Secret には SLACK_SIGNING_SECRET を設定します

### MCP（AI 用のツール、ADR-0014）

1. エンドポイントは `POST https://memory-api-jp.duckdns.org/mcp` です。streamable HTTP（2025-06-18 版）のステートレス実装なので、セッションは発行しません。GET には 405、通知には 202 を返します
2. 認証は `Authorization: Bearer <token>` です。権限は上位が下位を含む作りなので、write 権限のトークンが1本あれば読み書き両方のツールが使えます
3. ツールは4つ: `memory_search`（検索）/ `memory_context`（前提の取得）/ `memory_write`（書き込み。dry_run と idempotency_key に対応）/ `memory_correct`（訂正。対象の `id` が必須）。ツール一覧（tools/list）と `mcp/tools.json` は、どちらもサーバー本体の `buildMcpTools` から作られます
4. ツールの実行は内部で既存の API ルートに転送しているので、レート制限や利用ログ（reference_logs）も MCP 経由で同じように効きます。書き込みが 409 になった場合は `isError: true` として、似ている記憶の候補と次に取れる操作を添えて返します
5. Claude の Custom MCP Connector に登録するときは、API Token 認証で上の URL と write 権限のトークンを設定してください
6. CORS: `MCP_ALLOWED_ORIGINS`（カンマ区切り）を設定すると、そこに書いた Origin からのリクエストにだけ許可を返します。未設定なら今まで通り `*` です。サーバー同士の呼び出しには Origin が付かないので影響はありません

### 会話の中での使い方（つないだら守ってほしいこと）

AI を MCP でつないだら、会話の中で次の流れを守るようにしています。

1. 会話の最初に `memory_context` で前提（制約と最近の決定）を読み込む
2. 設計の判断をする前に、少なくとも1回は検索する
3. 書き込むときは、種類と根拠をはっきりさせてから書く。書きたくなったら、まず似た記憶がすでにないか疑う

## API の一覧

| method | path | 必要な権限 | 内容 |
| --- | --- | --- | --- |
| GET | /healthz | なし | 生存確認だけ |
| GET | /healthz/detail | read | 件数、埋め込みモデルの整合性、索引の状態 |
| POST | /memory | write | 書き込み（お試し実行の `dry_run` と、二重登録を防ぐ `idempotency-key` に対応） |
| POST | /memory/search | read | 意味検索 |
| GET | /memory | read | 一覧（絞り込みとページ送り） |
| GET | /memory/context | read | 前提のまとめ（制約と最近の決定） |
| GET | /memory/:id | read | 1件の取得 |
| GET | /memory/:id/history | read | 変更履歴（各時点のスナップショット付き） |
| PATCH | /memory/:id | write | 訂正（前の版はスナップショットとして残る） |
| DELETE | /memory/:id | admin | 削除（論理削除） |
| POST | /memory/:id/restore | admin | 削除したものを元に戻す |
| GET | /admin/ops | admin | 整理提案の一覧 |
| POST | /admin/ops/:id/apply, /admin/ops/:id/dismiss | admin | 整理提案の適用・却下 |
| GET/POST | /cron/ttl-sweep, /cron/consolidate, /cron/audit-export | cron 用の秘密値 | 定期処理 |
| POST | /hooks/github, /hooks/slack | 署名の検証 | GitHub と Slack からの受け口 |
| POST | /mcp | read | MCP（JSON-RPC、ツール4つ） |

レート制限は1時間ごとの固定枠で、read / write / hook を別々に数えます。標準では書き込み60回、読み取り240回、hook 60回です（`RATE_LIMIT_PER_HOUR` などで変更できます）。

## 動作確認の例

```bash
# 書き込み（decision は evidence と reason が必須）
curl -X POST https://memory-api-jp.duckdns.org/memory \
  -H "Authorization: Bearer $AI_WRITER_TOKEN" -H "content-type: application/json" \
  -d '{"type":"decision","scope":{"type":"project","id":"memory_api"},"title":"...","content":"...","reason":"...","evidence":[{"kind":"document","ref":"https://..."}]}'

# 類似度が0.85を超える記憶がすでにあると、409 と候補一覧が返る（ADR-0004）

# 検索
curl -X POST https://memory-api-jp.duckdns.org/memory/search \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"scope":{"type":"project","id":"memory_api"},"q":"なぜNeonなのか"}'

# 前提のまとめ（制約と決定）
curl "https://memory-api-jp.duckdns.org/memory/context?scope_id=memory_api" \
  -H "Authorization: Bearer $TOKEN"

# MCP（ADR-0014）: initialize → tools/list → tools/call の順に呼ぶ
curl -X POST https://memory-api-jp.duckdns.org/mcp \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}'
curl -X POST https://memory-api-jp.duckdns.org/mcp \
  -H "Authorization: Bearer $WRITE_TOKEN" -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"memory_search","arguments":{"scope":{"type":"project","id":"memory_api"},"q":"なぜNeonなのか"}}}'
```

## テストの実行

- `npm test`: DB がない環境でも通る **unit テスト** だけを実行します（`vitest.unit.config.ts`）
- `npm run test:all`: すべてのテストを実行します（DB が必要。CI と同じ内容）。`npm run test:db` なら、DB の準備（prepare-db → db:push → apply-indexes）をしてから全テストを走らせます
- **DB を使うテストはファイル名を `*.db.test.ts` にする** 決まりです。unit テストに DB を使う処理が紛れ込むと、DATABASE_URL なしで動く CI の unit ステップが失敗するので、すぐに気づけます
- CI では install（`npm ci` で lockfile を固定）、型チェック、lint、unit、DB、全テストを順に実行します（結果は ci-reports ブランチに残ります）

## 検索精度の評価（ゴールデンセット）

```bash
DATABASE_URL="<DB POOLED URL>" \
EMBEDDING_BASE_URL=https://memory-api-jp.duckdns.org/api \
EMBEDDING_API_KEY=... EMBEDDING_MODEL=gemini-embedding-001 npm run eval
```

「この質問ならこの記憶が出てほしい」という組を CSV で30問用意しています。1位に正解が来る割合が0.7、3位以内に入る割合が0.9を下回ったら、検収をやり直します（ADR-0001）。30問に満たないときは参考値として表示します。

現在の成績は **1位正解 28/30、3位以内 30/30（合格）** です。2026-12-11 に検索側をさくらのAI Engine の `preview/Qwen3-Embedding-4B-FP16` へ切り替える前の比較（`npm run eval:compare`、旧環境DB・有効529件）では 1位 28/30・3位以内 30/30・MRR 0.9611→0.9667、対応のある t 検定で p=0.88（有意差なし）で、「落ちなかった」ことを確認してから `INDEX_SWITCH_ACTIVE=next` にしました。`npm run eval:json` で機械が読みやすい形式の出力に、`npm run eval:compare` で新旧2つの構成の比較（t検定と、必要な問題数の目安つき）になります。

直近7日の指標（`writes_7d` / `reads_7d` / `zero_rate_7d`）は、毎日の `audit-export` の応答にも含まれ、ジャーナルに日ごとに記録されます。

## 6週判定のための実測（reference_logs）

「使われているか」を確かめるためのクエリです。

```sql
-- 書き込まれているか（週ごと）
SELECT count(*) FROM reference_logs WHERE kind='write' AND created_at > now() - interval '7 days';
-- 読まれているか
SELECT count(*) FROM reference_logs WHERE kind IN ('search','context') AND created_at > now() - interval '7 days';
-- 検索で何か見つかっているか（0件だった割合）
SELECT count(*) FILTER (WHERE result_count=0)::float / count(*) FROM reference_logs WHERE kind='search';
```

## 運用ルール

- 個人情報や顧客の機密は書かない（ADR-0006）
- type=constraint（制約）には有効期限（TTL）を付けない。type=todo には必ず付ける（仕様書 §5.1）
- 削除できるのは管理者（人間）だけです。`DELETE /memory/:id` は `status` を `deleted` に変えるだけで、本文は変更履歴のスナップショットとして残ります。応答は 204 で本文を返さないため、この点はここに明記しておきます
- read 権限があれば、削除済みや期限切れ（expired/deleted）の記憶も一覧や履歴から読めます。履歴を残すことを優先した設計なので、本文を完全に隠す手段はありません。read トークンを誰に渡すかは、この前提で決めてください

## エラーの種類

エラー応答の `type` はこの表を指しています。エラーの種類を表す値がどこに入るかは status によって違い、400/401/404/429/500 では `title`、409 では `subtype` に入ります（409 の `title` は常に `similar memories exist` です）。補足情報は `detail` に入ります。

| status | 種類（入る場所と値） | 意味 |
| --- | --- | --- |
| 400 | `title`: `validation` | 入力が zod の検査やルールの検査に通らなかった。`detail` は `{path, message}[]` の形 |
| 401 | `title`: `unauthorized` | トークンがない、または無効 |
| 404 | `title`: `not-found` | 対象が見つからない（id の形式が違う場合も同じ扱い） |
| 409 | `subtype`: `similar-actives` | 類似度0.85を超える有効な記憶がすでにある（ADR-0004） |
| 409 | `subtype`: `duplicate-id` | 指定した id がすでに使われている |
| 409 | `subtype`: `target-not-active` / `target-missing` | 訂正・削除・復元の対象が有効な状態でない / 存在しない |
| 409 | `subtype`: `invalid-transition` | 今の status では許されていない操作（仕様書 §3.2） |
| 409 | `subtype`: `superseder-active` | 置き換えの連鎖のどこかに、有効な後継の記憶が残っている |
| 409 | `subtype`: `supersedes-target-not-active` | 置き換え対象が有効な状態でない |
| 409 | `subtype`: `supersedes-scope-mismatch` | 置き換え対象が、書き込み先とは別の scope にある |
| 409 | `subtype`: `stale-write` | 読み取った後に、ほかの変更が先に反映された（PATCH の楽観ロック） |
| 429 | `title`: `rate-limit` | 読み取りまたは書き込みの回数制限を超えた |
| 500 | `title`: `internal` | 内部エラー（詳細は応答に含めず、ログにだけ残す） |

## コーディング規約（lint でチェック）

- **`function` 宣言は使わず、`const` + アロー関数で書く**（ESLint `func-style`）
- **`interface` は使わず、`type` で書く**（ESLint `@typescript-eslint/consistent-type-definitions`）

CI の `npx eslint .` が、`api/**` と `src/**` の TypeScript ファイルに適用します。

## ライセンス

MPL-2.0

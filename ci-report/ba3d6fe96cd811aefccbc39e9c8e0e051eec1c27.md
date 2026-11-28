# ci report ba3d6fe96cd811aefccbc39e9c8e0e051eec1c27
- run: 46142415675 (attempt 1)
- install: success
- typecheck: success
- lint: success
- unit: success
- db: failure
- tests exit: 1

## install tail
```
npm warn deprecated @esbuild-kit/core-utils@3.3.2: Merged into tsx: https://tsx.hirok.io
npm warn deprecated @esbuild-kit/esm-loader@2.6.5: Merged into tsx: https://tsx.hirok.io
npm warn deprecated eslint@9.39.5: This version is no longer supported. Please see https://eslint.org/version-support for other options.

added 191 packages in 5s
```
## typecheck tail
```
```
## lint tail
```
```
## unit tail
```

[1m[30m[46m RUN [49m[39m[22m [36mv5.1.1 [39m[90m/home/runner/work/memory_api/memory_api[39m

 [32m✓[39m src/test/schema-ads.test.ts [2m([22m[2m5 tests[22m[2m)[22m[32m 21[2mms[22m[39m
 [32m✓[39m src/test/input-dates.test.ts [2m([22m[2m2 tests[22m[2m)[22m[32m 29[2mms[22m[39m

[2m Test Files [22m [1m[32m2 passed[39m[22m[90m (2)[39m
[2m      Tests [22m [1m[32m7 passed[39m[22m[90m (7)[39m
[2m   Start at [22m 11:59:51
[2m   Duration [22m 1.60s[2m (import 79%, transform 16%, tests 4%, setup 1%, worker 1%)[22m

```
## db tail
```
prepare-db: extensions ready (vector, pg_trgm)

> memory_api@0.1.0 db:push
> drizzle-kit push

No config path provided, using default 'drizzle.config.ts'
Reading config file '/home/runner/work/memory_api/memory_api/drizzle.config.ts'
Using 'postgres' driver for database querying
Error: Cannot find module './canary-a.js'
Require stack:
- /home/runner/work/memory_api/memory_api/api/[...path].ts
- /home/runner/work/memory_api/memory_api/src/db/schema.ts
- /home/runner/work/memory_api/memory_api/node_modules/drizzle-kit/bin.cjs
    at Function.<anonymous> (node:internal/modules/cjs/loader:1430:15)
    at Module._resolveFilename (/home/runner/work/memory_api/memory_api/node_modules/drizzle-kit/bin.cjs:16643:40)
    at defaultResolveImpl (node:internal/modules/cjs/loader:1040:19)
    at resolveForCJSWithHooks (node:internal/modules/cjs/loader:1045:22)
    at Function._load (node:internal/modules/cjs/loader:1216:25)
    at wrapModuleLoad (node:internal/modules/cjs/loader:254:19)
    at Module.require (node:internal/modules/cjs/loader:1527:12)
    at require (node:internal/modules/helpers:147:16)
    at Object.<anonymous> (/home/runner/work/memory_api/memory_api/api/[...path].ts:50:40)
    at Module._compile (node:internal/modules/cjs/loader:1781:14) {
  code: 'MODULE_NOT_FOUND',
  requireStack: [
    '/home/runner/work/memory_api/memory_api/api/[...path].ts',
    '/home/runner/work/memory_api/memory_api/src/db/schema.ts',
    '/home/runner/work/memory_api/memory_api/node_modules/drizzle-kit/bin.cjs'
  ]
}
{
  severity_local: 'NOTICE',
  severity: 'NOTICE',
  code: '42710',
  message: 'extension "vector" already exists, skipping',
  file: 'extension.c',
  line: '2151',
  routine: 'CreateExtension'
}
{
  severity_local: 'NOTICE',
  severity: 'NOTICE',
  code: '42710',
  message: 'extension "pg_trgm" already exists, skipping',
  file: 'extension.c',
  line: '2151',
  routine: 'CreateExtension'
}
apply-indexes: statement failed:
CREATE INDEX IF NOT EXISTS memories_embedding_hnsw_idx
  ON memories USING hnsw (embedding vector_cosine_ops)
  WHERE status = 'active' AND embedding IS NOT NULL
node:internal/modules/run_main:123
    triggerUncaughtException(
    ^

PostgresError: relation "memories" does not exist
    at ErrorResponse (file:///home/runner/work/memory_api/memory_api/node_modules/postgres/src/connection.js:815:30)
    at handle (file:///home/runner/work/memory_api/memory_api/node_modules/postgres/src/connection.js:489:6)
    at Socket.data (file:///home/runner/work/memory_api/memory_api/node_modules/postgres/src/connection.js:324:9)
    at Socket.emit (node:events:519:28)
    at addChunk (node:internal/streams/readable:561:12)
    at readableAddChunkPushByteMode (node:internal/streams/readable:512:3)
    at Readable.push (node:internal/streams/readable:392:5)
    at TCP.onStreamRead (node:internal/stream_base_commons:189:23) {
  severity_local: 'ERROR',
  severity: 'ERROR',
  code: '42P01',
  file: 'namespace.c',
  line: '434',
  routine: 'RangeVarGetRelidExtended'
}

Node.js v22.23.5
```
## vitest tail
```
�変えると revision が +1
[41m[1m FAIL [22m[49m src/test/api.db.test.ts[2m > [22mM01 baseline: 訂正・削除・cron[2m > [22m空の PATCH は 400
[41m[1m FAIL [22m[49m src/test/api.db.test.ts[2m > [22mM01 baseline: 訂正・削除・cron[2m > [22m削除は admin 専用 (writer は 401、admin は 204、snapshotも残る)
[41m[1m FAIL [22m[49m src/test/api.db.test.ts[2m > [22mM01 baseline: 訂正・削除・cron[2m > [22m期限を過ぎた active は ttlSweep で expired になる
[41m[1m FAIL [22m[49m src/test/api.db.test.ts[2m > [22mM01 baseline: 冪等とレート制限[2m > [22m同一 idempotency-key の再送は cached 応答で二重化しない
[41m[1m FAIL [22m[49m src/test/api.db.test.ts[2m > [22mM01 baseline: 冪等とレート制限[2m > [22mRATE_LIMIT_PER_HOUR=1 の窓は 2本目で 429
[41m[1m FAIL [22m[49m src/test/correct-rules.db.test.ts[2m > [22mM03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mtitle だけ変えても再埋め込みされる (旧: content変更時のみ)
[41m[1m FAIL [22m[49m src/test/correct-rules.db.test.ts[2m > [22mM03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mnote だけの PATCH は 400「訂正文が空」(superRefineの既存仕様の確認)
[41m[1m FAIL [22m[49m src/test/correct-rules.db.test.ts[2m > [22mM03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22m同一内容への PATCH は自分自身に衝突しない (除外の検査)
[41m[1m FAIL [22m[49m src/test/correct-rules.db.test.ts[2m > [22mM03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22m他の active 記憶と同じ姿になろうとした PATCH は 409 (旧: 素通り)
[41m[1m FAIL [22m[49m src/test/correct-rules.db.test.ts[2m > [22mM03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mdecision から PATCH で evidence を空にできなくなる (旧: 抜けた)
[41m[1m FAIL [22m[49m src/test/correct-rules.db.test.ts[2m > [22mM03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mdecision の reason は PATCH で null / 空白にできなくなる (旧: 抜けた)
[41m[1m FAIL [22m[49m src/test/correct-rules.db.test.ts[2m > [22mM03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mdecision の evidence は別の妥当な証拠に差し替えられる (正規経路は塞がない)
[41m[1m FAIL [22m[49m src/test/correct-rules.db.test.ts[2m > [22mM03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mconstraint に PATCH で ttl_days を付けられなくなる (旧: 付いた)
[41m[1m FAIL [22m[49m src/test/correct-rules.db.test.ts[2m > [22mM03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mtodo の ttl_days は PATCH で null にできず、延長はできる (旧: null化が通った)
[41m[1m FAIL [22m[49m src/test/hardening.db.test.ts[2m > [22mN-5: 明示ID重複は 409 duplicate-id[2m > [22m同一 id で2回 POST すると 2回目は 409 (素の500にならない)
[41m[1m FAIL [22m[49m src/test/hardening.db.test.ts[2m > [22mN-2: 検索にも専用レート制限[2m > [22mREAD_RATE_LIMIT_PER_HOUR=1 のトークンで2回目の検索は 429
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): プロトコル基礎[2m > [22minitialize: protocolVersion 2025-06-18・serverInfo・tools 能力を告知、id を echo
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): プロトコル基礎[2m > [22mping は空 result。id の echo は文字列も疎通
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): プロトコル基礎[2m > [22mnotifications/* は 202・本文なし (stateless: 再応答は無い)
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): プロトコル基礎[2m > [22mJSON が破れていると 400 -32700
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): プロトコル基礎[2m > [22mbatch (配列) は 400 -32600 (2025-06-18 改訂では batching 廃止)
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): プロトコル基礎[2m > [22m未知 method は 200 -32601 (能力は tools のみ)
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): プロトコル基礎[2m > [22mGET /mcp は 405 (SSE 提供なし)
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): プロトコル基礎[2m > [22mCORS: OPTIONS は 204 + 許可 header、POST 応答にも access-control-allow-origin
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): プロトコル基礎[2m > [22mP3: MCP_ALLOWED_ORIGINS がある時は許可リスト内の Origin だけ echo する
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): プロトコル基礎[2m > [22mP3: MCP_ALLOWED_ORIGINS 未設定なら従来どおり * に戻る
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 工具広告[2m > [22mtools/list: 4工具で、広告は buildMcpTools (tools.json 正本) と完全一致
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 読み取り工具[2m > [22mmemory_search: 検索結果 JSON が content[0].text に載る (read 権で通る)
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 読み取り工具[2m > [22mmemory_context: est_tokens が浮かぶ (GET 経路の橋渡し)
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 書込工具[2m > [22mmemory_write: 201 の記憶が content に載り、読み戻せる
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 書込工具[2m > [22mmemory_write: idempotency_key 再送は同 id (家規4の引き数→header 橋渡し)
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 書込工具[2m > [22mread 権限では memory_write は isError (工具単位の RANK ガード)
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 書込工具[2m > [22m409差戻しは isError + candidates/next_actions を本文で返す (ADR-0004 の保存)
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 書込工具[2m > [22mmemory_write dry_run は保存せず衝突だけ予測、DB には 1 件だけ残る
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 書込工具[2m > [22mmemory_correct: id 宛先に PATCH が回り revision +1
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 書込工具[2m > [22mmemory_correct: 対象 id が無い引き数は isError に検証 detail が載る
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 引き数の機械検査[2m > [22m検証落ち (q 無し) は isError に {path,message} が載る
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 引き数の機械検査[2m > [22m未知工具は 200 -32602
[41m[1m FAIL [22m[49m src/test/mcp.db.test.ts[2m > [22mMCP endpoint (ADR-0014): 引き数の機械検査[2m > [22marguments が配列だと 200 -32602
[41m[1m FAIL [22m[49m src/test/read-apis.db.test.ts[2m > [22m#3 GET /memory 一覧[2m > [22mscope/type/status で絞り込み、total とページ送りが正しい
[41m[1m FAIL [22m[49m src/test/read-apis.db.test.ts[2m > [22m#1 GET /memory/:id/history[2m > [22m新規は 0 行。訂正と削除で行が増え、snapshot に埋め込みは乗らない
[41m[1m FAIL [22m[49m src/test/read-apis.db.test.ts[2m > [22m#2 POST /memory/:id/restore[2m > [22madmin が deleted を active に戻す。writer は 401。二重 restore は 409
[41m[1m FAIL [22m[49m src/test/read-apis.db.test.ts[2m > [22m#2 POST /memory/:id/restore[2m > [22m後継 (superseder) が active な間は 409 superseder-active
[41m[1m FAIL [22m[49m src/test/read-apis.db.test.ts[2m > [22m#5 dry_run[2m > [22m保存せずに結果だけ返す。衝突は 409 ではなく 200 の中身になる
[41m[1m FAIL [22m[49m src/test/read-apis.db.test.ts[2m > [22m#4 409 応答の next_actions[2m > [22m409 similar-actives に supersedes と confirm の導線が付く
[41m[1m FAIL [22m[49m src/test/read-apis.db.test.ts[2m > [22m#6 healthz 詳細化 (M1 で /healthz/detail に分離)[2m > [22m件数・埋め込み整合・索引が返る (read トークンで /healthz/detail)
[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH5: :id 系の不正UUIDは404 (Postgres 22P02 の素の500を消す)[2m > [22mGET /memory/not-a-uuid → 404 not-found
[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH5: :id 系の不正UUIDは404 (Postgres 22P02 の素の500を消す)[2m > [22mGET /memory/not-a-uuid/history → 404 not-found
[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH5: :id 系の不正UUIDは404 (Postgres 22P02 の素の500を消す)[2m > [22mPATCH /memory/not-a-uuid → 404 not-found
[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH5: :id 系の不正UUIDは404 (Postgres 22P02 の素の500を消す)[2m > [22mDELETE /memory/not-a-uuid → 404 not-found
[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH5: :id 系の不正UUIDは404 (Postgres 22P02 の素の500を消す)[2m > [22mPOST /memory/not-a-uuid/restore → 404 not-found
[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH1: PATCH の楽観ロック (tx 外で読んだ版が古ければ 409 stale-write)[2m > [22mロックまでの間に別の更新が通ると tx は巻き戻る
[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH3: 冪等キーは token に scoped され作成と同じ tx で保存される[2m > [22m同一token同一キーの再送は同一idで201
[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH3: 冪等キーは token に scoped され作成と同じ tx で保存される[2m > [22m別tokenが同じ生キーを送っても他人の応答は覗けず独立に2件になる
[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH4: GitHub bot はフォーム欄を読み、edited は同一記憶を訂正する[2m > [22mM11: github: 以外が作った同じ根拠の記憶は edited の載せ替え対象にしない
[41m[1m FAIL [22m[49m src/test/report1-mid.db.test.ts[2m > [22mM6: supersedes 対象は書込先と同じ scope に限る[2m > [22m別 scope への supersedes は 409 scope-mismatch
[41m[1m FAIL [22m[49m src/test/report1-mid.db.test.ts[2m > [22mM6: supersedes 対象は書込先と同じ scope に限る[2m > [22mdry_run も本番と同じ判定を 200 の結果として返す
[41m[1m FAIL [22m[49m src/test/report1-mid.db.test.ts[2m > [22mM2: restore は置換連鎖・近傍・埋め込みモデルを見る[2m > [22mA→B→C の連鎖で A を戻すと active な C に当たり 409
[41m[1m FAIL [22m[49m src/test/report1-mid.db.test.ts[2m > [22mM2: restore は置換連鎖・近傍・埋め込みモデルを見る[2m > [22m戻す先に似た active があると近傍ガードで 409
[41m[1m FAIL [22m[49m src/test/report1-mid.db.test.ts[2m > [22mM2: restore は置換連鎖・近傍・埋め込みモデルを見る[2m > [22m埋め込みモデルが現行と違えば作り直してから戻す
[41m[1m FAIL [22m[49m src/test/report1-mid.db.test.ts[2m > [22mM4: 読み取りの窓は全経路で共有し、無 scope 一覧は active 既定[2m > [22mGET /memory/:id も読み取り窓を消費する
[41m[1m FAIL [22m[49m src/test/report1-mid.db.test.ts[2m > [22mM4: 読み取りの窓は全経路で共有し、無 scope 一覧は active 既定[2m > [22mGET /memory/context も読み取り窓を消費する
[41m[1m FAIL [22m[49m src/test/report1-mid.db.test.ts[2m > [22mM4: 読み取りの窓は全経路で共有し、無 scope 一覧は active 既定[2m > [22mscope 無しの一覧は active だけ。scope 指定なら deleted も読める
[41m[1m FAIL [22m[49m src/test/report1-mid.db.test.ts[2m > [22mM1: /healthz は軽く、詳細は read 権限の内側[2m > [22m/healthz/detail は無認証 401、read トークンで診断を返す
[41m[1m FAIL [22m[49m src/test/transitions.db.test.ts[2m > [22mM02: リビジョン基盤と状態遷移 (#33/#34、バグ1回帰)[2m > [22mactive を DELETE すると 204。二回目は 409 (旧来は 500)
[41m[1m FAIL [22m[49m src/test/transitions.db.test.ts[2m > [22mM02: リビジョン基盤と状態遷移 (#33/#34、バグ1回帰)[2m > [22mcorrect の後の DELETE が 204 で通り、履歴が連番になる
[41m[1m FAIL [22m[49m src/test/transitions.db.test.ts[2m > [22mM02: リビジョン基盤と状態遷移 (#33/#34、バグ1回帰)[2m > [22mexpire した記憶を DELETE できる (バグ1の再現ケース、旧500)
[41m[1m FAIL [22m[49m src/test/transitions.db.test.ts[2m > [22mM02: リビジョン基盤と状態遷移 (#33/#34、バグ1回帰)[2m > [22msuperseded になった記憶を DELETE できる (旧500のもう一つの経路)
[41m[1m FAIL [22m[49m src/test/transitions.db.test.ts[2m > [22mM02: リビジョン基盤と状態遷移 (#33/#34、バグ1回帰)[2m > [22msupersede は superseded な対象には 409
[41m[1m FAIL [22m[49m src/test/transitions.db.test.ts[2m > [22mM02: リビジョン基盤と状態遷移 (#33/#34、バグ1回帰)[2m > [22m二重 PATCH (correct) で revision が 2, 3 と連番に進む
[41m[1m FAIL [22m[49m src/test/transitions.db.test.ts[2m > [22mM02: リビジョン基盤と状態遷移 (#33/#34、バグ1回帰)[2m > [22mdeleted な記憶への PATCH と DELETE は 409 に揃う
[41m[1m FAIL [22m[49m src/test/transitions.db.test.ts[2m > [22mM02: リビジョン基盤と状態遷移 (#33/#34、バグ1回帰)[2m > [22mttlSweep を二度続けて走らせても二度目は 0 で冪等
[31m[1mPostgresError[22m: relation "api_tokens" does not exist[39m
[90m [2m❯[22m ErrorResponse node_modules/postgres/src/connection.js:[2m815:30[22m[39m
[90m [2m❯[22m handle node_modules/postgres/src/connection.js:[2m489:6[22m[39m
[90m [2m❯[22m Socket.data node_modules/postgres/src/connection.js:[2m324:9[22m[39m

[31m[2m⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/5]⎯[22m[39m

[41m[1m FAIL [22m[49m src/test/api.db.test.ts[2m > [22mM01 baseline: 訂正・削除・cron[2m > [22mcron は Bearer CRON_SECRET が無いと 401、有れば 200
[31m[1mAssertionError[22m: expected 500 to be 200 // Object.is equality[39m

[32m- Expected[39m
[31m+ Received[39m

[32m- 200[39m
[31m+ 500[39m

[36m [2m❯[22m src/test/api.db.test.ts:[2m247:24[22m[39m
    [90m245|[39m     [34mexpect[39m(no[33m.[39mstatus)[33m.[39m[34mtoBe[39m([34m401[39m)[33m;[39m
    [90m246|[39m     const yes = await req("GET", "/cron/ttl-sweep", { headers: { autho…
    [90m247|[39m     [34mexpect[39m(yes[33m.[39mstatus)[33m.[39m[34mtoBe[39m([34m200[39m)[33m;[39m
    [90m   |[39m                        [31m^[39m
    [90m248|[39m   })[33m;[39m
    [90m249|[39m

[31m[2m⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/5]⎯[22m[39m

[41m[1m FAIL [22m[49m src/test/hardening.db.test.ts[2m > [22mN-1: ttlSweep が補助表も清掃する[2m > [22m期限切れの ratelimits / idempotency_keys / reference_logs が消える
[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH2: checkAndIncr は1文アップサートで並走に強い[2m > [22m50並走で count 1..50 が全点灯する (同じ値を二度掴まない)
[31m[1mPostgresError[22m: relation "ratelimits" does not exist[39m
[90m [2m❯[22m ErrorResponse node_modules/postgres/src/connection.js:[2m815:30[22m[39m
[90m [2m❯[22m handle node_modules/postgres/src/connection.js:[2m489:6[22m[39m
[90m [2m❯[22m Socket.data node_modules/postgres/src/connection.js:[2m324:9[22m[39m

[31m[2m⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/5]⎯[22m[39m

[41m[1m FAIL [22m[49m src/test/hardening.db.test.ts[2m > [22mN-1: ttlSweep が補助表も清掃する[2m > [22mしきい値内の行は残る (過剰清掃しない)
[41m[1m FAIL [22m[49m src/test/hardening.db.test.ts[2m > [22mP7: audit-export 応答は6週判定の3指標を載せる[2m > [22mmetrics は writes_7d / reads_7d / zero_rate_7d を直近7日窓で返す
[31m[1mPostgresError[22m: relation "reference_logs" does not exist[39m
[90m [2m❯[22m ErrorResponse node_modules/postgres/src/connection.js:[2m815:30[22m[39m
[90m [2m❯[22m handle node_modules/postgres/src/connection.js:[2m489:6[22m[39m
[90m [2m❯[22m Socket.data node_modules/postgres/src/connection.js:[2m324:9[22m[39m

[31m[2m⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/5]⎯[22m[39m

[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH4: GitHub bot はフォーム欄を読み、edited は同一記憶を訂正する[2m > [22mttl_days 欄と根拠permalink 欄が読まれる (todo のTTLは欄の値)
[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH4: GitHub bot はフォーム欄を読み、edited は同一記憶を訂正する[2m > [22mopened → edited は同一記憶を PATCH する (開き直りの二重作成をしない)
[41m[1m FAIL [22m[49m src/test/report1-high.db.test.ts[2m > [22mH4: GitHub bot はフォーム欄を読み、edited は同一記憶を訂正する[2m > [22medited でも対応する記憶が無ければ新規作成にフォールバックする
[31m[1mPostgresError[22m: relation "memories" does not exist[39m
[90m [2m❯[22m ErrorResponse node_modules/postgres/src/connection.js:[2m815:30[22m[39m
[90m [2m❯[22m handle node_modules/postgres/src/connection.js:[2m489:6[22m[39m
[90m [2m❯[22m Socket.data node_modules/postgres/src/connection.js:[2m324:9[22m[39m

[31m[2m⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/5]⎯[22m[39m


[2m Test Files [22m [1m[31m8 failed[39m[22m[2m | [22m[1m[32m2 passed[39m[22m[90m (10)[39m
[2m      Tests [22m [1m[31m93 failed[39m[22m[2m | [22m[1m[32m16 passed[39m[22m[90m (109)[39m
[2m   Start at [22m 11:59:55
[2m   Duration [22m 8.27s[2m (import 77%, tests 10%, transform 7%, setup 5%, worker 1%)[22m

[2m     Import [22m [33m26 modules were evaluated 60 times[39m[2m · 5.32s total, 77% of tracked time[22m
[2m            [22m [2m~3.01s faster with [22m[33misolate: false[39m[2m — shared modules are evaluated once per worker instead of once per file[22m
[2m            [22m [2mlearn more: https://vitest.dev/guide/improving-performance#test-isolation[22m


::error file=/home/runner/work/memory_api/memory_api/src/test/api.db.test.ts,title=src/test/api.db.test.ts > M01 baseline%3A 訂正・削除・cron > cron は Bearer CRON_SECRET が無いと 401、有れば 200,line=247,column=24::AssertionError: expected 500 to be 200 // Object.is equality%0A%0A- Expected%0A+ Received%0A%0A- 200%0A+ 500%0A%0A ❯ src/test/api.db.test.ts:247:24%0A%0A
```

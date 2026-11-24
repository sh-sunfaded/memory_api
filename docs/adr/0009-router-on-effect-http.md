# ADR-0009: router 素体は effect/http HttpRouter に据える (M07d)

- Status: superseded（2026-11-24、ADR-0011）
- Deciders: 設計対話 (owner), Vibe
- 関連: ADR-0007 (single-file server), ADR-0008 (Effect Schema + service核)

## Context

ADR-0008 は M07d を「router を @effect/platform HttpApi へ」と予告していた。
しかし実測（2026-11-24）で @effect/platform の最新 (0.97.x) は effect ^3 専用と
判明した。effect 4.0.0 は platform 由来の HTTP 一式 (`effect/http`, `effect/http-api`)
を本体統合済みであり、新規依存を足さなくても router 載せ替えが可能だった。

## Decision

- routing 素体は `effect/http` の HttpRouter（find-my-way 由来）。
  typed HttpApi DSL ではなく生の Route 群を選ぶ:
  - 旧 `app.request(path, init)` の test 契約を webHandler 経由の thin shim
    （`app = { request, fetch }`）で保存する。Response を素で持てる方が契約が薄い。
  - webhook の raw-body（署名検証前の原型）と 204/409/429 の応答形を
    DSL の直交契約に合わせず自分で制御する（ADR-0005 と同じ理由）。
- 権限 (requireRead/write/admin) は middleware をやめ、
  `tokenWithRole(request, min)` 関数にした。401 の応答形は旧契約と同じ
  `{title:"unauthorized"}` 1字段。
- 失敗契約は据える: 未 catch の例外は旧 app.onError と同じ
  conflictOrError（Conflict 409 / ApiError / それ以外はログ+500）に束ねる。
- timeout/retry を Effect 合成で差し込む:
  - db 待ちに `Effect.timeoutOption` の天井（既定15s, `DB_TIMEOUT_MS`）。
    窓を超えたら ServiceDefect に持ち帰る（失敗契約は ServiceDefect 1本のまま）。
  - 埋め込みは一過性の失敗（fetch のネットワーク系 TypeError / HTTP 5xx）だけ
    150ms 待って 2 回まで再試行し、全体に `EMBEDDING_TIMEOUT_MS` の天井。
    （fetch 内部の AbortSignal とは二重掛かり。N-6 検査は従来どおり reject する。）
- 依存から hono / @hono/node-server を外した。ローカル dev サーバは
  default export の legacy (req,res) 契約を node:http に直付けする。
- reference_logs は常に fire-and-forget 1本。Vercel executionCtx
  （waitUntil）は Hono 経由でしか取れないため、取りこぼしの実測は
  reference_logs 側との差分で今後拾う（N-3 の延長）。

## Consequences

- module scope の副作用ゼロ（lazy proxy）の家規は不変。webHandler の構築は
  初回 request まで遅延する。
- CI の test 基数（82）は不変。`app.request` shim 経由で既存テストが
  そのまま走る。
- HEAD 以外の 404 応答 body は Hono の固定文言から effect/http 既定の
  空体に変わる（404 検査は status のみを見ているため影響なし）。

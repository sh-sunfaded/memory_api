# ADR-0011: router 素体は Hono に戻す

- Status: accepted（2026-11-24）
- Deciders: 設計対話 (owner), Vibe
- 関連: ADR-0007 (single-file server), ADR-0008 (Effect Schema + service核), ADR-0009 (本判断で supersede)

## Context

M07d (2026-11-24, commit 562b6147) は routing 素体を Hono から effect/http の
HttpRouter に載せ替えた (ADR-0009)。本番 (Git ソース再ビルド) でも 200/401 が
実測できており、機構としての欠陥は無かった。しかし effect/http は Effect 4.0
への統合から間もない新顔で、実績と読みやすさが要求される routing 層に置く
素体としては、本人が Hono を改めて選んだ (2026-11-24 本人指示)。

## Decision

- routing 素体を Hono に戻し、ADR-0009 の素体判断をこの ADR で supersede する。
  - 権限は Hono middleware (requireRead / requireWrite / requireAdmin) に戻す。
    401 応答形は {title:"unauthorized"} 1字段のまま (エラー型一覧)。
  - 未 catch の例外は app.onError から conflictOrError へ束ねる旧契約に戻す。
  - webhook の raw-body (署名検証前の原型) の扱いも旧実装に戻す
    (ADR-0005 と同じ理由)。
- M07d で service 境界に置いた強化は router と独立なので維持する:
  - db 待ちに Effect.timeoutOption の天井 (既定 15s, DB_TIMEOUT_MS)。
  - 埋め込みは一過性の失敗 (ネットワーク系 TypeError / HTTP 5xx) だけ
    150ms 待って 2 回まで再試行し、全体に EMBEDDING_TIMEOUT_MS の天井
    (fetch 内部の AbortSignal とは二重掛かり。N-6 検査は従来どおり reject)。
- reference_logs は Hono の c.executionCtx.waitUntil に載る形に戻る
  (ADR-0009 で「Hono 経由でしか取れない」と予告した取りこぼし特性の解消)。
- src/serve.ts (default export の node:http 直付け) は router 非依存なので
  不変。@hono/node-server は devDependencies に戻さない。
- 依存は hono ^4.6.14 を dependencies に戻す。api 本体から effect/http と
  Layer の import は消える (Effect 圏は検査・service核・時計・timeout 合成に
  限定し、router は Effect 圏の外に置くという層分けになる)。

## Consequences

- テスト契約 (app.request) は Hono でも前と同一なので、テストの基数・文言は
  無変更 (tests 84 期待。M07d/e の CI 検収は Actions 障害で未着のため、この
  判断を含めて 1 本の report で検収する)。
- 404 応答 body は effect/http 既定の空体から Hono の固定文言に戻る
  (404 検査は status のみを見ているため影響なし)。
- push 前に手組 node_modules での `tsc --noEmit` と runtime smoke
  (404 素通し / 無認証 401 ×3 経路 / Schema defaults 充填) で確認済み。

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
- reference_logs への補足 (2026-11-24 改訂4 M13 で訂正): handleWeb 内の
  `app.fetch(request)` は引数 1 つで呼ばれるため Hono の c.executionCtx は
  取れず、reflog の waitUntil は catch に握り潰された fire-and-forget の
  ままである。当初「Hono の c.executionCtx.waitUntil に載る形に戻る
  (取りこぼし特性の解消)」と書いたのは誤りだった。waitUntil 復活は別対応
  (@vercel/functions で executionCtx を渡す) とし、ADR-0009 が予告した
  取りこぼし特性は解消していない。
- src/serve.ts (default export の node:http 直付け) は router 非依存なので
  不変。@hono/node-server は devDependencies に戻さない。
- 依存は hono ^4.6.14 を dependencies に戻す。api 本体から effect/http と
  Layer の import は消える (Effect 圏は検査・service核・時計・timeout 合成に
  限定し、router は Effect 圏の外に置くという層分けになる)。

## Consequences

- テスト契約 (app.request) は Hono でも前と同一なので、テストの基数・文言は
  無変更 (tests 84 期待)。
- CI 検収の補足 (2026-11-24 改訂4 M15 で訂正): report が ci-reports に
  届かないのは Actions の障害ではなく ci.yml の実装 bug だった (浅い取得で
  origin/ci-reports が見えず孤立コミット分岐 → 既存 ci-reports への push が
  拒否 → `|| echo` で握り潰し。CI 自体は cae57fd / d09e509 とも成功)。
  当初「Actions 障害で未着」と書いたのは誤診だった。fetch-depth: 0 の修正で
  以後の report は ci-reports に届く。
- 404 応答 body は effect/http 既定の空体から Hono の固定文言に戻る
  (404 検査は status のみを見ているため影響なし)。
- push 前に手組 node_modules での `tsc --noEmit` と runtime smoke
  (404 素通し / 無認証 401 ×3 経路 / Schema defaults 充填) で確認済み。

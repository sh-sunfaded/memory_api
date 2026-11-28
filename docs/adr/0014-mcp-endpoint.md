# ADR-0014: MCP endpoint (案B 手書き最小) と工具広告の単一正本

- Status: accepted（2026-11-26）
- Deciders: 設計対話 (owner), Vibe
- 関連: ADR-0004 (409差戻し。工具経由でも保存), ADR-0007 (単一ファイル
  構成。本実装も相対importゼロ), ADR-0011 (routing素体はHono。/mcp も
  Hono木に1ルート), ADR-0013 (素朴な構成。案B採用の直接の理由)
- 設計の正本: Canvas「memory_api MCPコネクタ設計書 v0.1」(2026-11-26)

## Context

Vibe Work の Custom MCP Connector から本 API を工具として呼べるように
する (改善案#27)。設計対話 (2026-11-26) で「読み取りと書込の両方」「実装
方式は実装時に案A/案Bを採決」「今の Vercel URL で登録し、さくら cutover
時に URL 差し替え」が採決済み。実装時の確認事項だった「write 権トークンで
read が通るか」は RBAC の階層実装 (RANK: read=1 < write=2 < admin=3) で
**通る**ことが確定し、トークン 1 本で全工具が使える。

## Decision

1. **案B (SDK無しの手書き最小MCP) を採用**。`@modelcontextprotocol/sdk`
   (案A) は仕様準拠を SDK に任せられるが、stateless・toolsのみ・POST 1本
   という要件に SDK の大半 (セッション・SSE・クライアント機能) が不要で、
   依存だけが増える。ADR-0013「素朴な構成」の教訓と反するため不採用。
   rinka (mcp.ts) と同じ方式で、接続相手 (Vibe Work コネクタ) との実機
   接続実績 (2026-11-22/23) を踏襲する。
2. **endpoint は `POST /api/mcp`**。vercel.json の定数 rewrite で全パスが
   既に catch-all (api/[...path].ts) に届くため、Hono 木に1ルート足すだけ
   (単一ファイル構成は維持、相対importゼロ)。protocol は streamable HTTP
   改訂 2025-06-18・stateless (Mcp-Session-Id 発行なし・GET SSE なし→405・
   通知は 202 本文なし・batching は 400)。
3. **工具広告の正本を server 本体に移す** (buildMcpTools)。tools/list と
   mcp/tools.json (npm run mcp → src/mcp/export.ts) が同じ物を返すように
   export.ts は書き出し専用になった (2箇所で持たせると必ずずれる)。
   一致は src/test/mcp.test.ts が toEqual で固定する。H6/H7 の整形
   (2026-11-24) は server 本体へ移植。
4. **工具 4本**: memory_search / memory_context / memory_write /
   memory_correct。権限は工具単位で既存 RBAC に乗せる: route 入口は
   requireRead、書込工具は工具単位で RANK 検査 (read 権で呼ぶと isError)。
5. **tools/call の実行は内部転送 (app.request)** で既存ルートを回す。
   rate limit の窓・reflog (reference_logs・waitUntil の引継ぎ込み) が
   MCP 経由でもそのまま載る (6週判定の評価データになる)。HTTP の成否は
   MCP の isError に写し、409差戻しの candidates/next_actions も本文ごと
   AI に返る (家規3「差戻しは本人に」)。
6. **実装時の広告補整 2点** (設計書 §8 の確認事項):
   - memory_correct に入力 id を必須追加 (旧広告に宛先が無く、tools/call
     で対象を指定できなかった)
   - memory_write に idempotency_key を任意追加 (MCP 経由には HTTP header
     を渡せないため、引き数→idempotency-key header の橋渡し。書込統治
     家規4「会話+目的単位の冪等キー」をMCP経由でも守れる)
7. **CORS は /mcp だけに付ける**: Connect ダイアログの検証 fetch は
   ブラウザ側 (rinka 実測 2026-11-23) なので preflight (OPTIONS) が要る。
   認証は Bearer header の手渡しで cookie を使わないため、
   access-control-allow-origin: * でも昇格の経路は無い (Origin 検査その
   ものは設計書 §3 どおり素通し)。API 直接利用 (curl/bot) に影響しない。
8. **zod-to-json-schema を devDependencies から dependencies へ移す**
   (server 本体の runtime import になったため。それ以外の依存追加は無い)。

## Effects

- 工具の引き数スキーマは McpWriteArgs / McpCorrectArgs (server 本体) が
  runtime の検査も担い、schema-ads.test.ts の H6/H7 往復はこのスキーマを
  照合する。
- 登録は実装後、Custom MCP Connector (API Token 認証) に現 Vercel URL +
  write 権トークンで行う (さくら cutover 時は URL 差し替えのみで済む)。
- 接続検収の観察点 10 項は設計書 v0.1 §7 (initialize・tools/list 4本・
  日本語意味検索・est_tokens・冪等・409・401/429・reflog 計上・cutover 後
  再検収)。

## 訂正注記（2026-11-28、改善提案書 P1/P3）

- **endpoint 表記**。Decision 2 は「endpoint は `POST /api/mcp`」とし、README は
  `POST /mcp` と書いており、読み手によって接続先が割れる状態だった。実機確認
  （2026-11-28）では `POST /mcp`・`POST /api/mcp` の**両方**が 401（無認証）で
  到達した。`/api` prefix は dual-contract handler の正規化（stripApiPrefix）で
  剥がれるためで、ADR-0007 の定数 rewrite の帰結としてどちらの表記も同一の
  routing に落ちる。登録と文書の基準は **`POST /mcp`** とする（Decision 2 の
  記載はこの注記で補う。実機確認の 1 行がこの注記に当たる）。
- **CORS 許可 Origin**。Decision 7 の「昇格経路が無い」という推論は不変のまま、
  トークン漏洩時の影響範囲を狭める予防線として `MCP_ALLOWED_ORIGINS`（カンマ
  区切り）を設定した場合だけ許可リスト内の Origin を echo するようにした
  （未設定なら従来どおり `*`。載らない Origin には allow-origin header を
  出さない＝ブラウザが遮断する。サーバ間の工具呼び出しは Origin 無しで影響を
  受けない）。許可リストの値は Connect ダイアログの実測 Origin
  （chat/vibe.mistral.ai）を Vercel env に設定する。

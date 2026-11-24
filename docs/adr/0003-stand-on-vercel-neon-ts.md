# ADR-0003: Vercel + Neon + TypeScript に立てる（Rails撤回）

- Status: accepted（2026-11-22）
- Scope: project memory_api

## Context

Rails案は運用型として筋が良かったが、Vibe coding なら建設費ゼロで同型統治が可能。
差分は「型の重複（Ruby ↔ OpenAPI ↔ MCP）」と「ホスティングの継続費」に現れる。

## Decision

- Vercel Pro（maxDuration 900超のbetaは1800で指定、deployment error時は下げる）
  - 2026-11-24 注記（問題報告書第1報 L4）: 実運用は vercel.json の functions 設定で maxDuration 60 に据えた。900/1800 は実運用では未使用
- Neon 無料枠 + pgvector。POOLED接続文字列で prepare:false
- TypeScript で一本化。Hono（API）+ drizzle（DB）+ Effect Schema（入力）※zod は 2026-11-23 M07b で置換（ADR-0008）
- Schema から MCP の inputSchema を生成する（型の重複を持たない、ADR-0008）

## Consequences

- 6週間の実行コストは $0
- golden評価は Neon のブランチを切り、本番データを汚さずに行う
- 埋め込みは OpenAI 互換 API を fetch するだけ（モデル名はenv固定、混在禁止）

# ADR-0008: 入力検査とservice核は Effect (Schema + Effect 4.0.0) に据える

- Status: accepted（2026-11-24）
- Deciders: 設計対話 (owner), Vibe
- 関連: ADR-0003 (Vercel/Neon/TS), ADR-0005 (evidence), ADR-0007 (single-file server), ADR-0009 (M07d の実際の形)

## Context

運用改善 M07 で Effect 系への段階移行を始めた。M07d (router を @effect/platform HttpApi へ) と
M07e (test を @effect/vitest へ) を見据えると、検査・DI・時刻・失敗の型を先に Effect 圈へ
揃えるのが最短経路になる。zod は入力検査として十分に機能したが、Effect 系と併用すると
検査と実行の2系統を持つことになる。

## Decision

- 入力検査は Effect Schema v4（M07b, 2026-11-23、zod から移行）。
  - decode は過剰プロパティ_strip・多項収集 (errors:"all")。zod safeParse 互換の parseBody を残す。
  - 業務規則 (type別必須・排他・空訂正) は decode 後の素のTS関数 (typeRuleIssues 等)。superRefine 相当は持たない。
  - MCP inputSchema は toJsonSchemaDocument から生成 (zod-to-json-schema は廃止)。
- service核 (create/correct/delete/restore/dryRun/search/context/ttl-sweep の8関数) は
  Effect プログラム化 (M07c, 2026-11-23)。
  - DI は Context.Reference (Db/Embeddings)。defaultValue 内蔵で Layer 不要。
  - 時刻は Clock から1点だけ取る。db/promise の失敗は ServiceDefect(cause) に包む。
  - 旧名 export (createMemory 等) は await+throw 契約の互換ラッパとして残す
    (routes/seed/golden/bot/test の呼び出し側は無変更)。
- 依存は effect 4.0.0 に直固定 (2026-11-24)。4.0.x 系と 4.1.x 系で API 形状が崩れる
  実測 (toJsonSchemaDocument の null 枝など) があるため ^ 範囲は持たない。

## Consequences

- 以後の router/test 移行 (M07d/M07e) は Effect 圏内で完結する。
- Effect の破壊的変更は直固定バージョンの昇格として明示的に受ける。
- HTTP 側の失敗契約 (ApiError/ConflictError) は変わらない。409 文面・candidates も無変更。

# ADR-0005: evidence は解決可能な参照のみ認める

- Status: accepted（2026-11-22）
- Scope: project memory_api

## Context

「対話でそう言った」は根拠にならない。開けない根拠は、監査でもオンボーディングでも
信仰にしかならない。

## Decision

- evidence は permalink / URL / チケットID のように後から開ける形だけを認める
- type=decision は evidence 1件以上を必須とする（decode 後の typeRuleIssues で検査。旧 zod superRefine は M07b の Effect Schema 移行で廃止）
- このリポジトリの決定はこのdocs/adr/ へのURLを根拠に据える

## Consequences

- 決定は常に「なぜ.So What?」ではなく「なぜ→この文書」まで辿れる
- seed データも同様にADRのURLを持つ（data/seed.json）

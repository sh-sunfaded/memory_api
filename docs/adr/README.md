# ADR 索引

設計判断の記録 (ADR) の一覧。履歴を書き換えない運用なので、各 ADR 冒頭の
Status は「書かれた時点」のままで残る。現在有効かどうかは「現在有効」列で
確認する (改善提案書 P6、2026-11-28)。

| # | 題 | Status (記録時) | 現在有効 |
| --- | --- | --- | --- |
| [0001](0001-gate-driven-six-week-plan.md) | 判定はゲート型・6週で切る | accepted (2026-11-22) | 有効 |
| [0002](0002-github-as-write-front.md) | 書き口はGitHub issueフォーム、正本はAPIに一本化する | accepted (2026-11-22) | 有効 |
| [0003](0003-stand-on-vercel-neon-ts.md) | Vercel + Neon + TypeScript に立てる（Rails撤回） | accepted (2026-11-22) | 有効 |
| [0004](0004-write-friction-409-at-085.md) | 書込摩擦。類似0.85超は409で差し戻す | accepted (2026-11-22) | 有効 |
| [0005](0005-evidence-must-be-resolvable.md) | evidence は解決可能な参照のみ認める | accepted (2026-11-22) | 有効 |
| [0006](0006-security-is-day-one.md) | セキュリティは day1（PII禁止・権限3分離・レート制限） | accepted (2026-11-22) | 有効 |
| [0007](0007-vercel-nft-routing-and-gemini-adapter.md) | Vercel 本番稼働の実測仕様 (single-file server, 定数rewrite, Gemini adapter) | accepted (2026-11-22) | 有効 |
| [0008](0008-effect-schema-and-service-core.md) | 入力検査とservice核は Effect (Schema + Effect 4.0.0) に据える | accepted (2026-11-24) | 撤回 (0013) |
| [0009](0009-router-on-effect-http.md) | router 素体は effect/http HttpRouter に据える (M07d) | superseded (2026-11-24、0011) | 撤回 (0011) |
| [0010](0010-test-on-effect-vitest.md) | 時刻依存の検査は @effect/vitest + TestClock で決定的にする (M07e) | accepted (2026-11-24) | 撤回 (0013) |
| [0011](0011-router-back-to-hono.md) | router 素体は Hono に戻す | accepted (2026-11-24) | 有効 |
| [0012](0012-deploy-github-integration-only.md) | deploy は GitHub 連携のみ (2026-11-24 deploy 事故の記録と再発防止) | accepted (2026-11-24) | 有効 |
| [0013](0013-revert-effect-to-zod.md) | Effect 4 構成を撤回し、zod + 素の実装へ戻す | accepted (2026-11-24) | 有効 |
| [0014](0014-mcp-endpoint.md) | MCP endpoint (案B 手書き最小) と工具広告の単一正本 | accepted (2026-11-26) | 有効 |
| [0015](0015-nft-static-import-split.md) | server本体の分割はNFT実測ゲート付きで判断 (案C実験) | proposed (2026-11-28、実測待ち) | 未決 (実測待ち) |

Status 欄は各 ADR の記載をそのまま写す。ADR-0008・0010 の Status 行は
accepted のままだが、ADR-0013 で Effect 構成ごと撤回されている (履歴を
書き換えない運用のため。当時 superseded と記載されたのは 0009 のみ)。

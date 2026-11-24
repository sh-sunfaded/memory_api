# ADR-0013: Effect 4 構成を撤回し、zod + 素の実装へ戻す

- Status: accepted（2026-11-24）
- Deciders: 設計対話 (owner), Vibe
- 関連: ADR-0008 (Effect Schema + service核。本判断で suppress), ADR-0009
  (effect/http 素体。ADR-0011 に続き二重に supersede), ADR-0010 (@effect/vitest
  + TestClock。本判断で suppress)

## Context

M07 (2026-11-23) は入力検査・service核・test基盤を Effect 4 (Schema /
Context / Layer / @effect/vitest) へ移行した (ADR-0008/0010)。移行自体は
CI 86/86 で動いたが、以後の実装 (第1報 H1〜H5/M1〜M7、改訂4) を重ねる
につれ、1機能ごとの差し込みが Effect 流の間接層 (program + runtime +
service差し替え) を通して肥大していった:

- 業務規則 (superRefine) が Schema に乗らず、writeRuleIssues /
  correctRuleIssues を別持ちする二重管理が発生した。
- 冪等キー (H3) や PATCH 楽観ロック (H1) は tx 内 throw を
  ServiceDefect で包む経路が必要になり、素の throw/catch で書ける
  量の変更が program + runtime の二層になった。
- service核 (Db / Embeddings / Clock) の差し替え試験のためだけに
  Effect.provideService が test に必要になった。
- 400 の detail は zod の素の issue 配列を垂れ流していた (移行前後で
  共通、第1報 L9 対象)。機械可読な最小形 `{path,message}[]` への契約更改
  は zod の safeParse 包装だけで達成できる。

本人指示 (2026-11-24): **「git reverseして、effect-ts以前にもどろう。
あまりに仕様が肥大化してきた」**。

## Decision

- **履歴は書き換えない**。0293f84d (Effect 導入前) の実装を基盤に、
  移行後に混入した実修正だけを素の TypeScript に移植し直した内容を
  新規コミットとして push する (git revert を使わず内容で戻す)。
- **zod に戻す**: 入力検査・業務規則 (superRefine)・400 detail 契約
  (parseBody による {path,message}[] 正規化) は 0293f84d の zod 構成を
  正本とする。L9 契約はこの包装として維持する。
- **素の実装に戻す**: サーバー副作用は db (lazy proxy) 直参照、時刻は
  1点だけの `new Date()`、tx 内 throw は ConflictError / IdemReplay を
  そのまま投げる (ServiceDefect を廃止)。H1 の競合試験は correctMemory
  の db 差し替え引数 (dbx) で作る。
- **ADR-0008 / ADR-0010 は suppress、ADR-0009 は二重に supersede** と
  し、経緯の記録はそのまま辿れる形で残す。
- M07a/M07e の計測資産 (canary, effect-probe, @effect/vitest TestClock) は
  計測目的を終えているため廃棄する (effect-canary 機械種もエラー型一覧
  から消す)。

## 実修正の移植対象 (0293f84d 以降に混入した、撤回に伴い残すもの)

第1報: H1 (PATCH楽観ロック), H2 (レート制限の1文アップサート+RETURNING),
H3 (冪等キーを token id に scoped + 同 tx 保存), H4 (GitHub フォーム欄読み、
ttl/根拠欄、edited の PATCH 載せ替え), H5 (:id 系の UUID 前置検査),
H6 (MCP 広告の null 整合), H7 (anyOf 配列性), M1 (healthz 分離),
M2 (restore の連鎖CTE・近傍ガード・再埋め込み), M4 (読み取り窓の拡張と
一覧の active 既定), M5 (Slack ephemeral 既定), M6 (supersedes の scope
一致), M7 (as_of の暦妥当性), L3 (エラー型一覧 URL), L7 (名前付きhandler),
L9 (400 detail 正規化)。
改訂4: L13 (rate 窓は token id), L14 (比較の定数時間化), L15 (埋め込み
再試行を 503/fetch系 限定), M11 (edited 載せ替えは github: 由来限定),
M12 (SET LOCAL statement_timeout), M13 (@vercel/functions waitUntil 注入),
M14 (golden.csv の TTL 切れ行差し替え), M15 (ci.yml fetch-depth:0 は
現行維持)。

Effects: zod + Hono + drizzle の純構成に戻る。運用費・性能特性は
0293f84d と同等 (effect 族の import が消える分、bundle は小さくなる)。

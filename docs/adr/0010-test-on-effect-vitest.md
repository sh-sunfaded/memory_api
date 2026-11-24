# ADR-0010: 時刻依存の検査は @effect/vitest + TestClock で決定的にする (M07e)

- Status: accepted（2026-11-24）
- Deciders: 設計対話 (owner), Vibe
- 関連: ADR-0008 (Effect Schema + service核), ADR-0009 (router載せ替え)

## Context

M07c で変更系 (create/correct/delete/restore/expire) の基準時刻は全て
Clock service から1点だけ取る形にした。しかし ttl_days の満了は検査では
扱いにくいままだった: 実時間を待てば検査が遅くなり、expiresAt を直接
捏造すれば本体設計 (Clock 経由) を検査が裏から壊す。
@effect/vitest 4.0.0 は vitest >=5.0.0 <6.0.0 を peer に要求するため、
CI の vitest を ^3.2.0 から ^5.1.1 へ昇格する。

## Decision

- 時刻依存の検査は `@effect/vitest` の `it.effect` で書く。
  TestConsole + TestClock が同梱されており、Clock を差し替えずに済む。
- TestClock は起点がエポック 0 で止まった時計。`TestClock.adjust(ms)` で
  時刻だけを進める。本体は `Clock.currentTimeMillis` (service) を呼ぶため、
  作成 (validFrom/expiresAt) と掃除 (changedAt) の全時刻がエポック起点の
  決定的な値に巻き込まれる (実機 smoke で 2026-11-24 確認済み)。
- 巻き込み回避の理屈: TestClock が止めるのは Effect の時計だけで、実世界の
  promise (db ドライバの往復、ローカルの埋め込みモック HTTP) は素通りして
  完走する。dbA/embedA の `Effect.timeoutOption` の天井は「sleep が発火
  しない」だけで、完了側が先に決まれば Option.some で返る (同じく実機
  smoke で確認済み)。ハングの元になるのは「sleep を待つだけ」の演算だけで、
  本体には無い。
- この検査の埋め込みは Embeddings Reference を provideService で差し替える
  (embedding-mock と同じ生成規則)。setup.ts の env モック HTTP を使わない
  ので、検査のネットワーク I/O をゼロにできる。
- CI の tests step に `timeout-minutes: 10` を、job に `timeout-minutes: 45`
  を付す。step が止まっても report step (if: always()) が必ず走り、
  vitest tail で停止位置が分かる (M07d の report 未着の再発防止)。

## Consequences

- vitest 3 → 5 の昇格で、既存 82 検査は named import
  (`describe/it/expect/afterAll`) の範囲で据え置く。
- CI の test 基数は m07e の +2 で 84 になる。
- it.effect 内の console 出力は TestConsole に捕まる。ログそのものを
  検査したい場合は TestConsole 経由で読むか、通常の it に分ける。

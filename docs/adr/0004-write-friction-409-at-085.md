# ADR-0004: 書込摩擦。類似0.85超は409で差し戻す

- Status: accepted（2026-11-22）
- Scope: project memory_api

## Context

APIは油断すると倉庫になる。重複は検索精度を下げ、文脈を汚染する。
かといって書く側に負荷をかけすぎると、誰も書かなくなる。

## Decision

- 書込時、active記憶との埋め込み類似度が 0.85 を超えたら 409 similar-memories を返す
- candidates（類似記憶）を応答に含め、書き手に見せる
- 通すには supersedes（置換)か confirm（それでも重複で良い）の明示が必要

## Consequences

- 書く側に一瞬だけ reconsider が課される。重複は意図を持ってしか増えない
- 0.85 は較正対象。週2の較正で実測から引き直す
- 閾値は env(SIM_THRESHOLD) に置き、DB移行なしで調整できる

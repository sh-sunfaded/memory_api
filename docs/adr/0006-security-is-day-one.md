# ADR-0006: セキュリティは day1（PII禁止・権限3分離・レート制限）

- Status: accepted（2026-11-22）
- Scope: project memory_api

## Context

記憶は複製と検索が容易である。統計が漏れる最大の源泉は「保持そのもの」であり、
後からの掃除では防げない。

## Decision

- PII（氏名・連絡先・認証情報）・顧客機密の書込を禁止。票面（issueフォーム・README）にも同じ文言を置く
- 権限は read / write / admin に3分離。削除は admin=人間専用
- トークンは sha256 ハッシュでのみ保存（平文は発行時一回だけ表示）
- レート制限は serverless なので DB ベース（ratelimits表、固定1時間窓）
- 埋め込みモデル名はenvで固定し、行に embedding_model を記録する

## Consequences

- 「書いた瞬間に防ぐ」を原則とし、検閲・掃除に頼らない
- webhook（GitHub/Slack）はそれぞれ HMAC 署名検証を行う

## 追記（2026-11-28、改善提案書 P4）

- 削除（DELETE /memory/:id、admin）は status を deleted に遷移させるだけで、
  本文は revision の snapshot として保全される。read 権限は削除済み・期限切れの
  記憶も一覧・履歴経由で読める（README「運用の固定文言」に明記）。この仕様は
  仕様書 §5.1 の snapshot 保全設計に由来し、本文の完全秘匿は無い。
- 将来、機微な記憶を扱う要件が出た場合は「本文を伏せる削除（redaction）」を
  別の遷移として設計する余地を残す。実装は要件が出てから（今は行わない）。

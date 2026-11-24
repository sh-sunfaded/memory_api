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

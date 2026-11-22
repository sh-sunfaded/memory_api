# ADR-0002: 書き口はGitHub issueフォーム、正本はAPIに一本化する

- Status: accepted（2026-11-22）
- Scope: project memory_api

## Context

人間は慣れた場所にしか書かない。書き口を増やすほど、正本と票面が二重管理になり、 silently 壊れる。

## Decision

- 人間の書き口は GitHub issueフォーム（.github/ISSUE_TEMPLATE/memory.yml）に1つ
- 正本はこのAPIの PostgreSQL。同期botは片方向（GitHub → API）
- Slackbot は書き口にしない。検索口専用

## Consequences

- GitHub は根拠の permalink を自前で持つ（evidence が自然に「解決可能な参照」になる）
- 書く都度の摩擦が最小になり、API側の統治（409・権限・監査）を素通りできない
- issueフォーム冒頭に PII 禁止文言を置く（ADR-0006 と対）

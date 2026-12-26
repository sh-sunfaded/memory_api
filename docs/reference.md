# memory_api reference

English | [日本語](reference.ja.md)

See the [README](../README.md) for an overview and setup.

An API to give AI a "memory".

Things decided by the team, facts confirmed, constraints to uphold, preferences, to-do lists. This kind of information is saved together with **why it became so (evidence)** and **when and by whom it was corrected (history)**, and can be read and written by both AI and people. Evidence is limited to links that can actually be opened, and previous versions are not erased even after correction.

More detailed materials are here.

- Specification: Specification v0.3 (the approach for judging every 6 weeks whether to continue)
- Search engine implementation design: [docs/design/](design/)
- Records of design decisions (ADR): [docs/adr/](adr/)

## Current operating status

Since 2026-12-09, in production on one Sakura VPS (1GB memory). Contents: Rocky Linux 10 + PostgreSQL 18 + pgvector + Node.js 22.

- Health check: normal if `https://memory-api-jp.duckdns.org/healthz` returns `{"status":"ok","db":"ok"}`
- Node process memory usage stays in the 60MB range even at peak (systemd measurement)
- Switched over in a state where all 251 CI tests passed

Before that it ran on Vercel + Neon. The procedure is kept further down as a rollback destination.

## Overall picture

```
[Person] → GitHub issue form → sync bot ┐
[AI] → MCP tools (4 kinds) ──────────────├→ [HTTP API (Hono, 1 file)] → [PostgreSQL + pgvector]
[Person] → Slack /why (search) ──────────┘            ↑
                                          [Gemini embedding adapter] (aligned to 1536 dimensions)
```

The division of labor is: writes mainly from GitHub issues, reads via MCP for AI and via Slack `/why` for people.

## Try running it first (3 steps)

```bash
# 1. Acquisition and schema creation
git clone https://github.com/sh-sunfaded/memory_api.git
cd memory_api && npm install
cp .env.example .env          # write DATABASE_URL (PostgreSQL + pgvector)
npm run db:push               # create tables
psql $DATABASE_URL -f sql/001_indexes.sql   # create HNSW / trigram indexes

# 2. Issue a token (the secret is shown only once, so take note of it)
npm run token -- ai-writer write

# 3. Load sample data (optional) and run one search
EMBEDDING_BASE_URL=https://memory-api-jp.duckdns.org/api \
EMBEDDING_API_KEY=<Gemini key> EMBEDDING_MODEL=gemini-embedding-001 npm run db:seed
curl -X POST http://localhost:3000/memory/search \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"scope":{"type":"project","id":"memory_api"},"q":"Why Neon?"}'
```

The procedure is the same whether PostgreSQL is on the VPS or Neon (see [Database preparation (PostgreSQL)](#database-preparation-postgresql) and [Deploy to Vercel (legacy config)](#deploy-to-vercel-legacy-config)). If you specify the production adapter (`/api/embeddings`) for embeddings, loading data and evaluation on your local machine work as-is (ADR-0007).

## Technologies used

- **API**: TypeScript + Hono (ADR-0011). Input checks and type definitions are unified in zod. The server body is contained in the single file `api/[...path].ts` and depends on nothing else (ADR-0007)
- **Database**: PostgreSQL + pgvector. Production is PostgreSQL 18 on the VPS. ORM is drizzle; main tables are memories, memory_revisions, api_tokens, idempotency_keys, ratelimits, reference_logs plus 5 auxiliary tables. Vectors are fixed at `vector(1536)`
- **Production host**: Sakura VPS 1GB. The API resides as a systemd service and restarts automatically if it drops. Periodic jobs are 3 systemd timers (hourly cleanup, consolidation every 10 minutes, daily audit). HTTPS is handled by Caddy 2.11, which automatically issues and renews certificates on a DuckDNS subdomain
- **Legacy host**: Vercel (Node Functions, 2 crons). Only used for deployment via GitHub integration ([Deploy to Vercel](#deploy-to-vercel-legacy-config))
- **Embeddings**: Uses Gemini's `gemini-embedding-001`, and the adapter in `api/embeddings.ts` shrinks it to 1536 dimensions and returns it in OpenAI-compatible form (ADR-0007). The second index for model comparison is configured via separate environment variables such as `EMBEDDING_BASE_URL_NEXT`
- **Search engine** ([docs/design/0004](design/0004-implementation-design.md)): Scoring combining multiple metrics, fusion of results per granularity, evidence cards, interpretation of relative times such as "last week", correction of spelling variations, re-search when there are no hits, comparison of two indexes, memory organization suggestions (application is a human judgment), weight calibration. Details in the [Search engine](#search-engine) section
- **Write entry point**: GitHub issue form (`.github/ISSUE_TEMPLATE/memory.yml`) → sync bot (webhook, one-way GitHub → API)
- **Read entry points**: MCP (`POST /mcp`. streamable HTTP 2025-06-18, stateless. ADR-0014) and Slack `/why`. MCP tool definitions are canonical in the server body, and `npm run mcp` can also generate tools.json
- **Tests**: 251 with vitest. Unit tests that need no DB and tests that need a DB are separated by file name ([Running tests](#running-tests))

## Database preparation (PostgreSQL)

1. Prepare PostgreSQL (18 series recommended) and [pgvector](https://github.com/pgvector/pgvector). If using Neon, copy the **POOLED** connection string
2. Enable the extension with SQL.

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
```

3. Write DATABASE_URL in `.env`, then run the following.

```bash
npm install
npm run db:push          # create tables
psql $DATABASE_URL -f sql/001_indexes.sql   # HNSW / trigram indexes (run on PostgreSQL)
```

### Issuing tokens

The secret is shown only once at issuance. Be sure to take note of it.

```bash
npm run token -- memory-admin admin    # for humans. management operations such as deletion
npm run token -- ai-writer write        # for AI writes
npm run token -- slack-read read        # for search
```

Only the SHA-256 hash of the token is stored in the database, so even if the contents are read, it cannot be used as-is.

## Production environment: single Sakura VPS configuration

Rocky Linux 10 + PostgreSQL 18 + pgvector 1.0 + Node.js 22. The API resides under systemd using the same start script as `npm run dev` (`src/serve.ts`, Node standard `http` server).

The embedding adapter `/api/embeddings` is also handled together by this start script. On Vercel it is routed automatically from file placement, but a plain Node http server has no such mechanism (this is where we actually stumbled in the switchover work of 2026-12-09).

```ini
# /etc/systemd/system/memory-api.service
[Unit]
Description=memory_api
After=network.target postgresql.service

[Service]
WorkingDirectory=/home/<user>/memory_api
EnvironmentFile=/home/<user>/memory_api/.env
Environment=PORT=3000
ExecStart=/usr/bin/npx tsx src/serve.ts
Restart=always
User=<user>

[Install]
WantedBy=multi-user.target
```

Periodic jobs are 3 timers. It is a simple construction that only sends HTTP requests to its own cron endpoint at fixed times (the endpoint is protected by the `CRON_SECRET` Bearer token).

| timer | Execution timing | Endpoint | What it does |
| --- | --- | --- | --- |
| Cleanup | Hourly | `/cron/ttl-sweep` | Cleanup of expired memories and logs |
| Consolidation | Every 10 minutes | `/cron/consolidate` | Creates suggestions to merge similar memories (application is a human judgment) |
| Audit | Daily 06:00 | `/cron/audit-export` | Writes logs externally and returns metrics of the recent 7 days |

HTTPS is terminated by Caddy 2.11 (official binary). Certificates on a DuckDNS free subdomain are issued via HTTP-01 and renewed automatically. To check that it is running from outside, hit `https://memory-api-jp.duckdns.org/healthz`.

## Deploy to Vercel (legacy config)

URL: **https://memoryapi-o9h1.vercel.app** (project: `apps-builder-lab/memory_api-o9h1`). Now that we have switched to Sakura, it is kept as a rollback destination in case of trouble.

- **There is no build step**. The state pushed to the repository is deployed as-is (ADR-0007)
- **Deployment is done only via GitHub integration**. Pushing to main builds automatically. If using the CLI, only re-issue the Git-based build with `vercel redeploy <deployment URL>`. Running `vercel deploy` from a working directory is **prohibited**. This is because an accident occurred on 2026-11-24 where unpushed commits and unignored secrets were uploaded together (background and recurrence prevention in [ADR-0012](adr/0012-deploy-github-integration-only.md))
- Files included in deployment are narrowed to api/・vercel.json・package.json with `.vercelignore` (include-only-allowed form) (ADR-0012)
- Set all items of `.env.example` in Environment Variables (including CRON_SECRET). The following 3 relate to embeddings.
  - `EMBEDDING_API_KEY` = key issued in AI Studio (ASCII characters only)
  - `EMBEDDING_BASE_URL` = `https://<production host>/api` (adapter of your deployment)
  - `EMBEDDING_MODEL` = `gemini-embedding-001` (matches vector(1536) at 1536 dimensions)
- The 2 crons written in `vercel.json` (ttl-sweep hourly, audit-export daily) are registered automatically. functions settings are `api/*.ts` / maxDuration 60 / memory 1024 (see the note of ADR-0003)

## Search engine

Details of the design are in [docs/design/0004](design/0004-implementation-design.md). Here is a rough introduction of what it does.

- **Composite score**: In addition to semantic closeness, ranks by weighting memory type・presence of evidence・newness (`rank.basis: composite-v1+rrf`). Weights are managed in one place in the calibration registry (`CALIBRATION`). Exhaustively tries weight combinations on a golden set of 30 questions and does not change them unless a clearly better combination exists (currently `w_sim=1`, others 0)
- **Fusion per granularity**: Collects candidates per granularity of search target (fixed / section / untagged) and merges into one ranking with RRF (k=60)
- **Evidence cards**: Attaches a summary card of evidence and an explanation of why that rank (`explain`) to each result
- **Interpretation of relative times**: Replaces expressions such as "today", "last week", "N days ago" with concrete dates in Japan time at search time and attaches them to results as `relative_time` (the body is not rewritten)
- **Spelling variation correction**: Enabled by default since 2026-12-09. Can be stopped with `QUERY_NORMALIZE=off`
- **Re-search when no hits (currently rule-based)**: When results are 0 or the top similarity is below 0.55, removes particles and stock phrases such as "〜とは？" from the question and searches again, merging with the original results via RRF. Enabled with `QUERY_REWRITE=on` (disabled by default)
- **Comparison with 2 indexes**: To compare before swapping embedding models, prepares `EMBEDDING_BASE_URL_NEXT` / `EMBEDDING_API_KEY_NEXT` / `EMBEDDING_MODEL_NEXT` and another index (`memory_embeddings_next`, with HNSW). Re-embeds all items into the new index with `npm run reindex` and compares with the current index with `npm run eval:compare`. If significantly better, switch `INDEX_SWITCH.active` to `next`; to revert, just switch back to `primary`
- **Memory organization (suggestions only. Application is a human judgment)**: `/cron/consolidate` creates suggestions like "this memory can be merged" and "this one can be forgotten". Listing・applying・dismissing is done by admins via `GET /admin/ops`, `POST /admin/ops/:id/apply`, `POST /admin/ops/:id/dismiss`
- **Tools for calibration・observation**: `npm run calibrate` (exhaustive weights), `simdistr` (similarity distribution), `probe` (pre-migration check), `ops:window` (checking organization suggestions)

## Integration with external services

### GitHub (for writing)

1. Register `https://memory-api-jp.duckdns.org/hooks/github` in the repository's Settings → Webhooks
2. Set GITHUB_WEBHOOK_SECRET as the secret (content type is application/json)
3. When an issue gets the `memory` label and a kind label such as `type:decision`, it is ingested
4. If a similar memory already exists and registration stops (409), the issue gets a `memory:conflict` label (if GITHUB_TOKEN is set)

### Slack (for search)

1. Create a slash command `/why` in a Slack App and set the Request URL to `https://memory-api-jp.duckdns.org/hooks/slack`
2. Set SLACK_SIGNING_SECRET in Signing Secret

### MCP (tools for AI, ADR-0014)

1. The endpoint is `POST https://memory-api-jp.duckdns.org/mcp`. Because it is a stateless implementation of streamable HTTP (2025-06-18 version), it does not issue sessions. Returns 405 for GET and 202 for notifications
2. Authentication is `Authorization: Bearer <token>`. Permissions are structured so that upper includes lower, so a single write-permission token can use both read and write tools
3. There are 4 tools: `memory_search` (search) / `memory_context` (get prerequisites) / `memory_write` (write, supports dry_run and idempotency_key) / `memory_correct` (correct, target `id` required). Both the tool list (tools/list) and `mcp/tools.json` are built from the server body's `buildMcpTools`
4. Tool execution internally forwards to existing API routes, so rate limits and usage logs (reference_logs) work the same via MCP. If a write becomes 409, it returns as `isError: true` with candidates of similar memories and the next available operations
5. When registering with Claude's Custom MCP Connector, set API Token authentication with the above URL and a write-permission token
6. CORS: If you set `MCP_ALLOWED_ORIGINS` (comma-separated), permission is returned only to requests from the Origins written there. If unset, it is `*` as before. Server-to-server calls have no Origin so there is no effect

### How to use in conversation (what to uphold after connecting)

When connecting AI via MCP, we uphold the following flow in conversation.

1. At the start of the conversation, load prerequisites (constraints and recent decisions) with `memory_context`
2. Search at least once before making design judgments
3. When writing, make the kind and evidence clear before writing. When you feel like writing, first suspect whether a similar memory already exists

## API list

| method | path | Required permission | Content |
| --- | --- | --- | --- |
| GET | /healthz | none | Health check only |
| GET | /healthz/detail | read | Counts, embedding model consistency, index state |
| POST | /memory | write | Write (supports `dry_run` for trial runs and `idempotency-key` to prevent double registration) |
| POST | /memory/search | read | Semantic search |
| GET | /memory | read | List (filtering and pagination) |
| GET | /memory/context | read | Prerequisite summary (constraints and recent decisions) |
| GET | /memory/:id | read | Fetch one item |
| GET | /memory/:id/history | read | Change history (with snapshots at each point) |
| PATCH | /memory/:id | write | Correction (previous versions remain as snapshots) |
| DELETE | /memory/:id | admin | Deletion (logical delete) |
| POST | /memory/:id/restore | admin | Restore deleted items |
| GET | /admin/ops | admin | List of organization suggestions |
| POST | /admin/ops/:id/apply, /admin/ops/:id/dismiss | admin | Apply・dismiss organization suggestions |
| GET/POST | /cron/ttl-sweep, /cron/consolidate, /cron/audit-export | secret for cron | Periodic jobs |
| POST | /hooks/github, /hooks/slack | signature verification | Reception from GitHub and Slack |
| POST | /mcp | read | MCP (JSON-RPC, 4 tools) |

Rate limits are fixed windows per hour, counted separately for read / write / hook. By default 60 writes, 240 reads, 60 hooks (changeable with `RATE_LIMIT_PER_HOUR` etc.).

## Examples of operation checks

```bash
# Write (decision requires evidence and reason)
curl -X POST https://memory-api-jp.duckdns.org/memory \
  -H "Authorization: Bearer $AI_WRITER_TOKEN" -H "content-type: application/json" \
  -d '{"type":"decision","scope":{"type":"project","id":"memory_api"},"title":"...","content":"...","reason":"...","evidence":[{"kind":"document","ref":"https://..."}]}'

# If a memory with similarity over 0.85 already exists, 409 and a candidate list are returned (ADR-0004)

# Search
curl -X POST https://memory-api-jp.duckdns.org/memory/search \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"scope":{"type":"project","id":"memory_api"},"q":"Why Neon?"}'

# Prerequisite summary (constraints and decisions)
curl "https://memory-api-jp.duckdns.org/memory/context?scope_id=memory_api" \
  -H "Authorization: Bearer $TOKEN"

# MCP (ADR-0014): call in order initialize → tools/list → tools/call
curl -X POST https://memory-api-jp.duckdns.org/mcp \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}'
curl -X POST https://memory-api-jp.duckdns.org/mcp \
  -H "Authorization: Bearer $WRITE_TOKEN" -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"memory_search","arguments":{"scope":{"type":"project","id":"memory_api"},"q":"Why Neon?"}}}'
```

## Running tests

- `npm test`: Runs only **unit tests** that pass even without a DB (`vitest.unit.config.ts`)
- `npm run test:all`: Runs all tests (needs DB, same content as CI). With `npm run test:db`, prepares the DB (prepare-db → db:push → apply-indexes) and then runs all tests
- Tests **using a DB must have the file name `*.db.test.ts`**. If DB-using processes mix into unit tests, the CI unit step that runs without DATABASE_URL fails, so it is noticed immediately
- CI runs install (`npm ci` to fix the lockfile), type check, lint, unit, DB, all tests in order (results remain on the ci-reports branch)

## Evaluating search accuracy (golden set)

```bash
DATABASE_URL="<DB POOLED URL>" \
EMBEDDING_BASE_URL=https://memory-api-jp.duckdns.org/api \
EMBEDDING_API_KEY=... EMBEDDING_MODEL=gemini-embedding-001 npm run eval
```

We have prepared 30 questions in CSV of pairs "with this question, this memory should come out". If the proportion of correct answers at rank 1 falls below 0.7 or the proportion within top 3 falls below 0.9, acceptance is redone (ADR-0001). When there are fewer than 30 questions, it is shown as a reference value.

Current record: **rank-1 correct 28/30, within top 3 30/30 (pass, after reflecting the improvements of 0004)**. `npm run eval:json` outputs in machine-readable form, and `npm run eval:compare` compares the two old/new configurations (t-test and an estimate of required question count).

Metrics of the recent 7 days (`writes_7d` / `reads_7d` / `zero_rate_7d`) are also included in the daily `audit-export` responses and recorded per day in the journal.

## Measurements for the 6-week judgment (reference_logs)

Queries to verify "whether it is being used".

```sql
-- Whether written (per week)
SELECT count(*) FROM reference_logs WHERE kind='write' AND created_at > now() - interval '7 days';
-- Whether read
SELECT count(*) FROM reference_logs WHERE kind IN ('search','context') AND created_at > now() - interval '7 days';
-- Whether something is found in search (proportion of 0 results)
SELECT count(*) FILTER (WHERE result_count=0)::float / count(*) FROM reference_logs WHERE kind='search';
```

## Operating rules

- Do not write personal information or customer secrets (ADR-0006)
- type=constraint does not get an expiration (TTL). type=todo must have one (Specification §5.1)
- Only admins ( humans) can delete. `DELETE /memory/:id` only changes `status` to `deleted`, and the body remains as a snapshot of the change history. Since the response is 204 and returns no body, this point is noted here explicitly
- With read permission, deleted or expired (expired/deleted) memories can also be read from lists and history. It is a design that prioritizes keeping history, so there is no means to hide the body completely. Decide who to give read tokens to on this premise

## Error kinds

The `type` of error responses refers to this table. Where the value representing the error kind goes differs by status: for 400/401/404/429/500 it goes in `title`, for 409 in `subtype` (the 409 `title` is always `similar memories exist`). Supplementary information goes in `detail`.

| status | Kind (place and value) | Meaning |
| --- | --- | --- |
| 400 | `title`: `validation` | Input did not pass zod checks or rule checks. `detail` has the form `{path, message}[]` |
| 401 | `title`: `unauthorized` | No token or invalid |
| 404 | `title`: `not-found` | Target not found (same handling if the id format differs) |
| 409 | `subtype`: `similar-actives` | An active memory with similarity over 0.85 already exists (ADR-0004) |
| 409 | `subtype`: `duplicate-id` | The specified id is already in use |
| 409 | `subtype`: `target-not-active` / `target-missing` | Correction・deletion・restore target is not active / does not exist |
| 409 | `subtype`: `invalid-transition` | Operation not allowed at the current status (Specification §3.2) |
| 409 | `subtype`: `superseder-active` | An active successor memory remains somewhere in the replacement chain |
| 409 | `subtype`: `supersedes-target-not-active` | Replacement target is not active |
| 409 | `subtype`: `supersedes-scope-mismatch` | Replacement target is in a different scope from the write destination |
| 409 | `subtype`: `stale-write` | Another change was reflected first after reading (PATCH optimistic lock) |
| 429 | `title`: `rate-limit` | Exceeded the read or write count limit |
| 500 | `title`: `internal` | Internal error (details are not included in the response, kept only in logs) |

## Coding conventions (checked by lint)

- **Do not use `function` declarations; write with `const` + arrow functions** (ESLint `func-style`)
- **Do not use `interface`; write with `type`** (ESLint `@typescript-eslint/consistent-type-definitions`)

CI's `npx eslint .` applies to TypeScript files of `api/**` and `src/**`.

## License

MPL-2.0

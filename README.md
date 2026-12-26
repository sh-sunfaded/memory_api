# memory_api

English | [日本語](README.ja.md)

An API that gives AI long-term memory. It stores decisions, facts, constraints, preferences and to-dos, and finds them later by meaning.

- **Keeps the evidence**: a decision needs a reason and a link that can be opened
- **Keeps the history**: correcting a memory never erases the previous version
- **Prevents duplicates**: if a very similar memory exists, the write stops and returns the candidates
- **Works for AI and people**: MCP, HTTP, GitHub issues and Slack

The author runs it on a single VPS with 1 GB of memory.

## Try it

You need Node.js 20 or later, PostgreSQL with [pgvector](https://github.com/pgvector/pgvector), and a Gemini API key.

```bash
git clone https://github.com/sh-sunfaded/memory_api.git
cd memory_api
npm install
cp .env.example .env
```

Set these four values in `.env`.

```bash
DATABASE_URL=postgres://...
EMBEDDING_BASE_URL=http://localhost:3000/api
EMBEDDING_API_KEY=<Gemini API key>
EMBEDDING_MODEL=gemini-embedding-001
```

Create the tables, issue a token and start the server. The token is shown only once.

```bash
psql "$DATABASE_URL" -c 'CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_trgm;'
npm run db:push
psql "$DATABASE_URL" -f sql/001_indexes.sql
npm run token -- my-ai write
npm run dev
```

The `psql` lines need `DATABASE_URL` set in your shell as well.

## Usage

```bash
# Save
curl -X POST http://localhost:3000/memory \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"type":"decision","scope":{"type":"project","id":"my-app"},"title":"Use PostgreSQL","content":"Use PostgreSQL with pgvector","reason":"One database handles both data and search","evidence":[{"kind":"document","ref":"https://example.com/adr/1"}]}'

# Search
curl -X POST http://localhost:3000/memory/search \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"scope":{"type":"project","id":"my-app"},"q":"Why PostgreSQL?"}'
```

For an MCP client, register `http://localhost:3000/mcp` and the token. Four tools are available: `memory_search`, `memory_context`, `memory_write` and `memory_correct`.

## Before you use it

- Do not store personal or confidential information.
- Deleted text remains in the history and can be read with read permission. There is no API that erases it completely.

<a id="エラー型一覧"></a>

## Errors

The `type` field of an error response links here. See the [list of error kinds](docs/reference.md#error-kinds).

## Documentation

- [Reference](docs/reference.md): API list, production setup, GitHub and Slack integration, how search works
- [Architecture decision records](docs/adr/) (Japanese)

## Development

```bash
npm test          # tests that need no database
npm run test:db   # prepare the database and run everything
```

## License

[MPL-2.0](LICENSE)

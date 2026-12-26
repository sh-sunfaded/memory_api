# memory_api

[English](README.md) | 日本語

AIに長期記憶を持たせるためのAPIです。決めたこと、事実、制約、好み、やることを保存し、あとから意味で検索できます。

- **根拠が残る**: 決定には理由と、参照できるリンクが必須です
- **履歴が残る**: 訂正しても前の内容は消えません
- **重複を防ぐ**: よく似た記憶がすでにあると、登録を止めて候補を返します
- **AIからも人からも使える**: MCP、HTTP、GitHubのissue、Slackに対応しています

作者自身が、VPS(メモリ1GB)1台で運用しています。

## 動かしてみる

Node.js 20以降、[pgvector](https://github.com/pgvector/pgvector)入りのPostgreSQL、Gemini APIキーが必要です。

```bash
git clone https://github.com/sh-sunfaded/memory_api.git
cd memory_api
npm install
cp .env.example .env
```

`.env` に次の4つを書きます。

```bash
DATABASE_URL=postgres://...
EMBEDDING_BASE_URL=http://localhost:3000/api
EMBEDDING_API_KEY=<Gemini APIキー>
EMBEDDING_MODEL=gemini-embedding-001
```

テーブルを作り、トークンを発行して起動します。トークンは一度しか表示されません。

```bash
psql "$DATABASE_URL" -c 'CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_trgm;'
npm run db:push
psql "$DATABASE_URL" -f sql/001_indexes.sql
npm run token -- my-ai write
npm run dev
```

`psql` を使う行では、シェルにも `DATABASE_URL` を設定してください。

## 使い方

```bash
# 保存
curl -X POST http://localhost:3000/memory \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"type":"decision","scope":{"type":"project","id":"my-app"},"title":"DBはPostgreSQLにする","content":"PostgreSQLとpgvectorを使う","reason":"検索とデータを1つのDBで扱えるため","evidence":[{"kind":"document","ref":"https://example.com/adr/1"}]}'

# 検索
curl -X POST http://localhost:3000/memory/search \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"scope":{"type":"project","id":"my-app"},"q":"なぜPostgreSQLなのか"}'
```

MCPクライアントには `http://localhost:3000/mcp` とトークンを登録します。使えるツールは `memory_search`、`memory_context`、`memory_write`、`memory_correct` の4つです。

## 注意

- 個人情報や機密情報は保存しないでください。
- 削除しても本文は履歴に残り、読み取り権限があれば読めます。完全に消すAPIはありません。

## ドキュメント

- [リファレンス](docs/reference.ja.md): APIの一覧、エラー、本番環境、GitHub・Slack連携、検索の仕組み
- [設計判断の記録](docs/adr/)

## 開発

```bash
npm test          # DBなしで動くテスト
npm run test:db   # DBを準備して全テスト
```

## ライセンス

[MPL-2.0](LICENSE)

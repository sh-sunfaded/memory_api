// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import postgres from "postgres";

// テスト/CI 用の DB 準備 (M01): drizzle-kit push の前に拡張を作る。
// (vector 型は CREATE EXTENSION の後でないと CREATE TABLE できない)
// 0005 決定15 (2026-12-10): 次索引が halfvec(2560) を使うため、拡張の版数と
// halfvec 型の有無をログへ出す (pgvector 0.7 未満には halfvec が無い)。
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const sql = postgres(url, { prepare: false });
await sql.unsafe("CREATE EXTENSION IF NOT EXISTS vector");
await sql.unsafe("CREATE EXTENSION IF NOT EXISTS pg_trgm");
const versions = await sql`SELECT extname, extversion FROM pg_extension WHERE extname IN ('vector', 'pg_trgm') ORDER BY extname`;
const types = await sql`SELECT typname FROM pg_type WHERE typname IN ('vector', 'halfvec', 'sparsevec') ORDER BY typname`;
await sql.end();
console.log("prepare-db: extensions ready (vector, pg_trgm)");
console.log("prepare-db: " + JSON.stringify(versions.map((v) => v.extname + " " + v.extversion)));
console.log("prepare-db: types " + JSON.stringify(types.map((t) => t.typname)));
if (!types.some((t) => t.typname === "halfvec")) {
  console.error("prepare-db: halfvec type is MISSING (pgvector 0.7+ required for 0005 決定15)");
  process.exit(1);
}

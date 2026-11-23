// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import postgres from "postgres";

// テスト/CI 用の DB 準備 (M01): drizzle-kit push の前に拡張を作る。
// (vector 型は CREATE EXTENSION の後でないと CREATE TABLE できない)
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const sql = postgres(url, { prepare: false });
await sql.unsafe("CREATE EXTENSION IF NOT EXISTS vector");
await sql.unsafe("CREATE EXTENSION IF NOT EXISTS pg_trgm");
await sql.end();
console.log("prepare-db: extensions ready (vector, pg_trgm)");

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { readFileSync } from "node:fs";
import postgres from "postgres";

// 手管理の索引 SQL を適用する (M01)。ローカルでも CI でも同じ経路を通す。
// 001_indexes.sql は「;」区切りの純粋な DDL(コメント行以外に';'は含まれない)なので
// 単純分割+コメント除去で十分。
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const clean = (s) => s.replace(/--.*$/gm, "").trim();
const statements = readFileSync("sql/001_indexes.sql", "utf8")
  .split(";")
  .map(clean)
  .filter((s) => s.length > 0);

const sql = postgres(url, { prepare: false });
for (const stmt of statements) {
  try {
    await sql.unsafe(stmt);
  } catch (e) {
    console.error("apply-indexes: statement failed:\n" + stmt.slice(0, 400));
    throw e;
  }
}
await sql.end();
console.log("apply-indexes: applied " + statements.length + " statements");

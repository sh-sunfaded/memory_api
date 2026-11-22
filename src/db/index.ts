// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

// 遅延初期化: serverless では module scope での pool 生成は事故る
// (env が無い時に function 全体が FUNCTION_INVOCATION_FAILED で死ぬ)。
// 初アクセス時に作る。環境変数が無い時はそのリクエストだけが死む。f
function makeDb() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set (Neon の POOLED 接続文字列を使うこと)");
  }
  // プーラー(transaction mode) + prepared statements 無効化（§12.1）
  const client = postgres(url, { prepare: false, max: 10 });
  return drizzle(client, { schema });
}

let _db: ReturnType<typeof makeDb> | null = null;

export const db: ReturnType<typeof makeDb> = new Proxy(
  {} as ReturnType<typeof makeDb>,
  {
    get(_t, prop) {
      _db ??= makeDb();
      const val = Reflect.get(_db as object, prop, _db as object);
      return typeof val === "function" ? (val as (...a: unknown[]) => unknown).bind(_db) : val;
    },
  },
);

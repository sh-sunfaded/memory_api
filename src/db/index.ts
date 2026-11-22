// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set (Neon の POOLED 接続文字列を使うこと)");

// プーラー(transaction mode) + prepared statements 無効化（仕様書 §12.1: Vercel + Neon の防衛条項）
export const client = postgres(url, { prepare: false, max: 10 });
export const db = drizzle(client, { schema });

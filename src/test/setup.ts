// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { startMockEmbeddings } from "./embedding-mock";

// vitest setupFiles: 各テストファイルの前に走る。
// server本体 (api/[...path].ts) は module scope で env を読まない(lazy proxy)ので、
// ここで env を整えれば import 順序に依存せず全経路がモックに向く。

if (!process.env.DATABASE_URL) {
  throw new Error(
    "テストには Postgres+pgvector の DATABASE_URL が要る (CI=service container、ローカル=Neonブランチ等)",
  );
}

process.env.CRON_SECRET = process.env.CRON_SECRET || "cron-test-secret";
process.env.RATE_LIMIT_PER_HOUR = process.env.RATE_LIMIT_PER_HOUR || "1000";
// 問いの正規化はフェーズ2 (2026-12-09) から既定で有効。埋め込みモックは文字列の
// hash なので、本文と完全一致する問いで引く既存テストは正規化 off の前提で書か
// れている。既定 on の挙動は unit (rank.test.ts) で固定する。
process.env.QUERY_NORMALIZE = process.env.QUERY_NORMALIZE || "off";

const g = globalThis as unknown as { __memoryApiMock?: { url: string; close(): Promise<void> } };
if (!g.__memoryApiMock) {
  const mock = await startMockEmbeddings();
  g.__memoryApiMock = mock;
  process.env.EMBEDDING_BASE_URL = mock.url;
  process.env.EMBEDDING_API_KEY = "test-key";
  process.env.EMBEDDING_MODEL = "mock-embedding";
}

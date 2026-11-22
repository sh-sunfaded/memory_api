// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { and, eq, isNotNull, lt } from "drizzle-orm";
import { db } from "../db";
import { memories, memoryRevisions, type MemoryRow } from "../db/schema";

// 忘却: 期限を過ぎたactive記憶を expired へ（§3.4/§12.4。WHERE句で二重sweep防止=冪等）
export async function ttlSweep(): Promise<number> {
  const now = new Date();
  const victims = await db.select().from(memories)
    .where(and(eq(memories.status, "active"), isNotNull(memories.expiresAt), lt(memories.expiresAt, now)));
  if (victims.length === 0) return 0;
  await db.transaction(async (tx) => {
    for (const row of victims) {
      await tx.insert(memoryRevisions).values({
        memoryId: row.id,
        revision: row.revision,
        snapshot: JSON.parse(JSON.stringify(row)) as object,
        event: "expire",
        changedBy: "cron:ttl-sweep",
        changedAt: now,
      });
      await tx.update(memories)
        .set({ status: "expired", updatedAt: now })
        .where(eq(memories.id, row.id));
    }
  });
  return victims.length;
}
export type { MemoryRow };

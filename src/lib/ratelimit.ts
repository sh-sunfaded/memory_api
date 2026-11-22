// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { ratelimits } from "../db/schema";

// 固定1時間窓。serverless なので回数はDBに置く（§12.5）
export async function checkAndIncr(subject: string, limitPerHour: number) {
  const windowStart = new Date(Math.floor(Date.now() / 3600000) * 3600000);
  const [row] = await db.select().from(ratelimits)
    .where(and(eq(ratelimits.subject, subject), eq(ratelimits.windowStart, windowStart)))
    .limit(1);
  const count = (row?.count ?? 0) + 1;
  await db.insert(ratelimits)
    .values({ subject, windowStart, count })
    .onConflictDoUpdate({
      target: [ratelimits.subject, ratelimits.windowStart],
      set: { count },
    });
  return { allowed: count <= limitPerHour, count };
}

// TODO: 古い窓の掃除は ttl-sweep に任せる（冪等なので積んでも壊れない）

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { gte } from "drizzle-orm";
import { db } from "../db";
import { memoryRevisions } from "../db/schema";

// 監査: 直近25時間の revision 履歴を吐き出す。本骨格では Vercel ログへ
// （外部保管・S3配信はフェーズ3。窓を25hにして多重実行に強くしている）
export async function auditExport(): Promise<number> {
  const since = new Date(Date.now() - 25 * 3600000);
  const rows = await db.select().from(memoryRevisions)
    .where(gte(memoryRevisions.changedAt, since));
  for (const r of rows) {
    console.log(JSON.stringify({
      memoryId: r.memoryId,
      revision: r.revision,
      event: r.event,
      changedBy: r.changedBy,
      changedAt: r.changedAt.toISOString(),
    }));
  }
  return rows.length;
}

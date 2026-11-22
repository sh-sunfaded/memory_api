// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { sql } from "drizzle-orm";
import { db } from "../db";

export interface SimilarCandidate {
  id: string;
  type: string;
  title: string;
  valid_from: string;
  similarity: number;
}

// 書込直前の近傍検査（§5.1: 類似0.85超は409差し戻し）
export async function similarActives(
  scope: { type: string; id: string },
  vec: number[],
  threshold: number,
  k = 5,
): Promise<SimilarCandidate[]> {
  const vecJson = JSON.stringify(vec);
  const rows = await db.execute(sql`
    SELECT id, type, title, valid_from,
           1 - (embedding <=> ${vecJson}::vector) AS similarity
    FROM memories
    WHERE status = 'active' AND embedding IS NOT NULL
      AND scope_type = ${scope.type}
      AND scope_id = ${scope.id}
    ORDER BY embedding <=> ${vecJson}::vector
    LIMIT ${k}`);
  return (rows as unknown as SimilarCandidate[])
    .filter((r) => Number(r.similarity) >= threshold)
    .map((r) => ({ ...r, similarity: Number(r.similarity) }));
}

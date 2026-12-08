// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { readFile } from "node:fs/promises";
import { parseBody, SearchMemory, searchCandidates } from "../../api/[...path]";
import type { IndexName } from "../../api/[...path]";
import { GOLDEN_SCOPE, parseGoldenCsv } from "./golden-csv";
import { TOP_K } from "./paired";

// golden の各問いで候補を1回だけ取る (埋め込み1回+粒度別近傍)。較正・品質測定窓・
// 新旧索引の比較は、これを手元で並べ直して縮小ペア比較する (読むだけで書かない)。
export const prepareGolden = async (index: IndexName = "primary") => {
  const rows = parseGoldenCsv(await readFile(new URL("../../data/golden.csv", import.meta.url), "utf8"));
  const out = [];
  for (const row of rows) {
    const scope = row.scope.type === "project" && row.scope.id.trim() !== "" ? row.scope : GOLDEN_SCOPE;
    const parsed = parseBody(SearchMemory)({ scope, q: row.q, limit: TOP_K });
    if (!parsed.success) throw new Error("invalid query: " + row.q);
    const c = await searchCandidates(parsed.data, parsed.data.q, index);
    out.push({ row, scope: parsed.data.scope, cands: c.cands, ctx: c.ctx });
  }
  return out;
};
export type PreparedGolden = Awaited<ReturnType<typeof prepareGolden>>;

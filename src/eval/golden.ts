// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import "dotenv/config";
import { readFile } from "node:fs/promises";
import { searchMemories } from "../lib/memories";
import { SearchMemory } from "../lib/zod";

// golden評価: data/golden.csv（q,expected_id）を埋め込み検索に通し、
// top-1 / top-3 命中率を出す。本番DBではなく Neon の eval ブランチ对着で実行するのが正しい作法。
const GATE_TOP1 = 0.7;
const GATE_TOP3 = 0.9;

async function main() {
  const raw = await readFile(new URL("../../data/golden.csv", import.meta.url), "utf8");
  const lines = raw.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("q,"));
  if (lines.length === 0) { console.error("golden.csv が空"); process.exit(1); }

  const scope = {
    type: process.env.DEFAULT_SCOPE_TYPE ?? "project",
    id: process.env.DEFAULT_SCOPE_ID ?? "memory_api",
  };

  let top1 = 0, top3 = 0;
  const misses: string[] = [];
  for (const line of lines) {
    const i = line.lastIndexOf(",");
    const q = line.slice(0, i).replace(/^"|"$/g, "");
    const expected = line.slice(i + 1).trim();
    const parsed = SearchMemory.safeParse({ scope, q, limit: 3 });
    if (!parsed.success) { console.error("invalid query:", q); continue; }
    const res = await searchMemories(parsed.data);
    const ids = res.results.map((r) => r.id);
    if (ids[0] === expected) top1++;
    if (ids.includes(expected)) top3++;
    else misses.push(q + " → got: " + (ids[0] ?? "(none)"));
  }

  const top1Rate = top1 / lines.length;
  const top3Rate = top3 / lines.length;
  console.log("golden:", lines.length, "queries");
  console.log("top-1:", top1Rate.toFixed(2), "top-3:", top3Rate.toFixed(2));
  if (misses.length > 0) console.log("misses:\n  " + misses.join("\n  "));
  if (lines.length < 10) {
    console.log("NOTE: 10件未満なので率は参考値。本戦は30件に育てる（ADR-0001）");
  } else {
    if (top1Rate < GATE_TOP1 || top3Rate < GATE_TOP3) {
      console.error("GATE FAILED: top1>=" + GATE_TOP1 + " top3>=" + GATE_TOP3);
      process.exit(1);
    }
    console.log("GATE PASSED");
  }
}
main();

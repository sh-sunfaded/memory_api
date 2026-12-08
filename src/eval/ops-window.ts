// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { db, memoryOps, RANK_PARAMS, rankCandidates } from "../../api/[...path]";
import { outcomeOf, windowVerdict } from "./calibrate-core";
import type { WindowSide } from "./calibrate-core";
import { prepareGolden } from "./shared-candidates";
import type { PreparedGolden } from "./shared-candidates";

// 品質測定窓 (0004 §6 決定13, フェーズ4 2026-12-09 askで本人確定)。
// 未評価の提案ごとに、提案を仮想的に適用した状態 (統合で expire される id を候補から
// 除く) で golden を回し、現状と縮小ペア比較する。忘却 (休眠) と層昇格は順位に効か
// ない (休眠は印だけ・既定の trust 絞り込みは verified と provisional の両方) ので
// 仮想適用しても候補は変わらない。golden の scope 外の提案は golden で測れない
// (coverage: none と記録する)。既定は report だけで、--record で判定を memory_ops へ
// 書く (本番の補助表への書込なので本人が実行する)。--all で評価済みも測り直す。

const side = (prepared: PreparedGolden, exclude: ReadonlySet<string>): WindowSide => {
  const outcomes = prepared.map((p) =>
    outcomeOf(rankCandidates(p.cands.filter((c) => !exclude.has(c.id)), p.ctx, RANK_PARAMS.weights), p.row.expected));
  return {
    outcomes,
    top1: outcomes.filter((o) => o.rank === 1).length,
    top3: outcomes.filter((o) => o.rank !== null && o.rank <= 3).length,
  };
};

const main = async () => {
  const record = process.argv.includes("--record");
  const all = process.argv.includes("--all");
  const ops = await db.select().from(memoryOps)
    .where(all ? eq(memoryOps.status, "proposed") : sql`${memoryOps.status} = 'proposed' AND ${memoryOps.window} IS NULL`);
  if (ops.length === 0) { console.log("ops:window: 評価する提案が無い"); return; }
  const prepared = await prepareGolden();
  const goldenScopes = new Set(prepared.map((p) => p.scope.type + "\u0000" + p.scope.id));
  const before = side(prepared, new Set());
  const results = [];
  for (const op of ops) {
    const exclude = new Set(op.kind === "consolidate" ? [op.memoryId] : []);
    const v = windowVerdict(before, side(prepared, exclude));
    const coverage = goldenScopes.has(op.scopeType + "\u0000" + op.scopeId) ? "golden" : "none";
    const summary = { ...v, t_p: Number(v.t_p.toFixed(4)), coverage, measured_at: new Date().toISOString() };
    results.push({ id: op.id, kind: op.kind, memory_id: op.memoryId, ...summary });
    console.log(op.kind.padEnd(11), op.id, v.verdict, "top1", v.top1.before + "→" + v.top1.after,
      "top3", v.top3.before + "→" + v.top3.after, "coverage", coverage);
    if (record) {
      await db.update(memoryOps)
        .set({ window: v.verdict, detail: { ...op.detail, window: summary } })
        .where(eq(memoryOps.id, op.id));
    }
  }
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  mkdirSync("report", { recursive: true });
  writeFileSync("report/ops-window-" + stamp + ".json", JSON.stringify({
    date: new Date().toISOString(), queries: prepared.length, recorded: record,
    baseline: { top1: before.top1, top3: before.top3 }, ops: results,
  }, null, 2));
  console.log("report written: report/ops-window-" + stamp + ".json" + (record ? " (memory_ops に記録済み)" : " (記録なし: --record で書く)"));
};

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });

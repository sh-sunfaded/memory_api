// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { RANK_PARAMS, rankCandidates } from "../../api/[...path]";
import { outcomeOf, windowVerdict } from "./calibrate-core";
import type { WindowSide } from "./calibrate-core";
import { comparePaired } from "./paired";
import { powerN } from "./stats";
import { prepareGolden } from "./shared-candidates";
import type { PreparedGolden } from "./shared-candidates";

// 巻き戻しの常設 (0004 §7 決定15・17, フェーズ4): 旧索引 (primary) と次索引 (next) で
// 同じ golden を回し、縮小ペア比較する。判定は品質測定窓と同じ (next が top-1/top-3 を
// 下げず有意に負けなければ pass)。切替は INDEX_SWITCH の定数で、戻せば即巻き戻し。
// 読むだけで書かない。EMBEDDING_MODEL_NEXT と次索引 (npm run reindex) が要る。

const sideOf = (prepared: PreparedGolden): WindowSide => {
  const outcomes = prepared.map((p) => outcomeOf(rankCandidates(p.cands, p.ctx, RANK_PARAMS.weights), p.row.expected));
  return {
    outcomes,
    top1: outcomes.filter((o) => o.rank === 1).length,
    top3: outcomes.filter((o) => o.rank !== null && o.rank <= 3).length,
  };
};

const main = async () => {
  const primary = sideOf(await prepareGolden("primary"));
  const next = sideOf(await prepareGolden("next"));
  const v = windowVerdict(primary, next);
  const c = comparePaired(next.outcomes, primary.outcomes);
  const report = {
    date: new Date().toISOString(),
    queries: primary.outcomes.length,
    model: { primary: process.env.EMBEDDING_MODEL, next: process.env.EMBEDDING_MODEL_NEXT },
    verdict: v.verdict,
    top1: v.top1, top3: v.top3,
    wins: c.wins, losses: c.losses, ties: c.ties,
    rr: { next: Number(c.rr.a.toFixed(4)), primary: Number(c.rr.b.toFixed(4)) },
    t: { t: Number(c.t.t.toFixed(3)), p: Number(c.t.p.toFixed(4)), sd: Number(c.t.sd.toFixed(4)) },
    wilcoxon: { n: c.wilcoxon.n, p: Number(c.wilcoxon.p.toFixed(4)) },
    power: { n_for_d_0_05: powerN(c.t.sd, 0.05), n_for_d_0_10: powerN(c.t.sd, 0.1) },
  };
  console.log(JSON.stringify(report, null, 2));
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  mkdirSync("report", { recursive: true });
  writeFileSync("report/compare-" + stamp + ".json", JSON.stringify(report, null, 2));
  console.log("report written: report/compare-" + stamp + ".json");
};

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });

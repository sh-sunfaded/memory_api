// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parseBody, RANK_PARAMS, rankCandidates, SearchMemory, searchCandidates } from "../../api/[...path]";
import { GOLDEN_SCOPE, parseGoldenCsv } from "./golden-csv";
import { comparePaired, TOP_K } from "./paired";
import { powerN } from "./stats";
import { chooseConfig, GRID, outcomeOf, rangeOf } from "./calibrate-core";
import type { CalibConfig, ConfigResult } from "./calibrate-core";

// 重み較正 (0004 §8 決定8, フェーズ3)。golden の各問いで候補を1回だけ取り
// (埋め込み1回+粒度別近傍)、格子の各構成で手元で並べ直して現行と縮小ペア比較する。
// 読むだけで書かない (reflog の更新は検索ルートにしか無い)。レジストリは書き換えず、
// 採否と範囲を report/calibrate-<時刻>.json に出す (反映は人が行い 0004 に記録する)。

const main = async () => {
  const rows = parseGoldenCsv(await readFile(new URL("../../data/golden.csv", import.meta.url), "utf8"));
  type Prepared = { row: (typeof rows)[number] } & Pick<Awaited<ReturnType<typeof searchCandidates>>, "cands" | "ctx">;
  const prepared: Prepared[] = [];
  for (const row of rows) {
    const scope = row.scope.type === "project" && row.scope.id.trim() !== "" ? row.scope : GOLDEN_SCOPE;
    const parsed = parseBody(SearchMemory)({ scope, q: row.q, limit: TOP_K });
    if (!parsed.success) throw new Error("invalid query: " + row.q);
    const c = await searchCandidates(parsed.data);
    prepared.push({ row, cands: c.cands, ctx: c.ctx });
  }

  const evalConfig = (config: CalibConfig): ConfigResult => {
    const outcomes = prepared.map((p) =>
      outcomeOf(rankCandidates(p.cands, p.ctx, config.weights, { rrfK: config.rrfK }), p.row.expected));
    return {
      config,
      outcomes,
      top1: outcomes.filter((o) => o.rank === 1).length,
      top3: outcomes.filter((o) => o.rank !== null && o.rank <= 3).length,
    };
  };

  const current: CalibConfig = { weights: RANK_PARAMS.weights, rrfK: RANK_PARAMS.rrfK };
  const base = evalConfig(current);
  const results = [base, ...GRID.map(evalConfig)];
  const choice = chooseConfig(base, results);
  const range = rangeOf(choice.adopted, results);
  // 最良 (RR 最大) 構成と現行の比較。必要問い数は「現行との差 (RR@10 平均差の絶対値) が
  // 最も大きい構成」の差の sd から逆算する (最良が現行自身だと sd=0 で情報が無いため)
  const vs = (r: ConfigResult) => comparePaired(r.outcomes, base.outcomes);
  const best = results.reduce((a, b) => (vs(b).rr.a > vs(a).rr.a ? b : a), results[0]);
  const vsBest = vs(best);
  const far = results.reduce((a, b) => (Math.abs(vs(b).t.mean) > Math.abs(vs(a).t.mean) ? b : a), results[0]);
  const vsFar = vs(far);
  const cmpAll = results.slice(1).map((r) => {
    const c = comparePaired(r.outcomes, base.outcomes);
    return {
      config: r.config, top1: r.top1, top3: r.top3, wins: c.wins, losses: c.losses, ties: c.ties,
      rr: Number(c.rr.a.toFixed(4)), t_p: Number(c.t.p.toFixed(4)), wilcoxon_p: Number(c.wilcoxon.p.toFixed(4)),
    };
  });
  const report = {
    date: new Date().toISOString(),
    queries: rows.length,
    current: { config: current, top1: base.top1, top3: base.top3, rr: Number(comparePaired(base.outcomes, base.outcomes).rr.a.toFixed(4)) },
    choice: { reason: choice.reason, config: choice.adopted.config, top1: choice.adopted.top1, top3: choice.adopted.top3 },
    range,
    best_vs_current: {
      config: best.config, wins: vsBest.wins, losses: vsBest.losses, ties: vsBest.ties,
      rr_best: Number(vsBest.rr.a.toFixed(4)), rr_current: Number(vsBest.rr.b.toFixed(4)),
      t: { t: Number(vsBest.t.t.toFixed(3)), p: Number(vsBest.t.p.toFixed(4)), sd: Number(vsBest.t.sd.toFixed(4)) },
      wilcoxon: { n: vsBest.wilcoxon.n, p: Number(vsBest.wilcoxon.p.toFixed(4)) },
    },
    power: {
      basis_config: far.config,
      mean_diff: Number(vsFar.t.mean.toFixed(4)), sd: Number(vsFar.t.sd.toFixed(4)), t_p: Number(vsFar.t.p.toFixed(4)),
      n_for_d_0_05: powerN(vsFar.t.sd, 0.05), n_for_d_0_10: powerN(vsFar.t.sd, 0.1),
    },
    grid: cmpAll,
  };
  console.log("calibrate:", rows.length, "queries,", results.length - 1, "configs");
  console.log("current:", JSON.stringify(report.current));
  console.log("choice:", JSON.stringify(report.choice));
  console.log("range:", JSON.stringify(range));
  console.log("best vs current:", JSON.stringify(report.best_vs_current));
  console.log("power:", JSON.stringify(report.power));
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  mkdirSync("report", { recursive: true });
  writeFileSync("report/calibrate-" + stamp + ".json", JSON.stringify(report, null, 2));
  console.log("report written: report/calibrate-" + stamp + ".json");
};

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });

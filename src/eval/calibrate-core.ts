// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// 重み較正の手続き (0004 §8 決定8, フェーズ3 2026-12-09 askで本人確定)。純関数。
// 粗い格子を現行構成と縮小ペア比較し、有意 (p<0.05、RR@10 差の対応ありt検定) に
// 勝ち、かつ top-1/top-3 が基線を下回らない構成があるときだけ採用する。
// 較正は大きい差だけを狙う (0002 §9)。値は点でなく範囲で持つ (0002 §7)。

import { comparePaired, TOP_K } from "./paired";
import type { QueryOutcome } from "./paired";

export type CalibConfig = {
  weights: { w0: number; w_sim: number; w_type: number; w_ref: number; w_fresh: number };
  rrfK: number;
};

export type ConfigResult = { config: CalibConfig; outcomes: QueryOutcome[]; top1: number; top3: number };

export const ALPHA = 0.05;
const STEPS = [0, 0.05, 0.1, 0.2];
const RRF_KS = [10, 30, 60, 100];

export const GRID: CalibConfig[] = STEPS.flatMap((w_type) => STEPS.flatMap((w_fresh) =>
  RRF_KS.map((rrfK) => ({ weights: { w0: 0, w_sim: 1, w_type, w_ref: 0, w_fresh }, rrfK }))));

/** 並べた結果 (最終順) から、期待idの top-10 順位と「期待id − 他の最上位」の合成スコア差 */
export const outcomeOf = (
  ranked: ReadonlyArray<{ id: string; profile: { activation: number } }>,
  expected: string,
): QueryOutcome => {
  const idx = ranked.findIndex((r) => r.id === expected);
  if (idx < 0) return { rank: null, margin: -Infinity };
  const others = ranked.filter((r) => r.id !== expected).map((r) => r.profile.activation);
  const bestOther = others.length === 0 ? 0 : Math.max(...others);
  return { rank: idx < TOP_K ? idx + 1 : null, margin: ranked[idx].profile.activation - bestOther };
};

const rrMean = (r: ConfigResult): number =>
  r.outcomes.reduce((a, o) => a + (o.rank === null ? 0 : 1 / o.rank), 0) / (r.outcomes.length || 1);

export type Choice = { adopted: ConfigResult; reason: "significant" | "no-significant-winner" };

export const chooseConfig = (base: ConfigResult, results: readonly ConfigResult[]): Choice => {
  const winners = results.filter((r) => {
    if (r === base) return false;
    const c = comparePaired(r.outcomes, base.outcomes);
    return c.wins > c.losses && c.t.mean > 0 && c.t.p < ALPHA && r.top1 >= base.top1 && r.top3 >= base.top3;
  });
  if (winners.length === 0) return { adopted: base, reason: "no-significant-winner" };
  const best = winners.reduce((a, b) => (rrMean(b) > rrMean(a) ? b : a), winners[0]);
  return { adopted: best, reason: "significant" };
};

/** 採用構成と有意差の無い構成 (採用構成より有意に悪くないもの) の各値の最小〜最大 */
export const rangeOf = (adopted: ConfigResult, results: readonly ConfigResult[]) => {
  const near = results.filter((r) => {
    if (r === adopted) return true;
    const c = comparePaired(adopted.outcomes, r.outcomes);
    return !(c.t.p < ALPHA && c.t.mean > 0);
  });
  const span = (f: (c: CalibConfig) => number): [number, number] => {
    const v = near.map((r) => f(r.config));
    return [Math.min(...v), Math.max(...v)];
  };
  return {
    w_type: span((c) => c.weights.w_type),
    w_fresh: span((c) => c.weights.w_fresh),
    rrf_k: span((c) => c.rrfK),
  };
};

// 品質測定窓 (0004 §6 決定13, フェーズ4 2026-12-09 askで本人確定): 整理の提案を
// 仮想的に適用した状態 (after) と現状 (before) を同じ golden でペア比較する。
// top-1/top-3 が下がらず、RR@10 差で有意に負けていなければ pass、そうでなければ reject。
// 適用 (POST /admin/ops/:id/apply) は pass の提案だけを受け付ける。
export type WindowSide = { outcomes: QueryOutcome[]; top1: number; top3: number };

export const windowVerdict = (before: WindowSide, after: WindowSide) => {
  const c = comparePaired(after.outcomes, before.outcomes);
  const worse = c.t.p < ALPHA && c.t.mean < 0;
  const verdict: "pass" | "reject" =
    after.top1 >= before.top1 && after.top3 >= before.top3 && !worse ? "pass" : "reject";
  return {
    verdict,
    top1: { before: before.top1, after: after.top1 },
    top3: { before: before.top3, after: after.top3 },
    wins: c.wins, losses: c.losses, ties: c.ties, t_p: c.t.p,
  };
};

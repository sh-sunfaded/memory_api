// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// 縮小ペア比較 (0004 §8 決定18b, フェーズ3 2026-12-09 askで本人確定)。
// 同じ問いを2構成で並べ、期待idの top-10 内順位が上の構成を勝ちとする。
// 同順位は「期待idの合成スコア − 期待id以外の最上位の合成スコア」(差の幅) が
// 大きい方を勝ちとし、引き分けを減らす (0002 §15: 成功ベース指標は引き分けが多い)。
// 集計は勝/負/引き分け、RR@10 差の対応ありt検定、順位差の Wilcoxon。

import { pairedTTest, wilcoxonSignedRank } from "./stats";
import type { TTestResult, WilcoxonResult } from "./stats";

export const TOP_K = 10;

/** 1問・1構成の観測。rank は top-10 内の1始まり順位 (圏外は null) */
export type QueryOutcome = { rank: number | null; margin: number };

const rankOrOut = (r: number | null): number => r ?? TOP_K + 1;
const rr = (r: number | null): number => (r === null ? 0 : 1 / r);

/** a が b より良ければ 1、悪ければ -1、引き分け 0 */
export const preferenceOf = (a: QueryOutcome, b: QueryOutcome): 1 | -1 | 0 => {
  const ra = rankOrOut(a.rank), rb = rankOrOut(b.rank);
  if (ra !== rb) return ra < rb ? 1 : -1;
  if (a.margin === b.margin) return 0;
  return a.margin > b.margin ? 1 : -1;
};

export type PairedComparison = {
  wins: number;
  losses: number;
  ties: number;
  rr: { a: number; b: number };
  t: TTestResult;
  wilcoxon: WilcoxonResult;
};

/** 問いごとに対応した2構成の観測列を比べる (a 側から見た勝敗と差) */
export const comparePaired = (a: readonly QueryOutcome[], b: readonly QueryOutcome[]): PairedComparison => {
  if (a.length !== b.length) throw new Error("comparePaired: 問い数が一致しない");
  let wins = 0, losses = 0, ties = 0;
  a.forEach((x, i) => {
    const p = preferenceOf(x, b[i]);
    if (p === 1) wins += 1; else if (p === -1) losses += 1; else ties += 1;
  });
  const rrA = a.map((x) => rr(x.rank)), rrB = b.map((x) => rr(x.rank));
  const n = a.length || 1;
  return {
    wins,
    losses,
    ties,
    rr: { a: rrA.reduce((s, v) => s + v, 0) / n, b: rrB.reduce((s, v) => s + v, 0) / n },
    t: pairedTTest(rrA.map((v, i) => v - rrB[i])),
    // 順位差は「b の順位 − a の順位」(正 = a が上)
    wilcoxon: wilcoxonSignedRank(a.map((x, i) => rankOrOut(b[i].rank) - rankOrOut(x.rank))),
  };
};

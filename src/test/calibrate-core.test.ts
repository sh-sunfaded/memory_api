// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 重み較正の手続き (0004 §8 決定8, フェーズ3 2026-12-09 askで本人確定):
// 粗い格子 (w_sim=1・w0=0 固定、w_type・w_fresh ∈ {0,0.05,0.1,0.2}、rrf k ∈
// {10,30,60,100}、w_ref=0 は実績待ち) を、現行に対しペア比較で有意 (p<0.05) に
// 勝ち、かつ top-1/top-3 が基線を下回らない時だけ採用する。範囲は「採用構成と
// 有意差の無い構成」の各値の最小〜最大。
import { describe, expect, it } from "vitest";
import { chooseConfig, GRID, outcomeOf, rangeOf } from "../eval/calibrate-core";
import type { ConfigResult } from "../eval/calibrate-core";

describe("GRID", () => {
  it("4×4×4 = 64 構成、w_sim=1・w0=0・w_ref=0 固定", () => {
    expect(GRID).toHaveLength(64);
    for (const g of GRID) {
      expect(g.weights).toMatchObject({ w0: 0, w_sim: 1, w_ref: 0 });
      expect([0, 0.05, 0.1, 0.2]).toContain(g.weights.w_type);
      expect([0, 0.05, 0.1, 0.2]).toContain(g.weights.w_fresh);
      expect([10, 30, 60, 100]).toContain(g.rrfK);
    }
  });
});

describe("outcomeOf", () => {
  const r = (id: string, a: number) => ({ id, profile: { activation: a } });
  it("期待idの top-10 順位と、期待id − 他の最上位 の合成スコア差", () => {
    expect(outcomeOf([r("x", 0.9), r("e", 0.8), r("y", 0.7)], "e")).toEqual({ rank: 2, margin: expect.closeTo(-0.1, 10) });
    expect(outcomeOf([r("e", 0.9), r("x", 0.7)], "e")).toEqual({ rank: 1, margin: expect.closeTo(0.2, 10) });
  });
  it("圏外 (top-10 の外・候補に無い) は rank null", () => {
    const many = Array.from({ length: 11 }, (_, i) => r("o" + i, 1 - i / 100));
    many.push(r("e", 0.1));
    expect(outcomeOf(many, "e")).toEqual({ rank: null, margin: expect.closeTo(0.1 - 1, 10) });
    expect(outcomeOf([r("x", 1)], "e")).toEqual({ rank: null, margin: -Infinity });
  });
});

const cfg = (w_type: number, w_fresh: number, rrfK: number, outcomes: Array<{ rank: number | null; margin: number }>): ConfigResult => ({
  config: { weights: { w0: 0, w_sim: 1, w_type, w_ref: 0, w_fresh }, rrfK },
  outcomes,
  top1: outcomes.filter((o) => o.rank === 1).length,
  top3: outcomes.filter((o) => o.rank !== null && o.rank <= 3).length,
});

describe("chooseConfig", () => {
  const n = 12;
  const base = cfg(0, 0, 60, Array.from({ length: n }, () => ({ rank: 2, margin: -0.1 })));
  it("有意に勝ち、top-1/top-3 が基線以上の構成があれば採用 (RR 最大)", () => {
    const better = cfg(0.1, 0, 60, Array.from({ length: n }, () => ({ rank: 1, margin: 0.1 })));
    const slight = cfg(0.05, 0, 60, Array.from({ length: n }, (_, i) => ({ rank: i < 2 ? 1 : 2, margin: 0 })));
    const out = chooseConfig(base, [base, slight, better]);
    expect(out.adopted).toBe(better);
    expect(out.reason).toBe("significant");
  });
  it("有意でなければ現行のまま", () => {
    const slight = cfg(0.05, 0, 60, Array.from({ length: n }, (_, i) => ({ rank: i < 1 ? 1 : 2, margin: -0.1 })));
    const out = chooseConfig(base, [base, slight]);
    expect(out.adopted).toBe(base);
    expect(out.reason).toBe("no-significant-winner");
  });
  it("有意に勝っても top-3 が基線を下回れば不採用", () => {
    const tradeoff = cfg(0.2, 0, 60, Array.from({ length: n }, (_, i) => ({ rank: i === 0 ? null : 1, margin: 0 })));
    const base3 = cfg(0, 0, 60, Array.from({ length: n }, () => ({ rank: 3, margin: -0.1 })));
    expect(chooseConfig(base3, [base3, tradeoff]).adopted).toBe(base3);
  });
});

describe("rangeOf", () => {
  it("採用構成と有意差の無い構成の各値の最小〜最大", () => {
    const n = 12;
    const a = cfg(0.1, 0, 60, Array.from({ length: n }, () => ({ rank: 1, margin: 0.1 })));
    const same = cfg(0.05, 0.05, 30, Array.from({ length: n }, () => ({ rank: 1, margin: 0.05 })));
    const worse = cfg(0.2, 0.2, 100, Array.from({ length: n }, () => ({ rank: 3, margin: -0.1 })));
    expect(rangeOf(a, [a, same, worse])).toEqual({
      w_type: [0.05, 0.1], w_fresh: [0, 0.05], rrf_k: [30, 60],
    });
  });
});

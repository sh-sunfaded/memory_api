// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 検収拡張 (0004 §8 決定8・18, フェーズ3)。評価器の純関数: 検定・必要問い数・
// 縮小ペア比較・golden CSV の読み (時制ラベル)。2026-12-09 askで本人確定:
// ペア比較は top-10 順位+差の幅、検定は RR@10 差の対応ありt検定と順位差の
// Wilcoxon、power analysis は α=0.05・検出力0.8。
import { describe, expect, it } from "vitest";
import { normalCdf, pairedTTest, powerN, tTwoSidedP, wilcoxonSignedRank } from "../eval/stats";
import { comparePaired, preferenceOf, TOP_K } from "../eval/paired";
import { parseGoldenCsv } from "../eval/golden-csv";

describe("normalCdf", () => {
  it("標準正規の累積分布", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(1.959964)).toBeCloseTo(0.975, 5);
    expect(normalCdf(-1)).toBeCloseTo(0.158655, 5);
  });
});

describe("pairedTTest (差の列に対する対応ありt検定・両側)", () => {
  it("既知値: 差 1..5 は t=4.243, df=4, p≈0.0132", () => {
    const r = pairedTTest([1, 2, 3, 4, 5]);
    expect(r.t).toBeCloseTo(4.2426, 3);
    expect(r.df).toBe(4);
    expect(r.p).toBeCloseTo(0.0132, 3);
  });
  it("差が全て0なら p=1", () => {
    expect(pairedTTest([0, 0, 0])).toEqual({ t: 0, df: 2, p: 1, mean: 0, sd: 0 });
  });
  it("分散0で非零の差は p=0", () => {
    expect(pairedTTest([0.5, 0.5, 0.5]).p).toBe(0);
  });
  it("t 分布の両側 p: df=9 で t=2.262 は p≈0.05、df=30 で t=2.042 は p≈0.05", () => {
    expect(tTwoSidedP(2.262157, 9)).toBeCloseTo(0.05, 4);
    expect(tTwoSidedP(-2.042272, 30)).toBeCloseTo(0.05, 4);
    expect(tTwoSidedP(0, 5)).toBeCloseTo(1, 10);
  });
});

describe("wilcoxonSignedRank (正規近似・連続補正・0差は除く)", () => {
  it("全て正の10差は p≈0.0059", () => {
    const r = wilcoxonSignedRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(r.n).toBe(10);
    expect(r.wPlus).toBe(55);
    expect(r.p).toBeCloseTo(0.0059, 3);
  });
  it("0差は除き、有効数0なら p=1", () => {
    expect(wilcoxonSignedRank([0, 0]).p).toBe(1);
    expect(wilcoxonSignedRank([0, 1, -1]).n).toBe(2);
  });
  it("符号が対称なら p は大きい", () => {
    expect(wilcoxonSignedRank([1, -1, 2, -2, 3, -3]).p).toBeGreaterThan(0.9);
  });
});

describe("powerN (検出したい差 d に要る問い数、α=0.05・検出力0.8)", () => {
  it("n = ceil(((z_{α/2}+z_β)·sd/d)^2)", () => {
    expect(powerN(0.3, 0.1)).toBe(71);
    expect(powerN(0, 0.1)).toBe(0);
  });
});

describe("縮小ペア比較", () => {
  it("TOP_K は10。順位は小さい方が勝ち、圏外 (null) は11扱い", () => {
    expect(TOP_K).toBe(10);
    expect(preferenceOf({ rank: 1, margin: 0 }, { rank: 2, margin: 5 })).toBe(1);
    expect(preferenceOf({ rank: null, margin: 0 }, { rank: 10, margin: -5 })).toBe(-1);
  });
  it("同順位は差の幅 (期待id と他の最上位の合成スコア差) が大きい方が勝ち、それも同じなら引き分け", () => {
    expect(preferenceOf({ rank: 1, margin: 0.2 }, { rank: 1, margin: 0.1 })).toBe(1);
    expect(preferenceOf({ rank: 3, margin: -0.1 }, { rank: 3, margin: -0.05 })).toBe(-1);
    expect(preferenceOf({ rank: 2, margin: 0.1 }, { rank: 2, margin: 0.1 })).toBe(0);
    expect(preferenceOf({ rank: null, margin: -Infinity }, { rank: null, margin: -Infinity })).toBe(0);
  });
  it("comparePaired は勝敗・RR@10平均・t検定・Wilcoxon を返す (a 側から見た差)", () => {
    const a = [{ rank: 1, margin: 0.1 }, { rank: 1, margin: 0.2 }, { rank: 2, margin: -0.1 }];
    const b = [{ rank: 2, margin: -0.1 }, { rank: 1, margin: 0.1 }, { rank: 2, margin: -0.1 }];
    const r = comparePaired(a, b);
    expect([r.wins, r.losses, r.ties]).toEqual([2, 0, 1]);
    expect(r.rr.a).toBeCloseTo((1 + 1 + 0.5) / 3, 10);
    expect(r.rr.b).toBeCloseTo((0.5 + 1 + 0.5) / 3, 10);
    expect(r.t.mean).toBeCloseTo(0.5 / 3, 10);
    expect(r.wilcoxon.n).toBe(1);
  });
});

describe("parseGoldenCsv (列名で読む・時制ラベル)", () => {
  it("q,scope,expected_id,tense を列名で読み、scope は type:id", () => {
    const rows = parseGoldenCsv('q,scope,expected_id,tense\n"なぜ, Vercel",project:memory_api,id-1,past\n"現行は",project:x,id-2,current\n');
    expect(rows).toEqual([
      { q: "なぜ, Vercel", scope: { type: "project", id: "memory_api" }, expected: "id-1", tense: "past" },
      { q: "現行は", scope: { type: "project", id: "x" }, expected: "id-2", tense: "current" },
    ]);
  });
  it("旧形式 (q,expected_id / q,scope,expected_id) も読み、tense は null", () => {
    expect(parseGoldenCsv("q,expected_id\nあ,id-1\n")).toEqual([
      { q: "あ", scope: { type: "project", id: "memory_api" }, expected: "id-1", tense: null },
    ]);
    expect(parseGoldenCsv("q,scope,expected_id\nあ,project:y,id-1\n")[0].scope).toEqual({ type: "project", id: "y" });
  });
  it("不正な時制ラベルは投げる", () => {
    expect(() => parseGoldenCsv("q,scope,expected_id,tense\nあ,project:y,id-1,future\n")).toThrow(/tense/);
  });
  it("data/golden.csv は30問全てに時制ラベルを持つ (past 2・ever 10・current 18)", async () => {
    const { readFile } = await import("node:fs/promises");
    const rows = parseGoldenCsv(await readFile(new URL("../../data/golden.csv", import.meta.url), "utf8"));
    expect(rows).toHaveLength(30);
    const count = (t: string) => rows.filter((r) => r.tense === t).length;
    expect([count("past"), count("ever"), count("current")]).toEqual([2, 10, 18]);
  });
});

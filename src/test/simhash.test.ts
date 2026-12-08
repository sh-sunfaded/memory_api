// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 近複製検知の二段構え (0004 §5 決定10, フェーズ2)。第一段 = Simhash
// (64bit・文字3-gram・hamming≦3) の候補生成、第二段 = 埋め込みコサインの精査。
// k=3 は 2026-12-09 askで本人確定。DB・実埋め込み不要 (偽の埋め込みを注入)。
import { describe, expect, it } from "vitest";
import { chunkMarkdown } from "../ingest/chunker";
import {
  SIMHASH_PARAMS,
  hamming,
  nearDupCandidates,
  refineCandidates,
  shingles,
  simhash64,
} from "../ingest/simhash";

const LONG = "仕様会議第3回で採決した19論点は全て文献案で確定した。合成スコアの重みは均一から出発し、"
  + "golden 30問の較正で当てる。粒度別の順位表は RRF で融合し、近複製は指紋と埋め込みの二段で検知する。";

describe("SIMHASH_PARAMS", () => {
  it("初期値: 64bit・k=3・hamming しきい値3・精査の類似ガード0.85", () => {
    expect(SIMHASH_PARAMS).toEqual({ bits: 64, k: 3, hammingMax: 3, cosineMin: 0.85 });
  });
});

describe("shingles", () => {
  it("正規化 (NFKC・小文字化・空白除去) 後の文字3-gramを重複込みで返す", () => {
    expect(shingles("ＡＢ c d")).toEqual(["abc", "bcd"]);
    expect(shingles("ああああ")).toEqual(["あああ", "あああ"]);
  });
  it("k 字未満の本文は本文全体を1片とする", () => {
    expect(shingles("ab")).toEqual(["ab"]);
  });
});

describe("simhash64 / hamming", () => {
  it("決定的で、同一本文は距離0", () => {
    expect(simhash64(LONG)).toBe(simhash64(LONG));
    expect(hamming(simhash64(LONG), simhash64(LONG))).toBe(0);
    expect(typeof simhash64(LONG)).toBe("bigint");
  });
  it("空白・全角半角だけの違いは距離0 (正規化後に同じ)", () => {
    expect(hamming(simhash64(LONG), simhash64(LONG.replace(/ /g, "　")))).toBe(0);
  });
  it("1字の差は無関係な本文より近く、しきい値以内", () => {
    const near = hamming(simhash64(LONG), simhash64(LONG.replace("19論点", "18論点")));
    const far = hamming(simhash64(LONG), simhash64("港には漁船が並び、朝の市場で魚が売られる。灯台は岬の先で夜に回る。"));
    expect(near).toBeLessThanOrEqual(SIMHASH_PARAMS.hammingMax);
    expect(far).toBeGreaterThan(SIMHASH_PARAMS.hammingMax);
    expect(near).toBeLessThan(far);
  });
  it("hamming は64bitの立っているビット数", () => {
    expect(hamming(0n, 0xffn)).toBe(8);
    expect(hamming(0n, (1n << 64n) - 1n)).toBe(64);
  });
});

describe("nearDupCandidates (第一段)", () => {
  it("短い節の section 単位と fixed 単位の組を候補に挙げる (409 の実測原因)", () => {
    const units = chunkMarkdown("# 文書\n\n## 決定\n\n" + LONG + "\n\n## 別の節\n\n港には漁船が並び、朝の市場で魚が売られる。灯台は岬の先で夜に回る。\n", { chunkChars: 1200 });
    const texts = units.map((u) => ({ key: `${u.sectionId}/${u.granularity}/${u.ordinal}`, text: u.text }));
    const pairs = nearDupCandidates(texts);
    const keys = pairs.map((p) => [p.a, p.b].sort().join(" ~ "));
    const decision = units.filter((u) => u.sectionTitle === "決定").map((u) => `${u.sectionId}/${u.granularity}/${u.ordinal}`);
    expect(decision).toHaveLength(2);
    expect(keys).toContain([...decision].sort().join(" ~ "));
    for (const p of pairs) expect(p.hamming).toBeLessThanOrEqual(SIMHASH_PARAMS.hammingMax);
    // 別の節同士は候補に入らない
    expect(pairs.every((p) => p.a.split("/")[0] === p.b.split("/")[0])).toBe(true);
  });
  it("しきい値を与えればそれで切る", () => {
    const t = [{ key: "a", text: LONG }, { key: "b", text: LONG.replace("19論点", "18論点") }];
    expect(nearDupCandidates(t, 0)).toEqual([]);
    expect(nearDupCandidates(t, 64)).toHaveLength(1);
  });
});

describe("refineCandidates (第二段: 埋め込みコサイン)", () => {
  it("候補の組だけ埋め込み、cos ≧ 0.85 を conflict と判定する (埋め込みは本文ごとに1回)", async () => {
    const vec: Record<string, number[]> = { x: [1, 0], y: [0.9, Math.sqrt(1 - 0.81)], z: [0, 1] };
    const calls: string[] = [];
    const fakeEmbed = async (text: string) => { calls.push(text); return vec[text]; };
    const out = await refineCandidates(
      [{ a: "A", b: "B", hamming: 1 }, { a: "A", b: "C", hamming: 2 }],
      { A: "x", B: "y", C: "z" },
      fakeEmbed,
    );
    expect(out).toEqual([
      { a: "A", b: "B", hamming: 1, cosine: expect.closeTo(0.9, 10), verdict: "conflict" },
      { a: "A", b: "C", hamming: 2, cosine: expect.closeTo(0, 10), verdict: "distinct" },
    ]);
    expect(calls.sort()).toEqual(["x", "y", "z"]);
  });
  it("埋め込みが無ければ unrefined として第一段の結果だけ返す", async () => {
    const out = await refineCandidates([{ a: "A", b: "B", hamming: 1 }], { A: "x", B: "y" }, null);
    expect(out).toEqual([{ a: "A", b: "B", hamming: 1, cosine: null, verdict: "unrefined" }]);
  });
});

describe("formatNearDup (投入器 --dry-run の事前表示)", () => {
  it("判定ごとの文言と hamming・cos を1行に出す", async () => {
    const { formatNearDup } = await import("../ingest/cli");
    const titles = { A: "決定", B: "決定 #1" };
    expect(formatNearDup({ a: "A", b: "B", hamming: 1, cosine: 0.97, verdict: "conflict" }, titles))
      .toBe("近複製候補: 決定 ~ 決定 #1 (hamming 1, cos 0.970) → 409見込み (--confirm が要る)");
    expect(formatNearDup({ a: "A", b: "B", hamming: 2, cosine: null, verdict: "unrefined" }, titles))
      .toBe("近複製候補: 決定 ~ 決定 #1 (hamming 2, cos -) → 未精査 (埋め込み無し)");
  });
});

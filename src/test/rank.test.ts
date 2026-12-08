// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// ランキング層 (0004 §3・§4, フェーズ1)。純関数のみ (DB・埋め込み不要)。
// フェーズ1の確定 (2026-12-09 askで本人確定): 重みは挙動不変 (w_sim=1・他0)、
// reflog は補助表 memory_ref_stats、時定数は案A、型重みは自己情報量/最大、
// 根拠カードは構造判定のみ。
import { describe, expect, it } from "vitest";
import {
  classifyRef,
  composeActivation,
  evidenceCard,
  freshness,
  freshnessTauDays,
  granularityOf,
  RANK_PARAMS,
  normalizeForSearch,
  queryForEmbedding,
  rankCandidates,
  reflogStrength,
  temporalIntent,
  typeWeights,
  type RankCandidate,
} from "../../api/[...path]";

const DAY = 86400_000;
const NOW = new Date("2026-12-09T00:00:00Z");

describe("RANK_PARAMS (フェーズ1の初期値)", () => {
  it("重みは挙動不変: w_sim=1・他は0", () => {
    expect(RANK_PARAMS.weights).toEqual({ w0: 0, w_sim: 1, w_type: 0, w_ref: 0, w_fresh: 0 });
  });
  it("時定数は案A: reflog 1/7/30日、鮮度 90日・時制意図14日・todo14日", () => {
    expect(RANK_PARAMS.reflogTauDays).toEqual([1, 7, 30]);
    expect(RANK_PARAMS.freshTauDays).toEqual({ default: 90, current: 14, todo: 14 });
    expect(RANK_PARAMS.reflogDedupMinutes).toBe(10);
  });
});

describe("typeWeights (自己情報量/最大, +1平滑化)", () => {
  it("希少な型ほど高く、値域は[0,1]、最大は1", () => {
    const tw = typeWeights({ fact: 8, decision: 2 });
    // N=10, 5型 +1平滑化: p(fact)=9/15, p(decision)=3/15, 他=1/15
    expect(tw.constraint).toBeCloseTo(1, 10);
    expect(tw.todo).toBeCloseTo(1, 10);
    expect(tw.fact).toBeCloseTo(Math.log(15 / 9) / Math.log(15), 10);
    expect(tw.decision).toBeCloseTo(Math.log(15 / 3) / Math.log(15), 10);
    expect(tw.fact).toBeLessThan(tw.decision);
  });
  it("空のscopeでも全型が同値1 (0除算しない)", () => {
    const tw = typeWeights({});
    for (const t of ["decision", "fact", "constraint", "preference", "todo"]) expect(tw[t]).toBeCloseTo(1, 10);
  });
});

describe("temporalIntent / freshnessTauDays / freshness", () => {
  it("「最新」「現在」「今」で current、それ以外は none", () => {
    expect(temporalIntent("現在の方針は?")).toBe("current");
    expect(temporalIntent("最新の決定")).toBe("current");
    expect(temporalIntent("今のDBは何")).toBe("current");
    expect(temporalIntent("なぜNeonを選んだか")).toBe("none");
  });
  it("τ: constraint は減衰なし、todo は14日、current は14日、既定は90日", () => {
    expect(freshnessTauDays("constraint", "current")).toBe(Infinity);
    expect(freshnessTauDays("todo", "none")).toBe(14);
    expect(freshnessTauDays("fact", "current")).toBe(14);
    expect(freshnessTauDays("decision", "none")).toBe(90);
  });
  it("freshness = exp(-Δt/τ)。τ=∞ は1、未来時刻は1で頭打ち", () => {
    expect(freshness(new Date(NOW.getTime() - 90 * DAY), NOW, 90)).toBeCloseTo(Math.exp(-1), 10);
    expect(freshness(new Date(NOW.getTime() - 900 * DAY), NOW, Infinity)).toBe(1);
    expect(freshness(new Date(NOW.getTime() + DAY), NOW, 14)).toBe(1);
  });
});

describe("reflogStrength (複数時定数の減衰総和を読み時に減衰)", () => {
  it("統計が無ければ0", () => {
    expect(reflogStrength(null, NOW).value).toBe(0);
  });
  it("S_τ を最終イベントからの経過で減衰し、S/(1+S) の平均を返す", () => {
    const last = new Date(NOW.getTime() - 1 * DAY);
    const r = reflogStrength({ s1: 2, s7: 2, s30: 2, lastEventAt: last }, NOW);
    const d = [2 * Math.exp(-1), 2 * Math.exp(-1 / 7), 2 * Math.exp(-1 / 30)];
    expect(r.sums).toEqual(d.map((x) => expect.closeTo(x, 10)));
    expect(r.value).toBeCloseTo(d.reduce((a, s) => a + s / (1 + s), 0) / 3, 10);
  });
});

describe("composeActivation", () => {
  it("A = w0 + Σ w_i x_i、寄与は成分別に返す", () => {
    const a = composeActivation(
      { sim: 0.8, type: 0.5, reflog: 0.2, freshness: 0.9 },
      { w0: 0.1, w_sim: 1, w_type: 2, w_ref: 0, w_fresh: 1 },
    );
    expect(a.activation).toBeCloseTo(0.1 + 0.8 + 1.0 + 0 + 0.9, 10);
    expect(a.contributions).toEqual({
      w0: 0.1, sim: 0.8, type: 1.0, reflog: 0, freshness: 0.9,
    });
  });
});

describe("granularityOf", () => {
  it("tags の granularity:* を読む。無ければ null", () => {
    expect(granularityOf(["knowledge-ingest", "granularity:section"])).toBe("section");
    expect(granularityOf(["granularity:fixed"])).toBe("fixed");
    expect(granularityOf(["x"])).toBeNull();
  });
});

describe("classifyRef / evidenceCard (引用の妥当性と源の一意復元を分離)", () => {
  it("knowledge:// は版と節があれば復元可", () => {
    expect(classifyRef("knowledge://memory_api/0004.md@04c83c95#s3")).toEqual({ kind: "knowledge", restorable: true });
    expect(classifyRef("knowledge://memory_api/0004.md")).toEqual({ kind: "knowledge", restorable: false });
  });
  it("DOI (素・doi.org) と URL を見分ける", () => {
    expect(classifyRef("10.1145/3765766.3765803")).toEqual({ kind: "doi", restorable: true });
    expect(classifyRef("https://doi.org/10.1145/3765766.3765803")).toEqual({ kind: "doi", restorable: true });
    expect(classifyRef("https://example.com/a")).toEqual({ kind: "url", restorable: true });
    expect(classifyRef("会議メモ")).toEqual({ kind: "other", restorable: false });
  });
  it("citation は構造判定のみ (支持の意味判定は unverified)", () => {
    expect(evidenceCard([]).citation).toEqual({ status: "none", support: "unverified", items: 0 });
    expect(evidenceCard([{ kind: "doc", ref: "https://example.com/a" }]).citation.status).toBe("ref-only");
    expect(evidenceCard([{ kind: "doc", ref: "https://example.com/a", quote: "引用" }]).citation.status).toBe("quoted");
  });
  it("source.unique は復元可能な異なる ref がちょうど1本の時だけ true", () => {
    const one = evidenceCard([
      { kind: "doc", ref: "knowledge://t/f@v#s", quote: "a" },
      { kind: "doc", ref: "knowledge://t/f@v#s" },
      { kind: "note", ref: "口頭" },
    ]);
    expect(one.source.unique).toBe(true);
    expect(one.source.refs).toEqual([
      { ref: "knowledge://t/f@v#s", kind: "knowledge", restorable: true },
      { ref: "口頭", kind: "other", restorable: false },
    ]);
    const two = evidenceCard([
      { kind: "doc", ref: "https://example.com/a" },
      { kind: "doc", ref: "https://example.com/b" },
    ]);
    expect(two.source.unique).toBe(false);
    expect(evidenceCard([]).source.unique).toBe(false);
  });
});

describe("rankCandidates", () => {
  const cand = (id: string, sim: number, over: Partial<RankCandidate> = {}): RankCandidate => ({
    id, type: "fact", sim, updatedAt: new Date(NOW.getTime() - 10 * DAY), tags: [], refStats: null, ...over,
  });
  const ctx = { now: NOW, intent: "none" as const, typeWeights: typeWeights({ fact: 3, decision: 1 }) };

  it("既定の重みでは入力 (類似度降順) と同じ順で、activation = sim", () => {
    const out = rankCandidates([
      cand("a", 0.9), cand("b", 0.8, { type: "decision", updatedAt: NOW }), cand("c", 0.7),
    ], ctx);
    expect(out.map((r) => r.id)).toEqual(["a", "b", "c"]);
    for (const r of out) expect(r.profile.activation).toBeCloseTo(r.profile.sim, 12);
  });

  it("同点は入力順を保つ (安定)", () => {
    const out = rankCandidates([cand("x", 0.5), cand("y", 0.5), cand("z", 0.5)], ctx);
    expect(out.map((r) => r.id)).toEqual(["x", "y", "z"]);
  });

  it("profile は6項目 (sim/type/reflog/freshness/granularityRanks/activation) を持つ", () => {
    const [r] = rankCandidates([cand("a", 0.9, { tags: ["granularity:section"] })], ctx);
    expect(r.profile).toMatchObject({
      sim: 0.9,
      type: ctx.typeWeights.fact,
      reflog: 0,
      freshness: expect.closeTo(Math.exp(-10 / 90), 10),
      granularityRanks: { section: 1 },
      activation: expect.closeTo(0.9, 12),
    });
  });

  it("granularityRanks は粒度別の順位表 (合成順位の中で粒度ごとに1から)", () => {
    const out = rankCandidates([
      cand("s1", 0.9, { tags: ["granularity:section"] }),
      cand("f1", 0.8, { tags: ["granularity:fixed"] }),
      cand("s2", 0.7, { tags: ["granularity:section"] }),
      cand("n", 0.6),
    ], ctx);
    expect(out.map((r) => r.profile.granularityRanks)).toEqual([
      { section: 1 }, { fixed: 1 }, { section: 2 }, {},
    ]);
  });

  it("重みを変えれば順位が変わる (配線の検査)", () => {
    const out = rankCandidates([
      cand("old", 0.9, { updatedAt: new Date(NOW.getTime() - 400 * DAY) }),
      cand("new", 0.8, { updatedAt: NOW }),
    ], ctx, { w0: 0, w_sim: 0, w_type: 0, w_ref: 0, w_fresh: 1 });
    expect(out.map((r) => r.id)).toEqual(["new", "old"]);
  });

  it("説明は問い依存: 効いた成分と次点との差の主因を名指す", () => {
    const simOut = rankCandidates([cand("a", 0.9), cand("b", 0.7)], ctx);
    expect(simOut[0].profile.explain.dominant).toBe("sim");
    expect(simOut[0].profile.explain.gap_to_next).toBeCloseTo(0.2, 10);
    expect(simOut[0].profile.explain.gap_driver).toBe("sim");
    expect(simOut[1].profile.explain.gap_to_next).toBeNull();

    const freshOut = rankCandidates([
      cand("old", 0.9, { updatedAt: new Date(NOW.getTime() - 400 * DAY) }),
      cand("new", 0.8, { updatedAt: NOW }),
    ], { ...ctx, intent: "current" }, { w0: 0, w_sim: 1, w_type: 0, w_ref: 0, w_fresh: 1 });
    expect(freshOut[0].id).toBe("new");
    expect(freshOut[0].profile.explain.gap_driver).toBe("freshness");
    expect(freshOut[0].profile.explain.intent).toBe("current");
    expect(freshOut[0].profile.explain.freshness_tau_days).toBe(14);
  });
});

// ===== フェーズ2 (0004 §5 決定9・12, 2026-12-09 askで本人確定) =====
describe("RANK_PARAMS (フェーズ2)", () => {
  it("RRF 定数 k=60、粒度ごとの候補は max(limit×3, 30)", () => {
    expect(RANK_PARAMS.rrfK).toBe(60);
    expect(RANK_PARAMS.perGranularityCandidates(3)).toBe(30);
    expect(RANK_PARAMS.perGranularityCandidates(20)).toBe(60);
  });
});

describe("rankCandidates + RRF 粒度融合", () => {
  const cand = (id: string, sim: number, g: string | null): RankCandidate => ({
    id, type: "fact", sim, updatedAt: NOW, tags: g ? ["granularity:" + g] : [], refStats: null,
  });
  const ctx = { now: NOW, intent: "none" as const, typeWeights: typeWeights({ fact: 3 }) };

  it("粒度別 (section/fixed/タグ無し) の順位表を 1/(k+r) で融合し、同点は合成スコア順", () => {
    const out = rankCandidates([
      cand("s1", 0.95, "section"), cand("f1", 0.94, "fixed"), cand("s2", 0.93, "section"),
      cand("f2", 0.92, "fixed"), cand("n1", 0.50, null), cand("s3", 0.40, "section"),
    ], ctx, RANK_PARAMS.weights, { rrfK: 60 });
    expect(out.map((r) => r.id)).toEqual(["s1", "f1", "n1", "s2", "f2", "s3"]);
    expect(out[2].profile.rrf).toEqual({ list: "untagged", rank: 1, score: 1 / 61 });
    expect(out[3].profile.rrf).toEqual({ list: "section", rank: 2, score: 1 / 62 });
    expect(out[3].profile.granularityRanks).toEqual({ section: 2 });
    expect(out[2].profile.granularityRanks).toEqual({});
  });

  it("説明は融合後の順で次点を取り、order=rrf を明示する", () => {
    const out = rankCandidates([
      cand("s1", 0.9, "section"), cand("s2", 0.8, "section"), cand("f1", 0.7, "fixed"),
    ], ctx, RANK_PARAMS.weights, { rrfK: 60 });
    expect(out.map((r) => r.id)).toEqual(["s1", "f1", "s2"]);
    expect(out[0].profile.explain.order).toBe("rrf");
    expect(out[0].profile.explain.gap_to_next).toBeCloseTo(0.2, 10);
    // 融合で上がった f1 は次点 s2 より合成スコアが低い: 差の主因は無し (順位は融合が決めた)
    expect(out[1].profile.explain.gap_to_next).toBeCloseTo(-0.1, 10);
    expect(out[1].profile.explain.gap_driver).toBeNull();
  });

  it("融合しない呼び出しは order=composite (フェーズ1の挙動)", () => {
    const out = rankCandidates([cand("a", 0.9, null)], ctx);
    expect(out[0].profile.explain.order).toBe("composite");
    expect(out[0].profile.rrf).toBeNull();
  });
});

describe("表記ゆれ補正 (決定12): 検索引きの正規化", () => {
  it("normalizeQuery に加え、英字の小文字化・波ダッシュ・曲がり引用符を揃える", () => {
    expect(normalizeForSearch("ＡＰＩ　Key")).toBe("api key");
    expect(normalizeForSearch("1〜3件")).toBe("1~3件");
    expect(normalizeForSearch("1～3件")).toBe("1~3件");
    expect(normalizeForSearch("“RRF” と ‘k’")).toBe('"rrf" と \'k\'');
    expect(normalizeForSearch("サーバ-")).toBe("サーバー");
  });
  it("冪等で、仮名の揺れ (ひらがな/カタカナ) は畳まない", () => {
    for (const q of ["ＡＰＩ　Key", "なぜNeonなのか", "さーばー と サーバー"]) {
      expect(normalizeForSearch(normalizeForSearch(q))).toBe(normalizeForSearch(q));
    }
    expect(normalizeForSearch("さーばー と サーバー")).toBe("さーばー と サーバー");
  });
  it("queryForEmbedding は既定で有効、QUERY_NORMALIZE=off で素通し", () => {
    const prev = process.env.QUERY_NORMALIZE;
    try {
      delete process.env.QUERY_NORMALIZE;
      expect(queryForEmbedding("なぜNeon\nなのか")).toBe("なぜneon なのか");
      process.env.QUERY_NORMALIZE = "off";
      expect(queryForEmbedding("なぜNeon\nなのか")).toBe("なぜNeon\nなのか");
    } finally {
      if (prev === undefined) delete process.env.QUERY_NORMALIZE; else process.env.QUERY_NORMALIZE = prev;
    }
  });
});

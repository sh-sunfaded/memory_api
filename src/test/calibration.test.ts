// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 較正レジストリ (0004 §8 決定8) と空振りの書き直し第一段 (決定19), フェーズ3。
// 2026-12-09 askで本人確定: レジストリは server 内に1箇所 (value・range・status・
// basis)、投入器の定数は表との一致をテストで固定。書き直しは規則ベース・本番は
// 既定 off (QUERY_REWRITE=on)、発火は0件か首位類似度 < 0.55。
import { describe, expect, it } from "vitest";
import {
  CALIBRATION,
  fuseRewrite,
  RANK_PARAMS,
  rewriteQuery,
  rewriteEnabled,
  shouldRewrite,
  simThreshold,
} from "../../api/[...path]";
import { DEFAULT_CHUNK_CHARS } from "../ingest/chunker";
import { SIMHASH_PARAMS } from "../ingest/simhash";

describe("CALIBRATION (較正レジストリ)", () => {
  it("登録項目と初期値", () => {
    const values = Object.fromEntries(Object.entries(CALIBRATION).map(([k, v]) => [k, v.value]));
    expect(values).toEqual({
      w0: 0, w_sim: 1, w_type: expect.any(Number), w_ref: 0, w_fresh: expect.any(Number),
      sim_guard: 0.85, rrf_k: expect.any(Number),
      candidates_multiplier: 3, candidates_min: 30,
      chunk_chars: 1200, simhash_k: 3, simhash_hamming: 3,
      rewrite_trigger_sim: 0.55,
      // フェーズ4 (整理層, 2026-12-09)
      consolidate_cos: 0.95, demote_quantile: 0.1, salience_floor: 0.6,
      salience_w_type: 1 / 3, salience_w_evidence: 1 / 3, salience_w_reflog: 1 / 3,
      promote_quiet_days: 30, idle_minutes: 10, job_budget_ms: 20000, job_batch: 50,
    });
  });
  it("各項目は範囲 (下限≦値≦上限)・状態・根拠を持つ", () => {
    for (const [k, v] of Object.entries(CALIBRATION)) {
      expect(["provisional", "calibrated", "awaiting-data", "fixed"], k).toContain(v.status);
      expect(v.range[0], k).toBeLessThanOrEqual(v.value);
      expect(v.value, k).toBeLessThanOrEqual(v.range[1]);
      expect(v.basis.length, k).toBeGreaterThan(0);
    }
    expect(CALIBRATION.w_ref.status).toBe("awaiting-data");
    expect(CALIBRATION.w_sim.status).toBe("fixed");
  });
  it("実行時の定数はレジストリから引く", () => {
    expect(RANK_PARAMS.weights).toEqual({
      w0: CALIBRATION.w0.value, w_sim: CALIBRATION.w_sim.value, w_type: CALIBRATION.w_type.value,
      w_ref: CALIBRATION.w_ref.value, w_fresh: CALIBRATION.w_fresh.value,
    });
    expect(RANK_PARAMS.rrfK).toBe(CALIBRATION.rrf_k.value);
    expect(RANK_PARAMS.perGranularityCandidates(3)).toBe(30);
    expect(RANK_PARAMS.perGranularityCandidates(20)).toBe(60);
    const prev = process.env.SIM_THRESHOLD;
    try {
      delete process.env.SIM_THRESHOLD;
      expect(simThreshold()).toBe(CALIBRATION.sim_guard.value);
    } finally {
      if (prev !== undefined) process.env.SIM_THRESHOLD = prev;
    }
  });
  it("投入器の定数は表と一致する (別モジュールの写し)", () => {
    expect(DEFAULT_CHUNK_CHARS).toBe(CALIBRATION.chunk_chars.value);
    expect(SIMHASH_PARAMS.k).toBe(CALIBRATION.simhash_k.value);
    expect(SIMHASH_PARAMS.hammingMax).toBe(CALIBRATION.simhash_hamming.value);
    expect(SIMHASH_PARAMS.cosineMin).toBe(CALIBRATION.sim_guard.value);
  });
});

describe("rewriteQuery (書き直し第一段: 規則ベース)", () => {
  it("ひらがなの連なり (助詞・疑問の定型句) と疑問の漢字語を剥がした語列", () => {
    expect(rewriteQuery("decisionタイプの記憶には何が必須か")).toBe("decisionタイプ 記憶 必須");
    expect(rewriteQuery("デプロイ先をなぜVercelにしたのか")).toBe("デプロイ先 vercel");
    expect(rewriteQuery("PATCH /memory/:id のリクエスト形はどうなっているか")).toBe("patch /memory/:id リクエスト形");
    expect(rewriteQuery("NPUがlspciで見えるときの注意点は")).toBe("npu lspci 見 注意点");
  });
  it("語が残らないか、元の問い (正規化後) と同じなら null", () => {
    expect(rewriteQuery("なぜ？")).toBeNull();
    expect(rewriteQuery("Neon")).toBeNull();
    expect(rewriteQuery("何が")).toBeNull();
  });
});

describe("shouldRewrite / rewriteEnabled / fuseRewrite", () => {
  it("0件は empty、首位類似度がしきい値未満は low-similarity、それ以外は発火しない", () => {
    expect(shouldRewrite([])).toBe("empty");
    expect(shouldRewrite([{ similarity: 0.5 }])).toBe("low-similarity");
    expect(shouldRewrite([{ similarity: 0.55 }])).toBeNull();
  });
  it("本番は既定 off、QUERY_REWRITE=on で有効", () => {
    const prev = process.env.QUERY_REWRITE;
    try {
      delete process.env.QUERY_REWRITE;
      expect(rewriteEnabled()).toBe(false);
      process.env.QUERY_REWRITE = "on";
      expect(rewriteEnabled()).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.QUERY_REWRITE; else process.env.QUERY_REWRITE = prev;
    }
  });
  it("元と書き直しの順位を RRF で融合し、同点は元→書き直しの順", () => {
    // 0005 §2 決定3: 2列固定から可変長 (元の結果・第一段・第二段) へ一般化。
    expect(fuseRewrite([["x", "y", "z"], ["z", "w"]], 60)).toEqual(["z", "x", "y", "w"]);
    expect(fuseRewrite([["a"], []], 60)).toEqual(["a"]);
    expect(fuseRewrite([["x", "y"], ["y"], ["y", "w"]], 60)).toEqual(["y", "x", "w"]);
  });
});

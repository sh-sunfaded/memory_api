// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 整理層と移行 (0004 §6・§7 決定13〜17, フェーズ4)。純関数のみ。
// 2026-12-09 askで本人確定 (全て推奨案): 演算は提案のみで適用は人、
// 保守的な3演算 (統合 cos≧0.95・2粒度ペア除外 / 忘却=休眠降格の提案 /
// 層昇格=provisional→verified の提案)、cron 10分毎+10分無通信、顕著度は
// 3成分の平均・床0.6、二重索引の仕組みを今作る、適用は品質測定窓 pass のみ。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  baseActivation,
  CALIBRATION,
  evidenceStrength,
  INDEX_SWITCH,
  isIngestSibling,
  promoteEligible,
  SALIENCE_SCORERS,
  scoreSalience,
  selectDemotions,
  typeWeights,
} from "../../api/[...path]";
import { windowVerdict } from "../eval/calibrate-core";

const DAY = 86400_000;
const NOW = new Date("2026-12-09T00:00:00Z");

describe("CALIBRATION (フェーズ4の登録項目)", () => {
  it("整理層・顕著度・発火の値", () => {
    expect(CALIBRATION.consolidate_cos.value).toBe(0.95);
    expect(CALIBRATION.demote_quantile.value).toBe(0.1);
    expect(CALIBRATION.salience_floor.value).toBe(0.6);
    expect(CALIBRATION.salience_w_type.value).toBeCloseTo(1 / 3, 12);
    expect(CALIBRATION.salience_w_evidence.value).toBeCloseTo(1 / 3, 12);
    expect(CALIBRATION.salience_w_reflog.value).toBeCloseTo(1 / 3, 12);
    expect(CALIBRATION.promote_quiet_days.value).toBe(30);
    expect(CALIBRATION.idle_minutes).toMatchObject({ value: 10, status: "fixed" });
    expect(CALIBRATION.job_budget_ms.value).toBe(20000);
    expect(CALIBRATION.job_batch.value).toBe(50);
  });
  it("索引の切替定数は既定 primary (INDEX_SWITCH_ACTIVE=next で切替・env改訂は index-switch.test.ts)", () => {
    expect(INDEX_SWITCH.active).toBe("primary");
  });
});

describe("顕著度採点器 (決定16): 統計版 stat-v1", () => {
  it("根拠の強さ: 源へ一意に戻れる=1、根拠あり=0.5、無し=0", () => {
    expect(evidenceStrength([{ kind: "doc", ref: "knowledge://t/f@v#s" }])).toBe(1);
    expect(evidenceStrength([{ kind: "doc", ref: "口頭" }])).toBe(0.5);
    expect(evidenceStrength([{ kind: "doc", ref: "https://a.example/x" }, { kind: "doc", ref: "https://a.example/y" }])).toBe(0.5);
    expect(evidenceStrength([])).toBe(0);
  });
  it("score = (型の希少性 + 根拠の強さ + 参照信号) / 3、採点器の版名を返す", () => {
    const tw = typeWeights({ fact: 8, decision: 2 });
    const s = scoreSalience({ type: "decision", evidence: [{ kind: "doc", ref: "knowledge://t/f@v#s" }], reflog: 0.3 }, tw);
    expect(s.scorer).toBe("stat-v1");
    expect(s.components).toEqual({ type: tw.decision, evidence: 1, reflog: 0.3 });
    expect(s.score).toBeCloseTo((tw.decision + 1 + 0.3) / 3, 12);
  });
  it("採点器は差し替え可能な口 (版名で引く)。学習版は口だけで未実装", () => {
    expect(Object.keys(SALIENCE_SCORERS)).toEqual(["stat-v1"]);
    const tw = typeWeights({});
    expect(scoreSalience({ type: "fact", evidence: [], reflog: 0 }, tw, "stat-v1").score).toBeCloseTo(1 / 3, 12);
    expect(() => scoreSalience({ type: "fact", evidence: [], reflog: 0 }, tw, "learned-v1")).toThrow(/scorer/);
  });
});

describe("統合の候補 (決定13): 同節2粒度ペアは除く", () => {
  it("両方が knowledge-ingest で evidence ref を共有すれば意図的なペア", () => {
    const ev = [{ kind: "document", ref: "knowledge://t/f@v#s1" }];
    expect(isIngestSibling(
      { tags: ["knowledge-ingest", "granularity:section"], evidence: ev },
      { tags: ["knowledge-ingest", "granularity:fixed"], evidence: ev },
    )).toBe(true);
    expect(isIngestSibling(
      { tags: ["knowledge-ingest"], evidence: ev },
      { tags: [], evidence: ev },
    )).toBe(false);
    expect(isIngestSibling(
      { tags: ["knowledge-ingest"], evidence: ev },
      { tags: ["knowledge-ingest"], evidence: [{ kind: "document", ref: "knowledge://t/f@v#s2" }] },
    )).toBe(false);
  });
});

describe("忘却 (決定13): 休眠降格の提案", () => {
  it("基底活性 = (鮮度 + reflog) / 2。鮮度は時制意図なしの τ", () => {
    expect(baseActivation({ type: "fact", updatedAt: new Date(NOW.getTime() - 90 * DAY), reflog: 0.4 }, NOW))
      .toBeCloseTo((Math.exp(-1) + 0.4) / 2, 12);
    expect(baseActivation({ type: "constraint", updatedAt: new Date(0), reflog: 0 }, NOW)).toBeCloseTo(0.5, 12);
  });
  it("基底活性の下位10% (floor(n×0.1) 件) のうち、顕著度が床0.6未満のものだけ", () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ id: "m" + i, base: i / 20, salience: 0.3 }));
    items[1].salience = 0.7; // 床以上は保護
    expect(selectDemotions(items)).toEqual(["m0"]);
    expect(selectDemotions(items.slice(0, 9))).toEqual([]); // floor(0.9)=0
  });
});

describe("層昇格 (決定13): provisional → verified の提案", () => {
  const ok = {
    trust: "provisional", evidence: [{ kind: "doc", ref: "knowledge://t/f@v#s" }],
    createdAt: new Date(NOW.getTime() - 40 * DAY), lastCorrectAt: null, conflicts: 0,
  };
  it("源の一意復元・30日以上経過・30日訂正なし・衝突なしで適格", () => {
    expect(promoteEligible(ok, NOW)).toBe(true);
  });
  it("どれか欠ければ不適格", () => {
    expect(promoteEligible({ ...ok, trust: "verified" }, NOW)).toBe(false);
    expect(promoteEligible({ ...ok, evidence: [{ kind: "doc", ref: "口頭" }] }, NOW)).toBe(false);
    expect(promoteEligible({ ...ok, createdAt: new Date(NOW.getTime() - 10 * DAY) }, NOW)).toBe(false);
    expect(promoteEligible({ ...ok, lastCorrectAt: new Date(NOW.getTime() - 5 * DAY) }, NOW)).toBe(false);
    expect(promoteEligible({ ...ok, conflicts: 1 }, NOW)).toBe(false);
  });
});

describe("品質測定窓の判定 (適用の関門)", () => {
  const out = (ranks: Array<number | null>) => {
    const outcomes = ranks.map((rank) => ({ rank, margin: 0 }));
    return {
      outcomes,
      top1: outcomes.filter((o) => o.rank === 1).length,
      top3: outcomes.filter((o) => o.rank !== null && o.rank <= 3).length,
    };
  };
  it("top-1/top-3 が下がらず有意に負けていなければ pass", () => {
    expect(windowVerdict(out([1, 1, 2]), out([1, 1, 2])).verdict).toBe("pass");
  });
  it("top-1 か top-3 が下がれば reject", () => {
    expect(windowVerdict(out([1, 1, 2]), out([1, 2, 2])).verdict).toBe("reject");
    expect(windowVerdict(out([1, 3, 2]), out([1, null, 2])).verdict).toBe("reject");
  });
});

describe("vercel.json (待機時間発火の cron)", () => {
  it("/cron/consolidate を10分毎に足し、rewrite は1本のまま", () => {
    const v = JSON.parse(readFileSync(new URL("../../vercel.json", import.meta.url), "utf8"));
    expect(v.crons).toContainEqual({ path: "/cron/consolidate", schedule: "*/10 * * * *" });
    expect(v.rewrites).toEqual([{ source: "/(.*)", destination: "/api/catchall" }]);
  });
});

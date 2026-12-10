// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// ランキング層の配線 (0004 §3・§4, フェーズ1): rank_profile と根拠カードの
// 露出 (REST と工具)、reflog の補助表 memory_ref_stats の増分更新・雑音の
// 畳み込み・訂正での弱化。順位は挙動不変 (w_sim=1・他0)。
import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, memoryRefStats } from "../../api/[...path]";
import { closeDb, req, scope, tokens } from "./helpers";

afterAll(async () => {
  await closeDb();
});

const write = async (writer: string, sc: { type: "project"; id: string }, title: string, content: string, extra: Record<string, unknown> = {}) => {
  const w = await req("POST", "/memory", { token: writer, body: { type: "fact", scope: sc, title, content, ...extra } });
  expect(w.status).toBe(201);
  return w.json.id as string;
};

// reflog 更新は waitUntil (テストでは fire-and-forget) なので行が現れるまで待つ
const statsOf = async (ids: string[], until: (rows: Array<typeof memoryRefStats.$inferSelect>) => boolean) => {
  for (let i = 0; i < 50; i++) {
    const rows = await db.select().from(memoryRefStats).where(inArray(memoryRefStats.memoryId, ids));
    if (until(rows)) return rows;
    await new Promise((r) => setTimeout(r, 50));
  }
  return db.select().from(memoryRefStats).where(inArray(memoryRefStats.memoryId, ids));
};

describe("POST /memory/search: rank_profile と根拠カード", () => {
  it("各結果に profile (6項目+説明) と card を付け、順位は類似度降順のまま", async () => {
    const t = await tokens();
    const sc = scope("rankprof");
    const a = await write(t.writer, sc, "灯台は岬の先にある", "白い灯台が夜に回る。", {
      evidence: [{ kind: "document", ref: "knowledge://memory_api/0004.md@04c83c95#s3", quote: "灯台" }],
    });
    await write(t.writer, sc, "港には漁船が並ぶ", "朝の市場で魚が売られる。");
    await write(t.writer, sc, "山の上に神社がある", "石段が三百段続く。");

    const r = await req("POST", "/memory/search", { token: t.reader, body: {
      scope: sc, q: "灯台は岬の先にある\n白い灯台が夜に回る。", limit: 3,
    }});
    expect(r.status).toBe(200);
    const res = r.json.results as any[];
    expect(res).toHaveLength(3);
    expect(res[0].id).toBe(a);
    const sims = res.map((x) => x.similarity);
    expect([...sims].sort((x, y) => y - x)).toEqual(sims);
    for (const x of res) {
      expect(Object.keys(x.profile)).toEqual(expect.arrayContaining(
        ["sim", "type", "reflog", "freshness", "granularityRanks", "activation", "explain"]));
      expect(x.profile.activation).toBeCloseTo(x.similarity, 6);
      expect(x.profile.sim).toBeCloseTo(x.similarity, 6);
      expect(x.card.rank_basis).toEqual(x.profile.explain);
    }
    expect(res[0].card.citation).toEqual({ status: "quoted", support: "unverified", items: 1 });
    expect(res[0].card.source.unique).toBe(true);
    expect(res[1].card.citation.status).toBe("none");
    expect(r.json.rank).toMatchObject({ weights: { w_sim: 1, w_type: 0, w_ref: 0, w_fresh: 0, w0: 0 } });
  });

  it("工具 memory_search でも profile と card が見える", async () => {
    const t = await tokens();
    const sc = scope("rankmcp");
    const id = await write(t.writer, sc, "工具経由の順位根拠", "MCP でも rank_profile が出る。");
    const r = await req("POST", "/mcp", { token: t.reader, body: {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "memory_search", arguments: { scope: sc, q: "工具経由の順位根拠\nMCP でも rank_profile が出る。" } },
    }});
    expect(r.status).toBe(200);
    const out = JSON.parse(r.json.result.content[0].text);
    expect(out.results[0].id).toBe(id);
    expect(out.results[0].profile.explain.dominant).toBe("sim");
    expect(out.results[0].card.source).toEqual({ refs: [], unique: false });
  });
});

describe("memory_ref_stats: reflog の統計量への畳み込み", () => {
  it("検索で返した id を増分更新し、同じ subject・同じ q の10分以内の反復は1回に畳む", async () => {
    const t = await tokens();
    const sc = scope("refstats");
    const a = await write(t.writer, sc, "蔵の鍵は二階の箪笥", "鍵束は赤い紐で括ってある。");
    const b = await write(t.writer, sc, "井戸は裏庭にある", "釣瓶は錆びている。");
    const q = "蔵の鍵は二階の箪笥\n鍵束は赤い紐で括ってある。";

    const r1 = await req("POST", "/memory/search", { token: t.reader, body: { scope: sc, q, limit: 2 } });
    expect(r1.status).toBe(200);
    const first = await statsOf([a, b], (rows) => rows.length === 2);
    expect(first).toHaveLength(2);
    for (const s of first) {
      expect(s.s1).toBeCloseTo(1, 10);
      expect(s.s7).toBeCloseTo(1, 10);
      expect(s.s30).toBeCloseTo(1, 10);
    }

    // 同一問いの即時反復: 畳まれて増えない
    await req("POST", "/memory/search", { token: t.reader, body: { scope: sc, q, limit: 2 } });
    await new Promise((r) => setTimeout(r, 300));
    const again = await db.select().from(memoryRefStats).where(eq(memoryRefStats.memoryId, a));
    expect(again[0].s1).toBeCloseTo(1, 10);

    // 別の問い: 強化される (減衰はほぼ0なので約2)
    await req("POST", "/memory/search", { token: t.reader, body: { scope: sc, q: "鍵はどこ", limit: 2 } });
    const third = await statsOf([a], (rows) => rows.length === 1 && rows[0].s1 > 1.5);
    expect(third[0].s1).toBeGreaterThan(1.9);
    expect(third[0].s30).toBeGreaterThan(1.99);

    // 次の検索では reflog 成分が正になる
    const r4 = await req("POST", "/memory/search", { token: t.reader, body: { scope: sc, q, limit: 1 } });
    expect(r4.json.results[0].profile.reflog).toBeGreaterThan(0);
  });

  it("訂正 (correct) で統計は0に戻る (条件付き強化の弱化側)", async () => {
    const t = await tokens();
    const sc = scope("refreset");
    const a = await write(t.writer, sc, "物置の脚立は銀色", "三段の脚立。");
    await req("POST", "/memory/search", { token: t.reader, body: { scope: sc, q: "脚立", limit: 1 } });
    const before = await statsOf([a], (rows) => rows.length === 1);
    expect(before).toHaveLength(1);

    const p = await req("PATCH", "/memory/" + a, { token: t.writer, body: { content: "四段の脚立。" } });
    expect(p.status).toBe(200);
    const after = await db.select().from(memoryRefStats).where(eq(memoryRefStats.memoryId, a));
    expect(after).toHaveLength(0);
  });
});

// ===== フェーズ2 (0004 §5 決定9・11, 2026-12-09) =====
describe("POST /memory/search: 粒度RRF融合と相対時刻の基準時注入", () => {
  it("section・fixed・タグ無しの3表を融合し、上位3件は各表の首位になる", async () => {
    const t = await tokens();
    const sc = scope("rrf");
    const q = "粒度融合の検査対象の節\n節の全文がここにある。";
    const sec = await write(t.writer, sc, "粒度融合の検査対象の節", "節の全文がここにある。", { tags: ["granularity:section"] });
    await write(t.writer, sc, "別の節A", "section の二番手。", { tags: ["granularity:section"] });
    await write(t.writer, sc, "別の節B", "section の三番手。", { tags: ["granularity:section"] });
    await write(t.writer, sc, "固定長片A", "fixed の一番手。", { tags: ["granularity:fixed"] });
    await write(t.writer, sc, "固定長片B", "fixed の二番手。", { tags: ["granularity:fixed"] });
    await write(t.writer, sc, "手書きの記憶", "タグ無しの一件。");

    const r = await req("POST", "/memory/search", { token: t.reader, body: { scope: sc, q, limit: 6 } });
    expect(r.status).toBe(200);
    const res = r.json.results as any[];
    expect(res).toHaveLength(6);
    expect(res[0].id).toBe(sec);
    expect(new Set(res.slice(0, 3).map((x) => x.profile.rrf.list))).toEqual(new Set(["section", "fixed", "untagged"]));
    for (const x of res.slice(0, 3)) expect(x.profile.rrf.rank).toBe(1);
    expect(res[0].profile.explain.order).toBe("rrf");
    expect(r.json.rank).toMatchObject({ basis: "composite-v1+rrf", rrf_k: 60 });
  });

  it("基準時 (as_of か現在) と問いの相対時刻の解釈を profile と応答に載せ、本文の相対時刻は書込時刻で解く", async () => {
    const t = await tokens();
    const sc = scope("reltime");
    await write(t.writer, sc, "昨日の打合せで索引方針を決めた", "先週の検証結果を受けた。");
    const asOf = "2027-01-06T03:00:00.000Z"; // JST 2027-01-06 (水) 12:00
    const r = await req("POST", "/memory/search", { token: t.reader, body: {
      scope: sc, q: "先週決めた索引方針", as_of: asOf, limit: 1,
    }});
    expect(r.status).toBe(200);
    expect(r.json.basetime).toBe(asOf);
    expect(r.json.relative_time).toEqual([{
      expr: "先週", unit: "week", from: "2026-12-27T15:00:00.000Z", to: "2027-01-03T15:00:00.000Z",
    }]);
    expect(r.json.results).toHaveLength(1);
    expect(r.json.results[0].profile.basetime).toBe(asOf);

    const r2 = await req("POST", "/memory/search", { token: t.reader, body: { scope: sc, q: "昨日の打合せ", limit: 1 } });
    const x = r2.json.results[0];
    expect(x.profile.basetime).toBe(r2.json.basetime);
    expect(x.profile.relative_time).toEqual(r2.json.relative_time);
    expect(x.card.relative_time.anchor).toBe(x.created_at);
    expect(x.card.relative_time.spans.map((s: any) => s.expr)).toEqual(["昨日", "先週"]);
  });
});

// ===== フェーズ3 (0004 §8 決定19, 2026-12-09): 空振りの書き直し第一段 =====
describe("POST /memory/search: 書き直し第一段 (QUERY_REWRITE)", () => {
  const withRewrite = async <T>(v: string | undefined, fn: () => Promise<T>): Promise<T> => {
    const prev = process.env.QUERY_REWRITE;
    if (v === undefined) delete process.env.QUERY_REWRITE; else process.env.QUERY_REWRITE = v;
    try { return await fn(); } finally {
      if (prev === undefined) delete process.env.QUERY_REWRITE; else process.env.QUERY_REWRITE = prev;
    }
  };

  // 0005 §2: 第二段 (QUERY_REWRITE_LLM) も同じ形で差し替える
  const withLlm = async <T>(v: string | undefined, fn: () => Promise<T>): Promise<T> => {
    const prev = process.env.QUERY_REWRITE_LLM;
    if (v === undefined) delete process.env.QUERY_REWRITE_LLM; else process.env.QUERY_REWRITE_LLM = v;
    try { return await fn(); } finally {
      if (prev === undefined) delete process.env.QUERY_REWRITE_LLM; else process.env.QUERY_REWRITE_LLM = prev;
    }
  };

  it("既定 (off) では発火せず、その旨を応答に載せる", async () => {
    const t = await tokens();
    const sc = scope("rw-off");
    await write(t.writer, sc, "書き直し検査の記憶", "既定では書き直さない。");
    const r = await withRewrite(undefined, () =>
      req("POST", "/memory/search", { token: t.reader, body: { scope: sc, q: "まったく別の問いはどうなっているか" } }));
    expect(r.status).toBe(200);
    expect(r.json.rewrite).toEqual({ enabled: false, triggered: false, reason: null, q: null, source: null, llm_q: null });
  });

  it("on で首位類似度がしきい値未満なら書き直して融合し、profile に印を付ける", async () => {
    const t = await tokens();
    const sc = scope("rw-on");
    await write(t.writer, sc, "書き直し検査の記憶", "低い類似度なら書き直す。");
    const r = await withRewrite("on", () =>
      req("POST", "/memory/search", { token: t.reader, body: { scope: sc, q: "索引方針はどうなっているか" } }));
    expect(r.status).toBe(200);
    expect(r.json.rewrite).toEqual({ enabled: true, triggered: true, reason: "low-similarity", q: "索引方針", source: "rule", llm_q: null });
    expect(r.json.results.length).toBeGreaterThan(0);
    expect(r.json.results[0].profile.rewrite).toMatchObject({ fused: true, source: "rule" });
  });

  it("on でも首位が十分に近ければ発火しない", async () => {
    const t = await tokens();
    const sc = scope("rw-hit");
    const id = await write(t.writer, sc, "完全一致の記憶", "書き直し不要。");
    const r = await withRewrite("on", () =>
      req("POST", "/memory/search", { token: t.reader, body: { scope: sc, q: "完全一致の記憶\n書き直し不要。" } }));
    expect(r.json.results[0].id).toBe(id);
    expect(r.json.rewrite).toEqual({ enabled: true, triggered: false, reason: null, q: null, source: null, llm_q: null });
  });

  it("第二段 (QUERY_REWRITE_LLM=on) でも REWRITE_LLM_* が未設定なら第一段だけが動く (0005 §2)", async () => {
    const t = await tokens();
    const sc = scope("rw-llm-unset");
    await write(t.writer, sc, "書き直し検査の記憶", "低い類似度なら書き直す。");
    const r = await withRewrite("on", () => withLlm("on", () =>
      req("POST", "/memory/search", { token: t.reader, body: { scope: sc, q: "索引方針はどうなっているか" } })));
    expect(r.status).toBe(200);
    expect(r.json.rewrite).toEqual({
      enabled: true, triggered: true, reason: "low-similarity", q: "索引方針", source: "rule", llm_q: null,
    });
    expect(r.json.results[0].profile.rewrite).toMatchObject({ fused: true, source: "rule" });
  });

  it("第二段の単独発火 (QUERY_REWRITE off + QUERY_REWRITE_LLM on) でも未設定なら何もしない", async () => {
    const t = await tokens();
    const sc = scope("rw-llm-solo");
    await write(t.writer, sc, "第二段単独の記憶", "設定が無ければ検索は素のまま。");
    const r = await withRewrite(undefined, () => withLlm("on", () =>
      req("POST", "/memory/search", { token: t.reader, body: { scope: sc, q: "まったく別の問いはどうなっているか" } })));
    expect(r.status).toBe(200);
    expect(r.json.rewrite).toEqual({
      enabled: true, triggered: false, reason: null, q: null, source: null, llm_q: null,
    });
  });
});

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 整理層と移行の配線 (0004 §6・§7, フェーズ4)。整理ジョブは提案を memory_ops に
// 記録するだけで memories を変えない。適用は admin が明示的に呼び、品質測定窓が
// pass の提案だけ (force で例外)。二重索引は memory_embeddings_next を別名で引く。
import { afterAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  buildNextIndex,
  db,
  isIdle,
  jobCursors,
  memories,
  memoryEmbeddingsNext,
  memoryOps,
  memorySalience,
  parseBody,
  referenceLogs,
  runConsolidationJob,
  SearchMemory,
  searchMemories,
} from "../../api/[...path]";
import { mockEmbedding } from "./embedding-mock";
import { closeDb, req, scope, tokens } from "./helpers";

afterAll(async () => {
  await closeDb();
});

const DAY = 86400_000;
type Sc = { type: "project"; id: string };

const write = async (writer: string, sc: Sc, title: string, content: string, extra: Record<string, unknown> = {}) => {
  const w = await req("POST", "/memory", { token: writer, body: { type: "fact", scope: sc, title, content, ...extra } });
  expect(w.status).toBe(201);
  return w.json.id as string;
};

const opsOf = async (ids: string[]) =>
  db.select().from(memoryOps).where(inArray(memoryOps.memoryId, ids));

describe("整理ジョブ: 提案の生成 (memories は変えない)", () => {
  it("統合: 同じ scope の cos≧0.95 の組は古い方を expire する提案。同節2粒度ペアは除く", async () => {
    const t = await tokens();
    const sc = scope("cons-dup");
    const a = await write(t.writer, sc, "重複する記憶", "同じ本文。");
    const b = await write(t.writer, sc, "重複する記憶", "同じ本文。", { confirm: true });
    const ev = [{ kind: "document", ref: "knowledge://t/f@v#s9" }];
    const s1 = await write(t.writer, sc, "投入の節", "節の本文。", { tags: ["knowledge-ingest", "granularity:section"], evidence: ev });
    const s2 = await write(t.writer, sc, "投入の節", "節の本文。", { tags: ["knowledge-ingest", "granularity:fixed"], evidence: ev, confirm: true });
    await db.update(memories).set({ createdAt: new Date(Date.now() - DAY) }).where(eq(memories.id, a));

    const r = await runConsolidationJob({ scope: sc });
    expect(r.done).toBe(true);
    const ops = await opsOf([a, b, s1, s2]);
    const cons = ops.filter((o) => o.kind === "consolidate");
    expect(cons).toHaveLength(1);
    expect(cons[0]).toMatchObject({ memoryId: a, partnerId: b, status: "proposed", window: null });
    // memories は無変更
    const [ra] = await db.select().from(memories).where(eq(memories.id, a));
    expect(ra.status).toBe("active");
    // 二度回しても提案は重複しない
    await runConsolidationJob({ scope: sc });
    expect((await opsOf([a])).filter((o) => o.kind === "consolidate")).toHaveLength(1);
  });

  it("層昇格: 源の一意復元・30日経過・訂正なしの provisional を verified へ上げる提案", async () => {
    const t = await tokens();
    const sc = scope("cons-promo");
    const old = await write(t.writer, sc, "古くて根拠のある記憶", "根拠は版付きの knowledge。", {
      evidence: [{ kind: "document", ref: "knowledge://t/f@v1#s1", quote: "根拠" }],
    });
    const fresh = await write(t.writer, sc, "新しい根拠のある記憶", "まだ30日経っていない。", {
      evidence: [{ kind: "document", ref: "knowledge://t/f@v1#s2" }],
    });
    await db.update(memories).set({ createdAt: new Date(Date.now() - 40 * DAY) }).where(eq(memories.id, old));
    await runConsolidationJob({ scope: sc });
    const ops = await opsOf([old, fresh]);
    expect(ops.filter((o) => o.kind === "promote").map((o) => o.memoryId)).toEqual([old]);
  });

  it("忘却: 基底活性の下位10%で顕著度が床未満のものを休眠へ降格する提案", async () => {
    const t = await tokens();
    const sc = scope("cons-demote");
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) ids.push(await write(t.writer, sc, "忘却検査の記憶" + i, "本文" + i));
    await db.update(memories).set({ updatedAt: new Date(Date.now() - 730 * DAY) }).where(eq(memories.id, ids[3]));
    await runConsolidationJob({ scope: sc });
    const ops = await opsOf(ids);
    expect(ops.filter((o) => o.kind === "demote").map((o) => o.memoryId)).toEqual([ids[3]]);
    // 顕著度は採点器の版付きで記録される
    const sal = await db.select().from(memorySalience).where(inArray(memorySalience.memoryId, ids));
    expect(sal).toHaveLength(10);
    expect(sal.every((s) => s.scorer === "stat-v1" && s.score >= 0 && s.score <= 1)).toBe(true);
  });

  it("書込時にも顕著度を採点する", async () => {
    const t = await tokens();
    const id = await write(t.writer, scope("cons-sal"), "書込時採点", "書いた直後に採点される。");
    let rows: Array<typeof memorySalience.$inferSelect> = [];
    for (let i = 0; i < 50 && rows.length === 0; i++) {
      rows = await db.select().from(memorySalience).where(eq(memorySalience.memoryId, id));
      if (rows.length === 0) await new Promise((r) => setTimeout(r, 50));
    }
    expect(rows).toHaveLength(1);
  });
});

describe("適用の関門と admin の口", () => {
  const setup = async () => {
    const t = await tokens();
    const sc = scope("cons-apply-" + Math.random().toString(36).slice(2, 6));
    const a = await write(t.writer, sc, "適用検査の重複", "同じ。");
    const b = await write(t.writer, sc, "適用検査の重複", "同じ。", { confirm: true });
    await db.update(memories).set({ createdAt: new Date(Date.now() - DAY) }).where(eq(memories.id, a));
    await runConsolidationJob({ scope: sc });
    const [op] = (await opsOf([a])).filter((o) => o.kind === "consolidate");
    return { t, a, b, op };
  };

  it("一覧は admin のみ。窓が未評価の提案の適用は 409、force なら適用され古い方が expire", async () => {
    const { t, a, b, op } = await setup();
    // 権限不足は既存の契約どおり 401 (requireRole)
    expect((await req("GET", "/admin/ops?status=proposed", { token: t.writer })).status).toBe(401);
    const list = await req("GET", "/admin/ops?status=proposed", { token: t.admin });
    expect(list.status).toBe(200);
    expect(list.json.ops.map((o: any) => o.id)).toContain(op.id);

    const r1 = await req("POST", "/admin/ops/" + op.id + "/apply", { token: t.admin, body: {} });
    expect(r1.status).toBe(409);
    expect(r1.json.subtype).toBe("window-not-passed");

    const r2 = await req("POST", "/admin/ops/" + op.id + "/apply", { token: t.admin, body: { force: true } });
    expect(r2.status).toBe(200);
    expect(r2.json.status).toBe("applied");
    const g = await req("GET", "/memory/" + a, { token: t.reader });
    expect(g.json.status).toBe("expired");
    const h = await req("GET", "/memory/" + a + "/history", { token: t.reader });
    expect(JSON.stringify(h.json)).toContain(b);
    // 二度目の適用は 409
    expect((await req("POST", "/admin/ops/" + op.id + "/apply", { token: t.admin, body: { force: true } })).status).toBe(409);
  });

  it("窓が pass なら force なしで適用でき、dismiss は提案を退ける", async () => {
    const { t, op } = await setup();
    await db.update(memoryOps).set({ window: "pass" }).where(eq(memoryOps.id, op.id));
    expect((await req("POST", "/admin/ops/" + op.id + "/apply", { token: t.admin, body: {} })).status).toBe(200);

    const s2 = await setup();
    const d = await req("POST", "/admin/ops/" + s2.op.id + "/dismiss", { token: s2.t.admin, body: {} });
    expect(d.status).toBe(200);
    expect(d.json.status).toBe("dismissed");
  });
});

describe("待機時間発火 (/cron/consolidate)", () => {
  it("CRON_SECRET が無ければ 401", async () => {
    expect((await req("POST", "/cron/consolidate")).status).toBe(401);
  });
  it("最終アクセスから10分経っていなければ busy で走らない", async () => {
    await db.insert(referenceLogs).values({ kind: "search", subject: "t", scopeType: "project", scopeId: "x", query: "q", resultCount: 0 });
    const r = await req("POST", "/cron/consolidate", { headers: { authorization: "Bearer " + process.env.CRON_SECRET } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ran: false, reason: "busy" });
  });
  it("isIdle は最終の参照ログからの経過で判定する", async () => {
    expect(await isIdle(new Date(Date.now() + 11 * 60_000))).toBe(true);
    expect(await isIdle(new Date())).toBe(false);
  });
});

describe("二重索引 (決定15): memory_embeddings_next を別名で引く", () => {
  it("dry-run は件数だけ、write で next 索引を作り、index=next の検索は next 索引の行だけを引く", async () => {
    const t = await tokens();
    const sc = scope("next-idx");
    const a = await write(t.writer, sc, "次索引の記憶A", "A の本文。");
    const b = await write(t.writer, sc, "次索引の記憶B", "B の本文。");
    const prev = process.env.EMBEDDING_MODEL_NEXT;
    process.env.EMBEDDING_MODEL_NEXT = "mock-next";
    try {
      const dry = await buildNextIndex({ model: "mock-next", write: false, scope: sc });
      expect(dry).toMatchObject({ model: "mock-next", total: 2, missing: 2, embedded: 0 });
      const wr = await buildNextIndex({ model: "mock-next", write: true, scope: sc });
      expect(wr).toMatchObject({ total: 2, missing: 2, embedded: 2 });
      const again = await buildNextIndex({ model: "mock-next", write: true, scope: sc });
      expect(again).toMatchObject({ missing: 0, embedded: 0 });
      // b の next 行を消すと index=next では引けない
      await db.delete(memoryEmbeddingsNext).where(and(eq(memoryEmbeddingsNext.memoryId, b)));
      const p = parseBody(SearchMemory)({ scope: sc, q: "次索引の記憶A\nA の本文。", limit: 5 });
      if (!p.success) throw new Error("parse");
      const next = await searchMemories(p.data, { index: "next" });
      expect(next.index).toBe("next");
      expect(next.results.map((r) => r.id)).toEqual([a]);
      expect(next.results[0].similarity).toBeCloseTo(1, 6);
      const prim = await searchMemories(p.data);
      expect(prim.index).toBe("primary");
      expect(prim.results.map((r) => r.id).sort()).toEqual([a, b].sort());
      // next 行の埋め込みは next モデルで作られている (モックは同じ値を返す)。
      // 次索引の列は halfvec(2560) (0005 決定15) なので、embedNext は既定で
      // dimensions=2560 を乗せ、モックも 2560 次元で返す。読み取りは fp16 の
      // 丸めを含むため、比較は小数3桁までで許す。
      const [row] = await db.select().from(memoryEmbeddingsNext).where(eq(memoryEmbeddingsNext.memoryId, a));
      expect(row.model).toBe("mock-next");
      expect(row.embedding).toEqual(mockEmbedding("次索引の記憶A\nA の本文。", 2560).map((x) => expect.closeTo(x, 3)));
    } finally {
      if (prev === undefined) delete process.env.EMBEDDING_MODEL_NEXT; else process.env.EMBEDDING_MODEL_NEXT = prev;
    }
  });
  it("EMBEDDING_MODEL_NEXT が無ければ index=next の検索は明示的に失敗する", async () => {
    const prev = process.env.EMBEDDING_MODEL_NEXT;
    delete process.env.EMBEDDING_MODEL_NEXT;
    try {
      const p = parseBody(SearchMemory)({ scope: scope("next-none"), q: "x" });
      if (!p.success) throw new Error("parse");
      await expect(searchMemories(p.data, { index: "next" })).rejects.toThrow(/EMBEDDING_MODEL_NEXT/);
    } finally {
      if (prev !== undefined) process.env.EMBEDDING_MODEL_NEXT = prev;
    }
  });
});

describe("整理ジョブ: 中断と続きの位置 (job_cursors)", () => {
  it("中断時に cursor を書く。区切りに NUL を含んではならない (PG の text は 0x00 を拒む)", async () => {
    const t = await tokens();
    const a = scope("cons-cur-a");
    const b = scope("cons-cur-b");
    await write(t.writer, a, "中断検査A", "A の本文。");
    await write(t.writer, b, "中断検査B", "B の本文。");
    // 前回実行の cursor が残っていれば掃除する (この検査は先頭から走る前提)
    await db.delete(jobCursors).where(eq(jobCursors.name, "consolidate"));
    // budget 0 で必ず最初の scope の後で中断する
    const r = await runConsolidationJob({ budgetMs: 0 });
    expect(r.done).toBe(false);
    expect(r.cursor).not.toBeNull();
    expect(r.cursor).not.toContain("\u0000");
    const [row] = await db.select().from(jobCursors).where(eq(jobCursors.name, "consolidate"));
    expect(row.cursor).toBe(r.cursor);
    // 次回は続きの位置から再開する
    const r2 = await runConsolidationJob({ budgetMs: 0 });
    expect(r2.cursor).not.toBe(r.cursor);
  });
});

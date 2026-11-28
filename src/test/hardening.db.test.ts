// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// M04 (2026-11-23): 運用ハードニング N-1〜N-6 の不変条件検査。
// forks pool なので env 差し替えはこのファイル内に閉じる (常に finally で戻す)。
import { afterAll, describe, expect, it } from "vitest";
import { eq, lt } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import {
  db,
  embed,
  idempotencyKeys,
  ratelimits,
  referenceLogs,
  ttlSweep,
} from "../../api/[...path]";
import { closeDb, freshToken, req, RUN, scope, tokens } from "./helpers";

afterAll(async () => {
  await closeDb();
});

// z.string().uuid() は16進のみを許すので、idは正規の乱数UUIDを使う
const uuid = () => randomUUID();

describe("N-5: 明示ID重複は 409 duplicate-id", () => {
  it("同一 id で2回 POST すると 2回目は 409 (素の500にならない)", async () => {
    const t = await tokens();
    const id = uuid();
    const body = {
      id,
      type: "fact",
      scope: scope("n5"),
      title: "明示ID検査の事実",
      content: "N-5: 明示id指定の重複が素の500にならないことを確認する本文。",
    };
    const r1 = await req("POST", "/memory", { token: t.writer, body });
    expect(r1.status).toBe(201);
    expect(r1.json?.id).toBe(id);
    const r2 = await req("POST", "/memory", { token: t.writer, body });
    expect(r2.status).toBe(409);
    expect(r2.json?.subtype).toBe("duplicate-id");
    expect(r2.json?.candidates).toEqual([]);
  });
});

describe("N-2: 検索にも専用レート制限", () => {
  it("READ_RATE_LIMIT_PER_HOUR=1 のトークンで2回目の検索は 429", async () => {
    const tok = await freshToken("n2", "read");
    const prev = process.env.READ_RATE_LIMIT_PER_HOUR;
    process.env.READ_RATE_LIMIT_PER_HOUR = "1";
    const body = { scope: scope("n2"), q: "レート制限検査", limit: 1 };
    try {
      const r1 = await req("POST", "/memory/search", { token: tok, body });
      expect(r1.status).toBe(200);
      const r2 = await req("POST", "/memory/search", { token: tok, body });
      expect(r2.status).toBe(429);
      expect(r2.json?.title).toBe("rate-limit");
    } finally {
      if (prev === undefined) delete process.env.READ_RATE_LIMIT_PER_HOUR;
      else process.env.READ_RATE_LIMIT_PER_HOUR = prev;
    }
  });
});

describe("N-1: ttlSweep が補助表も清掃する", () => {
  it("期限切れの ratelimits / idempotency_keys / reference_logs が消える", async () => {
    const mark = "test-" + RUN;
    const old = (ms: number) => new Date(Date.now() - ms);
    // しきい値ギリギリではなく明確に古い行を直接仕込む
    await db.insert(ratelimits).values({
      subject: mark + "-rl",
      windowStart: old(3 * 3600_000), // しきい値 2h より古い
      count: 5,
    });
    await db.insert(idempotencyKeys).values({
      key: mark + "-ik",
      response: { x: 1 },
      createdAt: old(8 * 86400_000), // しきい値 7d より古い
    });
    await db.insert(referenceLogs).values({
      kind: "search",
      subject: mark + "-ref",
      scopeType: "project",
      scopeId: mark,
      query: "清掃検査",
      resultCount: 0,
      createdAt: old(61 * 86400_000), // しきい値 60d より古い
    });

    const expired = await ttlSweep();
    expect(typeof expired).toBe("number");

    const [rl] = await db.select().from(ratelimits)
      .where(eq(ratelimits.subject, mark + "-rl"));
    const [ik] = await db.select().from(idempotencyKeys)
      .where(eq(idempotencyKeys.key, mark + "-ik"));
    const [ref] = await db.select().from(referenceLogs)
      .where(eq(referenceLogs.subject, mark + "-ref"));
    expect(rl).toBeUndefined();
    expect(ik).toBeUndefined();
    expect(ref).toBeUndefined();
  });

  it("しきい値内の行は残る (過剰清掃しない)", async () => {
    const mark = "test-" + RUN;
    await db.insert(referenceLogs).values({
      kind: "search",
      subject: mark + "-fresh",
      scopeType: "project",
      scopeId: mark,
      query: "清掃されない検査",
      resultCount: 0,
      createdAt: new Date(Date.now() - 3600_000), // 1h 前: 60d 内
    });
    await ttlSweep();
    const [ref] = await db.select().from(referenceLogs)
      .where(eq(referenceLogs.subject, mark + "-fresh"));
    expect(ref).toBeDefined();
    // 次の清掃で捨てる (自身の残骸を掃かない)
    await db.delete(referenceLogs)
      .where(lt(referenceLogs.createdAt, new Date(Date.now() - 61 * 86400_000)));
  });
});

describe("N-6: 埋め込みはタイムアウト窓で必ず返る", () => {
  it("EMBEDDING_TIMEOUT_MS を過ぎると embed が reject する (ハングしない)", async () => {
    const server: Server = createServer((_req, res) => {
      setTimeout(() => res.end("{}"), 300);
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
    const addr = server.address();
    if (typeof addr !== "object" || addr === null) throw new Error("listen 失敗");
    const saved = {
      base: process.env.EMBEDDING_BASE_URL,
      timeout: process.env.EMBEDDING_TIMEOUT_MS,
    };
    process.env.EMBEDDING_BASE_URL = "http://127.0.0.1:" + addr.port;
    process.env.EMBEDDING_TIMEOUT_MS = "50";
    try {
      await expect(embed("遅い埋め込みサーバへの文")).rejects.toThrow();
    } finally {
      // envは必ず戻す (以後の検査がモックに向く)
      if (saved.base === undefined) delete process.env.EMBEDDING_BASE_URL;
      else process.env.EMBEDDING_BASE_URL = saved.base;
      if (saved.timeout === undefined) delete process.env.EMBEDDING_TIMEOUT_MS;
      else process.env.EMBEDDING_TIMEOUT_MS = saved.timeout;
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  });
});

describe("P7: audit-export 応答は6週判定の3指標を載せる", () => {
  it("metrics は writes_7d / reads_7d / zero_rate_7d を直近7日窓で返す", async () => {
    // 7日窓に確実に1件載る write を直置きする (reference_logs の清掃は60日窓)
    await db.insert(referenceLogs).values({
      kind: "write",
      subject: "test-" + RUN,
      scopeType: "project",
      scopeId: "test-" + RUN,
    });
    const res = await req("GET", "/cron/audit-export", {
      headers: { authorization: "Bearer cron-test-secret" },
    });
    expect(res.status).toBe(200);
    expect(typeof res.json.exported).toBe("number");
    const m = res.json.metrics;
    expect(m).not.toBeNull();
    expect(m.writes_7d).toBeGreaterThanOrEqual(1);
    expect(m.reads_7d).toBeGreaterThanOrEqual(0);
    expect(m.zero_rate_7d === null || typeof m.zero_rate_7d === "number").toBe(true);
  });
});

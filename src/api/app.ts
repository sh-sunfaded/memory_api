// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { eq, sql } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { Hono } from "hono";
import { db } from "../db";
import { idempotencyKeys, memories, referenceLogs } from "../db/schema";
import { handleGithubIssue, verifyGithubSignature } from "../bots/github";
import { handleSlack, verifySlackSignature } from "../bots/slack";
import { auditExport } from "../cron/audit-export";
import { ttlSweep } from "../cron/ttl-sweep";
import { type Env, requireAdmin, requireRead, requireWrite } from "../lib/auth";
import { ApiError, ConflictError } from "../lib/errors";
import { buildContext, correctMemory, createMemory, deleteMemory, memView, searchMemories } from "../lib/memories";
import { checkAndIncr } from "../lib/ratelimit";
import { ContextQuery, CorrectMemory, SearchMemory, WriteMemory } from "../lib/zod";

export const app = new Hono<Env>();

function problem(c: any, status: number, type: string, detail?: unknown) {
  return c.json({
    type: "https://memory.example/errors/" + type,
    title: type,
    status,
    detail: detail ?? null,
  }, status);
}

function conflictOrError(c: any, e: unknown) {
  if (e instanceof ConflictError) {
    return c.json({
      type: "https://memory.example/errors/similar-memories",
      title: "similar memories exist",
      status: 409,
      detail: "近い記憶が既に存在する。supersedes か confirm を使うか、内容を変えて再提出せよ (§5.1)",
      subtype: e.subtype,
      candidates: e.candidates,
    }, 409);
  }
  if (e instanceof ApiError) return problem(c, e.status, e.type, String(e.message));
  console.error("unhandled:", e);
  return problem(c, 500, "internal");
}

// 参照ログ（会計層の種）。応答を遅らせないよう waitUntil に載せる
function reflog(c: any, kind: string, subject: string, scopeType: string, scopeId: string, query: string | null, resultCount: number) {
  const p = db.insert(referenceLogs).values({
    kind, subject, scopeType, scopeId, query, resultCount,
  }).then(() => {}, () => {});
  try { c.executionCtx.waitUntil(p); } catch { /* vercel dev 外では握り潰す */ }
}

// --- 基礎 ---
app.get("/healthz", async (c) => {
  await db.execute(sql`SELECT 1`);
  return c.json({ status: "ok" });
});

// --- 診断: env変数の「有無」だけ返す(値は返さない)。検収が済んだら削る ---
app.get("/envcheck", (c) => {
  const names = [
    "DATABASE_URL", "EMBEDDING_BASE_URL", "EMBEDDING_API_KEY", "EMBEDDING_MODEL",
    "CRON_SECRET", "GITHUB_WEBHOOK_SECRET", "GITHUB_TOKEN",
    "SLACK_SIGNING_SECRET", "SLACK_BOT_TOKEN",
    "DEFAULT_SCOPE_TYPE", "DEFAULT_SCOPE_ID", "SIM_THRESHOLD", "RATE_LIMIT_PER_HOUR",
  ];
  const present: Record<string, boolean> = {};
  for (const n of names) present[n] = (process.env[n] ?? "").length > 0;
  return c.json({ present, node: process.version, region: process.env.AWS_REGION ?? null });
});

app.onError((e, c) => conflictOrError(c, c.error ?? e));

// --- 書込（§5.1: 409摩擦 / 冪等 / レート制限） ---
app.post("/memory", requireWrite, async (c) => {
  const token = c.get("token");
  const idem = c.req.header("idempotency-key");
  if (idem) {
    const [cached] = await db.select().from(idempotencyKeys)
      .where(eq(idempotencyKeys.key, idem)).limit(1);
    if (cached) return c.json(cached.response, 201);
  }
  const parsed = WriteMemory.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return problem(c, 400, "validation", parsed.error.issues);
  const rate = await checkAndIncr(token.name, Number(process.env.RATE_LIMIT_PER_HOUR ?? "60"));
  if (!rate.allowed) return problem(c, 429, "rate-limit", "write rate exceeded");

  try {
    const row = await createMemory(parsed.data, "token:" + token.name);
    if (idem) await db.insert(idempotencyKeys).values({ key: idem, response: memView(row) });
    reflog(c, "write", token.name, row.scopeType, row.scopeId, parsed.data.title, 1);
    return c.json(memView(row), 201);
  } catch (e) {
    return conflictOrError(c, e);
  }
});

// --- 検索（§5.2） ---
app.post("/memory/search", requireRead, async (c) => {
  const token = c.get("token");
  const parsed = SearchMemory.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return problem(c, 400, "validation", parsed.error.issues);
  const result = await searchMemories(parsed.data);
  reflog(c, "search", token.name, parsed.data.scope.type, parsed.data.scope.id, parsed.data.q, result.results.length);
  return c.json(result);
});

// --- 前提の要約（§5.2） ---
app.get("/memory/context", requireRead, async (c) => {
  const token = c.get("token");
  const parsed = ContextQuery.safeParse({
    scope: {
      type: c.req.query("scope_type") ?? process.env.DEFAULT_SCOPE_TYPE ?? "project",
      id: c.req.query("scope_id") ?? process.env.DEFAULT_SCOPE_ID ?? "memory_api",
    },
    max_items: Number(c.req.query("max_items") ?? 20),
  });
  if (!parsed.success) return problem(c, 400, "validation", parsed.error.issues);
  const ctx = await buildContext(parsed.data.scope, parsed.data.max_items);
  reflog(c, "context", token.name, parsed.data.scope.type, parsed.data.scope.id, null,
    ctx.constraints.length + ctx.decisions.length);
  return c.json(ctx);
});

app.get("/memory/:id", requireRead, async (c) => {
  const [row] = await db.select().from(memories)
    .where(eq(memories.id, c.req.param("id"))).limit(1);
  if (!row) return problem(c, 404, "not-found");
  return c.json(memView(row));
});

// --- 訂正（§3.2: snapshotを残す） ---
app.patch("/memory/:id", requireWrite, async (c) => {
  const token = c.get("token");
  const parsed = CorrectMemory.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return problem(c, 400, "validation", parsed.error.issues);
  try {
    const row = await correctMemory(c.req.param("id"), parsed.data, "token:" + token.name);
    return c.json(memView(row));
  } catch (e) {
    return conflictOrError(c, e);
  }
});

// --- 削除: admin=人間のみ（§5.1 権限3分離） ---
app.delete("/memory/:id", requireAdmin, async (c) => {
  const token = c.get("token");
  try {
    await deleteMemory(c.req.param("id"), "token:" + token.name);
    return c.body(null, 204);
  } catch (e) {
    return conflictOrError(c, e);
  }
});

// --- cron（Vercel は GET で叩く; Authorization: Bearer CRON_SECRET） ---
const cronGuard = createMiddleware<Env>(async (c, next) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || c.req.header("authorization") !== "Bearer " + secret) {
    return c.json({ title: "unauthorized" }, 401);
  }
  await next();
});
app.get("/cron/ttl-sweep", cronGuard, async (c) => c.json({ expired: await ttlSweep() }));
app.post("/cron/ttl-sweep", cronGuard, async (c) => c.json({ expired: await ttlSweep() }));
app.get("/cron/audit-export", cronGuard, async (c) => c.json({ exported: await auditExport() }));
app.post("/cron/audit-export", cronGuard, async (c) => c.json({ exported: await auditExport() }));

// --- 書き口: GitHub issue → 記憶（同期bot, §4） ---
app.post("/hooks/github", async (c) => {
  const raw = await c.req.raw.clone().text();
  if (!verifyGithubSignature(raw, c.req.header("x-hub-signature-256"))) {
    return c.json({ title: "unauthorized" }, 401);
  }
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return c.json({ title: "bad payload" }, 400); }
  const out = await handleGithubIssue(payload).catch((e) => ({ ok: false, error: String(e) }));
  return c.json(out);
});

// --- 人間の読み口: Slack /why（§4） ---
app.post("/hooks/slack", async (c) => {
  const raw = await c.req.raw.clone().text();
  if (!verifySlackSignature(raw, c.req.header("x-slack-signature"), c.req.header("x-slack-request-timestamp"))) {
    return c.json({ title: "unauthorized" }, 401);
  }
  return c.json(await handleSlack(raw));
});

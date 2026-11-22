// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 診断canary: 段階的importで犯人を特定する(検収後に削除)
export default async function handler(req: any, res: any) {
  const steps: Record<string, string> = {};
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try { await fn(); steps[name] = "ok"; }
    catch (e: any) { steps[name] = String(e?.stack ?? e).split("\n").slice(0, 3).join(" | "); }
  };

  await step("hono", async () => {
    const { Hono } = await import("hono");
    const h = new Hono(); h.get("/x", (c) => c.text("x"));
  });
  await step("postgres", async () => {
    const m = await import("postgres");
    m.default("postgres://u:p@localhost:5432/db", { max: 1 });
  });
  await step("drizzle", async () => {
    await import("drizzle-orm/postgres-js");
  });
  await step("pg-core-schema", async () => {
    await import("../src/db/schema");
  });
  await step("zod-validators", async () => {
    const z = await import("../src/lib/zod");
    if (!z.WriteMemory || !z.SearchMemory) throw new Error("zod exports missing");
  });
  await step("db-lazy", async () => {
    const d = await import("../src/db");
    if (typeof d.db.select !== "function") throw new Error("db proxy broken");
  });
  await step("libs", async () => {
    await import("../src/lib/auth");
    await import("../src/lib/embedding");
    await import("../src/lib/ratelimit");
    await import("../src/lib/memories");
  });
  await step("bots-crons", async () => {
    await import("../src/bots/github");
    await import("../src/bots/slack");
    await import("../src/cron/ttl-sweep");
    await import("../src/cron/audit-export");
  });
  await step("app-full", async () => {
    const a = await import("../src/api/app");
    if (!a.app) throw new Error("no app export");
  });

  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ steps, node: process.version }, null, 2));
}
export const config = { runtime: "nodejs" };

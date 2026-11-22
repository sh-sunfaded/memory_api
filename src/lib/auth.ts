// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import type { Context } from "hono";
import { db } from "../db";
import { apiTokens, type ApiTokenRow } from "../db/schema";

export type Env = { Variables: { token: ApiTokenRow } };

export function hashToken(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

const RANK = { read: 1, write: 2, admin: 3 } as const;
export type RoleT = keyof typeof RANK;

async function authByHeader(c: Context<Env>): Promise<ApiTokenRow | null> {
  const h = c.req.header("authorization") ?? "";
  const secret = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (!secret) return null;
  const [row] = await db.select().from(apiTokens)
    .where(eq(apiTokens.tokenHash, hashToken(secret))).limit(1);
  return row ?? null;
}

export function requireRole(min: RoleT) {
  return createMiddleware<Env>(async (c, next) => {
    const row = await authByHeader(c);
    if (!row || RANK[row.role] < RANK[min]) {
      return c.json({ title: "unauthorized" }, 401);
    }
    c.set("token", row);
    await next();
  });
}
export const requireRead = requireRole("read");
export const requireWrite = requireRole("write");
export const requireAdmin = requireRole("admin");

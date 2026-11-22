// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { and, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import type { MemoryRow } from "../db/schema";
import { ConflictError } from "./errors";
import { embed } from "./embedding";
import { similarActives } from "./guard";
import type { CorrectInput, SearchInput, WriteMemoryInput } from "./zod";
import { db } from "../db";
import { memories, memoryRevisions, type MemoryRow } from "../db/schema";

export function simThreshold(): number {
  return Number(process.env.SIM_THRESHOLD ?? "0.85");
}

function snapshot(row: MemoryRow): unknown {
  return JSON.parse(JSON.stringify(row));
}

// API応答の姿（embedding は出さない, §5.1）
export function memView(row: MemoryRow) {
  return {
    id: row.id,
    type: row.type,
    scope: { type: row.scopeType, id: row.scopeId },
    title: row.title,
    content: row.content,
    reason: row.reason,
    evidence: row.evidence,
    trust: row.trust,
    status: row.status,
    supersedes: row.supersedes ?? null,
    tags: row.tags,
    valid_from: row.validFrom?.toISOString() ?? null,
    expires_at: row.expiresAt?.toISOString() ?? null,
    created_by: row.createdBy,
    approved_by: row.approvedBy,
    revision: row.revision,
    est_tokens: Math.ceil((row.title.length + row.content.length) / 2.2),
  };
}

// --- 書込: 埋め込み → 近傍検査 → tx で supersede+insert（§5.1/§12.4） ---
export async function createMemory(
  input: WriteMemoryInput,
  createdBy: string,
  trust: "verified" | "provisional" | "external" = "provisional",
): Promise<MemoryRow> {
  const { embedding, model } = await embed(input.title + "\n" + input.content);

  if (!input.confirm && !input.supersedes) {
    const candidates = await similarActives(input.scope, embedding, simThreshold());
    if (candidates.length > 0) {
      throw new ConflictError("similar-actives", candidates);
    }
  }

  const expiresAt = input.ttl_days
    ? new Date(Date.now() + input.ttl_days * 86400000)
    : null;

  return db.transaction(async (tx) => {
    if (input.supersedes) {
      const [old] = await tx.select().from(memories)
        .where(and(eq(memories.id, input.supersedes), eq(memories.status, "active")))
        .limit(1);
      if (!old) {
        throw new ConflictError("supersedes-target-not-active",
          [], "supersedes 対象が active でない");
      }
      await tx.update(memories)
        .set({ status: "superseded", updatedAt: new Date() })
        .where(eq(memories.id, old.id));
      await tx.insert(memoryRevisions).values({
        memoryId: old.id,
        revision: old.revision,
        snapshot: snapshot(old) as object,
        event: "supersede",
        changedBy: createdBy,
        changedAt: new Date(),
        note: "superseded by: " + (input.title ?? ""),
      });
    }

    const [row] = await tx.insert(memories).values({
      ...(input.id ? { id: input.id } : {}),
      type: input.type,
      scopeType: input.scope.type,
      scopeId: input.scope.id,
      title: input.title,
      content: input.content,
      reason: input.reason ?? null,
      evidence: input.evidence ?? [],
      embedding,
      embeddingModel: model,
      trust,
      supersedes: input.supersedes ?? null,
      tags: input.tags ?? [],
      expiresAt,
      createdBy,
    }).returning();
    return row;
  });
}

// --- 訂正: snapshot を残して revision+1（§3.2/§5.1） ---
export async function correctMemory(
  id: string,
  patch: CorrectInput,
  changedBy: string,
): Promise<MemoryRow> {
  return db.transaction(async (tx) => {
    const [old] = await tx.select().from(memories)
      .where(and(eq(memories.id, id), eq(memories.status, "active"))).limit(1);
    if (!old) throw new ConflictError("target-not-active", [], "対象が active でない");

    await tx.insert(memoryRevisions).values({
      memoryId: old.id,
      revision: old.revision,
      snapshot: snapshot(old) as object,
      event: "correct",
      changedBy,
      changedAt: new Date(),
      note: patch.note ?? null,
    });

    const nextEmbedding = patch.content
      ? (await embed(old.title + "\n" + patch.content))
      : null;

    const [row] = await tx.update(memories).set({
      title: patch.title ?? old.title,
      content: patch.content ?? old.content,
      reason: patch.reason === undefined ? old.reason : patch.reason,
      evidence: patch.evidence ?? old.evidence,
      embedding: nextEmbedding?.embedding ?? old.embedding,
      embeddingModel: nextEmbedding?.model ?? old.embeddingModel,
      expiresAt: patch.ttl_days === undefined
        ? old.expiresAt
        : patch.ttl_days === null
          ? null
          : new Date(Date.now() + patch.ttl_days * 86400000),
      revision: old.revision + 1,
      updatedAt: new Date(),
    }).where(eq(memories.id, id)).returning();
    return row;
  });
}

// --- 削除: 論理削除 + snapshot（§3.2） ---
export async function deleteMemory(id: string, changedBy: string): Promise<MemoryRow> {
  return db.transaction(async (tx) => {
    const [old] = await tx.select().from(memories).where(eq(memories.id, id)).limit(1);
    if (!old) throw new ConflictError("target-missing", [], "対象が無い");

    await tx.insert(memoryRevisions).values({
      memoryId: old.id,
      revision: old.revision,
      snapshot: snapshot(old) as object,
      event: "delete",
      changedBy,
      changedAt: new Date(),
    });
    const [row] = await tx.update(memories)
      .set({ status: "deleted", updatedAt: new Date() })
      .where(eq(memories.id, id)).returning();
    return row;
  });
}

// --- 検索: semantic 近傍（§5.2） ---
export async function searchMemories(p: SearchInput) {
  const { embedding: vec, model } = await embed(p.q);
  const vecJson = JSON.stringify(vec);
  const conds = [
    eq(memories.status, "active"),
    isNotNull(memories.embedding),
    eq(memories.scopeType, p.scope.type),
    eq(memories.scopeId, p.scope.id),
    inArray(memories.trust, p.trust),
    p.types && p.types.length > 0 ? inArray(memories.type, p.types) : undefined,
    p.as_of ? lte(memories.validFrom, new Date(p.as_of)) : undefined,
  ].filter(Boolean);
  const rows = await db.select({
    id: memories.id,
    type: memories.type,
    title: memories.title,
    content: memories.content,
    reason: memories.reason,
    evidence: memories.evidence,
    trust: memories.trust,
    supersedes: memories.supersedes,
    validFrom: memories.validFrom,
    similarity: sql<number>`1 - (embedding <=> ${vecJson}::vector)`,
  }).from(memories)
    .where(and(...conds))
    .orderBy(sql`embedding <=> ${vecJson}::vector`)
    .limit(p.limit);
  return {
    matched_by: ["semantic"] as string[],
    model,
    results: rows.map((r) => ({
      ...memViewLite(r),
      similarity: Number(r.similarity),
    })),
  };
}

function memViewLite(r: {
  id: string; type: string; title: string; content: string;
  reason: string | null; evidence: unknown; trust: string;
  supersedes: string | null; validFrom: Date;
}) {
  return {
    id: r.id,
    type: r.type,
    title: r.title,
    content: r.content,
    reason: r.reason,
    evidence: r.evidence,
    trust: r.trust,
    supersedes: r.supersedes,
    valid_from: r.validFrom.toISOString(),
  };
}

// --- 前提の要約（GET /memory/context, §5.2） ---
export async function buildContext(scope: { type: string; id: string }, maxItems: number) {
  const constraints = await db.select().from(memories)
    .where(and(eq(memories.status, "active"), eq(memories.type, "constraint"),
      eq(memories.scopeType, scope.type), eq(memories.scopeId, scope.id)));
  const decisions = await db.select().from(memories)
    .where(and(eq(memories.status, "active"), eq(memories.type, "decision"),
      eq(memories.scopeType, scope.type), eq(memories.scopeId, scope.id)))
    .orderBy(sql`valid_from DESC`).limit(maxItems);
  const items = [...constraints, ...decisions].slice(0, maxItems + constraints.length);
  const chars = items.reduce((n, r) => n + r.title.length + r.content.length, 0);
  return {
    scope,
    constraints: constraints.map(memView),
    decisions: decisions.map(memView),
    est_tokens: Math.ceil(chars / 2.2),
  };
}

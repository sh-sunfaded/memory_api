// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { z } from "zod";

export const MemoryType = z.enum(["decision", "fact", "constraint", "preference", "todo"]);
export type MemoryTypeT = z.infer<typeof MemoryType>;

export const Scope = z.object({
  type: z.enum(["project", "user"]),
  id: z.string().min(1).max(100),
});
export type ScopeT = z.infer<typeof Scope>;

// 根拠: 必ず「解決可能な参照」。permalink / URL / チケットID（ADR-0005）
export const ResolvableRef = z.object({
  kind: z.enum(["conversation", "issue", "pull_request", "ticket", "url", "document"]),
  ref: z.string().min(1).max(2000),
  quote: z.string().max(2000).optional(),
});
export const Evidence = z.array(ResolvableRef).max(10);

const TtlDays = z.number().int().min(1).max(3650);

// §5.1 の入力規則を型の層で守る
export const WriteMemory = z.object({
  id: z.string().uuid().optional(), // seed等の固定ID用。通常は省略
  type: MemoryType,
  scope: Scope,
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(10000),
  reason: z.string().max(5000).optional(),
  evidence: Evidence.default([]),
  supersedes: z.string().uuid().optional(),
  ttl_days: TtlDays.nullable().optional(),
  confirm: z.boolean().default(false),
  tags: z.array(z.string().max(50)).max(10).default([]),
}).superRefine((v, ctx) => {
  if (v.type === "decision") {
    if (v.evidence.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["evidence"], message: "type=decision は evidence が必須 (§5.1)" });
    }
    if (!v.reason || v.reason.trim() === "") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["reason"], message: "type=decision は reason が必須 (§5.1)" });
    }
  }
  if (v.type === "constraint" && v.ttl_days != null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["ttl_days"], message: "type=constraint は TTL を持てない (§5.1: 制約は消えない)" });
  }
  if (v.type === "todo" && (v.ttl_days == null || v.ttl_days === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["ttl_days"], message: "type=todo は ttl_days が必須 (§5.1: 未解決TODOは自然消滅)" });
  }
  if (v.supersedes && v.confirm) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["confirm"], message: "supersedes と confirm は排他 (§5.1)" });
  }
});
export type WriteMemoryInput = z.infer<typeof WriteMemory>;

export const SearchMemory = z.object({
  scope: Scope,
  q: z.string().min(1).max(2000),
  types: z.array(MemoryType).max(5).optional(),
  trust: z.array(z.enum(["verified", "provisional", "external"])).nonempty().default(["verified", "provisional"]),
  as_of: z.string().datetime().optional(), // ISO8601。監査再現用近似 (§5.2)
  limit: z.number().int().min(1).max(50).default(10),
});
export type SearchInput = z.infer<typeof SearchMemory>;

export const ContextQuery = z.object({
  scope: Scope,
  max_items: z.number().int().min(1).max(100).default(20),
});
export type ContextInput = z.infer<typeof ContextQuery>;

export const CorrectMemory = z.object({
  title: z.string().min(1).max(200).optional(),
  content: z.string().min(1).max(10000).optional(),
  reason: z.string().max(5000).nullable().optional(),
  evidence: Evidence.optional(),
  ttl_days: TtlDays.nullable().optional(),
  note: z.string().max(1000).optional(), // 訂正当の理由（snapshot に残る）
}).superRefine((v, ctx) => {
  if (v.title === undefined && v.content === undefined && v.evidence === undefined
      && v.reason === undefined && v.ttl_days === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "訂正文が空 (§5.1: speechless correct)" });
  }
});
export type CorrectInput = z.infer<typeof CorrectMemory>;

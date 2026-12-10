// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// 【なぜこのファイルが1ファイルなのか】(2026-11-22 実測, docs確定)
//  - Vercel zero-config (@vercel/node) は api/ 配下の **相対import を一切 bundle しない**
//    (api/ 内サブディレクトリ含む。実測: /api/diag で ../src/* が全て
//    ERR_MODULE_NOT_FOUND: /var/task/src/... で即死)。
//  - 2026-11 の外部実測でも同確定: node_modules 解決のみが NFT で追跡される。
//  - よって server 本体 (旧 src/api, src/db, src/lib, src/bots, src/cron,
//    src/entry) をこの1ファイルに統合した。相対 import はゼロ。
//  - db client は lazy Proxy。module scope での接続・env読み取りは無いので、
//    import だけでは何も起きない (drizzle-kit やトークン発行ツールからも
//    import されるため、この性質が必須)。
//  - 末尾に dual-contract (legacy (req,res) / web-standard Request) の
//    export default を置く。hono/vercel の handle は不使用。
//
// 構成 (元ファイル順):
//   schema ← src/db/schema.ts / client ← src/db/index.ts
//   errors ← src/lib/errors.ts / validators ← src/lib/zod.ts
//   auth ← src/lib/auth.ts / ratelimit ← src/lib/ratelimit.ts
//   embedding ← src/lib/embedding.ts / guard ← src/lib/guard.ts
//   memories ← src/lib/memories.ts
//   github ← src/bots/github.ts / slack ← src/bots/slack.ts
//   crons ← src/cron/ttl-sweep.ts + src/cron/audit-export.ts
//   mcp tools + endpoint ← src/mcp/export.ts (工具広告の正本) + /mcp ルート (ADR-0014)
//   routes ← src/api/app.ts / handler ← src/entry.ts
//
// 【Effect撤回 (ADR-0013, 2026-11-24)】2026-11-23 に Effect 4 (Schema +
//   service核) へ移行した構成を zod + 素の実装へ戻した (仕様の肥大化が理由)。
//   移行後に混入した実修正 (第1報 H1〜H5/M1〜M7/L3/L7/L9 と改訂4の
//   L13/L14/L15/M11/M12/M13) は素の形で移植済み。Effectはimportしない。

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gte, inArray, isNotNull, lt, lte, sql } from "drizzle-orm";
import {
  boolean, customType, doublePrecision, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid,
} from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import { createMiddleware } from "hono/factory";
import { Hono } from "hono";
import type { Context } from "hono";
import postgres from "postgres";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { waitUntil as vercelWaitUntil } from "@vercel/functions";

// ===== schema (src/db/schema.ts) =====

// pgvector(1536)。値はJSの数値配列、ドライバにはJSON文字列 "[1,2,...]" を渡す
export const vector1536 = customType<{ data: number[]; driverData: string }>({
  dataType() { return "vector(1536)"; },
  toDriver(value: number[]) { return JSON.stringify(value); },
  fromDriver(value: string): number[] { return JSON.parse(value); },
});

export type EvidenceItem = { kind: string; ref: string; quote?: string }

export const memoryType = pgEnum("memory_type", ["decision", "fact", "constraint", "preference", "todo"]);
export const memoryStatus = pgEnum("memory_status", ["active", "superseded", "expired", "deleted"]);
export const trustLevel = pgEnum("trust_level", ["verified", "provisional", "external"]);
export const tokenRole = pgEnum("token_role", ["read", "write", "admin"]);

export const memories = pgTable("memories", {
  id: uuid("id").defaultRandom().primaryKey(),
  type: memoryType("type").notNull(),
  scopeType: text("scope_type").notNull(),
  scopeId: text("scope_id").notNull(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  reason: text("reason"),
  evidence: jsonb("evidence").$type<EvidenceItem[]>().notNull().default([]),
  embedding: vector1536("embedding"),
  embeddingModel: text("embedding_model"),
  trust: trustLevel("trust").notNull().default("provisional"),
  status: memoryStatus("status").notNull().default("active"),
  supersedes: uuid("supersedes"),
  tags: text("tags").array().notNull().default([]),
  validFrom: timestamp("valid_from", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
  createdBy: text("created_by").notNull(),
  approvedBy: text("approved_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true, mode: "date" }),
  revision: integer("revision").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
}, (t) => [
  index("memories_scope_idx").on(t.scopeType, t.scopeId, t.type).where(sql`status = 'active'`),
  index("memories_expires_idx").on(t.expiresAt).where(sql`status = 'active' AND expires_at IS NOT NULL`),
  index("memories_supersedes_idx").on(t.supersedes),
]);

// 変更・削除・期限切れの全履歴（append-only, 仕様書 §3.2）
export const memoryRevisions = pgTable("memory_revisions", {
  memoryId: uuid("memory_id").notNull().references(() => memories.id),
  revision: integer("revision").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  event: text("event").notNull(), // correct | supersede | delete | expire | restore
  changedBy: text("changed_by").notNull(),
  changedAt: timestamp("changed_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  note: text("note"),
}, (t) => [primaryKey({ columns: [t.memoryId, t.revision] })]);

export const apiTokens = pgTable("api_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  role: tokenRole("role").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

export const idempotencyKeys = pgTable("idempotency_keys", {
  key: text("key").primaryKey(),
  response: jsonb("response").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

// serverless にはプロセスメモリが無いのでレート制限はDBベース（§12.5）
export const ratelimits = pgTable("ratelimits", {
  subject: text("subject").notNull(),
  windowStart: timestamp("window_start", { withTimezone: true, mode: "date" }).notNull(),
  count: integer("count").notNull().default(1),
}, (t) => [primaryKey({ columns: [t.subject, t.windowStart] })]);

// 会計層の種: 全窓口の参照ログ
export const referenceLogs = pgTable("reference_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  kind: text("kind").notNull(), // write | search | context | list | history
  subject: text("subject").notNull(),
  scopeType: text("scope_type").notNull(),
  scopeId: text("scope_id").notNull(),
  query: text("query"),
  resultCount: integer("result_count"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

// reflog の統計量 (0004 §3 決定4・5, フェーズ1 2026-12-09 askで本人確定):
// 補助表の新設 (既存表は無変更)。記憶ごとに複数時定数 (τ=1/7/30日) の減衰総和
// S_τ を最終イベント時刻の時点で保持し、検索で返した時に増分更新する
// (書込 O(1)、バッチ再計算しない)。生ログは順位計算に使わない。
// 雑音の畳み込み: 同じ subject・同じ問い (hash) の10分以内の反復は1回に数える。
export const memoryRefStats = pgTable("memory_ref_stats", {
  memoryId: uuid("memory_id").primaryKey(),
  s1: doublePrecision("s1").notNull(),
  s7: doublePrecision("s7").notNull(),
  s30: doublePrecision("s30").notNull(),
  lastEventAt: timestamp("last_event_at", { withTimezone: true, mode: "date" }).notNull(),
  lastSubject: text("last_subject").notNull(),
  lastQueryHash: text("last_query_hash").notNull(),
});

// ===== 整理層と移行の補助表 (0004 §6・§7, フェーズ4 2026-12-09 askで本人確定) =====
// 既存表は無変更。整理ジョブは演算を「提案」として memory_ops に記録するだけで、
// memories を変えない。適用は admin が明示的に呼ぶ (品質測定窓が pass の提案だけ)。
// op_key = kind:memory_id:partner_id で同じ提案の重複を防ぐ (退けた提案も再提案しない)。
export const memoryOps = pgTable("memory_ops", {
  id: uuid("id").defaultRandom().primaryKey(),
  opKey: text("op_key").notNull().unique(),
  kind: text("kind").notNull(), // consolidate | demote | promote
  memoryId: uuid("memory_id").notNull(), // 演算の対象 (統合では expire される古い方)
  partnerId: uuid("partner_id"), // 統合で残す新しい方
  scopeType: text("scope_type").notNull(),
  scopeId: text("scope_id").notNull(),
  status: text("status").notNull().default("proposed"), // proposed | applied | dismissed
  window: text("window"), // 品質測定窓の判定: null (未評価) | pass | reject
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  decidedAt: timestamp("decided_at", { withTimezone: true, mode: "date" }),
  decidedBy: text("decided_by"),
}, (t) => [index("memory_ops_status_idx").on(t.status, t.kind)]);

// 顕著度 (決定16): 採点器の版名と成分を一緒に残す。休眠 (dormant) は忘却の提案を
// 適用した印で、順位には使わない (付けるだけ)。
export const memorySalience = pgTable("memory_salience", {
  memoryId: uuid("memory_id").primaryKey(),
  score: doublePrecision("score").notNull(),
  scorer: text("scorer").notNull(),
  components: jsonb("components").$type<Record<string, number>>().notNull(),
  dormant: boolean("dormant").notNull().default(false),
  scoredAt: timestamp("scored_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

// 二重索引 (決定15): 差し替え先の埋め込み模型で作る別名の索引。表ごとに模型は1つ
// (混在禁止)。旧索引 (memories.embedding) はそのまま残し、切替は INDEX_SWITCH の定数。
export const memoryEmbeddingsNext = pgTable("memory_embeddings_next", {
  memoryId: uuid("memory_id").primaryKey(),
  model: text("model").notNull(),
  embedding: vector1536("embedding").notNull(),
  builtAt: timestamp("built_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

// 中断可能な整理ジョブの続きの位置 (決定14)
export const jobCursors = pgTable("job_cursors", {
  name: text("name").primaryKey(),
  cursor: text("cursor"),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

export type MemoryRow = typeof memories.$inferSelect;
export type ApiTokenRow = typeof apiTokens.$inferSelect;

const schema = {
  memories, memoryRevisions, apiTokens, idempotencyKeys, ratelimits, referenceLogs, memoryRefStats,
  memoryOps, memorySalience, memoryEmbeddingsNext, jobCursors,
};

// ===== db lazy client (src/db/index.ts) =====

// 遅延初期化: serverless では module scope での pool 生成は事故る
// (env が無い時に function 全体が FUNCTION_INVOCATION_FAILED で死ぬ)。
// 初アクセス時に作る。環境変数が無い時はそのリクエストだけが死ぬ。
const makeDb = () => {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set (Neon の POOLED 接続文字列を使うこと)");
  }
  // プーラー(transaction mode) + prepared statements 無効化（§12.1）
  const client = postgres(url, { prepare: false, max: 10 });
  return drizzle(client, { schema });
}

let _db: ReturnType<typeof makeDb> | null = null;

export const db: ReturnType<typeof makeDb> = new Proxy(
  {} as ReturnType<typeof makeDb>,
  {
    get(_t, prop) {
      _db ??= makeDb();
      const val = Reflect.get(_db as object, prop, _db as object);
      return typeof val === "function" ? (val as (...a: unknown[]) => unknown).bind(_db) : val;
    },
  },
);

// ===== errors (src/lib/errors.ts) =====

export class ApiError extends Error {
  constructor(
    public status: number,
    public type: string,
    message: string,
    public detail?: unknown,
  ) { super(message); }
}

// 409差し戻し（書込摩擦, §5.1）。candidates に類似記憶を載せる
export class ConflictError extends ApiError {
  constructor(
    public subtype: string,
    public candidates: unknown[],
    message = "similar memories exist",
  ) { super(409, "similar-memories", message, { subtype }); }
}

// ===== validators (src/lib/zod.ts) =====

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
// type別の業務規則 (§5.1)。WriteMemoryのsuperRefineとcorrectMemoryの再適用
// (M03 2026-11-23) が同じ規則を見るための一元化点。PATCHで本体の姿を
// 破損させないための鍵。戻り値は違反メッセージの配列 (空なら健全)。
export const typeRuleIssues = (v: {
  type: string;
  ttl_days?: number | null | undefined;
  reason?: string | null | undefined;
  evidence: EvidenceItem[];
}): string[] => {
  const issues: string[] = [];
  if (v.type === "decision") {
    if (v.evidence.length === 0) {
      issues.push("type=decision は evidence が必須 (§5.1)");
    }
    if (v.reason == null || v.reason.trim() === "") {
      issues.push("type=decision は reason が必須 (§5.1)");
    }
  }
  if (v.type === "constraint" && v.ttl_days != null) {
    issues.push("type=constraint は TTL を持てない (§5.1: 制約は消えない)");
  }
  if (v.type === "todo" && v.ttl_days == null) {
    issues.push("type=todo は ttl_days が必須 (§5.1: 未解決TODOは自然消滅)");
  }
  return issues;
}

// ADR-0014: MCP広告 (McpWriteArgs) は id を抜いた「この ZodObject の実型」を
// 必要とする。ZodEffects._def 経由の引き抜きは TS 上 ZodRawShape に落ちて実型が
// 消えるので、本体を先に名前付きで作り、検査付きの WriteMemory はその上に載せる。
const WriteMemoryObject = z.object({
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
  dry_run: z.boolean().default(false), // 予行演習 (#5, M05): 保存せずに衝突だけ見る
  tags: z.array(z.string().max(50)).max(10).default([]),
});
export const WriteMemory = WriteMemoryObject.superRefine((v, ctx) => {
  for (const msg of typeRuleIssues(v)) {
    const path = msg.includes("evidence") ? "evidence" : msg.includes("reason") ? "reason" : "ttl_days";
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message: msg });
  }
  if (v.supersedes && v.confirm) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["confirm"], message: "supersedes と confirm は排他 (§5.1)" });
  }
});
export type WriteMemoryInput = z.infer<typeof WriteMemory>;

// M7 (2026-11-24 報告書): as_of の暦妥当性。new Date() は 2026-02-30 を
// 3/2 に正規化してしまうので、成分で実在を検査する。
export const isValidIsoTimestamp = (s: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?Z$/u.exec(s);
  if (!m) return false;
  const [year, month, day, hour, minute, second] =
    [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])];
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= daysInMonth && hour <= 23 && minute <= 59 && second <= 59;
};

export const SearchMemory = z.object({
  scope: Scope,
  q: z.string().min(1).max(2000),
  types: z.array(MemoryType).max(5).optional(),
  trust: z.array(z.enum(["verified", "provisional", "external"])).nonempty().default(["verified", "provisional"]),
  // ISO8601。監査再現用近似 (§5.2)。M7 (第1報, 2026-11-24): 暦の実在まで
  // 検査する。形だけだと 2026-02-30 が 3/2 にずれて静かに検索され、
  // 2026-13-01 は Invalid Date で 500 になる (旧 zod .datetime() は両方400)。
  as_of: z.string().datetime()
    .refine(isValidIsoTimestamp, "calendar-invalid (not a real UTC datetime)")
    .optional(),
  limit: z.number().int().min(1).max(50).default(10),
});
export type SearchInput = z.infer<typeof SearchMemory>;

export const ContextQuery = z.object({
  scope: Scope,
  max_items: z.number().int().min(1).max(100).default(20),
});
export type ContextInput = z.infer<typeof ContextQuery>;

// ADR-0014: MCP広告 (McpCorrectArgs) 用に ZodObject を名前付きで分ける
// (WriteMemoryObject と同じ理由。検査付きの CorrectMemory はその上に載せる)。
const CorrectMemoryObject = z.object({
  title: z.string().min(1).max(200).optional(),
  content: z.string().min(1).max(10000).optional(),
  reason: z.string().max(5000).nullable().optional(),
  evidence: Evidence.optional(),
  ttl_days: TtlDays.nullable().optional(),
  note: z.string().max(1000).optional(), // 訂正当の理由（snapshot に残る）
});
export const CorrectMemory = CorrectMemoryObject.superRefine((v, ctx) => {
  if (v.title === undefined && v.content === undefined && v.evidence === undefined
      && v.reason === undefined && v.ttl_days === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "訂正文が空 (§5.1: speechless correct)" });
  }
});
export type CorrectInput = z.infer<typeof CorrectMemory>;

// 一覧 (#3, M05): scope/type/status で絞り込み、limit/offset でページ送り。
export const ListQuery = z.object({
  scope_type: z.enum(["project", "user"]).optional(),
  scope_id: z.string().min(1).max(100).optional(),
  type: MemoryType.optional(),
  status: z.enum(["active", "superseded", "expired", "deleted"]).optional(),
  limit: z.number().int().min(1).max(100).default(20),
  offset: z.number().int().min(0).max(10000).default(0),
});
export type ListInput = z.infer<typeof ListQuery>;

// 履歴 (#1, M05): append-only の行を新しいイベント順 (DESC) で読む。
export const HistoryQuery = z.object({
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).max(10000).default(0),
});
export type HistoryInput = z.infer<typeof HistoryQuery>;

// 復活 (#2, M05): 戻した理由を note として履歴に残せる (任意)。
export const RestoreInput = z.object({
  note: z.string().max(1000).optional(),
});
export type RestoreNoteT = z.infer<typeof RestoreInput>;

// parseBody: safeParse の薄包装。L9 (第1報) の新契約で 400 の detail は
// zod の素の issue ではなく {path, message}[] に整えて返す。
export const parseBody = <S extends z.ZodType>(schema: S) =>
  (input: unknown):
    | { success: true; data: z.infer<S> }
    | { success: false; error: { issues: Array<{ path: string; message: string }> } } => {
    const r = schema.safeParse(input);
    return r.success
      ? { success: true, data: r.data }
      : {
          success: false,
          error: {
            issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
          },
        };
  }

// ===== auth (src/lib/auth.ts) =====

export type Env = { Variables: { token: ApiTokenRow } };

export const hashToken = (secret: string): string => {
  return createHash("sha256").update(secret).digest("hex");
}

// L14 (改訂4, 2026-11-24): シークレット類の文字列比較は定数時間で行う。
// 素の === は最初の不一致文字で抜けるので、正解の先頭部分から時間差で
// 情報が洩れる。長さ差も比較時間に現れないよう SHA-256 を通してから
// timingSafeEqual に掛ける (長さが揃うので crash も起きない)。
export const safeEqual = (a: string, b: string): boolean => {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

const RANK = { read: 1, write: 2, admin: 3 } as const;
export type RoleT = keyof typeof RANK;

const authByHeader = async (c: Context<Env>): Promise<ApiTokenRow | null> => {
  const h = c.req.header("authorization") ?? "";
  const secret = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (!secret) return null;
  const [row] = await db.select().from(apiTokens)
    .where(eq(apiTokens.tokenHash, hashToken(secret))).limit(1);
  return row ?? null;
}

export const requireRole = (min: RoleT) => {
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

// ===== ratelimit (src/lib/ratelimit.ts) =====

// 固定1時間窓。serverless なので回数はDBに置く（§12.5）
export const checkAndIncr = async (subject: string, limitPerHour: number) => {
  const windowStart = new Date(Math.floor(Date.now() / 3600000) * 3600000);
  // H2 (問題報告書第1報, 2026-11-24): 読み→書きの2段階を1文のアップサートに
  // 集約。2段階だと並走が同じ count を読んで両方 +1 を書き、制限をすり抜ける。
  // RETURNING で挙上後の実値を受け取り、その実値で判定する。
  const [row] = await db.insert(ratelimits)
    .values({ subject, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: [ratelimits.subject, ratelimits.windowStart],
      set: { count: sql`${ratelimits.count} + 1` },
    })
    .returning({ count: ratelimits.count });
  const count = row?.count ?? 1;
  return { allowed: count <= limitPerHour, count };
}

// 古い窓の掃除は ttl-sweep が担う (N-1, 2026-11-23 実装済み)

// ===== embedding (src/lib/embedding.ts) =====

// 埋め込みはOpenAI互換 /embeddings への fetch のみ。モデル名はenvで固定（混在禁止, 仕様書 §3.5）
export type EmbeddingResult = { embedding: number[]; model: string }

// S8786 (SonarCloud指摘, 2026-12-09): /\/+$/ はバックトラッキングが超線形になるので、
// 末尾スラッシュの除去は正規表現なしの後ろ走査で行う。
const stripTrailingSlashes = (s: string): string => {
  let end = s.length;
  while (end > 0 && s[end - 1] === "/") end -= 1;
  return s.slice(0, end);
};

export const embed = async (text: string): Promise<EmbeddingResult> => {
  const base = process.env.EMBEDDING_BASE_URL;
  const key = process.env.EMBEDDING_API_KEY;
  const model = process.env.EMBEDDING_MODEL;
  if (!base || !key || !model) {
    throw new Error("EMBEDDING_BASE_URL / EMBEDDING_API_KEY / EMBEDDING_MODEL が未設定");
  }
  // N-6, 2026-11-23: さくら常駐でも必ず返る窓。既定15秒、envで延長可。
  const res = await fetch(stripTrailingSlashes(base) + "/embeddings", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + key },
    body: JSON.stringify({ model, input: text.slice(0, 30000) }),
    signal: AbortSignal.timeout(Number(process.env.EMBEDDING_TIMEOUT_MS ?? "15000")),
  });
  if (!res.ok) {
    throw new Error("embedding failed: HTTP " + res.status);
  }
  const json = (await res.json()) as { data: { embedding: number[] }[] };
  const embedding = json.data[0]?.embedding;
  if (!embedding) throw new Error("embedding failed: empty response");
  return { embedding, model };
}

// 二重索引 (0004 §7 決定15, フェーズ4): 差し替え先の模型は EMBEDDING_MODEL_NEXT。
// 接続先と鍵は *_NEXT が無ければ現行と同じ口を使う。次索引の表にだけ書き、
// memories.embedding (旧索引) とは混ぜない。
export const nextEmbeddingModel = (): string => {
  const m = process.env.EMBEDDING_MODEL_NEXT;
  if (!m) throw new Error("EMBEDDING_MODEL_NEXT が未設定 (次索引の模型)");
  return m;
};

export const embedNext = async (text: string): Promise<EmbeddingResult> => {
  const model = nextEmbeddingModel();
  const base = process.env.EMBEDDING_BASE_URL_NEXT || process.env.EMBEDDING_BASE_URL;
  const key = process.env.EMBEDDING_API_KEY_NEXT || process.env.EMBEDDING_API_KEY;
  if (!base || !key) throw new Error("EMBEDDING_BASE_URL(_NEXT) / EMBEDDING_API_KEY(_NEXT) が未設定");
  // 0005 §3 (後段の前倒し): MRL 対応モデルへの dimensions 指定。次索引の列は
  // vector(1536) 固定なので、指定できる値は 1536 だけ (それ以外は下の次元検査か
  // DB 側の制約で落ちる)。dimensions を無視して素の次元を返す模型はここで選別できる。
  const dims = Number(process.env.EMBEDDING_DIMENSIONS_NEXT ?? "0");
  const payload: Record<string, unknown> = { model, input: text.slice(0, 30000) };
  if (dims > 0) payload.dimensions = dims;
  const res = await fetch(stripTrailingSlashes(base) + "/embeddings", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + key },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(Number(process.env.EMBEDDING_TIMEOUT_MS ?? "15000")),
  });
  if (!res.ok) throw new Error("embedding (next) failed: HTTP " + res.status);
  const json = (await res.json()) as { data: { embedding: number[] }[] };
  const embedding = json.data[0]?.embedding;
  if (!embedding) throw new Error("embedding (next) failed: empty response");
  if (embedding.length !== 1536) throw new Error("embedding (next) の次元が 1536 でない: " + embedding.length);
  return { embedding, model };
};

// L15 (改訂4, 2026-11-24): 旧実装は 5xx 全部 (過負荷で 429 を返すGemini が
// 5xx も併発させる場面を含む) と全 TypeError (コードのバグも混ざる) を
// 再試行し、負荷を隠して伸ばしていた。再試行は HTTP 503 とネットワーク系
// (undici の "fetch failed" 系 TypeError) だけに限り、待ちは 500ms にする。
// タイムアウト (N-6) は再試行の対象にしないので N-6 検査はそのまま reject する。
const transientEmbedFailure = (cause: unknown): boolean =>
  (cause instanceof TypeError && /fetch/i.test(cause.message))
  || (cause instanceof Error && /HTTP 503\b/.test(cause.message));

const sleepMs = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

const embedWithRetry = async (text: string): Promise<EmbeddingResult> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await embed(text);
    } catch (e) {
      if (attempt >= 2 || !transientEmbedFailure(e)) throw e;
      await sleepMs(500);
    }
  }
}

// ===== guard (src/lib/guard.ts) =====

export type SimilarCandidate = {
  id: string;
  type: string;
  title: string;
  valid_from: string;
  similarity: number;
}

// 近傍索引の探索窓 (M05, 2026-11-23 実測): pgvector の HNSW 索引は
// WHERE フィルタを無視して「全体での近傍 ef_search 件」しか返さないため、
// スコープ絞り込み対象の行が索引の近傍圏外だと 0 件に化す (CI 実測: 質問
// ベクトルがランダム方向だと漏れる)。pgvector 0.8+ の iterative scan は
// フィルタを通過する行が揃うまで探索を継続するので、ここを全近傍参照の
// 前段に置く。未対応バージョンでは設定を諦めて従来の近似に戻す。
// SET LOCAL なので効果は tx 内に閉じ、接続プールに設定は残さない。
const vectorScanOn = async <T>(d: DbT, fn: (tx: TxT) => Promise<T>): Promise<T> => {
  return d.transaction(async (tx) => {
    try {
      await tx.execute(sql`SET LOCAL hnsw.iterative_scan = strict_order`);
    } catch { /* pgvector < 0.8: GUC が無い。近似のまま諦める */ }
    return fn(tx);
  });
}

// 書込直前の近傍検査（§5.1: 類似0.85超は409差し戻し）。
// excludeId は訂正時の自分自身の除外に使う (M03)。
export const similarActivesOn = async (
  d: DbT,
  scope: { type: string; id: string },
  vec: number[],
  threshold: number,
  k = 5,
  excludeId?: string,
): Promise<SimilarCandidate[]> => {
  const vecJson = JSON.stringify(vec);
  const excludeSql = excludeId ? sql` AND id <> ${excludeId}::uuid` : sql``;
  const rows = await vectorScanOn(d, (tx) => tx.execute(sql`
    SELECT id, type, title, valid_from,
           1 - (embedding <=> ${vecJson}::vector) AS similarity
    FROM memories
    WHERE status = 'active' AND embedding IS NOT NULL
      AND scope_type = ${scope.type}
      AND scope_id = ${scope.id}${excludeSql}
    ORDER BY embedding <=> ${vecJson}::vector
    LIMIT ${k}`));
  return (rows as unknown as SimilarCandidate[])
    .filter((r) => Number(r.similarity) >= threshold)
    .map((r) => ({ ...r, similarity: Number(r.similarity) }));
}

// 互換ラッパ: 既定の db で問う (旧呼び出し契約を変えない)。
export const similarActives = (
  scope: { type: string; id: string },
  vec: number[],
  threshold: number,
  k = 5,
  excludeId?: string,
): Promise<SimilarCandidate[]> => similarActivesOn(db, scope, vec, threshold, k, excludeId);

// ===== memories (src/lib/memories.ts) =====

export const simThreshold = (): number => {
  return Number(process.env.SIM_THRESHOLD ?? CALIBRATION.sim_guard.value);
}

const snapshot = (row: MemoryRow): object => {
  return JSON.parse(JSON.stringify(row)) as object;
}

// --- 状態遷移とリビジョン採番の一元管理 (#33/#34, M02 2026-11-23) ---
// 変更系の全関数 (correct/supersede/expire/delete) は必ずここを通る。
// 遷移できるかどうかはこの表だけが正 (一元化 #33)。
export type MemoryStatusT = (typeof memoryStatus.enumValues)[number];

// イベント → そのイベントを起こしてよい開始ステータス
export const EVENT_SOURCES: Record<string, readonly MemoryStatusT[]> = {
  // 訂正と置換は生きている記憶 (active) にだけ
  correct:   ["active"],
  supersede: ["active"],
  expire:    ["active"],
  // 削除は人間 (admin) の最終手段。生きていた証拠 (snapshot) を残して冥送。
  delete:    ["active", "superseded", "expired"],
  // 復活 (#2, M05): 誤った削除・置換・期限切れを人間 (admin) が巻き戻す。
  restore:   ["superseded", "expired", "deleted"],
  // 層昇格 (0004 §6 決定13, フェーズ4): 整理の提案を admin が適用した時だけ。
  // trust を provisional → verified にし、approved_by/at を埋める。
  promote:   ["active"],
};

export const assertEvent = (current: MemoryStatusT, event: string): void => {
  const ok = EVENT_SOURCES[event];
  if (!ok) throw new Error("unknown event: " + event);
  if (!ok.includes(current)) {
    throw new ConflictError(
      "invalid-transition", [],
      `event=${event} は status=${current} からは不許可 (許可: ${ok.join(", ")})`,
    );
  }
}

type DbT = ReturnType<typeof makeDb>;
type TxT = Parameters<Parameters<DbT["transaction"]>[0]>[0];

// M12 (改訂4, 2026-11-24): 書込み系 tx の先頭で SET LOCAL statement_timeout を
// 置き、DB 側にも天井 (DB_TIMEOUT_MS) を効かせる。遮断で諦めた tx が DB 側で
// は commit される (あるいは接続を握ったまま残る) 窓を消す。SET LOCAL は
// この tx に閉じ、プールへ返した接続には残らない。SET の失敗は tx を
// 「中断状態」にするので SAVEPOINT で囲み、失敗時は天井無しに諦める。
const dbTimeoutMs = (): number => Number(process.env.DB_TIMEOUT_MS ?? "15000");

const writeTx = async <T>(d: DbT, fn: (tx: TxT) => Promise<T>): Promise<T> => {
  return d.transaction(async (tx) => {
    const ms = dbTimeoutMs();
    if (Number.isFinite(ms) && ms > 0) {
      try {
        await tx.transaction(async (sp) => {
          await sp.execute(sql.raw("SET LOCAL statement_timeout = " + Math.floor(ms)));
        });
      } catch { /* GUC が効かない環境: 天井無しに諦める */ }
    }
    return fn(tx);
  });
};

// 履歴採番 (#34): 行番号は「その記憶のこれまでの最大revision+1」へ統一。
// 旧実装は行番号に「イベント時点の本体revision」を使っていたため、本体の
// revisionを進めないイベント (supersede/expire/delete) が同じ記憶に続くと
// 主キー (memory_id, revision) が衝突 (23505) して DELETE が 500 になっていた
// (2026-11-23 バグ1)。これでどの経路でも衝突しない連番になる。
// 本体は常に採番結果に合わせる。createが仮想イベント1なので、
// 新規記憶では「本体revision = 履歴行数 + 1」が以後ずっと成り立つ。
const nextRevision = async (tx: TxT, id: string, currentRevision: number): Promise<number> => {
  const res = await tx.execute(sql`
    SELECT COALESCE(MAX(revision), 0) AS maxrev
    FROM memory_revisions WHERE memory_id = ${id}`);
  const maxRev = Number((res as unknown as Array<{ maxrev: number | string }>)[0]?.maxrev ?? 0);
  return Math.max(maxRev, currentRevision) + 1;
}

// API応答の姿（embedding は出さない, §5.1）
export const memView = (row: MemoryRow) => {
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

// H3 (第1報, 2026-11-24): 冪等キーが既に使われていた時の「再応答」例外。
// createMemory の tx 内で throw されるので記憶の作成は巻き戻り、
// route が保存済みの応答で 201 を返す。
export class IdemReplay {
  constructor(public response: unknown) {}
}

// --- 書込: 埋め込み → 近傍検査 → tx で supersede+insert（§5.1/§12.4） ---
export const createMemory = async (
  input: WriteMemoryInput,
  createdBy: string,
  trust: "verified" | "provisional" | "external" = "provisional",
  idempotencyKey?: string,
): Promise<MemoryRow> => {
  // N-5, 2026-11-23: 明示id指定の重複は類似ガードより先に返す。
  // 同一内容の再送は先に similar-actives に当たって表向きの種が変わるため、
  // id指定のある再送は id の衝突として告知する。埋め込み前に検査すれば
  // 無駄な embedding 呼び出しも省ける。tx 内にも並走背後の窓を残す。
  if (input.id) {
    const [dup] = await db.select({ id: memories.id }).from(memories)
      .where(eq(memories.id, input.id)).limit(1);
    if (dup) {
      throw new ConflictError("duplicate-id", [], "指定された id は既に存在する");
    }
  }

  // M6 (第1報, 2026-11-24): 置換対象は書込先と同じ scope に限る。別 scope の
  // 記憶を勝手に superseded にできる穴なので、埋め込みの前段で先に落とす。
  if (input.supersedes) {
    const [target] = await db
      .select({ id: memories.id, scopeType: memories.scopeType, scopeId: memories.scopeId, title: memories.title })
      .from(memories)
      .where(and(eq(memories.id, input.supersedes), eq(memories.status, "active")))
      .limit(1);
    if (!target) {
      throw new ConflictError("supersedes-target-not-active", [], "supersedes 対象が active でない");
    }
    if (target.scopeType !== input.scope.type || target.scopeId !== input.scope.id) {
      throw new ConflictError("supersedes-scope-mismatch", [target], "supersedes 対象が別 scope に属する");
    }
  }

  const { embedding, model } = await embedWithRetry(input.title + "\n" + input.content);

  if (!input.confirm && !input.supersedes) {
    const candidates = await similarActives(input.scope, embedding, simThreshold());
    if (candidates.length > 0) {
      throw new ConflictError("similar-actives", candidates);
    }
  }

  // 時刻はここで1点だけ取る (移行前の Date.now() 相当を変えない)。
  const now = new Date();
  const expiresAt = input.ttl_days
    ? new Date(now.getTime() + input.ttl_days * 86400000)
    : null;

  return writeTx(db, async (tx) => {
    // N-5, 2026-11-23: 並走で前段検査を抜けた場合の背後の窓。ここでも
    // 一意制約違反 (23505) が素の500にならないように検査して 409 を返す。
    if (input.id) {
      const [dup] = await tx.select({ id: memories.id }).from(memories)
        .where(eq(memories.id, input.id)).limit(1);
      if (dup) {
        throw new ConflictError("duplicate-id", [], "指定された id は既に存在する");
      }
    }
    if (input.supersedes) {
      const [old] = await tx.select().from(memories)
        .where(and(eq(memories.id, input.supersedes), eq(memories.status, "active")))
        .limit(1)
        .for("update");
      if (!old) {
        throw new ConflictError("supersedes-target-not-active", [], "supersedes 対象が active でない");
      }
      // M6 (第1報, 2026-11-24): 並走で前段を抜けた窓。tx 内でも同じ検査。
      if (old.scopeType !== input.scope.type || old.scopeId !== input.scope.id) {
        throw new ConflictError("supersedes-scope-mismatch", [old], "supersedes 対象が別 scope に属する");
      }
      assertEvent(old.status, "supersede");
      const rev = await nextRevision(tx, old.id, old.revision);
      await tx.update(memories)
        .set({ status: "superseded", revision: rev, updatedAt: now })
        .where(eq(memories.id, old.id));
      await tx.insert(memoryRevisions).values({
        memoryId: old.id,
        revision: rev,
        snapshot: snapshot(old),
        event: "supersede",
        changedBy: createdBy,
        changedAt: now,
        note: "superseded by: " + input.title,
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
      tags: [...(input.tags ?? [])],
      expiresAt,
      createdBy,
    }).returning();
    // H3 (第1報, 2026-11-24): 冪等キーの保存を記憶作成と同じ tx に置く。
    // 旧実装は create の外で insert していたので、作成は失敗したのに
    // キーだけ残った (同じキーが二度と使えない事故) り、並走が同キーで
    // 二重作成できた。ON CONFLICT DO NOTHING で先着を掴めなければ
    // tx を巻き戻し、保存済み応答で 201 を返す (dry_run はキー不消費)。
    if (idempotencyKey) {
      const [claimed] = await tx.insert(idempotencyKeys)
        .values({ key: idempotencyKey, response: memView(row) })
        .onConflictDoNothing()
        .returning({ key: idempotencyKeys.key });
      if (!claimed) {
        const [prev] = await tx.select().from(idempotencyKeys)
          .where(eq(idempotencyKeys.key, idempotencyKey)).limit(1);
        throw new IdemReplay(prev?.response ?? null);
      }
    }
    return row;
  });
}

// --- 訂正: snapshot を残して revision+1（§3.2/§5.1） ---
// M03 (2026-11-23): 訂正後の本体の姿に書込ルールを再適用する。
// 旧実装は (a) 類似ガードを素通り、(b) titleだけの変更で再埋め込みしない、
// (c) 制約にTTLを付けられる、(d) 決定からevidence/reasonを抜ける、の4点が
// PATCH経由で破れる道だった。以後マージ後の姿が全規則を通ってから書く。
export const correctMemory = async (
  id: string,
  patch: CorrectInput,
  changedBy: string,
  dbx: DbT = db,
): Promise<MemoryRow> => {
  // 時刻はここで1点だけ取る (ttl再計算・snapshot・updatedAtの基準)。
  const now = new Date();

  // まず現状を読んでマージ後の姿を確定する (ガードはtx外で先に済ませる)
  const [old] = await dbx.select().from(memories)
    .where(and(eq(memories.id, id), eq(memories.status, "active"))).limit(1);
  if (!old) throw new ConflictError("target-not-active", [], "対象が active でない");

  const merged = {
    title: patch.title ?? old.title,
    content: patch.content ?? old.content,
    reason: patch.reason === undefined ? old.reason : patch.reason,
    evidence: patch.evidence ?? old.evidence,
    ttl_days: patch.ttl_days === undefined
      ? (old.expiresAt ? Math.ceil((old.expiresAt.getTime() - now.getTime()) / 86400000) : null)
      : patch.ttl_days,
  };

  // (c)+(d): type別規則 (§5.1) をマージ後の姿に再適用
  const issues = typeRuleIssues({
    type: old.type,
    ttl_days: merged.ttl_days,
    reason: merged.reason,
    evidence: merged.evidence,
  });
  if (issues.length > 0) throw new ApiError(400, "validation", issues.join(" / "));

  // (b): title か content が変わるなら必ず新しい埋め込みを作る
  const reEmbed = patch.title !== undefined || patch.content !== undefined;
  const next = reEmbed ? await embedWithRetry(merged.title + "\n" + merged.content) : null;

  // (a): 訂正後の姿で近傍ガードを掛け直す (自分自身は除外)
  if (next) {
    const near = await similarActivesOn(
      dbx,
      { type: old.scopeType, id: old.scopeId },
      next.embedding,
      simThreshold(),
      5,
      old.id,
    );
    if (near.length > 0) throw new ConflictError("similar-actives", near);
  }

  return writeTx(dbx, async (tx) => {
    const [locked] = await tx.select().from(memories)
      .where(and(eq(memories.id, id), eq(memories.status, "active"))).limit(1)
      .for("update");
    if (!locked) throw new ConflictError("target-not-active", [], "対象が active でない");
    assertEvent(locked.status, "correct");
    // H1 (第1報, 2026-11-24): tx の外で読んだ old と版が同じ時だけ書く
    // (楽観ロック)。読みとロックの間に別の訂正・削除が通っていたら 409 で
    // 差し戻す (マージをやり直させる)。
    if (locked.revision !== old.revision) {
      throw new ConflictError("stale-write", [], "変更の途中で対象が更新された");
    }
    const rev = await nextRevision(tx, locked.id, locked.revision);

    await tx.insert(memoryRevisions).values({
      memoryId: locked.id,
      revision: rev,
      snapshot: snapshot(locked),
      event: "correct",
      changedBy,
      changedAt: now,
      note: patch.note ?? null,
    });

    const [row] = await tx.update(memories).set({
      title: merged.title,
      content: merged.content,
      reason: merged.reason,
      evidence: merged.evidence,
      embedding: next?.embedding ?? old.embedding,
      embeddingModel: next?.model ?? old.embeddingModel,
      expiresAt: patch.ttl_days === undefined
        ? old.expiresAt
        : patch.ttl_days === null
          ? null
          : new Date(now.getTime() + patch.ttl_days * 86400000),
      revision: rev,
      updatedAt: now,
    }).where(eq(memories.id, id)).returning();
    // reflog の条件付き強化 (0004 §3 決定4) の弱化側: 訂正された記憶は参照実績を
    // 0 に戻す (旧内容への参照を新内容の強化に数えない)。補助表が未作成の環境で
    // tx を中断させないよう SAVEPOINT で囲み、失敗は握り潰す。
    try {
      await tx.transaction(async (sp) => {
        await sp.delete(memoryRefStats).where(eq(memoryRefStats.memoryId, id));
      });
    } catch { /* memory_ref_stats 未作成: 弱化は無し */ }
    return row;
  });
}

// --- 削除: 論理削除 + snapshot（§3.2）。生きた証拠はどの状態からでも冥送する ---
export const deleteMemory = async (id: string, changedBy: string): Promise<MemoryRow> => {
  // M12 (改訂4, 2026-11-24): 書込系 tx と同じ DB 側天井 (SET LOCAL) の内側へ。
  return writeTx(db, async (tx) => {
    const [old] = await tx.select().from(memories)
      .where(eq(memories.id, id)).limit(1)
      .for("update");
    if (!old) throw new ConflictError("target-missing", [], "対象が無い");
    assertEvent(old.status, "delete");
    const rev = await nextRevision(tx, old.id, old.revision);

    await tx.insert(memoryRevisions).values({
      memoryId: old.id,
      revision: rev,
      snapshot: snapshot(old),
      event: "delete",
      changedBy,
      changedAt: new Date(),
    });
    const [row] = await tx.update(memories)
      .set({ status: "deleted", revision: rev, updatedAt: new Date() })
      .where(eq(memories.id, id)).returning();
    return row;
  });
}

// --- 復活 (#2, M05): deleted/superseded/expired から active へ戻す。admin専用。 ---
// 置換の後継 (supersedes=このid で active な行) が残っている間は戻さない:
// 二重activeは「どちらが正か」を機械的に決められないので、人間に後始末を委ねる。
// todo は TTL 必須 (§5.1) なので、戻すなら bot と同じ既定の14日で作り直す。
// それ以外の型は TTL を外して恒久的な active に戻す。
export const restoreMemory = async (
  id: string,
  note: string | null,
  changedBy: string,
): Promise<MemoryRow> => {
  // 時刻はここで1点だけ取る (restore の基準)。
  const now = new Date();

  // M2 (第1報, 2026-11-24): 戻す先の現状を tx の外で先に読む
  // (近傍ガードと再埋め込みの判断に使う)。
  const [stale] = await db.select().from(memories)
    .where(eq(memories.id, id)).limit(1);
  if (!stale) {
    throw new ConflictError("target-missing", [], "対象が無い");
  }
  if (!EVENT_SOURCES.restore.includes(stale.status)) {
    throw new ConflictError("invalid-transition", [],
      "event=restore は status=" + stale.status + " からは不許可");
  }

  // M2: 埋め込みモデルが現行と違う/無い時は作り直す (移管後に旧モデルの
  // ベクトルのまま戻る事故を消す)。
  const currentModel = process.env.EMBEDDING_MODEL ?? null;
  let vec: number[] | null = stale.embedding;
  let model: string | null = stale.embeddingModel;
  let reEmbedded = false;
  if (vec == null || model == null || (currentModel != null && model !== currentModel)) {
    const re = await embedWithRetry(stale.title + "\n" + stale.content);
    vec = re.embedding;
    model = re.model;
    reEmbedded = true;
  }
  if (vec == null || model == null) {
    throw new ApiError(500, "internal", "embedding missing");
  }

  // M2: 近傍ガード (§5.1)。戻した先に似た active があると二重化するので、
  // 書く前に落とす。自分自身は active では無いが除外して問わない。
  const near = await similarActivesOn(
    db,
    { type: stale.scopeType, id: stale.scopeId },
    vec,
    simThreshold(),
    5,
    stale.id,
  );
  if (near.length > 0) {
    throw new ConflictError("similar-actives", near);
  }

  return writeTx(db, async (tx) => {
    const [old] = await tx.select().from(memories)
      .where(eq(memories.id, id)).limit(1).for("update");
    if (!old) throw new ConflictError("target-missing", [], "対象が無い");
    assertEvent(old.status, "restore");
    // M2: 後継の確認は直接の後継だけでは足りない。A→B→C と置換された
    // 状態で A を戻すと A と C が二重化するので、置換の連鎖を再帰的に
    // 辿って active な後継を探す。
    const chain = await tx.execute(sql`
      WITH RECURSIVE succ AS (
        SELECT id FROM memories WHERE supersedes = ${id}
        UNION ALL
        SELECT m.id FROM memories m JOIN succ s ON m.supersedes = s.id
      )
      SELECT s.id, m.title FROM succ s JOIN memories m ON m.id = s.id
      WHERE m.status = 'active' LIMIT 1`);
    const [activeSucc] = chain as unknown as Array<{ id: string; title: string }>;
    if (activeSucc) {
      throw new ConflictError("superseder-active", [activeSucc],
        "置換連鎖のどこかに active な後継が残っている。先にそれを delete するか別の道を整えること");
    }
    const rev = await nextRevision(tx, old.id, old.revision);
    await tx.insert(memoryRevisions).values({
      memoryId: old.id, revision: rev, snapshot: snapshot(old),
      event: "restore", changedBy, changedAt: now, note,
    });
    const [row] = await tx.update(memories)
      .set({
        status: "active",
        expiresAt: old.type === "todo" ? new Date(now.getTime() + 14 * 86400_000) : null,
        // M2: 再埋め込みが必要だった時だけベクトルも更新する
        ...(reEmbedded ? { embedding: vec, embeddingModel: model } : {}),
        revision: rev,
        updatedAt: now,
      })
      .where(eq(memories.id, id)).returning();
    return row;
  });
}

// --- 予行演習 (#5, M05): 保存せずに書込検査だけ通す。 ---
// createMemory と同じ順で id衝突 → 埋め込み → 近傍 → supersedes対象を見る。
// ConflictError は 409 にせず結果の一部として返す (当たるか否かを問う口なので)。
export type DryRunResult = {
  would_conflict: boolean;
  subtype: string | null;
  candidates: unknown[];
  conflict_message: string | null;
  est_tokens: number;
}

export const dryRunWrite = async (input: WriteMemoryInput): Promise<DryRunResult> => {
  const base: DryRunResult = {
    would_conflict: false,
    subtype: null,
    candidates: [],
    conflict_message: null,
    est_tokens: Math.ceil((input.title.length + input.content.length) / 2.2),
  };
  try {
    if (input.id) {
      const [dup] = await db.select({ id: memories.id }).from(memories)
        .where(eq(memories.id, input.id)).limit(1);
      if (dup) throw new ConflictError("duplicate-id", [], "指定された id は既に存在する");
    }
    const { embedding } = await embedWithRetry(input.title + "\n" + input.content);
    if (!input.confirm && !input.supersedes) {
      const candidates = await similarActives(input.scope, embedding, simThreshold());
      if (candidates.length > 0) throw new ConflictError("similar-actives", candidates);
    }
    if (input.supersedes) {
      const [target] = await db
        .select({ id: memories.id, scopeType: memories.scopeType, scopeId: memories.scopeId, title: memories.title })
        .from(memories)
        .where(and(eq(memories.id, input.supersedes), eq(memories.status, "active")))
        .limit(1);
      if (!target) {
        throw new ConflictError("supersedes-target-not-active", [], "supersedes 対象が active でない");
      }
      // M6 (第1報, 2026-11-24): dry_run も本番と同じ判定を返す。
      if (target.scopeType !== input.scope.type || target.scopeId !== input.scope.id) {
        throw new ConflictError("supersedes-scope-mismatch", [target], "supersedes 対象が別 scope に属する");
      }
    }
  } catch (e) {
    if (e instanceof ConflictError) {
      return {
        ...base,
        would_conflict: true,
        subtype: e.subtype,
        candidates: e.candidates,
        conflict_message: String(e.message),
      };
    }
    throw e; // 埋め込み失敗などは 500 経路に任せる
  }
  return base;
}

// ===== クエリ正規化 (0002 §2・§16・§18。クエリ側のみ・書込側は対象外) =====
// 保存済みの本文は無変更のまま、検索時の問い文字列だけを整える。表・索引・
// 埋め込みモデルには触れない。フェーズ2 (2026-12-09) から既定で有効
// (QUERY_NORMALIZE=off で無効)。検索引きでは下の normalizeForSearch を通す。
// 適用順: NFKC → 空白統一 → 不可視文字除去 → 長音統一 → 反復圧縮 → 空白整理。
// 冪等。結果が空になるときは元の文字列を返す。かな折り畳み・形態素分割は
// 実施しない。小文字化は normalizeForSearch 側 (この関数の契約は変えない)。
const RE_INVISIBLE = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;
// NFKC後に残るダッシュ類 (と半角ハイフン) は、カタカナの直後に限り長音へ寄せる。
const RE_DASH_AFTER_KATAKANA = /(?<=[\u30A1-\u30FA\u30FC])[-\u2010-\u2015\u2212]/gu;

export const normalizeQuery = (q: string): string => {
  let t = q.normalize("NFKC").replace(/\s+/g, " ").replace(RE_INVISIBLE, "");
  t = t.replace(RE_DASH_AFTER_KATAKANA, "\u30FC");
  t = t.replace(/\u30FC{2,}/g, "\u30FC\u30FC");
  t = t.replace(/([!?~\u3002\u3001])\1{2,}/g, "$1$1");
  t = t.replace(/ {2,}/g, " ").trim();
  return t === "" ? q : t;
}

// 表記ゆれ補正 (0004 §5 決定12, フェーズ2 2026-12-09 askで本人確定): 検索引き
// (/memory/search・工具) の問いだけを、normalizeQuery に加えて英字の小文字化・
// 波ダッシュ (〜/～) の統一・曲がり引用符の直線化で揃える。仮名の揺れ
// (ひらがな/カタカナ) は畳まない。書込側の本文・埋め込みは変えない。冪等。
export const normalizeForSearch = (q: string): string => {
  let t = normalizeQuery(q);
  t = t.replace(/[A-Z]/g, (c) => c.toLowerCase());
  t = t.replace(/[\u301C\uFF5E]/g, "~");
  t = t.replace(/[\u201C\u201D\u201E\u201F]/g, '"').replace(/[\u2018\u2019\u201A\u201B]/g, "'");
  return t === "" ? q : t;
};

// 既定で有効 (フェーズ2で既定を on へ。QUERY_NORMALIZE=off で素通しに戻せる)
export const queryForEmbedding = (q: string): string =>
  process.env.QUERY_NORMALIZE === "off" ? q : normalizeForSearch(q);

// ===== ランキング層: 合成スコア (0004 §3・§4, フェーズ1) =====
// A(m,q) = w0 + w_sim·cos(q,m) + w_type·tw(type) + w_ref·reflog(m) + w_fresh·freshness(m,q)
// フェーズ1 (2026-12-09 askで本人確定): 成分は全て計算して rank_profile に露出
// するが、重みは挙動不変 (w_sim=1・他0) に固定し順位は現行の類似度降順と
// 一致させる。重み・時定数の較正はフェーズ3 (0004 §8 較正レジストリ) で行う。
// 候補取得の top-k は limit のまま (挙動不変のため拡げない)。ノイズ項は入れない。
const MEMORY_TYPES = ["decision", "fact", "constraint", "preference", "todo"] as const;

export type RankWeights = { w0: number; w_sim: number; w_type: number; w_ref: number; w_fresh: number };

// ===== 較正レジストリ (0004 §8 決定8, フェーズ3 2026-12-09 askで本人確定) =====
// 較正対象をここ1箇所に登録する。value = 実行時の値、range = 点でなく範囲で持つ
// 較正値 (未較正の項目は探索範囲)、status = fixed (尺度の基準で較正しない) /
// provisional (未較正の仮置き) / calibrated (golden 較正済み) / awaiting-data
// (較正材料の実績待ち)、basis = 値の根拠。実行時の定数 (RANK_PARAMS・類似ガード)
// はここから引く。投入器 (src/ingest) の写しは表との一致を unit テストで固定する。
export type CalibrationItem = {
  value: number;
  range: [number, number];
  status: "fixed" | "provisional" | "calibrated" | "awaiting-data";
  basis: string;
};

export const CALIBRATION = {
  w0: { value: 0, range: [0, 0], status: "fixed", basis: "定数項は順位に効かない (0004 §3)" },
  w_sim: { value: 1, range: [1, 1], status: "fixed", basis: "他の重みの尺度の基準 (単一ゲート, 決定1)" },
  w_type: { value: 0, range: [0, 0.2], status: "provisional", basis: "2026-12-09 較正 (golden 30問・格子 {0,0.05,0.1,0.2}): 有意な勝者なしで据え置き。0.2 は top-1 を最大25/30へ下げる (p=0.086, 非有意)" },
  w_ref: { value: 0, range: [0, 0.2], status: "awaiting-data", basis: "本番に memory_ref_stats の実績が無く較正できない" },
  w_fresh: { value: 0, range: [0, 0.2], status: "provisional", basis: "2026-12-09 較正 (golden 30問・格子 {0,0.05,0.1,0.2}): 有意な勝者なしで据え置き。時制依存の問いが少なく判別材料が薄い" },
  sim_guard: { value: 0.85, range: [0.8, 0.9], status: "provisional", basis: "書込の類似ガード (§5.1)。モデル依存で絶対値に意味は薄い (0002 §5)" },
  rrf_k: { value: 60, range: [10, 100], status: "provisional", basis: "RRF の標準定数 (0004 §5 決定9)。2026-12-09 較正: 互いに素な粒度表の融合では順位が k に依らず較正不能 (格子 {10,30,60,100} で全て同順)" },
  candidates_multiplier: { value: 3, range: [2, 5], status: "provisional", basis: "粒度ごとの候補 max(limit×m, min) (2026-12-09)" },
  candidates_min: { value: 30, range: [20, 50], status: "provisional", basis: "粒度ごとの候補 max(limit×m, min) (2026-12-09)" },
  chunk_chars: { value: 1200, range: [800, 1600], status: "provisional", basis: "投入器の節内固定長 (仮置き, 0002 §14)" },
  simhash_k: { value: 3, range: [2, 5], status: "provisional", basis: "Simhash の文字 k-gram (2026-12-09)" },
  simhash_hamming: { value: 3, range: [2, 4], status: "provisional", basis: "Simhash 候補の hamming しきい値 (0004 §5 決定10)" },
  rewrite_trigger_sim: { value: 0.55, range: [0.45, 0.65], status: "provisional", basis: "書き直しの発火: 首位類似度がこれ未満 (2026-12-09)" },
  // 整理層 (0004 §6, フェーズ4 2026-12-09 askで本人確定・全て推奨案)
  consolidate_cos: { value: 0.95, range: [0.9, 0.98], status: "provisional", basis: "統合の提案: 同じ scope の active で cos≧これ。同節2粒度ペアは除く (決定13)" },
  demote_quantile: { value: 0.1, range: [0.05, 0.2], status: "provisional", basis: "忘却の提案: 基底活性 (鮮度+reflog)/2 の下位この割合 (決定13)" },
  salience_floor: { value: 0.6, range: [0.5, 0.7], status: "provisional", basis: "非減衰の床: 顕著度がこれ以上なら忘却の対象外 (決定16)" },
  salience_w_type: { value: 1 / 3, range: [0, 1], status: "provisional", basis: "顕著度 stat-v1 の型の希少性の重み (3成分の平均, 決定16)" },
  salience_w_evidence: { value: 1 / 3, range: [0, 1], status: "provisional", basis: "顕著度 stat-v1 の根拠の強さの重み (3成分の平均, 決定16)" },
  salience_w_reflog: { value: 1 / 3, range: [0, 1], status: "awaiting-data", basis: "顕著度 stat-v1 の参照信号の重み。本番に reflog の実績が無い (決定16)" },
  promote_quiet_days: { value: 30, range: [14, 60], status: "provisional", basis: "層昇格の提案: 作成からこの日数以上・この日数訂正なし (決定13)" },
  idle_minutes: { value: 10, range: [10, 10], status: "fixed", basis: "待機時間発火: 最終アクセスからの無通信 (決定14, 較正対象外)" },
  job_budget_ms: { value: 20000, range: [10000, 40000], status: "provisional", basis: "整理ジョブ1回の実行時間の上限。超えたら scope の切れ目で中断し次回再開 (決定14)" },
  job_batch: { value: 50, range: [20, 100], status: "provisional", basis: "整理ジョブ1回で採点する記憶の上限 (scope の切れ目で判定, 決定14)" },
} satisfies Record<string, CalibrationItem>;

export const RANK_PARAMS = {
  weights: {
    w0: CALIBRATION.w0.value,
    w_sim: CALIBRATION.w_sim.value,
    w_type: CALIBRATION.w_type.value,
    w_ref: CALIBRATION.w_ref.value,
    w_fresh: CALIBRATION.w_fresh.value,
  } as RankWeights,
  // 減衰総和の時定数 (決定5, 案A)。memory_ref_stats の s1/s7/s30 に対応
  reflogTauDays: [1, 7, 30] as const,
  // 鮮度の時定数 (決定3, 案A)。constraint は減衰なし
  freshTauDays: { default: 90, current: 14, todo: 14 },
  // 雑音の畳み込み窓 (決定4): 同 subject・同問いの反復はこの窓で1回
  reflogDedupMinutes: 10,
  // 粒度融合 (決定9, フェーズ2): RRF 定数 k と粒度ごとの候補件数 max(limit×3, 30)
  rrfK: CALIBRATION.rrf_k.value,
  perGranularityCandidates: (limit: number): number =>
    Math.max(limit * CALIBRATION.candidates_multiplier.value, CALIBRATION.candidates_min.value),
} as const;

// ===== 相対時刻のクエリ時解釈 (0004 §5 決定11, フェーズ2 2026-12-09 askで本人確定) =====
// 定型語 (今日/昨日/一昨日・おととい/明日/今週/先週/来週/今月/先月/来月/今年/去年・昨年/来年。
// 「昨年」に食われないよう一昨年も読む) と N日前/N週(間)前/Nか月前/N年前 を、基準時
// (as_of か現在) の Asia/Tokyo の暦で [from, to) の区間に解く。週は月曜始まり。
// 数字は算用数字のみ (NFKC で全角も可)。本文は書き換えない (解釈結果を載せるだけ)。
export type RelativeUnit = "day" | "week" | "month" | "year";
export type RelativeSpan = { expr: string; unit: RelativeUnit; from: string; to: string };

const JST_MS = 9 * 3600_000;
const RELATIVE_WORDS: Record<string, [RelativeUnit, number]> = {
  一昨日: ["day", -2], おととい: ["day", -2], 昨日: ["day", -1], 今日: ["day", 0], 明日: ["day", 1],
  先週: ["week", -1], 今週: ["week", 0], 来週: ["week", 1],
  先月: ["month", -1], 今月: ["month", 0], 来月: ["month", 1],
  一昨年: ["year", -2], 去年: ["year", -1], 昨年: ["year", -1], 今年: ["year", 0], 来年: ["year", 1],
};
const RE_RELATIVE = new RegExp(
  "(" + Object.keys(RELATIVE_WORDS).sort((a, b) => b.length - a.length).join("|") + ")"
  + "|(\\d+)(日|週間|週|[かヶカヵケ]月|年)前", "gu");

export const resolveRelativeTimes = (text: string, base: Date): RelativeSpan[] => {
  const j = new Date(base.getTime() + JST_MS);
  const y = j.getUTCFullYear(), m = j.getUTCMonth(), d = j.getUTCDate();
  const dow = (j.getUTCDay() + 6) % 7; // 月曜=0
  const at = (yy: number, mm: number, dd: number): string => new Date(Date.UTC(yy, mm, dd) - JST_MS).toISOString();
  const span = (unit: RelativeUnit, o: number): [string, string] => {
    switch (unit) {
      case "day": return [at(y, m, d + o), at(y, m, d + o + 1)];
      case "week": return [at(y, m, d - dow + 7 * o), at(y, m, d - dow + 7 * o + 7)];
      case "month": return [at(y, m + o, 1), at(y, m + o + 1, 1)];

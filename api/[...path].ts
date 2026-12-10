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
  boolean, customType, doublePrecision, halfvec, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid,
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

// pgvector halfvec(2560) (0005 会議決定15・2026-12-10): 次索引の列。Qwen3-Embedding-4B-FP16 は
// dimensions (MRL) 指定を無視して 2560 次元固定で返す (2026-12-10 probe 実測) ため、
// 次元分岐は「Qwen3 + 2560次元」で確定した。pgvector は vector 型の HNSW 索引を
// 2000 次元までしか作れない (CI 実測 54000・hint「Use halfvec or binary quantization」)
// ので、次索引は halfvec(2560) (fp16) + halfvec_cosine_ops で組む。コサイン距離への
// 影響は fp16 の丸めのみ。旧索引 (memories.embedding) は Gemini の vector(1536) のまま
// (main = Gemini型・マージ禁止と同じ二重構成)。
// 列の定義には drizzle-orm 0.38 のネイティブ halfvec (vector_extension) を使う
// (memory_embeddings_next.embedding)。customType で dataType "halfvec(2560)" を返す形だと
// drizzle-kit 0.30 が識別子引用符付きの "halfvec(2560)" を発行して 42704 に落ちる
// (CI 実測 2回。pgvector 1.0.0 に halfvec 型は実在しても発生。drizzle-orm issue #4674
// と同根の引用符問題で、0.31.4 で native 型として修正済み)。このため drizzle-kit を
// ^0.31.11 へ、列をネイティブ halfvec へ、両方揃えて解決した (2026-12-10)。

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
// 次索引の列は halfvec(2560) (0005 決定15: Qwen3-Embedding-4B-FP16 の素の次元が
// vector 型のHNSW上限2000を超えるため、pgvector公式の半精度経路で格納する)。
export const memoryEmbeddingsNext = pgTable("memory_embeddings_next", {
  memoryId: uuid("memory_id").primaryKey(),
  model: text("model").notNull(),
  embedding: halfvec("embedding", { dimensions: 2560 }).notNull(),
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
  // 0005 §4 (後段・会議決定15): 次索引の模型は Qwen3-Embedding-4B-FP16 で、dimensions
  // (MRL) 指定を無視して 2560 次元固定で返す (2026-12-10 probe 実測)。次索引の列は
  // halfvec(2560) 固定なので、応答は 2560 次元だけで通す。EMBEDDING_DIMENSIONS_NEXT は
  // embeddingsリクエストの dimensions 指定 (既定 2560。MRL 実測用に上書きできるが、
  // 応答が 2560 次元でなければ下の検査か DB 側の制約で落ちる)。
  const dims = Number(process.env.EMBEDDING_DIMENSIONS_NEXT ?? "2560");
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
  if (embedding.length !== 2560) throw new Error("embedding (next) の次元が 2560 でない: " + embedding.length);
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
      case "year": return [at(y + o, 0, 1), at(y + o + 1, 0, 1)];
    }
  };
  const out: RelativeSpan[] = [];
  for (const mt of text.normalize("NFKC").matchAll(RE_RELATIVE)) {
    let unit: RelativeUnit, o: number;
    if (mt[1]) {
      [unit, o] = RELATIVE_WORDS[mt[1]];
    } else {
      const n = Number(mt[2]);
      unit = mt[3] === "日" ? "day" : mt[3] === "年" ? "year" : mt[3].endsWith("月") ? "month" : "week";
      o = -n;
    }
    const [from, to] = span(unit, o);
    out.push({ expr: mt[0], unit, from, to });
  }
  return out;
};

// 型重み (決定2): 自己情報量/最大。p(t) は scope 内 active の型比率 (+1平滑化)
export const typeWeights = (counts: Partial<Record<string, number>>): Record<string, number> => {
  const n = MEMORY_TYPES.reduce((a, t) => a + (counts[t] ?? 0), 0);
  const info = MEMORY_TYPES.map((t) => -Math.log(((counts[t] ?? 0) + 1) / (n + MEMORY_TYPES.length)));
  const max = Math.max(...info);
  const out: Record<string, number> = {};
  MEMORY_TYPES.forEach((t, i) => { out[t] = max > 0 ? info[i] / max : 1; });
  return out;
};

// 時制意図 (決定3)。フェーズ1は「最新/現在/今」の有無だけを見る
export type TemporalIntent = "current" | "none";
export const temporalIntent = (q: string): TemporalIntent =>
  /最新|現在|今|latest|current/i.test(q) ? "current" : "none";

export const freshnessTauDays = (type: string, intent: TemporalIntent): number => {
  if (type === "constraint") return Infinity;
  if (type === "todo") return RANK_PARAMS.freshTauDays.todo;
  return intent === "current" ? RANK_PARAMS.freshTauDays.current : RANK_PARAMS.freshTauDays.default;
};

export const freshness = (updatedAt: Date, now: Date, tauDays: number): number => {
  if (!Number.isFinite(tauDays)) return 1;
  const dtDays = Math.max(0, (now.getTime() - updatedAt.getTime()) / 86400_000);
  return Math.exp(-dtDays / tauDays);
};

export type RefStats = { s1: number; s7: number; s30: number; lastEventAt: Date };

// reflog 強度 (決定4・5): 保持した S_τ を最終イベントから読み時点まで減衰させ、
// 各時定数の S/(1+S) (値域[0,1)) を平均した要約を成分値とする。
export const reflogStrength = (stats: RefStats | null, now: Date): { value: number; sums: number[] } => {
  if (!stats) return { value: 0, sums: [0, 0, 0] };
  const dtDays = Math.max(0, (now.getTime() - stats.lastEventAt.getTime()) / 86400_000);
  const raw = [stats.s1, stats.s7, stats.s30];
  const sums = RANK_PARAMS.reflogTauDays.map((tau, i) => raw[i] * Math.exp(-dtDays / tau));
  const value = sums.reduce((a, s) => a + s / (1 + s), 0) / sums.length;
  return { value, sums };
};

export type RankComponents = { sim: number; type: number; reflog: number; freshness: number };
export type RankContributions = RankComponents & { w0: number };

export const composeActivation = (
  x: RankComponents,
  w: RankWeights,
): { activation: number; contributions: RankContributions } => {
  const contributions: RankContributions = {
    w0: w.w0,
    sim: w.w_sim * x.sim,
    type: w.w_type * x.type,
    reflog: w.w_ref * x.reflog,
    freshness: w.w_fresh * x.freshness,
  };
  const activation = contributions.w0 + contributions.sim + contributions.type
    + contributions.reflog + contributions.freshness;
  return { activation, contributions };
};

export const granularityOf = (tags: readonly string[]): string | null => {
  const g = tags.find((t) => t.startsWith("granularity:"));
  return g ? g.slice("granularity:".length) : null;
};

// 根拠の構造化カード (決定7): 引用の妥当性と源の一意復元を分けて持つ。
// フェーズ1は構造判定のみ (支持の意味判定は行わず unverified と明記)。
export type RefKind = "knowledge" | "doi" | "url" | "other";
export const classifyRef = (ref: string): { kind: RefKind; restorable: boolean } => {
  const s = ref.trim();
  if (s.startsWith("knowledge://")) {
    return { kind: "knowledge", restorable: /^knowledge:\/\/[^/@#\s]+\/[^@#\s]+@[^#\s]+#\S+$/u.test(s) };
  }
  if (/^10\.\d{4,9}\/\S+$/u.test(s) || /^https?:\/\/(dx\.)?doi\.org\/10\.\d{4,9}\/\S+$/iu.test(s)) {
    return { kind: "doi", restorable: true };
  }
  if (/^https?:\/\//iu.test(s)) {
    try { new URL(s); return { kind: "url", restorable: true }; } catch { return { kind: "url", restorable: false }; }
  }
  return { kind: "other", restorable: false };
};

export type EvidenceCard = {
  citation: { status: "quoted" | "ref-only" | "none"; support: "unverified"; items: number };
  source: { refs: Array<{ ref: string; kind: RefKind; restorable: boolean }>; unique: boolean };
};

export const evidenceCard = (evidence: readonly EvidenceItem[]): EvidenceCard => {
  const status = evidence.length === 0 ? "none"
    : evidence.some((e) => typeof e.quote === "string" && e.quote.trim() !== "") ? "quoted" : "ref-only";
  const seen = new Set<string>();
  const refs: EvidenceCard["source"]["refs"] = [];
  for (const e of evidence) {
    if (seen.has(e.ref)) continue;
    seen.add(e.ref);
    refs.push({ ref: e.ref, ...classifyRef(e.ref) });
  }
  return {
    citation: { status, support: "unverified", items: evidence.length },
    source: { refs, unique: refs.filter((r) => r.restorable).length === 1 },
  };
};

export type RankCandidate = {
  id: string;
  type: string;
  sim: number;
  updatedAt: Date;
  tags: readonly string[];
  refStats: RefStats | null;
};

export type RankExplain = {
  order: "composite" | "rrf";
  dominant: keyof RankComponents;
  contributions: RankContributions;
  gap_to_next: number | null;
  gap_driver: keyof RankComponents | null;
  intent: TemporalIntent;
  freshness_tau_days: number | null;
};

export type RankProfile = RankComponents & {
  granularityRanks: Record<string, number>;
  activation: number;
  reflog_sums: number[];
  rrf: { list: string; rank: number; score: number } | null;
  explain: RankExplain;
};

const COMPONENT_KEYS = ["sim", "type", "reflog", "freshness"] as const;

// 候補 (類似度降順で渡す) に合成スコアを付けて並べ替える。同点は入力順 (安定)。
// opts.rrfK を渡すと粒度融合 (決定9): 粒度別 (section/fixed/タグ無し) の順位表を
// 合成スコア順で作り、score_rrf = Σ_g 1/(k + r_g) で融合する (同点は合成スコア順)。
// 説明は問い依存: この問いで最も寄与した成分と、最終順の次点との差を作った成分を名指す。
export const rankCandidates = <C extends RankCandidate>(
  cands: readonly C[],
  ctx: { now: Date; intent: TemporalIntent; typeWeights: Record<string, number> },
  weights: RankWeights = RANK_PARAMS.weights,
  opts: { rrfK?: number } = {},
): Array<C & { profile: RankProfile }> => {
  const scored = cands.map((c, i) => {
    const tau = freshnessTauDays(c.type, ctx.intent);
    const ref = reflogStrength(c.refStats, ctx.now);
    const x: RankComponents = {
      sim: c.sim,
      type: ctx.typeWeights[c.type] ?? 0,
      reflog: ref.value,
      freshness: freshness(c.updatedAt, ctx.now, tau),
    };
    return { c, i, x, tau, sums: ref.sums, ...composeActivation(x, weights) };
  });
  scored.sort((a, b) => (b.activation - a.activation) || (a.i - b.i));
  const listCount: Record<string, number> = {};
  const listed = scored.map((s, k) => {
    const g = granularityOf(s.c.tags);
    const list = g ?? "untagged";
    listCount[list] = (listCount[list] ?? 0) + 1;
    const rank = listCount[list];
    const rrf = opts.rrfK === undefined ? null : { list, rank, score: 1 / (opts.rrfK + rank) };
    return { ...s, g, rank, rrf, k };
  });
  if (opts.rrfK !== undefined) {
    listed.sort((a, b) => ((b.rrf?.score ?? 0) - (a.rrf?.score ?? 0)) || (a.k - b.k));
  }
  return listed.map((s, k) => {
    const next = listed[k + 1];
    const granularityRanks: Record<string, number> = s.g ? { [s.g]: s.rank } : {};
    const dominant = COMPONENT_KEYS.reduce((best, key) =>
      Math.abs(s.contributions[key]) > Math.abs(s.contributions[best]) ? key : best, "sim" as keyof RankComponents);
    let gapDriver: keyof RankComponents | null = null;
    if (next) {
      let bestDiff = 0;
      for (const key of COMPONENT_KEYS) {
        const d = s.contributions[key] - next.contributions[key];
        if (d > bestDiff) { bestDiff = d; gapDriver = key; }
      }
    }
    return {
      ...s.c,
      profile: {
        ...s.x,
        granularityRanks,
        activation: s.activation,
        reflog_sums: s.sums,
        rrf: s.rrf,
        explain: {
          order: opts.rrfK === undefined ? "composite" : "rrf",
          dominant,
          contributions: s.contributions,
          gap_to_next: next ? s.activation - next.activation : null,
          gap_driver: gapDriver,
          intent: ctx.intent,
          freshness_tau_days: Number.isFinite(s.tau) ? s.tau : null,
        },
      },
    };
  });
};

// scope 内 active の型別件数 (型重みの統計)
const typeCountsIn = async (scope: { type: string; id: string }): Promise<Record<string, number>> => {
  const rows = await db.select({ type: memories.type, n: sql<number>`count(*)::int` }).from(memories)
    .where(and(eq(memories.status, "active"), eq(memories.scopeType, scope.type), eq(memories.scopeId, scope.id)))
    .groupBy(memories.type);
  const out: Record<string, number> = {};
  for (const r of rows) out[r.type] = Number(r.n);
  return out;
};

// 補助表が未作成の環境 (db:push 前の本番等) でも検索を落とさない: 読めなければ統計なし
const refStatsFor = async (ids: string[]): Promise<Map<string, RefStats>> => {
  const out = new Map<string, RefStats>();
  if (ids.length === 0) return out;
  try {
    const rows = await db.select().from(memoryRefStats).where(inArray(memoryRefStats.memoryId, ids));
    for (const r of rows) out.set(r.memoryId, { s1: r.s1, s7: r.s7, s30: r.s30, lastEventAt: r.lastEventAt });
  } catch (e) {
    console.error("memory_ref_stats read skipped:", e instanceof Error ? e.message : e);
  }
  return out;
};

// reflog の増分更新 (決定4・5)。S_τ ← S_τ·exp(-Δt/τ) + 1 を1文の upsert で行う。
// 同じ subject・同じ問いの窓内反復は畳む (値も最終時刻も動かさない)。
export const bumpRefStats = async (ids: string[], subject: string, query: string, now: Date = new Date()): Promise<void> => {
  if (ids.length === 0) return;
  const qh = createHash("sha256").update(query).digest("hex");
  const [t1, t7, t30] = RANK_PARAMS.reflogTauDays;
  const dt = sql`(extract(epoch from (excluded.last_event_at - memory_ref_stats.last_event_at)) / 86400.0)`;
  const dup = sql`(memory_ref_stats.last_subject = excluded.last_subject
    AND memory_ref_stats.last_query_hash = excluded.last_query_hash
    AND excluded.last_event_at - memory_ref_stats.last_event_at
        < make_interval(mins => ${RANK_PARAMS.reflogDedupMinutes}))`;
  const bump = (col: string, tau: number) =>
    sql`CASE WHEN ${dup} THEN ${sql.raw("memory_ref_stats." + col)}
      ELSE ${sql.raw("memory_ref_stats." + col)} * exp(-greatest(${dt}, 0) / ${tau}) + 1 END`;
  await db.insert(memoryRefStats)
    .values([...new Set(ids)].map((memoryId) => ({
      memoryId, s1: 1, s7: 1, s30: 1, lastEventAt: now, lastSubject: subject, lastQueryHash: qh,
    })))
    .onConflictDoUpdate({
      target: memoryRefStats.memoryId,
      set: {
        s1: bump("s1", t1),
        s7: bump("s7", t7),
        s30: bump("s30", t30),
        lastEventAt: sql`CASE WHEN ${dup} THEN memory_ref_stats.last_event_at ELSE excluded.last_event_at END`,
        lastSubject: sql`excluded.last_subject`,
        lastQueryHash: sql`excluded.last_query_hash`,
      },
    });
};

// ===== 空振りの書き直し第一段 (0004 §8 決定19, フェーズ3 2026-12-09 askで本人確定) =====
// 規則ベース: 正規化 (normalizeForSearch) した問いから、ひらがなの連なり (助詞・
// 「はどうなっているか」等の疑問の定型句) と疑問の漢字語を剥がした語列で再検索し、
// 元の結果と RRF で融合する。発火は0件か首位類似度 < rewrite_trigger_sim。
// 本番は既定 off (QUERY_REWRITE=on で有効)。問いの側だけで、golden の期待側・索引は触らない。
const INTERROGATIVE_KANJI = new Set(["何", "誰", "何故", "如何"]);

export const rewriteQuery = (q: string): string | null => {
  const t = normalizeForSearch(q);
  const words = t.split(/[\u3041-\u309F\s、。,.!?「」『』()（）]+/u)
    .filter((w) => w !== "" && !/^[\u30FC~\-_:/]+$/u.test(w) && !INTERROGATIVE_KANJI.has(w));
  const out = words.join(" ");
  return out === "" || out === t ? null : out;
};

export const rewriteEnabled = (): boolean => process.env.QUERY_REWRITE === "on";

export const shouldRewrite = (results: ReadonlyArray<{ similarity: number }>): "empty" | "low-similarity" | null => {
  if (results.length === 0) return "empty";
  return results[0].similarity < CALIBRATION.rewrite_trigger_sim.value ? "low-similarity" : null;
};

/** 複数列の順位 (元の結果・書き直し第一段・第二段) を RRF で融合した id 列
 *  (同点は先頭の列ほど早い出現順)。0005 §2 論点3: 2列固定から可変長へ一般化。 */
export const fuseRewrite = (lists: readonly (readonly string[])[], k: number): string[] => {
  const score = new Map<string, number>();
  const order: string[] = [];
  const add = (ids: readonly string[]) => ids.forEach((id, i) => {
    if (!score.has(id)) { score.set(id, 0); order.push(id); }
    score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1));
  });
  lists.forEach(add);
  return order.map((id, i) => ({ id, i, s: score.get(id) ?? 0 }))
    .sort((x, y) => (y.s - x.s) || (x.i - y.i)).map((x) => x.id);
};

// ===== 空振りの書き直し第二段 (0005 §2, 2026-12-10 askで本人確定・全論点推奨案) =====
// LLM言い換え: OpenAI互換 chat completions に「問いだけ」を送って言い換え語列を
// 作る (検索結果・記憶本文は送らない。トークン削減と Zero Data Retention の両面)。
// 発火条件は第一段と同一 (0件か首位類似度 < rewrite_trigger_sim) で、第一段が語列を
// 返さなかった問いも対象。QUERY_REWRITE_LLM は第一段 (QUERY_REWRITE) と独立で、
// 第二段単独でも動く。LLM呼び出しは検索1回につき最大1回。
// 失敗 (timeout・429・5xx・空応答・破損) は第二段が無かったものとして扱い、検索全体は
// 落とさない (journal には1行のみ)。
export const rewriteLlmEnabled = (): boolean => process.env.QUERY_REWRITE_LLM === "on";

export const rewriteQueryLlm = async (q: string): Promise<string | null> => {
  const base = process.env.REWRITE_LLM_BASE_URL;
  const key = process.env.REWRITE_LLM_API_KEY;
  const model = process.env.REWRITE_LLM_MODEL;
  // 設定が揃っていなければ第二段は無かったもの (外部APIも呼ばない)
  if (!base || !key || !model) return null;
  try {
    const res = await fetch(stripTrailingSlashes(base) + "/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + key },
      body: JSON.stringify({
        model,
        temperature: 0,
        // max_tokens 512 + reasoning_effort low: gpt-oss-120b は reasoning が
        // max_tokens を食い潰す (128だと content null で finish_reason length の
        // 実測 2026-12-10)。low で 0.53s・52 token で成立した実測に基づく。
        max_tokens: 512,
        reasoning_effort: "low",
        messages: [
          {
            role: "system",
            content: "検索クエリの書き直し装置。出力は言い換え語列のみ。前置き・説明・箇条書きは禁止。",
          },
          { role: "user", content: q },
        ],
      }),
      signal: AbortSignal.timeout(Number(process.env.REWRITE_LLM_TIMEOUT_MS ?? "5000")),
    });
    if (!res.ok) {
      console.error("rewrite-llm skipped: HTTP " + res.status);
      return null;
    }
    const json = (await res.json()) as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      console.error("rewrite-llm skipped: broken response");
      return null;
    }
    const out = content.trim();
    // 空応答・複数行 (前置きや箇条書きの混入)・異常に長い語列は破損扱いで第二段無し
    if (out === "" || out.includes("\n") || out.length > 2000) {
      console.error("rewrite-llm skipped: empty or malformed output");
      return null;
    }
    return out;
  } catch (e) {
    console.error("rewrite-llm skipped:", e instanceof Error ? e.name + ": " + e.message : e);
    return null;
  }
};

// --- 検索: semantic 近傍（§5.2） ---
// 候補の取得 (埋め込み1回+粒度別の近傍) と、その順位計算の文脈。較正器は
// これを1問1回だけ呼び、重み・RRF 定数を差し替えて手元で並べ直す (API 費用を増やさない)。
// index = "next" は二重索引 (決定15) の次索引 (memory_embeddings_next) を引く。
// 問いの埋め込みも次索引の模型で作り、次索引に行が無い記憶は候補に出ない。
export const searchCandidates = async (p: SearchInput, q: string = p.q, index: IndexName = "primary") => {
  const { embedding: vec, model } = index === "next"
    ? await embedNext(queryForEmbedding(q))
    : await embedWithRetry(queryForEmbedding(q));
  const vecJson = JSON.stringify(vec);
  const emb = index === "next" ? sql`${memoryEmbeddingsNext.embedding}` : sql`${memories.embedding}`;
  const conds = [
    eq(memories.status, "active"),
    index === "next" ? eq(memoryEmbeddingsNext.model, model) : isNotNull(memories.embedding),
    eq(memories.scopeType, p.scope.type),
    eq(memories.scopeId, p.scope.id),
    inArray(memories.trust, p.trust),
    p.types && p.types.length > 0 ? inArray(memories.type, p.types) : undefined,
    p.as_of ? lte(memories.validFrom, new Date(p.as_of)) : undefined,
  ].filter(Boolean);
  // 近傍索引の窓を通す (vectorScan, M05): HNSW はフィルタ (scope/trust 等) を
  // 無視して全体近傍のみ返すので、 iterative scan なしでは該当行が 0 件に
  // なる実測があった。ここも tx 内で SET LOCAL してから同じ接続で読む。
  // 粒度融合 (0004 §5 決定9, フェーズ2): 粒度別 (section/fixed/タグ無し) に
  // max(limit×3, 30) 件ずつ近傍を取り、合成スコア順の粒度別順位表を RRF で融合する。
  // 索引は粒度別のまま (融合は検索時の順位計算に限る)。
  const perList = RANK_PARAMS.perGranularityCandidates(p.limit);
  const listConds = [
    sql`${memories.tags} @> ARRAY['granularity:section']::text[]`,
    sql`${memories.tags} @> ARRAY['granularity:fixed']::text[]`,
    sql`NOT (${memories.tags} && ARRAY['granularity:section', 'granularity:fixed']::text[])`,
  ];
  const lists = await vectorScanOn(db, async (tx) => {
    const out = [];
    for (const lc of listConds) {
      // 次索引の列は halfvec(2560) (0005 決定15) なので、比較対象のキャストも索引に
      // 合わせる (halfvec <=> vector の演算子は無い。primary は従来どおり vector)。
      const simExpr = index === "next"
        ? sql<number>`1 - (${emb} <=> ${vecJson}::halfvec)`
        : sql<number>`1 - (${emb} <=> ${vecJson}::vector)`;
      const orderExpr = index === "next"
        ? sql`${emb} <=> ${vecJson}::halfvec`
        : sql`${emb} <=> ${vecJson}::vector`;
      const base = tx.select({
        id: memories.id,
        type: memories.type,
        title: memories.title,
        content: memories.content,
        reason: memories.reason,
        evidence: memories.evidence,
        trust: memories.trust,
        supersedes: memories.supersedes,
        validFrom: memories.validFrom,
        createdAt: memories.createdAt,
        updatedAt: memories.updatedAt,
        tags: memories.tags,
        similarity: simExpr,
      }).from(memories).$dynamic();
      const joined = index === "next"
        ? base.innerJoin(memoryEmbeddingsNext, eq(memoryEmbeddingsNext.memoryId, memories.id))
        : base;
      out.push(await joined
        .where(and(...conds, lc))
        .orderBy(orderExpr)
        .limit(perList));
    }
    return out;
  });
  const seen = new Set<string>();
  const rows = lists.flat().filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
    .sort((a, b) => Number(b.similarity) - Number(a.similarity));
  // 鮮度・reflog・相対時刻の基準時は as_of (監査再現) か現在 (決定11: 基準時の明示注入)
  const now = p.as_of ? new Date(p.as_of) : new Date();
  const [counts, stats] = await Promise.all([typeCountsIn(p.scope), refStatsFor(rows.map((r) => r.id))]);
  return {
    model,
    now,
    cands: rows.map((r) => ({ ...r, sim: Number(r.similarity), refStats: stats.get(r.id) ?? null })),
    // 時制意図は元の問いから取る (書き直しは語列なので時制の手がかりを落とす)
    ctx: { now, intent: temporalIntent(p.q), typeWeights: typeWeights(counts) },
  };
};

// 索引の切替 (決定15・17・2026-12-11 env改訂): 検索が既定で引く索引。repo既定は
// primary (CI/db試験は「書込は旧索引・書いたら直ちに当たる」前提。94bef7f2 の定数
// nextでdb 18件が赤になった実測)。本番は .env の INDEX_SWITCH_ACTIVE=next で切替、
// 巻き戻しは未設定へ戻すだけ (旧索引は物理削除するまで残っている)。
export type IndexName = "primary" | "next";
export const INDEX_SWITCH: { readonly active: IndexName } = {
  // 綴り違いは全て primary へ落とす (fail-safe は旧索引側)
  active: process.env.INDEX_SWITCH_ACTIVE === "next" ? "next" : "primary",
};

export type SearchOptions = {
  // 二重索引の比較 (評価器) 用。既定は INDEX_SWITCH.active
  index?: IndexName;
  // 評価器だけが使う内部引数 (API と env には出さない): 構成の差し替え
  weights?: RankWeights;
  rrfK?: number;
  // 書き直し: "auto" = 発火条件で判定 (既定は QUERY_REWRITE)、"force" = 必ず書き直す、false = しない
  rewrite?: "auto" | "force" | false;
};

export const searchMemories = async (p: SearchInput, opts: SearchOptions = {}) => {
  const weights = opts.weights ?? RANK_PARAMS.weights;
  const rrfK = opts.rrfK ?? RANK_PARAMS.rrfK;
  const mode = opts.rewrite ?? (rewriteEnabled() ? "auto" : false);
  const index = opts.index ?? INDEX_SWITCH.active;
  const first = await searchCandidates(p, p.q, index);
  // ランキング層 (0004 §3・§4): 合成スコアで並べ、rank_profile と根拠カードを付ける
  let ranked: Array<(typeof first.cands)[number] & { profile: RankProfile & { rewrite?: { fused: true; q: string; source: "rule" | "llm" | null } } }> =
    rankCandidates(first.cands, first.ctx, weights, { rrfK }).slice(0, p.limit);
  // 発火判定 (0005 §2 論点1): 第一段・第二段とも同一条件 (0件か首位類似度 < 閾値)。
  // 第二段 (QUERY_REWRITE_LLM) は第一段 (QUERY_REWRITE) と独立で、mode=false でも
  // 単独で発火できる。どちらも走り得ない時は判定もしない (旧挙動のまま)。
  const llmOn = rewriteLlmEnabled();
  const reason = mode === "force" ? "forced"
    : mode === "auto" || llmOn ? shouldRewrite(ranked) : null;
  const rq = reason && mode !== false ? rewriteQuery(p.q) : null;
  const llmQ = reason && llmOn ? await rewriteQueryLlm(p.q) : null;
  // 3列融合 (0005 §2 論点3): 元の結果・第一段・第二段の順で一括 RRF 融合。
  // 同じ語列に書き直した段は1本にまとめる (埋め込みの重複呼び出しをしない)。
  const rewrites: Array<{ q: string; source: "rule" | "llm" }> = [];
  if (rq) rewrites.push({ q: rq, source: "rule" });
  if (llmQ && !rewrites.some((w) => w.q === llmQ)) rewrites.push({ q: llmQ, source: "llm" });
  if (rewrites.length > 0) {
    const byId = new Map(ranked.map((r) => [r.id, r]));
    const sources = new Map<string, "rule" | "llm">();
    const lists: string[][] = [ranked.map((r) => r.id)];
    for (const w of rewrites) {
      const second = await searchCandidates(p, w.q, index);
      const rankedN = rankCandidates(second.cands, first.ctx, weights, { rrfK }).slice(0, p.limit);
      for (const r of rankedN) {
        if (!byId.has(r.id)) byId.set(r.id, r);
        if (!sources.has(r.id)) sources.set(r.id, w.source);
      }
      lists.push(rankedN.map((r) => r.id));
    }
    const fusedQ = rewrites[0].q;
    ranked = fuseRewrite(lists, rrfK).slice(0, p.limit)
      .map((id) => {
        const r = byId.get(id)!;
        // profile.rewrite (0005 §2 論点6): source は「この記憶を拾った書き直しの段」。
        // 元の結果にだけ居た記憶は融合の影響下だが、拾った段の出所は無いので null。
        return { ...r, profile: { ...r.profile, rewrite: { fused: true as const, q: fusedQ, source: sources.get(id) ?? null } } };
      });
  }
  const basetime = first.now.toISOString();
  const relativeTime = resolveRelativeTimes(p.q, first.now);
  return {
    matched_by: ["semantic"] as string[],
    model: first.model,
    index,
    rank: { weights, basis: "composite-v1+rrf", rrf_k: rrfK },
    rewrite: {
      enabled: mode !== false || llmOn,
      triggered: rq !== null || llmQ !== null,
      reason: rq !== null || llmQ !== null ? reason : null,
      q: rq ?? llmQ,
      source: rq ? "rule" : llmQ ? "llm" : null,
      llm_q: llmQ,
    },
    basetime,
    relative_time: relativeTime,
    results: ranked.map((r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      content: r.content,
      reason: r.reason,
      evidence: r.evidence,
      trust: r.trust,
      supersedes: r.supersedes,
      valid_from: r.validFrom.toISOString(),
      created_at: r.createdAt.toISOString(),
      similarity: Number(r.similarity),
      profile: { ...r.profile, basetime, relative_time: relativeTime },
      card: {
        ...evidenceCard(r.evidence),
        rank_basis: r.profile.explain,
        // 本文の相対時刻は書込時刻を基準に解く (本文は書き換えない)
        relative_time: {
          anchor: r.createdAt.toISOString(),
          spans: resolveRelativeTimes(r.title + "\n" + r.content, r.createdAt),
        },
      },
    })),
  };
};

// ===== 整理層 (0004 §6 決定13・14・16, フェーズ4 2026-12-09 askで本人確定・全て推奨案) =====
// 演算は「提案」を memory_ops に記録するだけで memories を変えない (適用は人)。
//   統合: 同じ scope の active で cos≧consolidate_cos の組。同節2粒度ペア (投入器が
//         意図して作る section/fixed の対) は除く。古い方を expire する提案。
//   忘却: 自動の失効はしない。基底活性の下位 demote_quantile のうち顕著度が床未満の
//         ものを「休眠」へ降格する提案。休眠は付けるだけで順位には使わない。
//   層昇格: provisional → verified の提案。源へ一意に戻れ、作成から promote_quiet_days
//         以上・同じ日数訂正なし、同じ源で衝突する active が無いこと。
// 本番には reflog の実績がまだ無いので、活性化の低下は実質「古さ」で測ることになる。

// 根拠の強さ: 源へ一意に戻れる=1、根拠あり=0.5、無し=0
export const evidenceStrength = (evidence: readonly EvidenceItem[]): number => {
  if (evidence.length === 0) return 0;
  return evidenceCard(evidence).source.unique ? 1 : 0.5;
};

export type SalienceInput = { type: string; evidence: readonly EvidenceItem[]; reflog: number };
export type SalienceScore = { score: number; scorer: string; components: { type: number; evidence: number; reflog: number } };

// 顕著度採点器 (決定16): 版名で引く差し替え可能な口。統計版 stat-v1 のみ実装し、
// 学習版は後知恵ラベル (検索で使われた実績) が溜まってから足す。
export const SALIENCE_SCORERS: Record<string, (x: SalienceInput, tw: Record<string, number>) => SalienceScore> = {
  "stat-v1": (x, tw) => {
    const components = { type: tw[x.type] ?? 0, evidence: evidenceStrength(x.evidence), reflog: x.reflog };
    const w = [CALIBRATION.salience_w_type.value, CALIBRATION.salience_w_evidence.value, CALIBRATION.salience_w_reflog.value];
    const score = (w[0] * components.type + w[1] * components.evidence + w[2] * components.reflog) / (w[0] + w[1] + w[2]);
    return { score, scorer: "stat-v1", components };
  },
};

export const scoreSalience = (x: SalienceInput, tw: Record<string, number>, scorer = "stat-v1"): SalienceScore => {
  const f = SALIENCE_SCORERS[scorer];
  if (!f) throw new Error("unknown salience scorer: " + scorer);
  return f(x, tw);
};

// 同節2粒度ペア: 両方が投入器の記憶 (knowledge-ingest) で evidence の ref を共有する
export const isIngestSibling = (
  a: { tags: readonly string[]; evidence: readonly EvidenceItem[] },
  b: { tags: readonly string[]; evidence: readonly EvidenceItem[] },
): boolean => {
  if (!a.tags.includes("knowledge-ingest") || !b.tags.includes("knowledge-ingest")) return false;
  const refs = new Set(a.evidence.map((e) => e.ref));
  return b.evidence.some((e) => refs.has(e.ref));
};

// 基底活性 (忘却の物差し): (鮮度 + reflog) / 2。鮮度は時制意図なしの τ
export const baseActivation = (x: { type: string; updatedAt: Date; reflog: number }, now: Date): number =>
  (freshness(x.updatedAt, now, freshnessTauDays(x.type, "none")) + x.reflog) / 2;

// 基底活性の下位 floor(n × demote_quantile) 件のうち、顕著度が床未満のもの
export const selectDemotions = (items: ReadonlyArray<{ id: string; base: number; salience: number }>): string[] => {
  const k = Math.floor(items.length * CALIBRATION.demote_quantile.value);
  if (k <= 0) return [];
  return [...items].sort((a, b) => a.base - b.base).slice(0, k)
    .filter((x) => x.salience < CALIBRATION.salience_floor.value).map((x) => x.id);
};

export const promoteEligible = (
  x: { trust: string; evidence: readonly EvidenceItem[]; createdAt: Date; lastCorrectAt: Date | null; conflicts: number },
  now: Date,
): boolean => {
  const quiet = CALIBRATION.promote_quiet_days.value * 86400_000;
  return x.trust === "provisional"
    && evidenceCard(x.evidence).source.unique
    && now.getTime() - x.createdAt.getTime() >= quiet
    && (x.lastCorrectAt === null || now.getTime() - x.lastCorrectAt.getTime() >= quiet)
    && x.conflicts === 0;
};

const opKeyOf = (kind: string, memoryId: string, partnerId: string | null) =>
  kind + ":" + memoryId + ":" + (partnerId ?? "-");

type OpDraft = { kind: "consolidate" | "demote" | "promote"; memoryId: string; partnerId: string | null; detail: Record<string, unknown> };

// 1つの scope を整理する: 顕著度の採点 (memory_salience) と提案の記録 (memory_ops)
const consolidateScope = async (scope: { type: string; id: string }, now: Date) => {
  const rows = await db.select({
    id: memories.id, type: memories.type, evidence: memories.evidence, tags: memories.tags, trust: memories.trust,
    createdAt: memories.createdAt, updatedAt: memories.updatedAt,
  }).from(memories)
    .where(and(eq(memories.status, "active"), eq(memories.scopeType, scope.type), eq(memories.scopeId, scope.id)));
  if (rows.length === 0) return { scored: 0, proposed: 0 };
  const ids = rows.map((r) => r.id);
  const [counts, stats] = await Promise.all([typeCountsIn(scope), refStatsFor(ids)]);
  const tw = typeWeights(counts);
  const reflogOf = (id: string) => reflogStrength(stats.get(id) ?? null, now).value;

  // 顕著度 (決定16)。休眠の印は保ったまま点だけ更新する
  const scored = rows.map((r) => ({ r, s: scoreSalience({ type: r.type, evidence: r.evidence, reflog: reflogOf(r.id) }, tw) }));
  await db.insert(memorySalience)
    .values(scored.map(({ r, s }) => ({ memoryId: r.id, score: s.score, scorer: s.scorer, components: s.components, scoredAt: now })))
    .onConflictDoUpdate({
      target: memorySalience.memoryId,
      set: { score: sql`excluded.score`, scorer: sql`excluded.scorer`, components: sql`excluded.components`, scoredAt: sql`excluded.scored_at` },
    });

  const drafts: OpDraft[] = [];
  const byId = new Map(rows.map((r) => [r.id, r]));

  // 統合: 同 scope 内の cos≧consolidate_cos の組 (自己結合。個人の scope は小さい)
  const pairs = await db.execute(sql`
    SELECT a.id AS a, b.id AS b, 1 - (a.embedding <=> b.embedding) AS cos
    FROM memories a JOIN memories b
      ON a.scope_type = b.scope_type AND a.scope_id = b.scope_id AND a.id < b.id
    WHERE a.status = 'active' AND b.status = 'active'
      AND a.embedding IS NOT NULL AND b.embedding IS NOT NULL
      AND a.embedding_model = b.embedding_model
      AND a.scope_type = ${scope.type} AND a.scope_id = ${scope.id}
      AND (a.embedding <=> b.embedding) <= ${1 - CALIBRATION.consolidate_cos.value}`);
  for (const p of pairs as unknown as Array<{ a: string; b: string; cos: number | string }>) {
    const x = byId.get(p.a);
    const y = byId.get(p.b);
    if (!x || !y || isIngestSibling(x, y)) continue;
    const [older, newer] = x.createdAt.getTime() <= y.createdAt.getTime() ? [x, y] : [y, x];
    drafts.push({ kind: "consolidate", memoryId: older.id, partnerId: newer.id, detail: { cos: Number(p.cos), keep: newer.id } });
  }

  // 忘却: 休眠降格の提案
  const salienceOf = new Map(scored.map(({ r, s }) => [r.id, s.score]));
  const items = rows.map((r) => ({ id: r.id, base: baseActivation({ type: r.type, updatedAt: r.updatedAt, reflog: reflogOf(r.id) }, now), salience: salienceOf.get(r.id)! }));
  const baseOf = new Map(items.map((i) => [i.id, i.base]));
  for (const id of selectDemotions(items)) {
    drafts.push({ kind: "demote", memoryId: id, partnerId: null, detail: { base: baseOf.get(id), salience: salienceOf.get(id), floor: CALIBRATION.salience_floor.value } });
  }

  // 層昇格: 最後の訂正時刻と、同じ源を引く他の active (同節2粒度ペアを除く) の数
  const provisional = rows.filter((r) => r.trust === "provisional" && evidenceCard(r.evidence).source.unique);
  if (provisional.length > 0) {
    const corr = await db.select({ id: memoryRevisions.memoryId, at: sql<Date>`max(${memoryRevisions.changedAt})` })
      .from(memoryRevisions)
      .where(and(inArray(memoryRevisions.memoryId, provisional.map((r) => r.id)), eq(memoryRevisions.event, "correct")))
      .groupBy(memoryRevisions.memoryId);
    const lastCorrect = new Map(corr.map((c) => [c.id, new Date(c.at)]));
    for (const r of provisional) {
      const src = evidenceCard(r.evidence).source.refs.find((x) => x.restorable)!.ref;
      const conflicts = rows.filter((o) => o.id !== r.id && o.evidence.some((e) => e.ref === src) && !isIngestSibling(r, o)).length;
      if (promoteEligible({ trust: r.trust, evidence: r.evidence, createdAt: r.createdAt, lastCorrectAt: lastCorrect.get(r.id) ?? null, conflicts }, now)) {
        drafts.push({ kind: "promote", memoryId: r.id, partnerId: null, detail: { source: src } });
      }
    }
  }

  if (drafts.length > 0) {
    await db.insert(memoryOps).values(drafts.map((d) => ({
      opKey: opKeyOf(d.kind, d.memoryId, d.partnerId),
      kind: d.kind, memoryId: d.memoryId, partnerId: d.partnerId,
      scopeType: scope.type, scopeId: scope.id, detail: d.detail, createdAt: now,
    }))).onConflictDoNothing({ target: memoryOps.opKey });
  }
  return { scored: rows.length, proposed: drafts.length };
};

// 待機時間発火 (決定14): 最終アクセス (参照ログ) から idle_minutes の無通信
export const isIdle = async (now: Date = new Date()): Promise<boolean> => {
  const [r] = await db.select({ last: sql<Date | null>`max(${referenceLogs.createdAt})` }).from(referenceLogs);
  if (!r?.last) return true;
  return now.getTime() - new Date(r.last).getTime() >= CALIBRATION.idle_minutes.value * 60_000;
};

const JOB_NAME = "consolidate";
// cursor は job_cursors.cursor (text) に永続化する。PostgreSQL の text は NUL (0x00) を
// 格納できない (invalid byte sequence for encoding "UTF8": 0x00) ので、旧実装の \u0000 区切りは
// 中断時に必ず cursor の書込みで落ち、cron は例外を握り潰して unavailable になっていた
// (2026-12-09 さくらVPS移管の試験で発覚。Vercel 本番も同じ穴)。区切りは US (0x1f) に変える。
// 文字列比較の全順序は保たれ、旧区切りの cursor 行は一度も書けていないので互換の懸念も無い。
const scopeKey = (s: { type: string; id: string }) => s.type + "\u001f" + s.id;

// 整理ジョブ: scope 単位に進め、実行時間 (job_budget_ms) か件数 (job_batch) の上限を
// 超えたら scope の切れ目で中断し、続きの位置を job_cursors に残す (次の待機時間に再開)。
// scope を指定したときはその scope だけを整理し、続きの位置は触らない。
export const runConsolidationJob = async (
  opts: { scope?: { type: string; id: string }; now?: Date; budgetMs?: number; batch?: number } = {},
): Promise<{ done: boolean; scopes: number; scored: number; proposed: number; cursor: string | null }> => {
  const now = opts.now ?? new Date();
  if (opts.scope) {
    const r = await consolidateScope(opts.scope, now);
    return { done: true, scopes: 1, ...r, cursor: null };
  }
  const started = Date.now();
  const budget = opts.budgetMs ?? CALIBRATION.job_budget_ms.value;
  const batch = opts.batch ?? CALIBRATION.job_batch.value;
  const [cur] = await db.select().from(jobCursors).where(eq(jobCursors.name, JOB_NAME)).limit(1);
  const after = cur?.cursor ?? null;
  const scopes = (await db.selectDistinct({ type: memories.scopeType, id: memories.scopeId }).from(memories)
    .where(eq(memories.status, "active")))
    .sort((a, b) => (scopeKey(a) < scopeKey(b) ? -1 : scopeKey(a) > scopeKey(b) ? 1 : 0))
    .filter((s) => after === null || scopeKey(s) > after);
  let scored = 0;
  let proposed = 0;
  let n = 0;
  let last: string | null = after;
  for (const sc of scopes) {
    if (n > 0 && (Date.now() - started >= budget || scored >= batch)) break;
    const r = await consolidateScope(sc, now);
    scored += r.scored;
    proposed += r.proposed;
    last = scopeKey(sc);
    n++;
  }
  const done = n === scopes.length;
  const cursor = done ? null : last;
  await db.insert(jobCursors).values({ name: JOB_NAME, cursor, updatedAt: now })
    .onConflictDoUpdate({ target: jobCursors.name, set: { cursor, updatedAt: now } });
  return { done, scopes: n, scored, proposed, cursor };
};

// 書込時の採点 (決定16)。失敗しても書込は落とさない (補助表が未作成の環境等)
export const scoreOnWrite = async (row: Pick<MemoryRow, "id" | "type" | "evidence" | "scopeType" | "scopeId">): Promise<void> => {
  try {
    const tw = typeWeights(await typeCountsIn({ type: row.scopeType, id: row.scopeId }));
    const s = scoreSalience({ type: row.type, evidence: row.evidence, reflog: 0 }, tw);
    await db.insert(memorySalience)
      .values({ memoryId: row.id, score: s.score, scorer: s.scorer, components: s.components })
      .onConflictDoUpdate({
        target: memorySalience.memoryId,
        set: { score: s.score, scorer: s.scorer, components: s.components, scoredAt: new Date() },
      });
  } catch (e) {
    console.error("memory_salience write skipped:", e instanceof Error ? e.message : e);
  }
};

// --- 提案の適用 (admin)。品質測定窓が pass の提案だけ (force で例外) ---
export type OpRow = typeof memoryOps.$inferSelect;

export const applyOp = async (id: string, by: string, force: boolean): Promise<OpRow> => {
  return writeTx(db, async (tx) => {
    const [op] = await tx.select().from(memoryOps).where(eq(memoryOps.id, id)).limit(1).for("update");
    if (!op) throw new ApiError(404, "not-found", "提案が無い");
    if (op.status !== "proposed") throw new ConflictError("op-not-proposed", [], "提案は既に " + op.status);
    if (op.window !== "pass" && !force) {
      throw new ConflictError("window-not-passed", [], "品質測定窓が pass でない (window=" + (op.window ?? "未評価") + ")。force=true で上書き");
    }
    const now = new Date();
    const note = "memory_ops " + op.id + " (" + op.kind + (op.partnerId ? " → keep " + op.partnerId : "") + ")"
      + (op.window !== "pass" ? " force" : "");
    if (op.kind === "consolidate" || op.kind === "promote") {
      const [old] = await tx.select().from(memories).where(eq(memories.id, op.memoryId)).limit(1).for("update");
      if (!old) throw new ConflictError("target-missing", [], "対象が無い");
      const event = op.kind === "consolidate" ? "expire" : "promote";
      assertEvent(old.status, event);
      if (op.kind === "promote" && old.trust !== "provisional") {
        throw new ConflictError("invalid-transition", [], "trust が provisional でない");
      }
      const rev = await nextRevision(tx, old.id, old.revision);
      await tx.insert(memoryRevisions).values({
        memoryId: old.id, revision: rev, snapshot: snapshot(old), event, changedBy: by, changedAt: now, note,
      });
      await tx.update(memories)
        .set(op.kind === "consolidate"
          ? { status: "expired", revision: rev, updatedAt: now }
          : { trust: "verified", approvedBy: by, approvedAt: now, revision: rev, updatedAt: now })
        .where(eq(memories.id, old.id));
    } else if (op.kind === "demote") {
      // 休眠は補助表の印だけ (memories は変えない)
      await tx.insert(memorySalience)
        .values({ memoryId: op.memoryId, score: Number(op.detail.salience ?? 0), scorer: "stat-v1", components: {}, dormant: true })
        .onConflictDoUpdate({ target: memorySalience.memoryId, set: { dormant: true } });
    }
    const [row] = await tx.update(memoryOps)
      .set({ status: "applied", decidedAt: now, decidedBy: by })
      .where(eq(memoryOps.id, op.id)).returning();
    return row;
  });
};

export const dismissOp = async (id: string, by: string): Promise<OpRow> => {
  const [row] = await db.update(memoryOps)
    .set({ status: "dismissed", decidedAt: new Date(), decidedBy: by })
    .where(and(eq(memoryOps.id, id), eq(memoryOps.status, "proposed"))).returning();
  if (row) return row;
  const [op] = await db.select().from(memoryOps).where(eq(memoryOps.id, id)).limit(1);
  if (!op) throw new ApiError(404, "not-found", "提案が無い");
  throw new ConflictError("op-not-proposed", [], "提案は既に " + op.status);
};

export const opView = (o: OpRow) => ({
  id: o.id, kind: o.kind, memory_id: o.memoryId, partner_id: o.partnerId,
  scope: { type: o.scopeType, id: o.scopeId }, status: o.status, window: o.window, detail: o.detail,
  created_at: o.createdAt.toISOString(), decided_at: o.decidedAt?.toISOString() ?? null, decided_by: o.decidedBy,
});

// ===== 二重索引の構築 (0004 §7 決定15) =====
// 既定は dry-run (件数だけ)。write で欠けている行だけを次索引の模型で埋める。
// 次索引の表に別の模型の行があれば混在になるので止める。
export const buildNextIndex = async (
  opts: { model: string; write: boolean; scope?: { type: string; id: string }; limit?: number },
): Promise<{ model: string; total: number; missing: number; embedded: number; est_chars: number }> => {
  const [other] = await db.select({ model: memoryEmbeddingsNext.model }).from(memoryEmbeddingsNext)
    .where(sql`${memoryEmbeddingsNext.model} <> ${opts.model}`).limit(1);
  if (other) throw new Error("memory_embeddings_next に別の模型 (" + other.model + ") の行がある (混在禁止)");
  const conds = [
    eq(memories.status, "active"),
    opts.scope ? eq(memories.scopeType, opts.scope.type) : undefined,
    opts.scope ? eq(memories.scopeId, opts.scope.id) : undefined,
  ].filter(Boolean);
  const rows = await db.select({ id: memories.id, title: memories.title, content: memories.content, has: memoryEmbeddingsNext.memoryId })
    .from(memories)
    .leftJoin(memoryEmbeddingsNext, eq(memoryEmbeddingsNext.memoryId, memories.id))
    .where(and(...conds));
  const missing = rows.filter((r) => r.has === null);
  // 埋め込む文字列は書込時と同じ「title\ncontent」(旧索引との対応を保つ)
  const est_chars = missing.reduce((a, r) => a + Math.min(30000, r.title.length + 1 + r.content.length), 0);
  let embedded = 0;
  if (opts.write) {
    if (nextEmbeddingModel() !== opts.model) throw new Error("--model と EMBEDDING_MODEL_NEXT が一致しない");
    for (const r of missing.slice(0, opts.limit ?? missing.length)) {
      const { embedding, model } = await embedNext(r.title + "\n" + r.content);
      await db.insert(memoryEmbeddingsNext).values({ memoryId: r.id, model, embedding })
        .onConflictDoNothing({ target: memoryEmbeddingsNext.memoryId });
      embedded++;
    }
  }
  return { model: opts.model, total: rows.length, missing: missing.length, embedded, est_chars };
};

// --- 前提の要約（GET /memory/context, §5.2） ---
export const buildContext = async (scope: { type: string; id: string }, maxItems: number) => {
  const constraints = await db.select().from(memories)
    .where(and(eq(memories.status, "active"), eq(memories.type, "constraint"),
      eq(memories.scopeType, scope.type), eq(memories.scopeId, scope.id)));
  const decisions = await db.select().from(memories)
    .where(and(eq(memories.status, "active"), eq(memories.type, "decision"),
      eq(memories.scopeType, scope.type), eq(memories.scopeId, scope.id)))
    .orderBy(sql`valid_from DESC`).limit(maxItems);
  const chars = [...constraints, ...decisions]
    .reduce((n, r) => n + r.title.length + r.content.length, 0);
  return {
    scope,
    constraints: constraints.map(memView),
    decisions: decisions.map(memView),
    est_tokens: Math.ceil(chars / 2.2),
  };
}

// ===== GitHub issue bot (src/bots/github.ts) =====

// HMAC-SHA256 検証（GitHub webhook)
export const verifyGithubSignature = (raw: string, sig: string | undefined): boolean => {
  const secret = process.env.GITHUB_WEBHOOK_SECRET ?? "";
  if (!secret || !sig) return false;
  const mac = createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from("sha256=" + mac);
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

const TYPE_LABELS: Record<string, "decision" | "fact" | "constraint" | "preference" | "todo"> = {
  "type:decision": "decision",
  "type:fact": "fact",
  "type:constraint": "constraint",
  "type:preference": "preference",
  "type:todo": "todo",
};

type GithubIssue = {
  title?: string;
  body?: string | null;
  html_url?: string;
  url?: string;          // API URL
  labels?: Array<{ name: string } | string>;
  user?: { login?: string };
}

// issue本文から "### 見出し" 直下を取り出す（issueフォームの欄に対応）
const section = (body: string, heading: string): string => {
  const re = new RegExp("###\\s*" + heading + "\\s*\\n([\\s\\S]*?)(?=\\n###|$)");
  const m = body.match(re);
  return m ? m[1].trim() : "";
}

export const handleGithubIssue = async (payload: unknown): Promise<{ ok: boolean; skipped?: string; memory?: unknown; conflict?: unknown }> => {
  const p = payload as { action?: string; issue?: GithubIssue; repository?: { name?: string } };
  const issue = p.issue;
  if (!issue) return { ok: false, skipped: "not an issue event" };
  if (p.action !== "opened" && p.action !== "edited") {
    return { ok: false, skipped: "action not handled: " + String(p.action) };
  }
  const labels: string[] = (issue.labels ?? []).map((l) => (typeof l === "string" ? l : l.name));
  if (!labels.includes("memory")) return { ok: false, skipped: "no memory label" };

  const type = labels.map((n) => TYPE_LABELS[n]).find(Boolean);
  if (!type) return { ok: false, skipped: "no type:* label" };

  const body = String(issue.body ?? "");
  // H4 (第1報, 2026-11-24): フォーム欄が空だと GitHub は _No response_ を
  // 埋める。欄の実体は「空」なのでその値は空として扱う (decision の理由
  // 必須が欄送りで素通りする事故を消す)。あわせて「根拠permalink」と
  // ttl_days の2欄を欄として読む。
  const rawSection = (heading: string): string => {
    const v = section(body, heading);
    return v === "" || v === "_No response_" ? "" : v;
  };
  const content = rawSection("内容") || body;
  const reason = rawSection("理由") || undefined;
  const evidenceField = rawSection("根拠permalink");
  const ttlField = rawSection("ttl_days");
  const evidenceUrl = evidenceField !== "" ? evidenceField : (body.match(/https?:\/\/\S+/) ?? [])[0];

  const ttlLabel = labels.find((n) => n.startsWith("ttl:"));
  const labelTtl = ttlLabel ? Number(ttlLabel.split(":")[1]) : null;
  // 優先順位: フォーム欄 > ttl:N ラベル (旧形式) > todo の既定14日。それ以外は永続。
  const ttlDays: number | null = ttlField !== ""
    ? Number(ttlField)
    : (labelTtl != null && Number.isFinite(labelTtl) ? labelTtl : (type === "todo" ? 14 : null));

  const scope = {
    type: process.env.DEFAULT_SCOPE_TYPE ?? "project",
    id: process.env.DEFAULT_SCOPE_ID ?? p.repository?.name ?? "memory_api",
  };

  const evidence = [
    { kind: "issue", ref: issue.html_url ?? "about:blank", quote: body.slice(0, 2000) },
    ...(evidenceUrl ? [{ kind: "document", ref: evidenceUrl }] : []),
  ];

  const input = {
    type,
    scope,
    title: issue.title ?? "(untitled)",
    content,
    ...(reason ? { reason } : {}),
    evidence,
    ttl_days: ttlDays as number | null,
    tags: labels.filter((n) => n !== "memory" && !n.startsWith("type:")),
  };
  const actor = "github:" + (issue.user?.login ?? "unknown");

  // H4 (第1報, 2026-11-24): issue と記憶を 1:1 で結ぶ。目印は evidence の
  // kind=issue ref=issue URL (jsonb containment で引く)。「edited」は対応する
  // active 記憶を PATCH に載せ替え、開き直りの新規作成 (409 と
  // memory:conflict ラベルの連発) を止める。対象が無い/activeでない時は
  // 従来どおり新規作成へ回す。
  // M11 (改訂4, 2026-11-24): 同じ issue を根拠に挙げた別由来の記憶 (API 書込
  // 等、created_by が github: 始まりでないもの) まで載し替え得たので、
  // 対象はこの窓口が作った記憶 (created_by LIKE 'github:%') に限る。
  if (p.action === "edited") {
    const issueUrl = issue.html_url ?? "about:blank";
    const rows = await db.execute(sql`
      SELECT id, status FROM memories
      WHERE evidence @> ${JSON.stringify([{ kind: "issue", ref: issueUrl }])}::jsonb
        AND created_by LIKE 'github:%'
      ORDER BY (status = 'active') DESC, created_at ASC
      LIMIT 1`);
    const [existing] = rows as unknown as Array<{ id: string; status: string }>;
    if (existing && existing.status === "active") {
      const patch = {
        title: issue.title ?? "(untitled)",
        content,
        ...(reason ? { reason } : {}),
        evidence,
        ...(ttlDays !== null && Number.isFinite(ttlDays) ? { ttl_days: ttlDays } : {}),
        note: "issue編集 (edited) を反映",
      };
      const pp = parseBody(CorrectMemory)(patch);
      if (!pp.success) return { ok: false, skipped: "invalid patch: " + String(pp.error.issues[0]?.message) };
      try {
        const row = await correctMemory(existing.id, pp.data, actor);
        return { ok: true, memory: { id: row.id, title: row.title, updated: true } };
      } catch (e) {
        if (e instanceof ConflictError) {
          await addLabel(issue, "memory:conflict");
          return { ok: true, conflict: e.candidates };
        }
        throw e;
      }
    }
  }

  const parsed = parseBody(WriteMemory)(input);
  if (!parsed.success) return { ok: false, skipped: "invalid input: " + String(parsed.error.issues[0]?.message) };

  try {
    const row = await createMemory(parsed.data, actor);
    return { ok: true, memory: { id: row.id, title: row.title } };
  } catch (e) {
    if (e instanceof ConflictError) {
      await addLabel(issue, "memory:conflict");
      return { ok: true, conflict: e.candidates };
    }
    throw e;
  }
}

const addLabel = async (issue: GithubIssue, name: string) => {
  const token = process.env.GITHUB_TOKEN;
  if (!token || !issue.url) return;
  await fetch(issue.url + "/labels", {
    method: "POST",
    headers: { authorization: "Bearer " + token, accept: "application/vnd.github+json" },
    body: JSON.stringify({ labels: [name] }),
  }).catch(() => {});
}

// ===== Slack /why bot (src/bots/slack.ts) =====

// Slack 署名検証（v0=HMAC-SHA256(signingSecret, "v0:ts:body"))
export const verifySlackSignature = (raw: string, sig: string | undefined, ts: string | undefined): boolean => {
  const secret = process.env.SLACK_SIGNING_SECRET ?? "";
  if (!secret || !sig || !ts) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const mac = createHmac("sha256", secret).update("v0:" + ts + ":" + raw).digest("hex");
  const a = Buffer.from("v0=" + mac);
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const handleSlack = async (raw: string) => {
  const params = new URLSearchParams(raw);
  const text = (params.get("text") ?? "").trim();
  if (!text) {
    return { response_type: "ephemeral", text: "使い方: /why <質問>  （例: /why なぜNeonなのか）" };
  }
  const scope = {
    type: process.env.DEFAULT_SCOPE_TYPE ?? "project",
    id: process.env.DEFAULT_SCOPE_ID ?? "memory_api",
  };
  const parsed = SearchMemory.safeParse({ scope, q: text, limit: 3 });
  if (!parsed.success) return { response_type: "ephemeral", text: "検索クエリが不正です" };

  try {
    const res = await searchMemories(parsed.data);
    await db.insert(referenceLogs).values({
      kind: "search", subject: "slack", scopeType: scope.type, scopeId: scope.id,
      query: text, resultCount: res.results.length,
    }).catch(() => {});
    if (res.results.length === 0) {
      return { response_type: "ephemeral", text: "該当する記憶は見つかりません: " + text };
    }
    const blocks = [
      { type: "section", text: { type: "mrkdwn", text: "*" + text + "* の記憶（" + res.results.length + "件）" } },
      ...res.results.map((r) => {
        const url = (r.evidence as Array<{ ref?: string }> | null)?.[0]?.ref;
        const title = url ? "<" + url + "|" + r.title + ">" : r.title;
        const body = r.content.length > 280 ? r.content.slice(0, 280) + "…" : r.content;
        return {
          type: "section",
          text: {
            type: "mrkdwn",
            text: "• *" + title + "*（" + r.type + " / 類似度 " + r.similarity.toFixed(3) + "）\n" + body,
          },
        };
      }),
    ];
    // M5 (第1報, 2026-11-24): 記憶本文が意図せずチャンネル全員に見える
    // 事故を消す。既定を自分にだけ見える ephemeral にする (response_url への
    // 非同期送信は今後の改善枠)。
    return { response_type: "ephemeral", blocks };
  } catch (e) {
    // N-4: 例外の中身 (DB接続文字列等) がSlackに露出しないようにログへ。
    console.error("handleSlack search failed:", e);
    return { response_type: "ephemeral", text: "検索に失敗しました (内部エラー)" };
  }
}

// ===== crons (src/cron/ttl-sweep.ts, src/cron/audit-export.ts) =====

// 忘却: 期限を過ぎたactive記憶を expired へ（§3.4/§12.4）
// tx内で行ロックを取り直し、並走イベントに取りこぼさない (M02)
export const ttlSweep = async (): Promise<number> => {
  const now = new Date();
  const victims = await db.select().from(memories)
    .where(and(eq(memories.status, "active"), isNotNull(memories.expiresAt), lt(memories.expiresAt, now)));
  let expired = 0;
  // M12 (改訂4, 2026-11-24): 掃除も書込系 tx と同じ天井 (SET LOCAL) の内側へ。
  await writeTx(db, async (tx) => {
    for (const victim of victims) {
      const [old] = await tx.select().from(memories)
        .where(and(eq(memories.id, victim.id), eq(memories.status, "active"))).limit(1)
        .for("update");
      if (!old) continue; // 並走で別のイベントが入った。WHERE句で二重sweep防止=冪等
      assertEvent(old.status, "expire");
      const rev = await nextRevision(tx, old.id, old.revision);
      await tx.insert(memoryRevisions).values({
        memoryId: old.id,
        revision: rev,
        snapshot: JSON.parse(JSON.stringify(old)) as object,
        event: "expire",
        changedBy: "cron:ttl-sweep",
        changedAt: now,
      });
      await tx.update(memories)
        .set({ status: "expired", revision: rev, updatedAt: now })
        .where(eq(memories.id, old.id));
      expired++;
    }

    // 補助表の清掃 (N-1, 2026-11-23): sweep と同じ窓で回すので別枠cronは要らない。
    // ratelimits は古い窓(2h)、idempotency_keys は7日、reference_logs は60日で廃棄。
    await tx.delete(ratelimits)
      .where(lt(ratelimits.windowStart, new Date(now.getTime() - 2 * 3600_000)));
    await tx.delete(idempotencyKeys)
      .where(lt(idempotencyKeys.createdAt, new Date(now.getTime() - 7 * 86400_000)));
    await tx.delete(referenceLogs)
      .where(lt(referenceLogs.createdAt, new Date(now.getTime() - 60 * 86400_000)));
  });
  return expired;
}

// 監査: 直近25時間の revision 履歴を吐き出す。本骨格では Vercel ログへ
// （外部保管・S3配信はフェーズ3。窓を25hにして多重実行に強くしている）
export const auditExport = async (): Promise<number> => {
  const since = new Date(Date.now() - 25 * 3600000);
  const rows = await db.select().from(memoryRevisions)
    .where(gte(memoryRevisions.changedAt, since));
  for (const r of rows) {
    console.log(JSON.stringify({
      memoryId: r.memoryId,
      revision: r.revision,
      event: r.event,
      changedBy: r.changedBy,
      changedAt: r.changedAt.toISOString(),
    }));
  }
  return rows.length;
}

// P7 (2026-11-28): 6週判定 (ADR-0001) の実測3指標 (直近7日窓) を日次の
// audit-export 応答に乗せる。README の手動 SQL を自動化しただけで、
// schema も集計表も足さない (数値は Vercel の cron 実行ログに残る)。
// zero_rate_7d は検索が1件も無い期間は null (0 と区別する)。
export const gateMetrics = async (): Promise<{
  writes_7d: number; reads_7d: number; zero_rate_7d: number | null;
}> => {
  const since = new Date(Date.now() - 7 * 86400000);
  const rows = await db.select({ kind: referenceLogs.kind, resultCount: referenceLogs.resultCount })
    .from(referenceLogs)
    .where(gte(referenceLogs.createdAt, since));
  const searches = rows.filter((r) => r.kind === "search");
  const zero = searches.filter((r) => (r.resultCount ?? 0) === 0).length;
  return {
    writes_7d: rows.filter((r) => r.kind === "write").length,
    reads_7d: rows.filter((r) => r.kind === "search" || r.kind === "context").length,
    zero_rate_7d: searches.length === 0 ? null : zero / searches.length,
  };
}

// audit-export 応答の組立。指標の失敗だけで日次の revision dump は落とさない。
const auditExportResponse = async (): Promise<{ exported: number; metrics: unknown }> => {
  const exported = await auditExport();
  const metrics = await gateMetrics().catch((e) => {
    console.error("gateMetrics failed:", e);
    return null;
  });
  return { exported, metrics };
}

// ===== routes (src/api/app.ts) =====

export const app = new Hono<Env>();

// L3 (第1報, 2026-11-24): type には実在しない仮ドメイン (memory.example) を
// 返さず、README のエラー型一覧を指す identifier URL を返す。機械種は title。
const ERRORS_DOC_URL = "https://github.com/sh-sunfaded/memory_api/blob/main/README.md#エラー型一覧";

const problem = (c: any, status: number, type: string, detail?: unknown) => {
  return c.json({
    type: ERRORS_DOC_URL,
    title: type,
    status,
    detail: detail ?? null,
  }, status);
}

// H5 (第1報, 2026-11-24): :id 系の全経路で UUID 形式を先に検査する。
// 素通りさせると Postgres の型エラー (22P02) が 500 で吹き出す。
// 形式が違う id も「実在しない id」と同じ扱いの 404 にする。
const isUuid = (s: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

// 409 の導線 (#4, M05): AI が次の一手に迷わないよう具体的な行動例を添える。
// 409 は差し戻して終わりではなく、再提出の道を示すための応答にする。
const nextActionsFor = (subtype: string, candidates: unknown[]): Array<Record<string, unknown>> => {
  const ids = (candidates as Array<{ id?: string }>)
    .map((x) => x?.id)
    .filter((x): x is string => typeof x === "string");
  switch (subtype) {
    case "similar-actives": {
      const actions: Array<Record<string, unknown>> = ids.map((id) => ({
        action: "supersede",
        description: "この記憶の後継として置き換える",
        request: { method: "POST", path: "/memory", supersedes: id },
      }));
      actions.push({
        action: "confirm",
        description: "重複を承知の上で強制書込する",
        request: { method: "POST", path: "/memory", confirm: true },
      });
      actions.push({ action: "reword", description: "内容を変えて新規として再送する" });
      return actions;
    }
    case "duplicate-id":
      return [
        { action: "use-existing", description: "既存の記憶を PATCH で訂正する", request: { method: "PATCH", path: "/memory/<id>" } },
        { action: "new-id", description: "id を省略して新規作成する", request: { method: "POST", path: "/memory" } },
      ];
    case "target-not-active":
    case "invalid-transition":
      return [
        { action: "inspect", description: "対象の現状と履歴を確認する", request: { method: "GET", path: "/memory/<id>/history" } },
      ];
    case "superseder-active":
      return [
        { action: "inspect", description: "後継の履歴を確認する", request: { method: "GET", path: "/memory/<id>/history" } },
        { action: "delete-superseder", description: "後継を admin で delete してから restore をやり直す" },
      ];
    case "supersedes-target-not-active":
      return [
        { action: "inspect", description: "置換対象を確認する", request: { method: "GET", path: "/memory/<id>/history" } },
        { action: "reword", description: "supersedes を外して新規として出す", request: { method: "POST", path: "/memory" } },
      ];
    case "supersedes-scope-mismatch":
      return [
        { action: "use-existing", description: "対象の scope に既に存在するなら PATCH で訂正する", request: { method: "PATCH", path: "/memory/<id>" } },
        { action: "move-scope", description: "対象と同じ scope に内容を変えて書き直す", request: { method: "POST", path: "/memory" } },
      ];
    case "stale-write":
      return [
        { action: "inspect", description: "他の変更が先に通った。最新の姿を確認して作り直す", request: { method: "GET", path: "/memory/<id>" } },
      ];
    default:
      return [];
  }
}

const conflictOrError = (c: any, e: unknown) => {
  if (e instanceof ConflictError) {
    return c.json({
      type: ERRORS_DOC_URL,
      title: "similar memories exist",
      status: 409,
      detail: "近い記憶が既に存在する。supersedes か confirm を使うか、内容を変えて再提出せよ (§5.1)",
      subtype: e.subtype,
      candidates: e.candidates,
      next_actions: nextActionsFor(e.subtype, e.candidates),
    }, 409);
  }
  if (e instanceof ApiError) return problem(c, e.status, e.type, String(e.message));
  console.error("unhandled:", e);
  return problem(c, 500, "internal");
}

// 参照ログ（会計層の種）。応答を遅らせないよう waitUntil に載せる
// N-3, 2026-11-23: 実行文脈外 (batch等) では waitUntil が無いので fire-and-forget になる。
// 取りこぼしの実測は reference_logs 側との差分で今後拾う。
// M13 (改訂4, 2026-11-24): handleWeb が @vercel/functions の waitUntil を
// executionCtx として app.fetch へ渡すので、本番 (Vercel) では実際に載る。
// ローカル (vitest/batch) では例外を握り潰して fire-and-forget のまま。
const reflog = (c: any, kind: string, subject: string, scopeType: string, scopeId: string, query: string | null, resultCount: number) => {
  const p = db.insert(referenceLogs).values({
    kind, subject, scopeType, scopeId, query, resultCount,
  }).then(() => {}, () => {});
  try { c.executionCtx.waitUntil(p); } catch { /* vercel dev 外では握り潰す */ }
}

// --- 基礎 ---
// M1 (第1報, 2026-11-24): /healthz は生存確認だけに落とす。旧実装は1回で
// 4クエリ走り、件数・埋め込みモデル・索引名が無認証で見えた。中身の診断は
// read 権限の内側にある /healthz/detail に分離した。
app.get("/healthz", async (c) => {
  await db.execute(sql`SELECT 1`);
  return c.json({ status: "ok", db: "ok" });
});

// #6 (M05) + M1: deploy直後の一発診断。DB中身とenvの整合まで返すが、
// read トークンの内側に置く。
app.get("/healthz/detail", requireRead, async (c) => {
  const statusRows = await db.execute(
    sql`SELECT status, COUNT(*)::int AS n FROM memories GROUP BY status ORDER BY status`);
  const modelRows = await db.execute(
    sql`SELECT DISTINCT embedding_model FROM memories WHERE embedding_model IS NOT NULL`);
  const idxRows = await db.execute(
    sql`SELECT indexname FROM pg_indexes WHERE tablename = 'memories' ORDER BY indexname`);
  const envModel = process.env.EMBEDDING_MODEL ?? null;
  const dbModels = (modelRows as unknown as Array<{ embedding_model: string }>)
    .map((r) => r.embedding_model);
  const counts: Record<string, number> = {};
  for (const r of statusRows as unknown as Array<{ status: string; n: number }>) {
    counts[r.status] = Number(r.n);
  }
  return c.json({
    status: "ok",
    db: "ok",
    memories: counts,
    embedding: {
      env_model: envModel,
      models_in_db: dbModels,
      // DBに残る埋め込みが全て現行envのモデルと一致しているか (混在の検知)
      consistent: envModel != null && dbModels.every((m) => m === envModel),
    },
    indexes: (idxRows as unknown as Array<{ indexname: string }>).map((r) => r.indexname),
  });
});

// --- 診断: env変数の「有無」だけ返す(値は返さない)。検収が済んだら削る ---


app.onError((e, c) => conflictOrError(c, c.error ?? e));

// --- 書込（§5.1: 409摩擦 / 冪等 / レート制限） ---
app.post("/memory", requireWrite, async (c) => {
  const token = c.get("token");
  // parseBody (L9, 第1報): 400 の detail は {path, message}[] の契約で返す。
  const parsed = parseBody(WriteMemory)(await c.req.json().catch(() => null));
  if (!parsed.success) return problem(c, 400, "validation", parsed.error.issues);
  // L13 (改訂4, 2026-11-24): api_tokens.name には一意制約が無いので、窓の
  // 区別は行の id (uuid) で取る。同名の別 token を別枠に数える。
  const rate = await checkAndIncr("write:" + token.id, Number(process.env.RATE_LIMIT_PER_HOUR ?? "60"));
  if (!rate.allowed) return problem(c, 429, "rate-limit", "write rate exceeded");

  // 予行演習 (#5, M05): 保存せずに書込検査だけ通し、結果は 200 で返す。
  // 「409になるか」を問う口なので、当たりも外れも結果のうち (409にはしない)。
  // 埋め込みを呼ぶので書込の窓は消費する。冪等キャッシュには載せない。
  if (parsed.data.dry_run) {
    try {
      const dr = await dryRunWrite(parsed.data);
      reflog(c, "dry_run", token.name, parsed.data.scope.type, parsed.data.scope.id, parsed.data.title, 0);
      return c.json({
        dry_run: true,
        ...dr,
        next_actions: dr.would_conflict ? nextActionsFor(dr.subtype ?? "", dr.candidates) : [],
      });
    } catch (e) {
      return conflictOrError(c, e);
    }
  }

  // H3 (第1報, 2026-11-24): キーは「token id#受領値」に scoped する
  // (旧実装は生値だったので、他人の token で Read するだけで他人の書込
  // 応答が覗けた)。再送の fast-path は従来どおり照会で返す。
  // L13 (改訂4, 2026-11-24): api_tokens.name は一意でないので id (uuid) で
  // 区別する。同名の別 token が互いのキャッシュを覗き合わない。
  const idemRaw = c.req.header("idempotency-key");
  const idem = idemRaw ? token.id + "#" + idemRaw : null;
  if (idem) {
    const [cached] = await db.select().from(idempotencyKeys)
      .where(eq(idempotencyKeys.key, idem)).limit(1);
    if (cached) return c.json(cached.response, 201);
  }

  try {
    const row = await createMemory(parsed.data, "token:" + token.name, "provisional", idem ?? undefined);
    reflog(c, "write", token.name, row.scopeType, row.scopeId, parsed.data.title, 1);
    // 顕著度の書込時採点 (0004 §6 決定16)。応答を遅らせず、失敗しても書込は落とさない
    const scored = scoreOnWrite(row);
    try { c.executionCtx.waitUntil(scored); } catch { /* vercel dev 外では fire-and-forget */ }
    return c.json(memView(row), 201);
  } catch (e) {
    if (e instanceof IdemReplay) {
      // 同 tx 内の先着 (並走) : 記憶の作成は巻き戻っている。保存済み応答で応える。
      if (e.response == null) return problem(c, 500, "internal");
      return c.json(e.response, 201);
    }
    return conflictOrError(c, e);
  }
});

// --- 検索（§5.2） ---
app.post("/memory/search", requireRead, async (c) => {
  const token = c.get("token");
  // N-2 (M04): 読み取りの窓。書込 (RATE_LIMIT_PER_HOUR) とは別枠。
  // M05: 窓は検索・一覧・履歴の読み全口で共有する (subject: read:<token>)。
  // L13 (改訂4, 2026-11-24): 窓の区別は token の id (uuid) で取る。
  const readRate = await checkAndIncr("read:" + token.id, Number(process.env.READ_RATE_LIMIT_PER_HOUR ?? "240"));
  if (!readRate.allowed) return problem(c, 429, "rate-limit", "read rate limit exceeded");
  const parsed = parseBody(SearchMemory)(await c.req.json().catch(() => null));
  if (!parsed.success) return problem(c, 400, "validation", parsed.error.issues);
  const result = await searchMemories(parsed.data);
  reflog(c, "search", token.name, parsed.data.scope.type, parsed.data.scope.id, parsed.data.q, result.results.length);
  // reflog の統計量 (0004 §3 決定4・5): 返した id を増分更新。応答は待たせない。
  // 補助表が未作成の環境でも検索は落とさない (握り潰してログだけ残す)。
  const bumped = bumpRefStats(result.results.map((r) => r.id), token.name, parsed.data.q)
    .catch((e) => { console.error("memory_ref_stats bump skipped:", e instanceof Error ? e.message : e); });
  try { c.executionCtx.waitUntil(bumped); } catch { /* vercel dev 外では握り潰す */ }
  return c.json(result);
});

// --- 一覧 (#3, M05): scope/type/status 絞り込み + ページ送り ---
app.get("/memory", requireRead, async (c) => {
  const token = c.get("token");
  const readRate = await checkAndIncr("read:" + token.id, Number(process.env.READ_RATE_LIMIT_PER_HOUR ?? "240"));
  if (!readRate.allowed) return problem(c, 429, "rate-limit", "read rate limit exceeded");
  const parsed = parseBody(ListQuery)({
    scope_type: c.req.query("scope_type") || undefined,
    scope_id: c.req.query("scope_id") || undefined,
    type: c.req.query("type") || undefined,
    status: c.req.query("status") || undefined,
    limit: Number(c.req.query("limit") ?? 20),
    offset: Number(c.req.query("offset") ?? 0),
  });
  if (!parsed.success) return problem(c, 400, "validation", parsed.error.issues);
  const q = parsed.data;
  // M4 (第1報, 2026-11-24): scope を限定しない一覧は status を active 既定に
  // 限定する (read 権限だけで共有 DB の削除済み本文まで読めるのを防ぐ)。
  // scope を指定した照会は引き続き全 status を読める。
  const unscoped = !q.scope_type && !q.scope_id;
  const conds = [
    q.scope_type ? eq(memories.scopeType, q.scope_type) : undefined,
    q.scope_id ? eq(memories.scopeId, q.scope_id) : undefined,
    q.type ? eq(memories.type, q.type) : undefined,
    q.status ? eq(memories.status, q.status)
      : unscoped ? eq(memories.status, "active") : undefined,
  ].filter(Boolean);
  const rows = await db.select().from(memories)
    .where(and(...conds))
    .orderBy(desc(memories.updatedAt), desc(memories.createdAt))
    .limit(q.limit).offset(q.offset);
  const [counted] = await db.select({ n: sql<number>`count(*)::int` })
    .from(memories).where(and(...conds));
  reflog(c, "list", token.name, q.scope_type ?? "", q.scope_id ?? "", null, rows.length);
  return c.json({ items: rows.map(memView), total: Number(counted.n), limit: q.limit, offset: q.offset });
});

// --- 前提の要約（§5.2） ---
app.get("/memory/context", requireRead, async (c) => {
  const token = c.get("token");
  // M4 (第1報, 2026-11-24): context も読み取りの窓の内側 (search/list/history と共有)。
  const readRate = await checkAndIncr("read:" + token.id, Number(process.env.READ_RATE_LIMIT_PER_HOUR ?? "240"));
  if (!readRate.allowed) return problem(c, 429, "rate-limit", "read rate limit exceeded");
  const parsed = parseBody(ContextQuery)({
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
  // H5 (第1報, 2026-11-24): 形式が違う id は DB に届けず 404。
  if (!isUuid(c.req.param("id"))) return problem(c, 404, "not-found");
  // M4 (第1報, 2026-11-24): :id も読み取りの窓の内側 (search/list/history と共有)。
  const token = c.get("token");
  const readRate = await checkAndIncr("read:" + token.id, Number(process.env.READ_RATE_LIMIT_PER_HOUR ?? "240"));
  if (!readRate.allowed) return problem(c, 429, "rate-limit", "read rate limit exceeded");
  const [row] = await db.select().from(memories)
    .where(eq(memories.id, c.req.param("id"))).limit(1);
  if (!row) return problem(c, 404, "not-found");
  return c.json(memView(row));
});

// --- 履歴 (#1, M05): append-only の行を新しいイベント順で読む ---
// 注: create は仮想イベント 1 (M02採番設計) なので、変化を受けていない
// 新規記憶の履歴は 0 行から始まる。snapshot は「そのイベントの直前の姿」。
app.get("/memory/:id/history", requireRead, async (c) => {
  // H5 (第1報, 2026-11-24): 形式が違う id は DB に届けず 404。
  if (!isUuid(c.req.param("id"))) return problem(c, 404, "not-found");
  const token = c.get("token");
  const readRate = await checkAndIncr("read:" + token.id, Number(process.env.READ_RATE_LIMIT_PER_HOUR ?? "240"));
  if (!readRate.allowed) return problem(c, 429, "rate-limit", "read rate limit exceeded");
  const parsed = parseBody(HistoryQuery)({
    limit: Number(c.req.query("limit") ?? 50),
    offset: Number(c.req.query("offset") ?? 0),
  });
  if (!parsed.success) return problem(c, 400, "validation", parsed.error.issues);
  const id = c.req.param("id");
  const [row] = await db.select().from(memories).where(eq(memories.id, id)).limit(1);
  if (!row) return problem(c, 404, "not-found");
  const revs = await db.select().from(memoryRevisions)
    .where(eq(memoryRevisions.memoryId, id))
    .orderBy(desc(memoryRevisions.revision))
    .limit(parsed.data.limit).offset(parsed.data.offset);
  const [counted] = await db.select({ n: sql<number>`count(*)::int` })
    .from(memoryRevisions).where(eq(memoryRevisions.memoryId, id));
  reflog(c, "history", token.name, row.scopeType, row.scopeId, null, revs.length);
  return c.json({
    id: row.id,
    title: row.title,
    status: row.status,
    revision: row.revision,
    total: Number(counted.n),
    limit: parsed.data.limit,
    offset: parsed.data.offset,
    revisions: revs.map((r) => {
      // snapshot から埋め込み (1536次元) だけは応答に乗せない
      const snap = { ...(r.snapshot as Record<string, unknown>) };
      delete snap.embedding;
      return {
        revision: r.revision,
        event: r.event,
        changed_by: r.changedBy,
        changed_at: r.changedAt.toISOString(),
        note: r.note,
        snapshot: snap,
      };
    }),
  });
});

// --- 訂正（§3.2: snapshotを残す） ---
app.patch("/memory/:id", requireWrite, async (c) => {
  // H5 (第1報, 2026-11-24): 形式が違う id は DB に届けず 404。
  if (!isUuid(c.req.param("id"))) return problem(c, 404, "not-found");
  const token = c.get("token");
  const parsed = parseBody(CorrectMemory)(await c.req.json().catch(() => null));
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
  // H5 (第1報, 2026-11-24): 形式が違う id は DB に届けず 404。
  if (!isUuid(c.req.param("id"))) return problem(c, 404, "not-found");
  const token = c.get("token");
  try {
    await deleteMemory(c.req.param("id"), "token:" + token.name);
    return c.body(null, 204);
  } catch (e) {
    return conflictOrError(c, e);
  }
});

// --- 復活 (#2, M05): admin=人間が誤操作を巻き戻す ---
app.post("/memory/:id/restore", requireAdmin, async (c) => {
  // H5 (第1報, 2026-11-24): 形式が違う id は DB に届けず 404。
  if (!isUuid(c.req.param("id"))) return problem(c, 404, "not-found");
  const token = c.get("token");
  const parsed = parseBody(RestoreInput)(await c.req.json().catch(() => ({})));
  if (!parsed.success) return problem(c, 400, "validation", parsed.error.issues);
  try {
    const row = await restoreMemory(c.req.param("id"), parsed.data.note ?? null, "token:" + token.name);
    return c.json(memView(row));
  } catch (e) {
    return conflictOrError(c, e);
  }
});

// --- 整理の提案 (0004 §6 決定13, フェーズ4): 一覧・適用・却下は admin だけ ---
const OpsQuery = z.object({
  status: z.enum(["proposed", "applied", "dismissed"]).optional(),
  kind: z.enum(["consolidate", "demote", "promote"]).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});
const ApplyOpInput = z.object({ force: z.boolean().default(false) });

const opConflict = (c: any, e: unknown) => {
  if (e instanceof ConflictError) {
    return c.json({ type: ERRORS_DOC_URL, title: "op conflict", status: 409, detail: e.message, subtype: e.subtype }, 409);
  }
  return conflictOrError(c, e);
};

app.get("/admin/ops", requireAdmin, async (c) => {
  const parsed = parseBody(OpsQuery)({
    status: c.req.query("status") || undefined,
    kind: c.req.query("kind") || undefined,
    limit: Number(c.req.query("limit") ?? 50),
  });
  if (!parsed.success) return problem(c, 400, "validation", parsed.error.issues);
  const conds = [
    parsed.data.status ? eq(memoryOps.status, parsed.data.status) : undefined,
    parsed.data.kind ? eq(memoryOps.kind, parsed.data.kind) : undefined,
  ].filter(Boolean);
  const rows = await db.select().from(memoryOps).where(and(...conds))
    .orderBy(desc(memoryOps.createdAt)).limit(parsed.data.limit);
  return c.json({ ops: rows.map(opView) });
});

app.post("/admin/ops/:id/apply", requireAdmin, async (c) => {
  if (!isUuid(c.req.param("id"))) return problem(c, 404, "not-found");
  const parsed = parseBody(ApplyOpInput)(await c.req.json().catch(() => ({})));
  if (!parsed.success) return problem(c, 400, "validation", parsed.error.issues);
  try {
    return c.json(opView(await applyOp(c.req.param("id"), "token:" + c.get("token").name, parsed.data.force)));
  } catch (e) {
    return opConflict(c, e);
  }
});

app.post("/admin/ops/:id/dismiss", requireAdmin, async (c) => {
  if (!isUuid(c.req.param("id"))) return problem(c, 404, "not-found");
  try {
    return c.json(opView(await dismissOp(c.req.param("id"), "token:" + c.get("token").name)));
  } catch (e) {
    return opConflict(c, e);
  }
});

// --- cron（Vercel は GET で叩く; Authorization: Bearer CRON_SECRET） ---
const cronGuard = createMiddleware<Env>(async (c, next) => {
  const secret = process.env.CRON_SECRET;
  // L14 (改訂4, 2026-11-24): Bearer と CRON_SECRET の比較は定数時間で
  // (素の === は先頭部分の時間差で情報が洩れる)。
  if (!secret || !safeEqual(c.req.header("authorization") ?? "", "Bearer " + secret)) {
    return c.json({ title: "unauthorized" }, 401);
  }
  await next();
});
app.get("/cron/ttl-sweep", cronGuard, async (c) => c.json({ expired: await ttlSweep() }));
app.post("/cron/ttl-sweep", cronGuard, async (c) => c.json({ expired: await ttlSweep() }));
// 整理ジョブ (0004 §6 決定14): 10分毎に叩かれ、最終アクセスから idle_minutes の
// 無通信のときだけ小刻みに走る。補助表が未作成 (db:push 前) でも 500 にしない。
const consolidateResponse = async () => {
  try {
    if (!(await isIdle())) return { ran: false, reason: "busy" };
    return { ran: true, ...(await runConsolidationJob()) };
  } catch (e) {
    console.error("consolidate skipped:", e instanceof Error ? e.message : e);
    return { ran: false, reason: "unavailable" };
  }
};
app.get("/cron/consolidate", cronGuard, async (c) => c.json(await consolidateResponse()));
app.post("/cron/consolidate", cronGuard, async (c) => c.json(await consolidateResponse()));
app.get("/cron/audit-export", cronGuard, async (c) => c.json(await auditExportResponse()));
app.post("/cron/audit-export", cronGuard, async (c) => c.json(await auditExportResponse()));

// --- 書き口: GitHub issue → 記憶（同期bot, §4） ---
app.post("/hooks/github", async (c) => {
  const raw = await c.req.raw.clone().text();
  if (!verifyGithubSignature(raw, c.req.header("x-hub-signature-256"))) {
    return c.json({ title: "unauthorized" }, 401);
  }
  // N-2, 2026-11-23: 署名が正しくても流し込まれる窓を作る。
  const ghRate = await checkAndIncr("hook:github", Number(process.env.HOOK_RATE_LIMIT_PER_HOUR ?? "60"));
  if (!ghRate.allowed) return c.json({ title: "rate-limit" }, 429);
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return c.json({ title: "bad payload" }, 400); }
  // N-4: 例外の中身は応答に乗せずログに置く。
  const out = await handleGithubIssue(payload).catch((e) => {
    console.error("hooks/github unhandled:", e);
    return { ok: false, error: "internal error" };
  });
  return c.json(out);
});

// --- 人間の読み口: Slack /why（§4） ---
app.post("/hooks/slack", async (c) => {
  const raw = await c.req.raw.clone().text();
  if (!verifySlackSignature(raw, c.req.header("x-slack-signature"), c.req.header("x-slack-request-timestamp"))) {
    return c.json({ title: "unauthorized" }, 401);
  }
  // N-2, 2026-11-23: フック共通の窓。
  const slackRate = await checkAndIncr("hook:slack", Number(process.env.HOOK_RATE_LIMIT_PER_HOUR ?? "60"));
  if (!slackRate.allowed) return c.json({ title: "rate-limit" }, 429);
  return c.json(await handleSlack(raw));
});

// ===== MCP tools 広告 + endpoint (src/mcp/export.ts 相当, ADR-0014, 2026-11-26) =====
//
// 【経緯】改善案#27。Vibe Work の Custom MCP Connector から本 API を工具として
// 呼べるようにする。設計の正本は Canvas「memory_api MCPコネクタ設計書 v0.1」
// (2026-11-26採決: 読み書き両方・実装方式は案B・現Vercel URLで登録)。
//
// 【案B (SDK無しの手書き最小MCP)】ADR-0013 (素朴な構成) と整合し、rinka
// (mcp.ts) と同じ方式で接続相手 (Vibe Work) との実接続実績 (2026-11-22/23) を
// 踏襲する。streamable HTTP 改訂 2025-06-18 のこの用途での要件は
// initialize / ping / tools/list / tools/call / 通知202 / JSON-RPC エラー
// だけなので、SDK に頼らず1節で書く。
//
// 【工具広告の単一正本】tools/list (POST /mcp) と mcp/tools.json (npm run mcp,
// src/mcp/export.ts) が同じ物を返すよう、広告の生成は server 本体 (ここ) に
// 置き、export.ts は buildMcpTools を import して書き出すだけにした。
// H6 (null 枝の正直化) と H7 (anyOf 配列形) の整形 (2026-11-24) は旧 export.ts
// から移植。広告と実行時の null 受理の一致は schema-ads.test.ts、
// tools/list と tools.json の一致は mcp.db.test.ts が固定する。
//
// 【実装時の広告補整2点 (設計書 v0.1 §8 の実装時確認事項)】
// - memory_correct に訂正対象 id を必須で足した (旧広告に id が無く、
//   tools/call で宛先を指定できなかった)
// - memory_write に冪等キー欄 idempotency_key を任意で足した (MCP 経由には
//   HTTP header を渡せないため、引き数→idempotency-key header の橋渡し。
//   書込統治の家規4「会話+目的単位の冪等キー」をMCP経由でも守れる)
//
// 【認証と計上】route 入口は requireRead。書込工具 (memory_write /
// memory_correct) は工具単位で RANK を検査する (RBAC は read<write<admin の
// 階層実装なので、write 権のトークン 1 本で全工具が使える)。
// tools/call の実行は内部転送 (app.request) で既存ルートを回すため、
// rate limit の窓と reference_logs (reflog) の計上が MCP 経由でもそのまま
// 載る (6週判定の評価データになる)。

const S = (s: never) => zodToJsonSchema(s);

// WriteMemoryObject / CorrectMemoryObject は宣言側 (WriteMemory / CorrectMemory
// の直前) で名前付きに分けてある。かつての _def 経由の引き抜きは ZodRawShape
// 落ちで実型が消え、superRefine 内の欄参照と tools/call の型が立たなかった。
// 広告と実行時 parse はこの同じ実型を見る (業務規則の検査は superRefine 群が担う)。

// memory_write の MCP 引き数: id を除いた WriteMemory + 冪等キー欄。
// id は seed 等の固定 ID 用で MCP からは渡さない (旧 export.ts の omit を踏襲)。
export const McpWriteArgs = WriteMemoryObject.omit({ id: true })
  .extend({ idempotency_key: z.string().min(8).max(200).optional() });

// memory_correct の MCP 引き数: 訂正対象 id が必須。本体の規則
// (空訂正の拒否) は CorrectMemory と同じものを搬入する。
export const McpCorrectArgs = z.object({ id: z.string().uuid(), ...CorrectMemoryObject.shape })
  .superRefine((v, ctx) => {
    if (v.title === undefined && v.content === undefined && v.evidence === undefined
        && v.reason === undefined && v.ttl_days === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "訂正文が空 (§5.1: speechless correct)" });
    }
  });

// H6 (2026-11-24 報告書): 広告が null を許すかは、その場で null を parse した
// 実測から引く。実行時に拒否する項目は null 枝を落とし、受理する項目は
// null 枝を1本だけ残す。基底 (probeBase) は工具ごとの「他は全部有効な引数」。
const probeBase: Record<string, Record<string, unknown>> = {
  memory_search: { q: "x", scope: { type: "project", id: "x" } },
  memory_context: { scope: { type: "project", id: "x" } },
  memory_write: { type: "fact", scope: { type: "project", id: "x" }, title: "t", content: "c" },
  memory_correct: { id: "00000000-0000-0000-0000-000000000000", title: "t" },
};

const isNullBranch = (node: unknown): boolean =>
  typeof node === "object" && node !== null &&
  (node as Record<string, unknown>).type === "null";

// H7 (改訂4, 2026-11-24): JSON Schema の anyOf は配列でなければならない。
// 1本に畳まれた anyOf はオブジェクト形で残さず、枝の内容を親へ展開する。
const mergeIntoParent = (out: Record<string, unknown>, branch: unknown): void => {
  if (typeof branch !== "object" || branch === null || Array.isArray(branch)) return;
  for (const [bk, bv] of Object.entries(branch as Record<string, unknown>)) {
    if (!(bk in out)) out[bk] = bv;
  }
};

const dropNullBranches = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(dropNullBranches);
  if (typeof node !== "object" || node === null) return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k !== "anyOf") {
      out[k] = dropNullBranches(v);
      continue;
    }
    const kept = (v as unknown[]).filter((m) => !isNullBranch(m)).map(dropNullBranches);
    if (kept.length === 0) continue;
    if (kept.length === 1) { mergeIntoParent(out, kept[0]); continue; }
    out[k] = kept;
  }
  return out;
};

const keepSingleNull = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(keepSingleNull);
  if (typeof node !== "object" || node === null) return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k !== "anyOf") {
      out[k] = keepSingleNull(v);
      continue;
    }
    const flat: unknown[] = [];
    let nullSeen = false;
    const walk = (m: unknown): void => {
      if (isNullBranch(m)) {
        if (!nullSeen) {
          nullSeen = true;
          flat.push(m);
        }
        return;
      }
      if (typeof m === "object" && m !== null && Array.isArray((m as Record<string, unknown>).anyOf)) {
        (m as unknown as { anyOf: unknown[] }).anyOf.forEach(walk);
        return;
      }
      flat.push(keepSingleNull(m));
    };
    (v as unknown[]).forEach(walk);
    if (flat.length === 1) { mergeIntoParent(out, flat[0]); continue; }
    out[k] = flat;
  }
  return out;
};

const honestize = (name: string, schema: z.ZodType): Record<string, unknown> => {
  const out = { ...S(schema as never) } as Record<string, unknown>;
  delete out.$schema;
  const props = (out.properties ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(props)) {
    const r = schema.safeParse({ ...probeBase[name], [key]: null });
    props[key] = r.success ? keepSingleNull(props[key]) : dropNullBranches(props[key]);
  }
  return out;
};

export type Tool = { name: string; description: string; inputSchema: Record<string, unknown> };

export const buildMcpTools = (): Tool[] => [
  {
    name: "memory_search",
    description: "記憶を意味検索して「なぜ」に答える。判断前に必ず呼ぶ。",
    inputSchema: honestize("memory_search", SearchMemory),
  },
  {
    name: "memory_context",
    description: "前提の要約（制約＋直近の決定）を取得。会話の冒頭で渡す。",
    inputSchema: honestize("memory_context", ContextQuery),
  },
  {
    name: "memory_write",
    description: "決定・事実・制約・好み・TODOを書く。decisionはevidence+reason必須。類似0.85超は409で差し戻される。idempotency_keyは再送防止の任意キー（会話+目的単位）。dry_run:trueで衝突だけ予測。",
    inputSchema: honestize("memory_write", McpWriteArgs),
  },
  {
    name: "memory_correct",
    description: "記憶を訂正する。訂正対象のidが必須。旧内容はrevision履歴にsnapshotとして残る。",
    inputSchema: honestize("memory_correct", McpCorrectArgs),
  },
];

const MCP_PROTOCOL_VERSION = "2025-06-18";
const MCP_SERVER_VERSION = "0.1.0"; // package.json version
const MCP_TOOL_NAMES = new Set(["memory_search", "memory_context", "memory_write", "memory_correct"]);

const rpcResult = (c: Context<Env>, id: unknown, result: unknown) =>
  c.json({ jsonrpc: "2.0", id, result });
// 状態は 200 (JSON-RPC は HTTP 上の成功でエラーを運ぶ) か 400 (形式不良) だけ。
const rpcError = (c: Context<Env>, status: 200 | 400, id: unknown, code: number, message: string) =>
  c.json({ jsonrpc: "2.0", id, error: { code, message } }, status);

// 内部転送: 同じ Authorization で既存ルートを回す。app.request の第4引数
// (executionCtx) に /mcp の実行文脈を素通りさせると、既存ルートの reflog
// (waitUntil) が本番でも応答後に失われない。型は hono 内部型 (ExecutionContext)
// に依存しない構造最小の形で受ける (実行文脈が無い場合 c.executionCtx の
// getter は throw するので握り潰して undefined に落とす)。
const mcpRequest = app.request.bind(app) as unknown as
  (input: string, init: RequestInit, env?: unknown, ectx?: unknown) => Promise<Response>;

const mcpExecutionCtxOf = (c: Context<Env>): unknown => {
  try { return c.executionCtx; } catch { return undefined; }
};

type McpForwardResult = { status: number; payload: unknown; text: string };

const mcpForward = async (
  ectx: unknown,
  auth: string,
  method: "GET" | "POST" | "PATCH",
  path: string,
  opts: { body?: unknown; query?: Array<[string, string]>; headers?: Record<string, string> } = {},
): Promise<McpForwardResult> => {
  const headers: Record<string, string> = { authorization: auth, ...(opts.headers ?? {}) };
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const qs = opts.query === undefined ? "" : "?" + new URLSearchParams(opts.query).toString();
  const init = body === undefined ? { method, headers } : { method, headers, body };
  const res = await mcpRequest(path + qs, init, undefined, ectx);
  const text = await res.text();
  let payload: unknown = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  return { status: res.status, payload, text };
};

// 工具呼び出しの応答形 (MCP規約): content[].text + isError。HTTP の成否は
// isError に写す (409差戻し候補も本文ごと AI に返る)。
const mcpToolOutcome = (r: McpForwardResult): { content: Array<{ type: "text"; text: string }>; isError: boolean } => ({
  content: [{ type: "text", text: r.payload === null ? r.text : JSON.stringify(r.payload) }],
  isError: r.status >= 400,
});

const mcpValidationOutcome = (issues: Array<{ path: string; message: string }>): { content: Array<{ type: "text"; text: string }>; isError: boolean } => ({
  content: [{ type: "text", text: JSON.stringify({ title: "validation", detail: issues }) }],
  isError: true,
});

const callMcpTool = async (
  ectx: unknown,
  auth: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError: boolean }> => {
  if (name === "memory_search") {
    const parsed = parseBody(SearchMemory)(args);
    if (!parsed.success) return mcpValidationOutcome(parsed.error.issues);
    return mcpToolOutcome(await mcpForward(ectx, auth, "POST", "/memory/search", { body: parsed.data }));
  }
  if (name === "memory_context") {
    const parsed = parseBody(ContextQuery)(args);
    if (!parsed.success) return mcpValidationOutcome(parsed.error.issues);
    return mcpToolOutcome(await mcpForward(ectx, auth, "GET", "/memory/context", {
      query: [
        ["scope_type", parsed.data.scope.type],
        ["scope_id", parsed.data.scope.id],
        ["max_items", String(parsed.data.max_items)],
      ],
    }));
  }
  if (name === "memory_write") {
    const parsed = parseBody(McpWriteArgs)(args);
    if (!parsed.success) return mcpValidationOutcome(parsed.error.issues);
    const { idempotency_key: idemKey, ...body } = parsed.data;
    return mcpToolOutcome(await mcpForward(ectx, auth, "POST", "/memory", {
      body,
      headers: idemKey === undefined ? {} : { "idempotency-key": idemKey },
    }));
  }
  // memory_correct
  const parsed = parseBody(McpCorrectArgs)(args);
  if (!parsed.success) return mcpValidationOutcome(parsed.error.issues);
  const { id, ...body } = parsed.data;
  return mcpToolOutcome(await mcpForward(ectx, auth, "PATCH", "/memory/" + encodeURIComponent(id), { body }));
};

// --- MCP endpoint (ADR-0014): streamable HTTP 2025-06-18・stateless ---
// セッションは発行しない (Mcp-Session-Id 無し)。GET の SSE 提供も無いので
// POST 以外は 405。通知 (id 無し) は 202・本文なし。
// CORS (接続検収対策): Connect ダイアログの検証 fetch はブラウザ側
// (Origin: chat/vibe.mistral.ai, rinka 実測 2026-11-23)。Authorization は
// Bearer header の手渡しで cookie を使わないため、「Origin 帯域を限定しない」
// でも昇格の経路は無い (Origin 検査そのものは設計書 §3 どおり素通し)。
// API 側の直接利用 (curl/bot) には影響しないよう /mcp だけに付ける。
// P3 (2026-11-28): MCP_ALLOWED_ORIGINS (カンマ区切り) を設定した場合は
// 許可リストに載る Origin だけを echo する (載らないなら header を出さ
// ない = ブラウザが遮断する)。未設定なら従来どおり * 。サーバ間 (Origin
// 無し) の工具呼び出しには影響しない。許可リストの値は Connect ダイア
// ログの実測 Origin (chat/vibe.mistral.ai) を Vercel env に設定する。
const mcpCors = createMiddleware<Env>(async (c, next) => {
  await next();
  const allow = process.env.MCP_ALLOWED_ORIGINS?.trim() ?? "";
  if (!allow) { c.header("access-control-allow-origin", "*"); return; }
  const origin = c.req.header("origin");
  if (origin && allow.split(",").map((x) => x.trim()).includes(origin)) {
    c.header("access-control-allow-origin", origin);
  }
});
app.use("/mcp", mcpCors);
app.on("OPTIONS", "/mcp", (c) => c.body(null, 204, {
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, idempotency-key",
  "access-control-max-age": "86400",
}));
app.on(["GET", "PUT", "PATCH", "DELETE"], "/mcp", (c) => c.json({ title: "method-not-allowed" }, 405));

app.post("/mcp", requireRead, async (c) => {
  const token = c.get("token");
  const auth = c.req.header("authorization") ?? "";
  const ectx = mcpExecutionCtxOf(c);
  const raw = await c.req.raw.clone().text();
  let msg: unknown;
  try { msg = JSON.parse(raw); } catch { return rpcError(c, 400, null, -32700, "parse error"); }
  // batching は 2025-06-18 改訂で廃止。1要求1応答のみ。
  if (msg === null || typeof msg !== "object" || Array.isArray(msg)) {
    return rpcError(c, 400, null, -32600, "invalid request (単一のJSON-RPCオブジェクトのみ)");
  }
  const m = msg as { id?: unknown; method?: unknown; params?: unknown };
  const id = typeof m.id === "string" || typeof m.id === "number" ? m.id : m.id === null ? null : undefined;
  if (id === undefined) {
    // notification (streamable HTTP): 応答本文は返さず 202。
    if (typeof m.method === "string" && m.method.startsWith("notifications/")) return c.body(null, 202);
    return rpcError(c, 400, null, -32600, "invalid request (id の無い要求は通知として扱えない)");
  }
  if (typeof m.method !== "string") return rpcError(c, 400, id, -32600, "invalid request (method が無い)");
  switch (m.method) {
    case "initialize":
      return rpcResult(c, id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "memory_api", version: MCP_SERVER_VERSION },
      });
    case "ping":
      return rpcResult(c, id, {});
    case "tools/list":
      return rpcResult(c, id, { tools: buildMcpTools() });
    case "tools/call": {
      const p = (m.params ?? {}) as { name?: unknown; arguments?: unknown };
      const name = typeof p.name === "string" ? p.name : "";
      if (!MCP_TOOL_NAMES.has(name)) {
        return rpcError(c, 200, id, -32602, "unknown tool: " + (name === "" ? "(無名)" : name));
      }
      const rawArgs = p.arguments;
      if (rawArgs !== undefined && (rawArgs === null || typeof rawArgs !== "object" || Array.isArray(rawArgs))) {
        return rpcError(c, 200, id, -32602, "invalid arguments (object が必要)");
      }
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      // 工具単位の権限: 書込工具は write 権 (route 入口は read)
      if ((name === "memory_write" || name === "memory_correct") && RANK[token.role] < RANK.write) {
        return rpcResult(c, id, {
          content: [{ type: "text", text: "書込工具には write 権限のトークンが必要です (現在の role: " + token.role + ")" }],
          isError: true,
        });
      }
      try {
        return rpcResult(c, id, await callMcpTool(ectx, auth, name, args));
      } catch (e) {
        // N-4: 例外の中身は応答に乗せずログへ。
        console.error("mcp tools/call unhandled:", e);
        return rpcResult(c, id, {
          content: [{ type: "text", text: "internal error (see logs)" }],
          isError: true,
        });
      }
    }
    default:
      // 能力は tools のみ (resources/prompts は広告しない)。
      return rpcError(c, 200, id, -32601, "method not found: " + m.method);
  }
});

// ===== dual-contract handler (src/entry.ts + 正規化) =====
//
// 2026-11-22 実測(確定):
//  - 関数は legacy (req, res) 契約で呼ばれる(web前提では res.end されない)。
//  - rewrite が関数に渡すのは「宛先path」とも「元のpath」とも取れる(docs/実測が割れる)。
//    そこで rewrites は /(.*) -> /api/$1 と「path を宛先に埋め込む」形にし、
//    ここでは /api prefix を剥ぐ正規化だけ行う。どちらの意味論でも
//    同一の routing に落ちる (v0.3 の素のパスがそのまま app に届く)。

const stripApiPrefix = (pathname: string): string => {
  if (pathname === "/api") return "/";
  if (pathname.startsWith("/api/")) return pathname.slice("/api".length);
  return pathname;
}

const reqUrl = (req: any): URL => {
  const host = typeof req.headers?.get === "function"
    ? req.headers.get("host") ?? "localhost"
    : String(req.headers?.host ?? "localhost");
  return new URL(String(req.url || "/"), "https://" + host);
}

const readBody = async (req: any): Promise<Buffer | undefined> => {
  const method = String(req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return undefined;
  if (typeof req?.arrayBuffer === "function") return Buffer.from(await req.arrayBuffer());
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

// M13 (改訂4, 2026-11-24): Hono の c.executionCtx は app.fetch の第3引数に
// executionCtx 相当を渡したときだけ有効になる。1引数 fetch のままでは
// reflog 内の c.executionCtx.waitUntil が毎回例外を吐き (reflog が握り潰す
// ので壊れないが) 参照ログは fire-and-forget で、応答後に function が
// 止まると書込みが失われ得た。@vercel/functions の waitUntil (Vercel
// ランタイムの実行文脈から取る) をここで注入し、本番の waitUntil に
// 実際に載せる。非 Vercel 実行 (ローカル vitest 等) では vercelWaitUntil が
// 例外を吐くので握り潰し、従来どおり fire-and-forget に戻る (契約不変)。
const honoExecutionCtx = {
  waitUntil: (p: Promise<unknown>): void => {
    try { vercelWaitUntil(p); } catch { /* 非 Vercel 実行: 載せられないので諦める */ }
  },
  passThroughOnException: (): void => {},
  props: {} as Record<string, unknown>,
};

const handleWeb = async (request: Request): Promise<Response> => {
  try {
    const u = new URL(request.url);
    const stripped = stripApiPrefix(u.pathname);
    if (stripped === u.pathname) return await app.fetch(request, undefined, honoExecutionCtx);
    // /api/* 直呼びの正規化: query・headers・body は保全する
    const target = new URL(stripped + u.search, u.origin);
    const method = request.method.toUpperCase();
    const init: RequestInit = { method, headers: request.headers };
    if (method !== "GET" && method !== "HEAD" && request.body) {
      init.body = request.body;
      // @ts-ignore duplex は undici のオプション
      init.duplex = "half";
    }
    return await app.fetch(new Request(target, init), undefined, honoExecutionCtx);
  } catch (e) {
    // N-4, 2026-11-23: detail に String(e) を乗せると内部情報が応答に出る。ログへ。
    console.error("handleWeb unhandled:", e);
    return Response.json(
      { type: ERRORS_DOC_URL, title: "internal", status: 500, detail: null },
      { status: 500 },
    );
  }
}

// L7 (第1報, 2026-11-24): Vercel のログとスタックトレースで名が出るよう
// 名前付きの handler にしてから default export する。
const handler = async (req: any, res: any): Promise<Response | void> => {
  const isWeb = typeof req?.arrayBuffer === "function" && typeof res?.end !== "function";
  if (isWeb) return handleWeb(req as unknown as Request);

  // legacy (IncomingMessage, ServerResponse)
  const url = reqUrl(req);
  const headers = new Headers();
  const raw = req.headers ?? {};
  for (const [k, v] of Object.entries(raw)) {
    if (["host", "connection", "content-length", "transfer-encoding"].includes(k)) continue;
    if (typeof v === "string") headers.set(k, v);
    else if (Array.isArray(v)) for (const vv of v) headers.append(k, vv);
  }
  const method = String(req.method ?? "GET").toUpperCase();
  const body = await readBody(req);
  const [pathname, search] = String(req.url || "/").split("?");
  const target = new URL(stripApiPrefix(pathname) + (search ? "?" + search : ""), url.origin);
  let request: Request;
  if (body !== undefined) {
    // @ts-ignore duplex は undici のオプション
    request = new Request(target, { method, headers, body, duplex: "half" });
  } else {
    request = new Request(target, { method, headers });
  }

  const response = await handleWeb(request);
  res.statusCode = response.status;
  response.headers.forEach((v, k) => {
    if (k.toLowerCase() === "content-encoding") return;
    res.setHeader(k, v);
  });
  res.end(Buffer.from(await response.arrayBuffer()));
}
export default handler;

export const config = { runtime: "nodejs" };

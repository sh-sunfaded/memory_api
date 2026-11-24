// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 問題報告書第1報 (2026-11-24 対応) の高群回帰。
// H1: PATCH 楽観ロック / H2: レート制限の1文アップサート /
// H3: 冪等キーの token scoping と tx 内保存 / H4: GitHub bot の欄読みと
// edited の PATCH 載せ替え / H5: :id 系の UUID 前置検査。
// M11 (改訂4, 2026-11-24): edited の載せ替えは github: 由来の記憶に限る回帰を追加。
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import {
  ConflictError,
  Db,
  ServiceDefect,
  checkAndIncr,
  correctMemoryFx,
  db,
  handleGithubIssue,
  idempotencyKeys,
  memories,
} from "../../api/[...path]";
import { closeDb, freshToken, req, RUN, scope, tokens } from "./helpers";

afterAll(async () => {
  await closeDb();
});

describe("H2: checkAndIncr は1文アップサートで並走に強い", () => {
  it("50並走で count 1..50 が全点灯する (同じ値を二度掴まない)", async () => {
    const subject = "test-" + RUN + "-h2";
    const results = await Promise.all(
      Array.from({ length: 50 }, () => checkAndIncr(subject, 1000)));
    const counts = results.map((r) => r.count).sort((a, b) => a - b);
    expect(counts[counts.length - 1]).toBe(50);
    expect(new Set(results.map((r) => r.count)).size).toBe(50);
    // 判定は挙上後の実値で行われる
    expect(results.every((r) => r.allowed)).toBe(true);
  });
});

describe("H5: :id 系の不正UUIDは404 (Postgres 22P02 の素の500を消す)", () => {
  const badRoutes: Array<[string, string, "reader" | "writer" | "admin", unknown]> = [
    ["GET", "/memory/not-a-uuid", "reader", undefined],
    ["GET", "/memory/not-a-uuid/history", "reader", undefined],
    ["PATCH", "/memory/not-a-uuid", "writer", { content: "形式が違うidの訂正" }],
    ["DELETE", "/memory/not-a-uuid", "admin", undefined],
    ["POST", "/memory/not-a-uuid/restore", "admin", {}],
  ];
  for (const [method, path, who, body] of badRoutes) {
    it(method + " " + path + " → 404 not-found", async () => {
      const t = await tokens();
      const r = await req(method, path, { token: t[who], body });
      expect(r.status).toBe(404);
      expect(r.json?.title).toBe("not-found");
    });
  }
});

describe("H1: PATCH の楽観ロック (tx 外で読んだ版が古ければ 409 stale-write)", () => {
  it("ロックまでの間に別の更新が通ると tx は巻き戻る", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact",
      scope: scope("h1"),
      title: "楽観ロック検査の原本",
      content: "二重PATCHの再現用の本文",
    } });
    expect(w.status).toBe(201);
    const id = w.json?.id as string;
    const [before] = await db.select().from(memories).where(eq(memories.id, id)).limit(1);
    expect(before?.revision).toBe(1);

    // Db を差し替え: tx 開始の直前に外界が1段更新を入れる。
    // pre-read (revision 1) と tx 内ロック (revision 2) の間に他の変更が
    // 通った状況を決定的に作る。
    let bumped = false;
    const racingDb = new Proxy(db, {
      get(target, prop) {
        if (prop === "transaction") {
          return async (fn: (tx: unknown) => Promise<unknown>) => {
            if (!bumped) {
              bumped = true;
              await db.update(memories)
                .set({ revision: before.revision + 1 })
                .where(eq(memories.id, id));
            }
            return db.transaction(fn as Parameters<typeof db.transaction>[0]);
          };
        }
        const val = Reflect.get(target, prop, target);
        return typeof val === "function" ? (val as () => unknown).bind(target) : val;
      },
    });

    const program = Effect.provideService(
      correctMemoryFx(id, { reason: "後出の訂正", note: "stale-write検査" }, "test:h1"),
      Db,
      racingDb,
    );
    let caught: unknown = null;
    try {
      await Effect.runPromise(program);
    } catch (e) {
      caught = e;
    }
    // tx 内の throw は ServiceDefect(cause) として失敗チャンネルに届く
    expect(caught instanceof ServiceDefect).toBe(true);
    expect((caught as ServiceDefect).cause instanceof ConflictError).toBe(true);
    expect(((caught as ServiceDefect).cause as ConflictError).subtype).toBe("stale-write");

    // 本体は無傷: 外界が入れた1段だけが乗り、訂正は巻き戻っている
    const [after] = await db.select().from(memories).where(eq(memories.id, id)).limit(1);
    expect(after?.revision).toBe(2);
    expect(after?.reason).toBeNull();
  });
});

describe("H3: 冪等キーは token に scoped され作成と同じ tx で保存される", () => {
  it("同一token同一キーの再送は同一idで201", async () => {
    const tok = await freshToken("h3a", "write");
    const body = {
      type: "fact", scope: scope("h3a"), title: "冪等キー検査A", content: "同キー再送の検査",
    };
    const r1 = await req("POST", "/memory", { token: tok, body, headers: { "idempotency-key": "k-h3a" } });
    const r2 = await req("POST", "/memory", { token: tok, body, headers: { "idempotency-key": "k-h3a" } });
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r2.json?.id).toBe(r1.json?.id);
  });

  it("別tokenが同じ生キーを送っても他人の応答は覗けず独立に2件になる", async () => {
    const t1 = await freshToken("h3b", "write");
    const t2 = await freshToken("h3b2", "write");
    const r1 = await req("POST", "/memory", {
      token: t1,
      body: { type: "fact", scope: scope("h3b1"), title: "冪等キー検査B1", content: "token1の本文" },
      headers: { "idempotency-key": "k-h3b" },
    });
    const r2 = await req("POST", "/memory", {
      token: t2,
      body: { type: "fact", scope: scope("h3b2"), title: "冪等キー検査B2", content: "token2の本文" },
      headers: { "idempotency-key": "k-h3b" },
    });
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r2.json?.id).not.toBe(r1.json?.id);
    // 保存されたキーは token id#生キー の2行 (分離の実証, L13 改訂4: id で scoped)
    const keys = await db.select({ key: idempotencyKeys.key }).from(idempotencyKeys);
    const scoped = keys.map((k) => k.key).filter((k) => k.endsWith("#k-h3b"));
    expect(scoped.length).toBe(2);
    expect(new Set(scoped.map((k) => k.split("#")[0])).size).toBe(2);
  });
});

describe("H4: GitHub bot はフォーム欄を読み、edited は同一記憶を訂正する", () => {
  const ghPayload = (
    action: "opened" | "edited",
    opts: {
      n: string;
      type: string;
      content?: string;
      reason?: string;
      evidence?: string;
      ttl?: string;
    },
  ) => ({
    action,
    issue: {
      title: "[memory] " + opts.n,
      body: [
        "### 内容",
        opts.content ?? "_No response_",
        "### 理由",
        opts.reason ?? "_No response_",
        "### 根拠permalink",
        opts.evidence ?? "_No response_",
        "### ttl_days",
        opts.ttl ?? "_No response_",
      ].join("\n"),
      html_url: "https://github.com/sh-sunfaded/memory_api/issues/" + RUN + "-" + opts.n,
      labels: ["memory", "type:" + opts.type],
      user: { login: "testuser" },
    },
    repository: { name: "gh-" + RUN + "-" + opts.n },
  });

  it("_No response_ の理由は空扱い: decision の理由必須は素通りしない", async () => {
    const out = await handleGithubIssue(ghPayload("opened", {
      n: "h4a", type: "decision", content: "理由欄が空の決定",
    }));
    expect(out.ok).toBe(false);
    expect(String(out.skipped)).toContain("invalid input");
  });

  it("ttl_days 欄と根拠permalink 欄が読まれる (todo のTTLは欄の値)", async () => {
    const out = await handleGithubIssue(ghPayload("opened", {
      n: "h4b", type: "todo", content: "欄読みの検査", evidence: "https://example.com/doc-h4b", ttl: "7",
    }));
    expect(out.ok).toBe(true);
    const m = out.memory as { id: string };
    const [row] = await db.select().from(memories).where(eq(memories.id, m.id)).limit(1);
    expect(row?.type).toBe("todo");
    expect(row?.expiresAt).toBeTruthy();
    // 既定14日でなく欄の7日であること (天文日の幅で検証)
    const days = row?.expiresAt
      ? (row.expiresAt.getTime() - Date.now()) / 86400000
      : 999;
    expect(days).toBeGreaterThan(6);
    expect(days).toBeLessThanOrEqual(7);
    expect(row?.evidence?.[0]?.kind).toBe("issue");
    const doc = row?.evidence?.find((e) => e.kind === "document");
    expect(doc?.ref).toBe("https://example.com/doc-h4b");
  });

  it("opened → edited は同一記憶を PATCH する (開き直りの二重作成をしない)", async () => {
    const n = "h4c";
    const created = await handleGithubIssue(ghPayload("opened", { n, type: "fact", content: "初回の本文 " + n }));
    expect(created.ok).toBe(true);
    const firstId = (created.memory as { id: string }).id;

    const edited = await handleGithubIssue(ghPayload("edited", {
      n, type: "fact", content: "編集後の本文 " + n, reason: "typoの修正",
    }));
    expect(edited.ok).toBe(true);
    const em = edited.memory as { id: string; updated?: boolean };
    expect(em.id).toBe(firstId);
    expect(em.updated).toBe(true);

    const [row] = await db.select().from(memories).where(eq(memories.id, firstId)).limit(1);
    expect(row?.content).toBe("編集後の本文 " + n);
    expect(row?.reason).toBe("typoの修正");
    expect(row?.revision).toBe(2);
    // scope 内は1件だけ (二重作成されていない)
    const rows = await db.select().from(memories)
      .where(eq(memories.scopeId, "gh-" + RUN + "-" + n));
    expect(rows.length).toBe(1);
  });

  it("edited でも対応する記憶が無ければ新規作成にフォールバックする", async () => {
    const n = "h4d";
    const out = await handleGithubIssue(ghPayload("edited", { n, type: "fact", content: "対応が無い編集 " + n }));
    expect(out.ok).toBe(true);
    const m = out.memory as { id: string; updated?: boolean };
    expect(m.id).toBeTruthy();
    expect(m.updated).toBeUndefined();
  });

  it("M11: github: 以外が作った同じ根拠の記憶は edited の載せ替え対象にしない", async () => {
    const n = "h4e";
    const t = await tokens();
    // API 書込 (created_by = "token:...") で同じ issue を根拠に持つ記憶を作る
    const w = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact",
      scope: scope("m11"),
      title: "API経由の同じ根拠の記憶",
      content: "edited で載せ替えられない本文 " + RUN,
      evidence: [{ kind: "issue", ref: "https://github.com/sh-sunfaded/memory_api/issues/" + RUN + "-" + n }],
    }});
    expect(w.status).toBe(201);

    const edited = await handleGithubIssue(ghPayload("edited", {
      n, type: "fact", content: "編集後の本文 " + n, reason: "紛れ込みの検査",
    }));
    expect(edited.ok).toBe(true);
    const em = edited.memory as { id: string; updated?: boolean };
    // github: 由来の対応物が無いので新規作成へフォールバック (既存には触れない)
    expect(em.updated).toBeUndefined();
    expect(em.id).not.toBe(w.json?.id);

    // API 経由で作った側は無傷のまま
    const [row] = await db.select().from(memories).where(eq(memories.id, w.json?.id)).limit(1);
    expect(row?.content).toBe("edited で載せ替えられない本文 " + RUN);
    expect(row?.revision).toBe(1);
  });
});

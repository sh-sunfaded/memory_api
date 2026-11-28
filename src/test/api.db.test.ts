// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, memories, ttlSweep } from "../../api/[...path]";
import { closeDb, freshToken, req, RUN, scope, tokens } from "./helpers";

afterAll(async () => {
  await closeDb();
});

const uuid = (suffix: string) => "3f9a2b7c-1111-4a2b-9c3d-" + suffix.padStart(12, "0");

describe("M01 baseline: 基礎経路", () => {
  it("healthz が 200", async () => {
    const r = await req("GET", "/healthz");
    expect(r.status).toBe(200);
    expect(r.json?.status).toBe("ok");
  });

  it("無署名の書込は 401", async () => {
    const r = await req("POST", "/memory", { body: { type: "fact" } });
    expect(r.status).toBe(401);
  });

  it("read トークンでは書けない (RBAC)", async () => {
    const t = await tokens();
    const r = await req("POST", "/memory", {
      token: t.reader,
      body: { type: "fact", scope: scope("rbac"), title: "x", content: "x" },
    });
    expect(r.status).toBe(401);
  });

  it("decision の作成は 201 + provisional + revision 1", async () => {
    const t = await tokens();
    const r = await req("POST", "/memory", {
      token: t.writer,
      body: {
        type: "decision",
        scope: scope("create"),
        title: "テスト決定: 朝はコーヒー",
        content: "朝会の前にコーヒーを淹れる。豆は浅煎き。",
        reason: "テスト用の決定",
        evidence: [{ kind: "document", ref: "https://example.com/test" }],
      },
    });
    expect(r.status).toBe(201);
    expect(r.json?.trust).toBe("provisional");
    expect(r.json?.revision).toBe(1);
    expect(r.json?.status).toBe("active");
  });

  it("同一内容の再書込は 409 + candidates (ADR-0004)", async () => {
    const t = await tokens();
    const body = {
      type: "fact",
      scope: scope("dup"),
      title: "重複検査の事実",
      content: "完全に同じ本文だと 409 になるはず。",
    };
    const r1 = await req("POST", "/memory", { token: t.writer, body });
    expect(r1.status).toBe(201);
    const r2 = await req("POST", "/memory", { token: t.writer, body });
    expect(r2.status).toBe(409);
    expect(r2.json?.title).toBe("similar memories exist");
    expect(Array.isArray(r2.json?.candidates)).toBe(true);
    expect(r2.json?.candidates?.length).toBeGreaterThan(0);
    expect(r2.json?.candidates?.[0]?.id).toBe(r1.json?.id);
  });

  it("confirm:true は 409 ガードを素通りして 201", async () => {
    const t = await tokens();
    const base = { type: "fact", scope: scope("confirm"), title: "confirm検査", content: "confirmで強制書込する本文" };
    const r1 = await req("POST", "/memory", { token: t.writer, body: base });
    expect(r1.status).toBe(201);
    const r2 = await req("POST", "/memory", { token: t.writer, body: { ...base, confirm: true } });
    expect(r2.status).toBe(201);
    expect(r2.json?.id).not.toBe(r1.json?.id);
  });

  it("decision は evidence が無いと 400", async () => {
    const t = await tokens();
    const r = await req("POST", "/memory", {
      token: t.writer,
      body: {
        type: "decision",
        scope: scope("noev"),
        title: "根拠なし決定",
        content: "evidence が無いので 400",
        reason: "理由はある",
      },
    });
    expect(r.status).toBe(400);
  });

  it("constraint に ttl_days を付けると 400", async () => {
    const t = await tokens();
    const r = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "constraint", scope: scope("cttl"), title: "制約", content: "TTL禁止のはず", ttl_days: 7 },
    });
    expect(r.status).toBe(400);
  });

  it("todo は ttl_days が無いと 400", async () => {
    const t = await tokens();
    const r = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "todo", scope: scope("tottl"), title: "やること", content: "TTL必須のはず" },
    });
    expect(r.status).toBe(400);
  });

  it("reason: null は 400 (optional ≠ nullable、既知の摩擦)", async () => {
    const t = await tokens();
    const r = await req("POST", "/memory", {
      token: t.writer,
      body: {
        type: "fact",
        scope: scope("nullreason"),
        title: "null理由",
        content: "reason に null を置く",
        reason: null,
      },
    });
    expect(r.status).toBe(400);
  });
});

describe("M01 baseline: 読み取り経路", () => {
  it("検索: 記憶と同一テキストの質問は top-1 で当たる (sim ≈ 1)", async () => {
    const t = await tokens();
    const title = "Neon を選んだ理由";
    const content = "運用費がゼロで pgvector が使えるため Neon にした。";
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("search"), title, content },
    });
    expect(w.status).toBe(201);
    const s = await req("POST", "/memory/search", {
      token: t.reader,
      body: { scope: scope("search"), q: title + "\n" + content, limit: 5 },
    });
    expect(s.status).toBe(200);
    expect(s.json?.matched_by).toEqual(["semantic"]);
    expect(s.json?.results?.length).toBe(1);
    expect(s.json?.results?.[0]?.id).toBe(w.json?.id);
    expect(Number(s.json?.results?.[0]?.similarity)).toBeGreaterThan(0.999);
  });

  it("検索: 有りそうで無い内容は 0 件 (エラーにしない)", async () => {
    const t = await tokens();
    const s = await req("POST", "/memory/search", {
      token: t.reader,
      body: { scope: scope("searchmiss"), q: "まったく関係ない質問文", limit: 5 },
    });
    expect(s.status).toBe(200);
    expect(s.json?.results?.length).toBe(0);
  });

  it("context は制約と決定を返す", async () => {
    const t = await tokens();
    await req("POST", "/memory", {
      token: t.writer,
      body: { type: "constraint", scope: scope("ctx"), title: "CI制約", content: "テストは全都緑でなければならない" },
    });
    await req("POST", "/memory", {
      token: t.writer,
      body: {
        type: "decision",
        scope: scope("ctx"),
        title: "決定: テスト基盤",
        content: "vitest と pgvector コンテナで回す。",
        reason: "検証の高速化",
        evidence: [{ kind: "document", ref: "https://example.com/ci" }],
      },
    });
    const c = await req("GET", "/memory/context?scope_id=" + scope("ctx").id, { token: t.reader });
    expect(c.status).toBe(200);
    expect(c.json?.constraints?.length).toBe(1);
    expect(c.json?.decisions?.length).toBe(1);
    expect(Number(c.json?.est_tokens)).toBeGreaterThan(0);
  });

  it("GET /memory/:id で読み戻し、無い id は 404", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("get"), title: "読み戻し", content: "idで取れる" },
    });
    const g = await req("GET", "/memory/" + w.json?.id, { token: t.reader });
    expect(g.status).toBe(200);
    expect(g.json?.id).toBe(w.json?.id);
    const nf = await req("GET", "/memory/" + uuid("d"), { token: t.reader });
    expect(nf.status).toBe(404);
  });
});

describe("M01 baseline: 訂正・削除・cron", () => {
  it("PATCH で content を変えると revision が +1", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("patch"), title: "訂正前のタイトル", content: "訂正前の本文" },
    });
    const p = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { content: "訂正後の本文", note: "M01 検査" },
    });
    expect(p.status).toBe(200);
    expect(p.json?.revision).toBe(2);
    expect(p.json?.content).toBe("訂正後の本文");
  });

  it("空の PATCH は 400", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("patchempty"), title: "空訂正対象", content: "本文" },
    });
    const p = await req("PATCH", "/memory/" + w.json?.id, { token: t.writer, body: {} });
    expect(p.status).toBe(400);
  });

  it("削除は admin 専用 (writer は 401、admin は 204、snapshotも残る)", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("del"), title: "削除対象", content: "adminが消す" },
    });
    const byWriter = await req("DELETE", "/memory/" + w.json?.id, { token: t.writer });
    expect(byWriter.status).toBe(401);
    const byAdmin = await req("DELETE", "/memory/" + w.json?.id, { token: t.admin });
    expect(byAdmin.status).toBe(204);
    // N-10(既知の挙動): 削除済みも status を付けて 200 で読める
    const g = await req("GET", "/memory/" + w.json?.id, { token: t.reader });
    expect(g.status).toBe(200);
    expect(g.json?.status).toBe("deleted");
  });

  it("cron は Bearer CRON_SECRET が無いと 401、有れば 200", async () => {
    const no = await req("GET", "/cron/ttl-sweep");
    expect(no.status).toBe(401);
    const yes = await req("GET", "/cron/ttl-sweep", { headers: { authorization: "Bearer cron-test-secret" } });
    expect(yes.status).toBe(200);
  });

  it("期限を過ぎた active は ttlSweep で expired になる", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "todo", scope: scope("ttl"), title: "期限切れTODO", content: " expire される", ttl_days: 1 },
    });
    expect(w.status).toBe(201);
    await db
      .update(memories)
      .set({ expiresAt: new Date(Date.now() - 3600_000) })
      .where(eq(memories.id, w.json?.id));
    const n = await ttlSweep();
    expect(n).toBeGreaterThanOrEqual(1);
    const g = await req("GET", "/memory/" + w.json?.id, { token: t.reader });
    expect(g.json?.status).toBe("expired");
  });
});

describe("M01 baseline: 冪等とレート制限", () => {
  it("同一 idempotency-key の再送は cached 応答で二重化しない", async () => {
    const t = await tokens();
    const key = "idem-" + RUN + "-1";
    const body = {
      type: "fact",
      scope: scope("idem"),
      title: "冪等検査",
      content: "同じキーで二度投げる本文",
    };
    const r1 = await req("POST", "/memory", { token: t.writer, body, headers: { "idempotency-key": key } });
    expect(r1.status).toBe(201);
    const r2 = await req("POST", "/memory", { token: t.writer, body, headers: { "idempotency-key": key } });
    expect(r2.status).toBe(201);
    expect(r2.json?.id).toBe(r1.json?.id);
  });

  it("RATE_LIMIT_PER_HOUR=1 の窓は 2本目で 429", async () => {
    const token = await freshToken("rate", "write");
    const saved = process.env.RATE_LIMIT_PER_HOUR;
    process.env.RATE_LIMIT_PER_HOUR = "1";
    try {
      const r1 = await req("POST", "/memory", {
        token,
        body: { type: "fact", scope: scope("rate"), title: "1本目", content: "レート制限検査その1" },
      });
      expect(r1.status).toBe(201);
      const r2 = await req("POST", "/memory", {
        token,
        body: { type: "fact", scope: scope("rate"), title: "2本目", content: "レート制限検査その2" },
      });
      expect(r2.status).toBe(429);
    } finally {
      process.env.RATE_LIMIT_PER_HOUR = saved;
    }
  });
});

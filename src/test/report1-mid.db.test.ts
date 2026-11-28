// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 問題報告書第1報 (2026-11-24 対応) の中群回帰。
// M6: supersedes の scope 一致 / M2: restore の連鎖・近傍・再埋め込み /
// M4: 読み取り窓の全経路と list の status 既定 / M1: healthz の分離 /
// M5: Slack の ephemeral 化。(M3 の savepoint は検索経路が毎回通るので
// 既存の検索テスト群が回帰を担う)
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, handleSlack, memories } from "../../api/[...path]";
import { closeDb, freshToken, req, RUN, scope, tokens } from "./helpers";
import { mockEmbedding } from "./embedding-mock";

// M4 検証用: 読み取り窓を狭くする (このファイルのプロセスだけ。書込窓とは別枠)。
process.env.READ_RATE_LIMIT_PER_HOUR = "2";

afterAll(async () => {
  await closeDb();
});

describe("M6: supersedes 対象は書込先と同じ scope に限る", () => {
  it("別 scope への supersedes は 409 scope-mismatch", async () => {
    const w = await freshToken("m6w", "write");
    const a = await req("POST", "/memory", { token: w, body: {
      type: "fact", scope: scope("m6a"), title: "scope A の記憶", content: "scope A に属する内容 " + RUN,
    } });
    expect(a.status).toBe(201);
    const w2 = await freshToken("m6w2", "write");
    const b = await req("POST", "/memory", { token: w2, body: {
      type: "fact", scope: scope("m6b"),
      title: "scope B から A を置換しようとする", content: "別 scope からの置換 " + RUN,
      supersedes: a.json?.id,
    } });
    expect(b.status).toBe(409);
    expect(b.json?.subtype).toBe("supersedes-scope-mismatch");
    expect((b.json?.next_actions ?? []).length).toBeGreaterThan(0);
  });

  it("dry_run も本番と同じ判定を 200 の結果として返す", async () => {
    const w = await freshToken("m6dw", "write");
    const a = await req("POST", "/memory", { token: w, body: {
      type: "fact", scope: scope("m6da"), title: "scope A の記憶 (dry)", content: "dry_run 検査用 " + RUN,
    } });
    expect(a.status).toBe(201);
    const w2 = await freshToken("m6dw2", "write");
    const dr = await req("POST", "/memory", { token: w2, body: {
      type: "fact", scope: scope("m6db"),
      title: "dry_run で別 scope 置換を試す", content: "dry_run 検査の置換 " + RUN,
      supersedes: a.json?.id,
      dry_run: true,
    } });
    expect(dr.status).toBe(200);
    expect(dr.json?.dry_run).toBe(true);
    expect(dr.json?.would_conflict).toBe(true);
    expect(dr.json?.subtype).toBe("supersedes-scope-mismatch");
  });
});

describe("M2: restore は置換連鎖・近傍・埋め込みモデルを見る", () => {
  it("A→B→C の連鎖で A を戻すと active な C に当たり 409", async () => {
    const t = await tokens();
    const sc = scope("m2chain");
    const a = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact", scope: sc, title: "連鎖の A", content: "連鎖検査の本体 A " + RUN,
    } });
    expect(a.status).toBe(201);
    const b = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact", scope: sc, title: "連鎖の B", content: "連鎖検査の後継 B " + RUN,
      supersedes: a.json?.id,
    } });
    expect(b.status).toBe(201);
    const c = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact", scope: sc, title: "連鎖の C", content: "連鎖検査の後継 C " + RUN,
      supersedes: b.json?.id,
    } });
    expect(c.status).toBe(201);
    // 直接の後継 B は superseded なので、旧実装はこれを通して A と C を二重化した。
    const r = await req("POST", "/memory/" + a.json?.id + "/restore", {
      token: t.admin, body: { note: "連鎖の検査" },
    });
    expect(r.status).toBe(409);
    expect(r.json?.subtype).toBe("superseder-active");
  });

  it("戻す先に似た active があると近傍ガードで 409", async () => {
    const t = await tokens();
    const sc = scope("m2near");
    const body = {
      type: "fact", scope: sc, title: "近傍検査の本文", content: "完全に同一の内容で重複を作る " + RUN,
    };
    const a = await req("POST", "/memory", { token: t.writer, body });
    expect(a.status).toBe(201);
    const a2 = await req("POST", "/memory", { token: t.writer, body: { ...body, confirm: true } });
    expect(a2.status).toBe(201);
    const del = await req("DELETE", "/memory/" + a.json?.id, { token: t.admin });
    expect(del.status).toBe(204);
    // 旧実装はガード無しで戻して同内容の active を2つ作れた。
    const r = await req("POST", "/memory/" + a.json?.id + "/restore", {
      token: t.admin, body: { note: "近傍検査の復活" },
    });
    expect(r.status).toBe(409);
    expect(r.json?.subtype).toBe("similar-actives");
  });

  it("埋め込みモデルが現行と違えば作り直してから戻す", async () => {
    const t = await tokens();
    const title = "再埋め込み検査の F " + RUN;
    const content = "旧モデルのベクトルのまま戻る事故の検査 " + RUN;
    const f = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact", scope: scope("m2embed"), title, content,
    } });
    expect(f.status).toBe(201);
    // 移行前の状態を捏造: モデル名を旧運用に偽り、ベクトルも抜く
    await db.update(memories).set({ embeddingModel: "legacy-0.x", embedding: null })
      .where(eq(memories.id, f.json?.id));
    const del = await req("DELETE", "/memory/" + f.json?.id, { token: t.admin });
    expect(del.status).toBe(204);
    const r = await req("POST", "/memory/" + f.json?.id + "/restore", {
      token: t.admin, body: { note: "再埋め込みの検査" },
    });
    expect(r.status).toBe(200);
    expect(r.json?.status).toBe("active");
    const [row] = await db.select().from(memories)
      .where(eq(memories.id, f.json?.id)).limit(1);
    expect(row?.embeddingModel).toBe("mock-embedding");
    // pgvector は単精度 (float4) で成分を丸めるので、完全一致ではなく
    // 許容差で現行モックの埋め込みと一致を確認する。
    const expectVec = mockEmbedding(title + "\n" + content);
    const actual = row?.embedding ?? [];
    expect(actual.length).toBe(expectVec.length);
    for (let i = 0; i < expectVec.length; i++) {
      expect(Math.abs(actual[i] - expectVec[i])).toBeLessThan(1e-5);
    }
  });
});

describe("M4: 読み取りの窓は全経路で共有し、無 scope 一覧は active 既定", () => {
  it("GET /memory/:id も読み取り窓を消費する", async () => {
    const w = await freshToken("m4iw", "write");
    const m = await req("POST", "/memory", { token: w, body: {
      type: "fact", scope: scope("m4id"), title: "読み取り窓の検査", content: ":id の窓 " + RUN,
    } });
    expect(m.status).toBe(201);
    const reader = await freshToken("m4ir", "read");
    const r1 = await req("GET", "/memory/" + m.json?.id, { token: reader });
    const r2 = await req("GET", "/memory/" + m.json?.id, { token: reader });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const r3 = await req("GET", "/memory/" + m.json?.id, { token: reader });
    expect(r3.status).toBe(429);
    expect(r3.json?.title).toBe("rate-limit");
  });

  it("GET /memory/context も読み取り窓を消費する", async () => {
    const reader = await freshToken("m4cr", "read");
    const r1 = await req("GET", "/memory/context", { token: reader });
    const r2 = await req("GET", "/memory/context", { token: reader });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const r3 = await req("GET", "/memory/context", { token: reader });
    expect(r3.status).toBe(429);
  });

  it("scope 無しの一覧は active だけ。scope 指定なら deleted も読める", async () => {
    const t = await tokens();
    const sc = scope("m4list");
    const d = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact", scope: sc, title: "一覧既定の検査", content: "無 scope 時の status 既定 " + RUN,
    } });
    expect(d.status).toBe(201);
    const del = await req("DELETE", "/memory/" + d.json?.id, { token: t.admin });
    expect(del.status).toBe(204);
    const reader = await freshToken("m4lr", "read");
    const all = await req("GET", "/memory", { token: reader });
    expect(all.status).toBe(200);
    // 共有 DB の他テスト分も混ざるので「削除済みが1件も無い」で判定する
    const items = all.json?.items ?? [];
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.status).toBe("active");
    }
    const scoped = await req("GET", "/memory?scope_type=" + sc.type + "&scope_id=" + sc.id, { token: reader });
    expect(scoped.status).toBe(200);
    const scopedItem = (scoped.json?.items ?? []).find((x: { id?: string }) => x.id === d.json?.id);
    expect(scopedItem?.status).toBe("deleted");
  });
});

describe("M1: /healthz は軽く、詳細は read 権限の内側", () => {
  it("無認証の /healthz は生存確認のみ (診断の鍵は返さない)", async () => {
    const r = await req("GET", "/healthz");
    expect(r.status).toBe(200);
    expect(Object.keys(r.json ?? {}).sort()).toEqual(["db", "status"]);
    expect(r.json?.memories).toBeUndefined();
    expect(r.json?.embedding).toBeUndefined();
    expect(r.json?.indexes).toBeUndefined();
  });

  it("/healthz/detail は無認証 401、read トークンで診断を返す", async () => {
    const no = await req("GET", "/healthz/detail");
    expect(no.status).toBe(401);
    const t = await tokens();
    const r = await req("GET", "/healthz/detail", { token: t.reader });
    expect(r.status).toBe(200);
    expect(typeof r.json?.memories?.active).toBe("number");
    expect(Array.isArray(r.json?.indexes)).toBe(true);
    expect((r.json?.indexes ?? []).length).toBeGreaterThan(0);
    expect(r.json?.embedding?.env_model).toBe("mock-embedding");
  });
});

describe("M5: Slack /why の応答は既定で ephemeral", () => {
  it("結果も案内も自分にだけ見える ephemeral で返る", async () => {
    const usage = await handleSlack("");
    expect(usage.response_type).toBe("ephemeral");
    const out = await handleSlack("text=" + encodeURIComponent("なぜNeonなのか " + RUN));
    expect(out.response_type).toBe("ephemeral");
  });
});

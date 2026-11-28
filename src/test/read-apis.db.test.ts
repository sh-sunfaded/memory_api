// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// M05 (2026-11-23): 読取API群の不変条件検査。
// #1 history / #2 restore / #3 list / #4 next_actions / #5 dry_run / #6 healthz詳細。
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, req, scope, tokens } from "./helpers";

afterAll(async () => {
  await closeDb();
});

describe("#3 GET /memory 一覧", () => {
  it("scope/type/status で絞り込み、total とページ送りが正しい", async () => {
    const t = await tokens();
    const sc = scope("m05list");
    const qs = "scope_type=" + sc.type + "&scope_id=" + sc.id;
    const d = await req("POST", "/memory", { token: t.writer, body: {
      type: "decision", scope: sc,
      title: "一覧の決定: 夕方は紅茶",
      content: "夕会の前に紅茶を淹れる。茶葉はアールグレイ。",
      reason: "一覧検査に必要な決定",
      evidence: [{ kind: "document", ref: "https://example.com/m05" }],
    }});
    expect(d.status).toBe(201);
    const f1 = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact", scope: sc,
      title: "琵琶湖は淡水の湖である",
      content: "滋賀県にある日本最大の淡水湖。",
    }});
    expect(f1.status).toBe(201);
    const f2 = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact", scope: sc,
      title: "アルプス最高峰はモンブランである",
      content: "モンブランはフランスとイタリアの国境近くにある。",
    }});
    expect(f2.status).toBe(201);

    const all = await req("GET", "/memory?" + qs, { token: t.reader });
    expect(all.status).toBe(200);
    expect(all.json?.total).toBe(3);
    expect(all.json?.items?.length).toBe(3);

    const facts = await req("GET", "/memory?" + qs + "&type=fact", { token: t.reader });
    expect(facts.json?.total).toBe(2);

    // f1 を置換して status 絞り込みが効くことを確かめる
    const f3 = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact", scope: sc,
      title: "琵琶湖の面積は約670平方キロメートル",
      content: "日本最大の淡水湖として知られる水面の広さ。",
      supersedes: f1.json?.id,
    }});
    expect(f3.status).toBe(201);

    const sup = await req("GET", "/memory?" + qs + "&status=superseded", { token: t.reader });
    expect(sup.json?.total).toBe(1);
    expect(sup.json?.items?.[0]?.id).toBe(f1.json?.id);
    const act = await req("GET", "/memory?" + qs + "&status=active", { token: t.reader });
    expect(act.json?.total).toBe(3);

    const page1 = await req("GET", "/memory?" + qs + "&limit=2&offset=0", { token: t.reader });
    expect(page1.json?.items?.length).toBe(2);
    expect(page1.json?.total).toBe(4);
    const page2 = await req("GET", "/memory?" + qs + "&limit=2&offset=2", { token: t.reader });
    expect(page2.json?.items?.length).toBe(2);
    const page3 = await req("GET", "/memory?" + qs + "&limit=2&offset=4", { token: t.reader });
    expect(page3.json?.items?.length).toBe(0);

    // 不正なパラメタは 400
    const bad = await req("GET", "/memory?" + qs + "&status=wat", { token: t.reader });
    expect(bad.status).toBe(400);
  });
});

describe("#1 GET /memory/:id/history", () => {
  it("新規は 0 行。訂正と削除で行が増え、snapshot に埋め込みは乗らない", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact", scope: scope("m05hist"), title: "履歴検査の原本", content: "最初の本文",
    }});
    expect(w.status).toBe(201);
    const h0 = await req("GET", "/memory/" + w.json?.id + "/history", { token: t.reader });
    expect(h0.status).toBe(200);
    expect(h0.json?.total).toBe(0);
    expect(h0.json?.revisions).toEqual([]);
    expect(h0.json?.status).toBe("active");
    expect(h0.json?.revision).toBe(1);

    const p = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer, body: { content: "二番目の本文", note: "履歴検査の訂正" },
    });
    expect(p.status).toBe(200);
    const d = await req("DELETE", "/memory/" + w.json?.id, { token: t.admin });
    expect(d.status).toBe(204);

    const h1 = await req("GET", "/memory/" + w.json?.id + "/history", { token: t.reader });
    expect(h1.json?.total).toBe(2);
    expect(h1.json?.revision).toBe(3);
    expect(h1.json?.revisions?.map((r: any) => r.event)).toEqual(["delete", "correct"]);
    // snapshot は各イベントの直前の姿で、埋め込みは応答に出ない
    expect(h1.json?.revisions?.[0]?.snapshot?.embedding).toBeUndefined();
    expect(h1.json?.revisions?.[0]?.snapshot?.content).toBe("二番目の本文");

    const nf = await req("GET", "/memory/00000000-0000-4000-8000-000000000000/history", { token: t.reader });
    expect(nf.status).toBe(404);
  });
});

describe("#2 POST /memory/:id/restore", () => {
  it("admin が deleted を active に戻す。writer は 401。二重 restore は 409", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact", scope: scope("m05res"), title: "復活検査の事実", content: "消してから戻す本文",
    }});
    expect(w.status).toBe(201);
    const d = await req("DELETE", "/memory/" + w.json?.id, { token: t.admin });
    expect(d.status).toBe(204);

    const byWriter = await req("POST", "/memory/" + w.json?.id + "/restore", { token: t.writer, body: {} });
    expect(byWriter.status).toBe(401);

    const r = await req("POST", "/memory/" + w.json?.id + "/restore", {
      token: t.admin, body: { note: "誤削除だったので戻す" },
    });
    expect(r.status).toBe(200);
    expect(r.json?.status).toBe("active");
    expect(r.json?.revision).toBe(3);

    const g = await req("GET", "/memory/" + w.json?.id, { token: t.reader });
    expect(g.json?.status).toBe("active");

    const again = await req("POST", "/memory/" + w.json?.id + "/restore", { token: t.admin, body: {} });
    expect(again.status).toBe(409);
    expect(again.json?.subtype).toBe("invalid-transition");
    expect(Array.isArray(again.json?.next_actions)).toBe(true);
  });

  it("後継 (superseder) が active な間は 409 superseder-active", async () => {
    const t = await tokens();
    const a = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact", scope: scope("m05res2"), title: "置換される側の事実", content: "古い数値",
    }});
    expect(a.status).toBe(201);
    const b = await req("POST", "/memory", { token: t.writer, body: {
      type: "fact", scope: scope("m05res2"),
      title: "新しい数値の事実", content: "置換する側の記述", supersedes: a.json?.id,
    }});
    expect(b.status).toBe(201);

    const blocked = await req("POST", "/memory/" + a.json?.id + "/restore", { token: t.admin, body: {} });
    expect(blocked.status).toBe(409);
    expect(blocked.json?.subtype).toBe("superseder-active");
    expect(blocked.json?.candidates?.[0]?.id).toBe(b.json?.id);

    const del = await req("DELETE", "/memory/" + b.json?.id, { token: t.admin });
    expect(del.status).toBe(204);
    const ok = await req("POST", "/memory/" + a.json?.id + "/restore", { token: t.admin, body: {} });
    expect(ok.status).toBe(200);
    expect(ok.json?.status).toBe("active");
  });
});

describe("#5 dry_run", () => {
  it("保存せずに結果だけ返す。衝突は 409 ではなく 200 の中身になる", async () => {
    const t = await tokens();
    const sc = scope("m05dry");
    const qs = "scope_type=" + sc.type + "&scope_id=" + sc.id;
    const body = {
      type: "fact", scope: sc,
      title: "予行演習の事実", content: "dry_run では保存されない本文",
    };
    const dr1 = await req("POST", "/memory", { token: t.writer, body: { ...body, dry_run: true } });
    expect(dr1.status).toBe(200);
    expect(dr1.json?.dry_run).toBe(true);
    expect(dr1.json?.would_conflict).toBe(false);
    expect(dr1.json?.subtype).toBeNull();
    expect(typeof dr1.json?.est_tokens).toBe("number");
    expect(dr1.json?.next_actions).toEqual([]);

    // 保存されていない
    const l = await req("GET", "/memory?" + qs, { token: t.reader });
    expect(l.json?.total).toBe(0);

    const real = await req("POST", "/memory", { token: t.writer, body });
    expect(real.status).toBe(201);

    // 同一内容の dry_run は当たり。本物の POST と違い 409 にならない
    const dr2 = await req("POST", "/memory", { token: t.writer, body: { ...body, dry_run: true } });
    expect(dr2.status).toBe(200);
    expect(dr2.json?.would_conflict).toBe(true);
    expect(dr2.json?.subtype).toBe("similar-actives");
    expect(dr2.json?.candidates?.[0]?.id).toBe(real.json?.id);
    expect(dr2.json?.next_actions?.[0]?.action).toBe("supersede");
    expect(dr2.json?.next_actions?.[0]?.request?.supersedes).toBe(real.json?.id);

    // 既存 id 指定の dry_run は duplicate-id を予兆する
    const dr3 = await req("POST", "/memory", { token: t.writer, body: {
      ...body,
      id: real.json?.id,
      dry_run: true,
      confirm: true,
      title: "予行演習の事実 (id重複)",
      content: "id が既に有る検査の別本文",
    }});
    expect(dr3.status).toBe(200);
    expect(dr3.json?.subtype).toBe("duplicate-id");
  });
});

describe("#4 409 応答の next_actions", () => {
  it("409 similar-actives に supersedes と confirm の導線が付く", async () => {
    const t = await tokens();
    const body = {
      type: "fact", scope: scope("m05na"),
      title: "導線検査の重複", content: "next_actions を確認するための本文",
    };
    const r1 = await req("POST", "/memory", { token: t.writer, body });
    expect(r1.status).toBe(201);
    const r2 = await req("POST", "/memory", { token: t.writer, body });
    expect(r2.status).toBe(409);
    expect(r2.json?.candidates?.[0]?.id).toBe(r1.json?.id);
    const actions = r2.json?.next_actions ?? [];
    expect(actions.length).toBeGreaterThan(1);
    expect(actions[0]?.action).toBe("supersede");
    expect(actions[0]?.request?.supersedes).toBe(r1.json?.id);
    expect(actions.some((a: any) => a?.action === "confirm")).toBe(true);
  });
});

describe("#6 healthz 詳細化 (M1 で /healthz/detail に分離)", () => {
  it("件数・埋め込み整合・索引が返る (read トークンで /healthz/detail)", async () => {
    const t = await tokens();
    const r = await req("GET", "/healthz/detail", { token: t.reader });
    const light = await req("GET", "/healthz");
    expect(light.json?.memories).toBeUndefined();
    expect(light.json?.indexes).toBeUndefined();
    expect(r.status).toBe(200);
    expect(r.json?.status).toBe("ok");
    expect(r.json?.db).toBe("ok");
    expect(typeof r.json?.memories?.active).toBe("number");
    expect(Array.isArray(r.json?.indexes)).toBe(true);
    expect(r.json?.indexes?.length).toBeGreaterThan(0);
    expect(r.json?.embedding?.consistent).toBe(true);
    expect(r.json?.embedding?.env_model).toBe("mock-embedding");
  });
});

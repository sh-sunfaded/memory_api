// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, req, scope, tokens } from "./helpers";

afterAll(async () => {
  await closeDb();
});

describe("M03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)", () => {
  it("title だけ変えても再埋め込みされる (旧: content変更時のみ)", async () => {
    const t = await tokens();
    const content = "本文はそのまま、件名だけ取り替える";
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("m03-title"), title: "旧件名の記憶", content },
    });
    expect(w.status).toBe(201);
    const p = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { title: "新件名の記憶", note: "件名だけ直す" },
    });
    expect(p.status).toBe(200);
    expect(p.json?.title).toBe("新件名の記憶");

    // 新しい件名の質問は高類似で当たり、旧件名の質問は外れる
    const hit = await req("POST", "/memory/search", {
      token: t.reader,
      body: { scope: scope("m03-title"), q: "新件名の記憶\n" + content, limit: 5 },
    });
    expect(hit.json?.results?.[0]?.id).toBe(w.json?.id);
    expect(Number(hit.json?.results?.[0]?.similarity)).toBeGreaterThan(0.999);

    const stale = await req("POST", "/memory/search", {
      token: t.reader,
      body: { scope: scope("m03-title"), q: "旧件名の記憶\n" + content, limit: 5 },
    });
    // 診断 (M05赤追跡): 類似度検査の前段で、外れた場合に生応答をレポートへ残す
    if (stale.status !== 200 || !Array.isArray(stale.json?.results)) {
      throw new Error("DIAG stale search: status=" + stale.status + " body=" + stale.text);
    }
    expect(Number(stale.json?.results?.[0]?.similarity)).toBeLessThan(0.85);
  });

  it("note だけの PATCH は 400「訂正文が空」(superRefineの既存仕様の確認)", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("m03-note"), title: "注記だけの対象", content: "内容は不動" },
    });
    const p = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { note: "注記だけ" },
    });
    expect(p.status).toBe(400);
  });

  it("同一内容への PATCH は自分自身に衝突しない (除外の検査)", async () => {
    const t = await tokens();
    const body = { type: "fact", scope: scope("m03-self"), title: "自分衝突の検査", content: "同じ内容を同じまま出し直す" };
    const w = await req("POST", "/memory", { token: t.writer, body });
    // 再埋め込みは走るが自分自身がガードに掛からないこと。旧実装の
    // 「ガード無し」ではなく「自分以外にガード」が正しい挙動。
    const p = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { content: body.content, note: "同文を再提出" },
    });
    expect(p.status).toBe(200);
  });

  it("他の active 記憶と同じ姿になろうとした PATCH は 409 (旧: 素通り)", async () => {
    const t = await tokens();
    const a = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("m03-dup"), title: "同一件名", content: "先に書いた側の本文" },
    });
    const b = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("m03-dup"), title: "同一件名", content: "まだ別の内容" },
    });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const p = await req("PATCH", "/memory/" + b.json?.id, {
      token: t.writer,
      body: { content: "先に書いた側の本文", note: "Aと同じ内容に乗り換える" },
    });
    expect(p.status).toBe(409);
    expect(p.json?.title).toBe("similar memories exist");
  });

  it("decision から PATCH で evidence を空にできなくなる (旧: 抜けた)", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: {
        type: "decision",
        scope: scope("m03-ev"),
        title: "決定: 根拠は持つ",
        content: "evidence を空にできないはず",
        reason: "もともと根拠がある",
        evidence: [{ kind: "document", ref: "https://example.com/ev" }],
      },
    });
    const p = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { evidence: [], note: "根拠を抜く" },
    });
    expect(p.status).toBe(400);
  });

  it("decision の reason は PATCH で null / 空白にできなくなる (旧: 抜けた)", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: {
        type: "decision",
        scope: scope("m03-reason"),
        title: "決定: 理由は持つ",
        content: "reason を抜けないはず",
        reason: "理由がある",
        evidence: [{ kind: "document", ref: "https://example.com/r" }],
      },
    });
    const pn = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { reason: null, note: "理由を消す" },
    });
    expect(pn.status).toBe(400);
    const pw = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { reason: "   ", note: "空白で消す" },
    });
    expect(pw.status).toBe(400);
  });

  it("decision の evidence は別の妥当な証拠に差し替えられる (正規経路は塞がない)", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: {
        type: "decision",
        scope: scope("m03-swap"),
        title: "決定: 証拠の差し替え",
        content: "証拠を1つから別の1つへ",
        reason: "証拠が新しくなった",
        evidence: [{ kind: "document", ref: "https://example.com/old" }],
      },
    });
    const p = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { evidence: [{ kind: "document", ref: "https://example.com/new" }], note: "差し替え" },
    });
    expect(p.status).toBe(200);
    expect(p.json?.evidence?.[0]?.ref).toBe("https://example.com/new");
  });

  it("constraint に PATCH で ttl_days を付けられなくなる (旧: 付いた)", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "constraint", scope: scope("m03-cttl"), title: "制約: 消えない", content: "TTLは持てない" },
    });
    const p = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { ttl_days: 7, note: "期限を付けよう" },
    });
    expect(p.status).toBe(400);
  });

  it("todo の ttl_days は PATCH で null にできず、延長はできる (旧: null化が通った)", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "todo", scope: scope("m03-tttl"), title: "TODO: 期限を持つ", content: "ttl_days 必須", ttl_days: 1 },
    });
    const pn = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { ttl_days: null, note: "期限を外す" },
    });
    expect(pn.status).toBe(400);
    const pe = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { ttl_days: 30, note: "期限を延ばす" },
    });
    expect(pe.status).toBe(200);
    expect(pe.json?.expires_at).toBeTruthy();
  });
});

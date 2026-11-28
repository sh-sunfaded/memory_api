// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, memories, memoryRevisions, ttlSweep } from "../../api/[...path]";
import { closeDb, req, scope, tokens } from "./helpers";

afterAll(async () => {
  await closeDb();
});

// その記憶の履歴行と本体revisionの不変条件 (#34):
// 全てのイベントが履歴に行を1本だけ足し、本体は採番に合わせる。
// createが仮想イベント1なので、新規記憶では常に
//   本体revision = 履歴行数 + 1、行番号は連番 (2, 3, ...)
const assertRevisionInvariant = async (id: string) => {
  const rows = await db.select().from(memoryRevisions)
    .where(eq(memoryRevisions.memoryId, id));
  const [m] = await db.select().from(memories).where(eq(memories.id, id)).limit(1);
  expect(m.revision).toBe(rows.length + 1);
  const nums = rows.map((r) => r.revision).sort((a, b) => a - b);
  for (let i = 0; i < nums.length; i++) {
    expect(nums[i]).toBe(i + 2); // 最初の行は必ず2 (create=1の次)
  }
}

describe("M02: リビジョン基盤と状態遷移 (#33/#34、バグ1回帰)", () => {
  it("active を DELETE すると 204。二回目は 409 (旧来は 500)", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("m02-del"), title: "削除の対象", content: "二度消す事実" },
    });
    expect(w.status).toBe(201);
    const d1 = await req("DELETE", "/memory/" + w.json?.id, { token: t.admin });
    expect(d1.status).toBe(204);
    const d2 = await req("DELETE", "/memory/" + w.json?.id, { token: t.admin });
    expect(d2.status).toBe(409);
    expect(d2.json?.subtype).toBe("invalid-transition");
    await assertRevisionInvariant(w.json?.id);
  });

  it("correct の後の DELETE が 204 で通り、履歴が連番になる", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("m02-corr-del"), title: "訂正してから消す", content: "初版の本文" },
    });
    const p = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { content: "訂正版の本文", note: "消す前に直す" },
    });
    expect(p.status).toBe(200);
    expect(p.json?.revision).toBe(2);
    const d = await req("DELETE", "/memory/" + w.json?.id, { token: t.admin });
    // 採番統一後は「correct (+1) → delete (+1)」でどの状態からでも204。
    // 併せて不変条件 (本体revision = 履歴行数 + 1、行番号連番) を検査する。
    expect(d.status).toBe(204);
    const g = await req("GET", "/memory/" + w.json?.id, { token: t.reader });
    expect(g.json?.status).toBe("deleted");
    expect(g.json?.revision).toBe(3);
    await assertRevisionInvariant(w.json?.id);
  });

  it("expire した記憶を DELETE できる (バグ1の再現ケース、旧500)", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "todo", scope: scope("m02-exp-del"), title: "期限切れ後に消す", content: "expire してから delete", ttl_days: 1 },
    });
    // 強制的に期限切れにしてから sweep (旧実装のまま再現すると expire行(revision=1)に
    // delete行(revision=1)が衝突して 500 だった)
    await db.update(memories)
      .set({ expiresAt: new Date(Date.now() - 3600_000) })
      .where(eq(memories.id, w.json?.id));
    const n = await ttlSweep();
    expect(n).toBeGreaterThanOrEqual(1);
    const d = await req("DELETE", "/memory/" + w.json?.id, { token: t.admin });
    expect(d.status).toBe(204);
    const g = await req("GET", "/memory/" + w.json?.id, { token: t.reader });
    expect(g.json?.status).toBe("deleted");
    expect(g.json?.revision).toBe(3);
    await assertRevisionInvariant(w.json?.id);
  });

  it("superseded になった記憶を DELETE できる (旧500のもう一つの経路)", async () => {
    const t = await tokens();
    const a = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("m02-sup-del"), title: "旧版の事実", content: "置換される側" },
    });
    const b = await req("POST", "/memory", {
      token: t.writer,
      body: {
        type: "fact",
        scope: scope("m02-sup-del"),
        title: "新版の事実",
        content: "置換する側",
        supersedes: a.json?.id,
      },
    });
    expect(b.status).toBe(201);
    const ga = await req("GET", "/memory/" + a.json?.id, { token: t.reader });
    expect(ga.json?.status).toBe("superseded");
    expect(ga.json?.revision).toBe(2); // supersedeでも+1
    const d = await req("DELETE", "/memory/" + a.json?.id, { token: t.admin });
    expect(d.status).toBe(204);
    await assertRevisionInvariant(a.json?.id);
    await assertRevisionInvariant(b.json?.id);
  });

  it("supersede は superseded な対象には 409", async () => {
    const t = await tokens();
    const a = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("m02-sup-409"), title: "一回だけ置換される", content: "対象その1" },
    });
    const b = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("m02-sup-409"), title: "置換するその1", content: "最初の置換", supersedes: a.json?.id },
    });
    expect(b.status).toBe(201);
    const c = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("m02-sup-409"), title: "置換するその2", content: "二番目の置換", supersedes: a.json?.id },
    });
    expect(c.status).toBe(409);
    expect(c.json?.subtype).toBe("supersedes-target-not-active");
  });

  it("二重 PATCH (correct) で revision が 2, 3 と連番に進む", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("m02-2patch"), title: "二度直す記憶", content: "一訂目の前" },
    });
    const p1 = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { content: "一訂目の後", note: "1回目" },
    });
    expect(p1.json?.revision).toBe(2);
    const p2 = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { content: "二訂目の後", note: "2回目" },
    });
    expect(p2.json?.revision).toBe(3);
    const rows = await db.select().from(memoryRevisions)
      .where(eq(memoryRevisions.memoryId, w.json?.id));
    expect(rows.length).toBe(2);
    expect(rows.map((r) => r.event).sort()).toEqual(["correct", "correct"]);
    await assertRevisionInvariant(w.json?.id);
  });

  it("deleted な記憶への PATCH と DELETE は 409 に揃う", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("m02-dead"), title: "死んだ記憶", content: "これ以上変わらない" },
    });
    await req("DELETE", "/memory/" + w.json?.id, { token: t.admin });
    const p = await req("PATCH", "/memory/" + w.json?.id, {
      token: t.writer,
      body: { content: "死者に口なし", note: "試し" },
    });
    expect(p.status).toBe(409);
    const d = await req("DELETE", "/memory/" + w.json?.id, { token: t.admin });
    expect(d.status).toBe(409);
    expect(d.json?.subtype).toBe("invalid-transition");
  });

  it("ttlSweep を二度続けて走らせても二度目は 0 で冪等", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "todo", scope: scope("m02-sweep2"), title: "掃除二度掛け", content: "sweep される", ttl_days: 1 },
    });
    await db.update(memories)
      .set({ expiresAt: new Date(Date.now() - 3600_000) })
      .where(eq(memories.id, w.json?.id));
    const n1 = await ttlSweep();
    expect(n1).toBeGreaterThanOrEqual(1);
    const n2 = await ttlSweep();
    expect(n2).toBe(0);
    const g = await req("GET", "/memory/" + w.json?.id, { token: t.reader });
    expect(g.json?.status).toBe("expired");
    expect(g.json?.revision).toBe(2);
    await assertRevisionInvariant(w.json?.id);
  });
});

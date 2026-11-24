// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// M07a (2026-11-23): Effect 4 canary (全面移行M07b〜M07eの前段実測)。
// CI (vitest起動) で effect が実行閉じることと、canaryの応答契約を固定する。
// 2026-11-24 (報告書M8): read認証と固定文言への修正を固定化 (無認証401も契約に)。
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, req, tokens } from "./helpers";

afterAll(async () => {
  await closeDb();
});

describe("M07a canary: /healthz/effect-probe", () => {
  it("無認証は401 (M8: 内部計測口を無認証放置しない)", async () => {
    const r = await req("GET", "/healthz/effect-probe");
    expect(r.status).toBe(401);
  });

  it("read token で Effect.gen + Clock + DB ping が 200 で閉じる", async () => {
    const { reader } = await tokens();
    const r = await req("GET", "/healthz/effect-probe", { token: reader });
    expect(r.status).toBe(200);
    expect(r.json?.ok).toBe(true);
    expect(r.json?.runtime).toBe("effect-4");
    expect(typeof r.json?.clock_ms).toBe("number");
    expect(r.json?.db_probe).toBe("ok");
  });
});

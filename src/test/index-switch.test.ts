// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { afterEach, describe, expect, it, vi } from "vitest";

// 索引切替のenv改訂 (0004 §7 決定15・2026-12-11): repo既定は primary。
// INDEX_SWITCH_ACTIVE=next の時だけ next (モジュール読み込み時に読むため、
// resetModules + 動的 import で確かめる。worker は1ファイルに閉じる)。
describe("INDEX_SWITCH_ACTIVE (2026-12-11 env改訂)", () => {
  afterEach(() => {
    delete process.env.INDEX_SWITCH_ACTIVE;
    vi.resetModules();
  });

  it("env未設定なら primary (CI・db試験はこの前提)", async () => {
    const mod: typeof import("../../api/[...path]") = await import("../../api/[...path]");
    expect(mod.INDEX_SWITCH.active).toBe("primary");
  });

  it("INDEX_SWITCH_ACTIVE=next だけが next へ (綴り違いは primary へ落とす)", async () => {
    process.env.INDEX_SWITCH_ACTIVE = "next";
    vi.resetModules();
    const mod: typeof import("../../api/[...path]") = await import("../../api/[...path]");
    expect(mod.INDEX_SWITCH.active).toBe("next");
    process.env.INDEX_SWITCH_ACTIVE = "nxet";
    vi.resetModules();
    const mod2: typeof import("../../api/[...path]") = await import("../../api/[...path]");
    expect(mod2.INDEX_SWITCH.active).toBe("primary");
  });
});

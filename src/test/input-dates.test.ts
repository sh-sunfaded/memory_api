// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// M7 (2026-11-24 報告書): as_of の暦妥当性の回帰。形だけの検査だと
// 2026-02-30 が 3/2 にずれて静かに検索され、2026-13-01 は Invalid Date
// で500になる (旧 zod .datetime() は両方400。移行で後退していた)。
import { describe, expect, it } from "vitest";
import { SearchMemory, isValidIsoTimestamp, parseBody } from "../../api/[...path]";

const dec = async (as_of: string): Promise<boolean> => {
  const r = await parseBody(SearchMemory)({ q: "x", scope: { type: "project", id: "x" }, as_of });
  return r.success;
};

describe("M7: as_of の暦妥当性 (旧 zod .datetime() の復元)", () => {
  it("存在しない日付・時刻は400 (静かな日付ずれも500も起こさない)", async () => {
    const bad = [
      "2026-02-30T00:00:00Z",
      "2026-11-31T00:00:00Z",
      "2026-13-01T00:00:00Z",
      "2026-11-23T25:61:61Z",
      "2026-02-29T00:00:00Z", // 2026年は平年
    ];
    for (const as_of of bad) {
      expect(await dec(as_of), as_of).toBe(false);
    }
  });

  it("実在する日付は通る (うるう年・fraction・月末秒含む)", async () => {
    const ok = [
      "2024-02-29T00:00:00Z",
      "2026-02-28T23:59:59Z",
      "2026-11-23T12:34:56.78Z",
      "2000-02-29T00:00:00Z", // 400の倍数はうるう年
    ];
    for (const as_of of ok) {
      expect(await dec(as_of), as_of).toBe(true);
    }
    expect(isValidIsoTimestamp("2026-02-30T00:00:00Z")).toBe(false);
    expect(isValidIsoTimestamp("2024-02-29T00:00:00Z")).toBe(true);
  });
});

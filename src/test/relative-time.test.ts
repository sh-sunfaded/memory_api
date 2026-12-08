// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 相対時刻のクエリ時解釈 (0004 §5 決定11, フェーズ2)。2026-12-09 askで本人確定:
// 定型語 (今日/昨日/一昨日/明日/今週/先週/来週/今月/先月/来月/今年/去年/来年)
// + N日前/N週間前/Nか月前/N年前。基準時は as_of か現在、Asia/Tokyo の暦。
// 区間は [from, to) の ISO (UTC)。週は月曜始まり。
import { describe, expect, it } from "vitest";
import { resolveRelativeTimes } from "../../api/[...path]";

// 2026-12-09 (水) JST 12:00
const BASE = new Date("2026-12-09T03:00:00Z");
const one = (q: string, base = BASE) => {
  const r = resolveRelativeTimes(q, base);
  expect(r).toHaveLength(1);
  return [r[0].from, r[0].to];
};

describe("resolveRelativeTimes: 定型語", () => {
  it("日: 今日・昨日・一昨日 (おととい)・明日", () => {
    expect(one("今日の作業")).toEqual(["2026-12-08T15:00:00.000Z", "2026-12-09T15:00:00.000Z"]);
    expect(one("昨日決めたこと")).toEqual(["2026-12-07T15:00:00.000Z", "2026-12-08T15:00:00.000Z"]);
    expect(one("一昨日の会議")).toEqual(["2026-12-06T15:00:00.000Z", "2026-12-07T15:00:00.000Z"]);
    expect(one("おとといの会議")).toEqual(["2026-12-06T15:00:00.000Z", "2026-12-07T15:00:00.000Z"]);
    expect(one("明日の予定")).toEqual(["2026-12-09T15:00:00.000Z", "2026-12-10T15:00:00.000Z"]);
  });
  it("週 (月曜始まり): 今週・先週・来週", () => {
    expect(one("今週")).toEqual(["2026-12-06T15:00:00.000Z", "2026-12-13T15:00:00.000Z"]);
    expect(one("先週の決定")).toEqual(["2026-11-29T15:00:00.000Z", "2026-12-06T15:00:00.000Z"]);
    expect(one("来週")).toEqual(["2026-12-13T15:00:00.000Z", "2026-12-20T15:00:00.000Z"]);
  });
  it("月: 今月・先月・来月 (年を跨ぐ)", () => {
    expect(one("今月")).toEqual(["2026-11-30T15:00:00.000Z", "2026-12-31T15:00:00.000Z"]);
    expect(one("先月")).toEqual(["2026-10-31T15:00:00.000Z", "2026-11-30T15:00:00.000Z"]);
    expect(one("来月")).toEqual(["2026-12-31T15:00:00.000Z", "2027-01-31T15:00:00.000Z"]);
  });
  it("年: 今年・去年 (昨年)・来年", () => {
    expect(one("今年")).toEqual(["2025-12-31T15:00:00.000Z", "2026-12-31T15:00:00.000Z"]);
    expect(one("去年")).toEqual(["2024-12-31T15:00:00.000Z", "2025-12-31T15:00:00.000Z"]);
    expect(one("昨年")).toEqual(["2024-12-31T15:00:00.000Z", "2025-12-31T15:00:00.000Z"]);
    expect(one("来年")).toEqual(["2026-12-31T15:00:00.000Z", "2027-12-31T15:00:00.000Z"]);
  });
});

describe("resolveRelativeTimes: N単位前", () => {
  it("N日前・N週間前・Nか月前 (ヶ/カ/ヵ月)・N年前は暦の区間", () => {
    expect(one("3日前")).toEqual(["2026-12-05T15:00:00.000Z", "2026-12-06T15:00:00.000Z"]);
    expect(one("2週間前")).toEqual(["2026-11-22T15:00:00.000Z", "2026-11-29T15:00:00.000Z"]);
    expect(one("2か月前")).toEqual(["2026-09-30T15:00:00.000Z", "2026-10-31T15:00:00.000Z"]);
    expect(one("2ヶ月前")).toEqual(["2026-09-30T15:00:00.000Z", "2026-10-31T15:00:00.000Z"]);
    expect(one("12カ月前")).toEqual(["2025-11-30T15:00:00.000Z", "2025-12-31T15:00:00.000Z"]);
    expect(one("1年前")).toEqual(["2024-12-31T15:00:00.000Z", "2025-12-31T15:00:00.000Z"]);
  });
  it("全角数字も読む (NFKC)", () => {
    expect(one("３日前")).toEqual(["2026-12-05T15:00:00.000Z", "2026-12-06T15:00:00.000Z"]);
  });
});

describe("resolveRelativeTimes: 共通", () => {
  it("暦は JST: UTC では前日でも JST の日付で切る", () => {
    expect(one("今日", new Date("2026-12-08T16:00:00Z"))).toEqual(["2026-12-08T15:00:00.000Z", "2026-12-09T15:00:00.000Z"]);
  });
  it("表現・単位・順序を返し、一昨日を昨日と二重に数えない", () => {
    expect(resolveRelativeTimes("一昨日と先週と3日前", BASE).map((r) => [r.expr, r.unit])).toEqual([
      ["一昨日", "day"], ["先週", "week"], ["3日前", "day"],
    ]);
  });
  it("相対表現が無ければ空", () => {
    expect(resolveRelativeTimes("なぜNeonを選んだか", BASE)).toEqual([]);
  });
});

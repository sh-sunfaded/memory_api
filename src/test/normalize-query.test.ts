// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// クエリ正規化 (0002 §2・§16・§18。クエリ側のみ。DB・埋め込み不要)。
import { describe, expect, it } from "vitest";
import { normalizeQuery } from "../../api/[...path]";

describe("normalizeQuery", () => {
  it("全角英数・記号を半角へ、半角カナを全角カナへ (NFKC)", () => {
    expect(normalizeQuery("ＡＰＩ　ｋｅｙ１２３")).toBe("API key123");
    expect(normalizeQuery("ｻｰﾊﾞｰ")).toBe("サーバー");
  });

  it("カタカナ直後のダッシュ類は長音へ統一し、英数間のハイフンは保つ", () => {
    expect(normalizeQuery("サーバ-")).toBe("サーバー");
    expect(normalizeQuery("サーバ―")).toBe("サーバー");
    expect(normalizeQuery("サーバ−")).toBe("サーバー");
    expect(normalizeQuery("pre-commit hook")).toBe("pre-commit hook");
    expect(normalizeQuery("2026-12-07")).toBe("2026-12-07");
  });

  it("長音・感嘆符などの3連以上の反復を2連へ圧縮する", () => {
    expect(normalizeQuery("すごーーーーい")).toBe("すごーーい");
    expect(normalizeQuery("サーーーバー")).toBe("サーーバー");
    expect(normalizeQuery("なぜ！！！！")).toBe("なぜ!!");
  });

  it("ゼロ幅文字・制御文字を除き、空白を整理する", () => {
    expect(normalizeQuery("検​索\u0007")).toBe("検索");
    expect(normalizeQuery("  a \t\n b  ")).toBe("a b");
  });

  it("既に正規な文字列は変えない", () => {
    for (const q of ["なぜNeonなのか", "memory_api の索引", "pgvector vector(1536)"]) {
      expect(normalizeQuery(q)).toBe(q);
    }
  });

  it("冪等で、結果が空になる入力は元の文字列を返す", () => {
    const samples = ["ＡＰＩ　ｋｅｙ", "ｻｰﾊﾞｰーーー", "なぜ！！！！", "​"];
    for (const q of samples) {
      const once = normalizeQuery(q);
      expect(normalizeQuery(once)).toBe(once);
    }
    expect(normalizeQuery("​")).toBe("​");
  });
});

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// 投入器 (0002 §1工程3「投入器」・仕様会議第2回採決の2粒度と版リンク3点組)。
// DBも埋め込みも不要な純関数の `unit` 層。
import { describe, expect, it } from "vitest";
import { chunkMarkdown } from "../ingest/chunker";
import type { IngestUnit } from "../ingest/chunker";
import { buildWriteRequest } from "../ingest/build";
import { parseCliArgs, selectUnits, buildIdem } from "../ingest/cli";
import type { IngestMeta } from "../ingest/build";

describe("selectUnits (rate limit 60/h の窓あたり分割)", () => {
  const unit = (ordinal: number): IngestUnit => ({
    granularity: "section",
    sectionId: `sec-${ordinal}`,
    sectionTitle: `見出し${ordinal}`,
    ordinal,
    text: "x",
  });
  // ordinal (粒度内番号) とは無関係に、配列の通し番号で選ぶ
  const units = [unit(7), unit(8), unit(9), unit(10)];

  it("from/to で挟んだ通し番号の範囲だけを返す", () => {
    expect(selectUnits(units, 2, 3).map((u) => u.ordinal)).toEqual([8, 9]);
  });

  it("未指定 (null) は全単位を、片側指定は端まで返す", () => {
    expect(selectUnits(units, null, null)).toHaveLength(4);
    expect(selectUnits(units, 3, null).map((u) => u.ordinal)).toEqual([9, 10]);
    expect(selectUnits(units, null, 2).map((u) => u.ordinal)).toEqual([7, 8]);
  });

  it("to < from はエラー", () => {
    expect(() => selectUnits(units, 3, 2)).toThrow("to-unit");
  });
});

describe("chunkMarkdown (見出し区切り+節内固定長の2粒度)", () => {
  it("見出し区切りの粒度は ## 節ごとに見出し行込みで1単位を出す", () => {
    const md = "## 節A\n\nA本文。\n\n## 節B\n\nB本文。\n";
    const units = chunkMarkdown(md);
    const sections = units.filter((u) => u.granularity === "section");
    expect(sections).toHaveLength(2);
    expect(sections[0].sectionTitle).toBe("節A");
    expect(sections[0].text).toContain("## 節A");
    expect(sections[0].text).toContain("A本文。");
    expect(sections[1].sectionTitle).toBe("節B");
    expect(sections[1].ordinal).toBe(1);
  });

  it("見出しの前の本文は冒頭部として出し、空なら出さない", () => {
    const withPreamble = chunkMarkdown("前置きの文。\n\n## 節A\n\nA本文。\n");
    expect(withPreamble.some((u) => u.sectionId === "intro" && u.sectionTitle === "冒頭部")).toBe(true);
    const withoutPreamble = chunkMarkdown("## 節A\n\nA本文。\n");
    expect(withoutPreamble.some((u) => u.sectionId === "intro")).toBe(false);
    expect(chunkMarkdown("")).toHaveLength(0);
  });

  it("節内固定長の粒度は節本文を行境界優先で分割し、各片に見出し文言を冠する", () => {
    const md = "## 節A\n\n" + Array.from({ length: 60 }, (_, i) => `行${i}の本文です。`).join("\n") + "\n";
    const units = chunkMarkdown(md, { chunkChars: 200 });
    const fixed = units.filter((u) => u.granularity === "fixed");
    expect(fixed.length).toBeGreaterThan(1);
    for (const u of fixed) {
      expect(u.text.startsWith("## 節A")).toBe(true);
      expect(u.text.length).toBeLessThanOrEqual(200 + "## 節A\n\n".length);
    }
    expect(fixed.map((u) => u.ordinal)).toEqual(fixed.map((_, i) => i + 1));
  });

  it("節本文が既定文字数内なら節内固定長の粒度は1片に収める", () => {
    const md = "## 節A\n\n短い本文。\n";
    const fixed = chunkMarkdown(md).filter((u) => u.granularity === "fixed");
    expect(fixed).toHaveLength(1);
    expect(fixed[0].ordinal).toBe(1);
    expect(fixed[0].text).toContain("短い本文。");
  });

  it("同じ見出し文言が繰り返されても `sectionId` は一意になる", () => {
    const md = "## 節A\n\n1回目。\n\n## 節A\n\n2回目。\n";
    const sections = chunkMarkdown(md).filter((u) => u.granularity === "section");
    expect(sections).toHaveLength(2);
    expect(sections[0].sectionId).not.toBe(sections[1].sectionId);
  });

  it("10000字を超える節は見出し区切りの粒度でも分割する", () => {
    const long = "あ".repeat(10050);
    const md = `## 長節\n\n${long}\n`;
    const sections = chunkMarkdown(md).filter((u) => u.granularity === "section");
    expect(sections.length).toBe(2);
    expect(sections[0].ordinal).toBe(1);
    expect(sections[1].ordinal).toBe(2);
    for (const u of sections) expect(u.text.length).toBeLessThanOrEqual(10000);
  });
});

describe("buildWriteRequest (版リンク3点組: 出所・時点・方法)", () => {
  const meta = {
    topic: "memory-api",
    file: "KNOWLEDGE.md",
    version: "2026-12-07",
    type: "fact",
    scopeType: "project",
    scopeId: "memory_api",
  } as const;

  it("POST /memory 形式に組み、出所と時点を evidence の `ref` に載せる", () => {
    const units = chunkMarkdown("## 節A\n\nA本文。\n");
    const req = buildWriteRequest(units[0], meta);
    expect(req.type).toBe("fact");
    expect(req.scope).toEqual({ type: "project", id: "memory_api" });
    expect(req.title).toBe("節A");
    expect(req.content).toBe(units[0].text);
    expect(req.evidence).toHaveLength(1);
    expect(req.evidence[0].kind).toBe("document");
    expect(req.evidence[0].ref).toContain("knowledge://memory-api/KNOWLEDGE.md@2026-12-07#");
    expect(req.evidence[0].quote ?? "").toContain("A本文。");
  });

  it("方法は投入器識別と粒度のタグに載せる", () => {
    const md = "## 節A\n\nA本文。\n";
    for (const u of chunkMarkdown(md)) {
      const req = buildWriteRequest(u, meta);
      expect(req.tags).toContain("knowledge-ingest");
      expect(req.tags.some((t) => t === `granularity:${u.granularity}`)).toBe(true);
    }
  });

  it("title は続き番号と固定長粒度の片番号を区別し、200字で切り詰める", () => {
    const long = "あ".repeat(10050);
    const sections = chunkMarkdown(`## 長節\n\n${long}\n`).filter((u) => u.granularity === "section");
    expect(buildWriteRequest(sections[1], meta).title).toBe("長節 (続き2)");
    const fixed = chunkMarkdown("## 節A\n\n" + "文。\n".repeat(80) + "\n", { chunkChars: 100 })
      .filter((u) => u.granularity === "fixed");
    expect(buildWriteRequest(fixed[1], meta).title).toMatch(/^節A #2$/);
    const longTitle = "い".repeat(220);
    const unit = chunkMarkdown(`## ${longTitle}\n\n本文。\n`)[0];
    const req = buildWriteRequest(unit, meta);
    expect(req.title.length).toBeLessThanOrEqual(200);
    expect(req.title.endsWith("…")).toBe(true);
  });
});

describe("parseCliArgs (投入の自動化の口)", () => {
  it("必須引数が揃えば既定値で解析できる", () => {
    const args = parseCliArgs(["KNOWLEDGE.md", "--topic", "memory-api", "--version", "2026-12-07"]);
    expect(args.file).toBe("KNOWLEDGE.md");
    expect(args.topic).toBe("memory-api");
    expect(args.version).toBe("2026-12-07");
    expect(args.type).toBe("fact");
    expect(args.scopeType).toBe("project");
    expect(args.scopeId).toBe("memory-api");
    expect(args.chunkChars).toBe(1200);
    expect(args.mode).toBe("print");
  });

  it("topic と version が無いときは例外を投げる", () => {
    expect(() => parseCliArgs(["KNOWLEDGE.md", "--topic", "memory-api"])).toThrow("version");
    expect(() => parseCliArgs(["KNOWLEDGE.md", "--version", "2026-12-07"])).toThrow("topic");
    expect(() => parseCliArgs([])).toThrow();
  });

  it("モードと上限の検査を受け持つ", () => {
    const args = parseCliArgs(["a.md", "--topic", "t", "--version", "v", "--dry-run"]);
    expect(args.mode).toBe("dry-run");
    const w = parseCliArgs(["a.md", "--topic", "t", "--version", "v", "--write"]);
    expect(w.mode).toBe("write");
    expect(() => parseCliArgs(["a.md", "--topic", "t", "--version", "v", "--chunk-chars", "9999"])).toThrow("chunk-chars");
  });

  it("from-unit / to-unit を解釈する", () => {
    const a = parseCliArgs(["a.md", "--topic", "t", "--version", "v", "--from-unit", "2", "--to-unit", "5"]);
    expect(a.fromUnit).toBe(2);
    expect(a.toUnit).toBe(5);
    const b = parseCliArgs(["a.md", "--topic", "t", "--version", "v"]);
    expect(b.fromUnit).toBe(null);
    expect(b.toUnit).toBe(null);
  });

  it("from-unit の下限と to < from と非整数を弾く", () => {
    expect(() => parseCliArgs(["a.md", "--topic", "t", "--version", "v", "--from-unit", "0"])).toThrow("from-unit");
    expect(() => parseCliArgs(["a.md", "--topic", "t", "--version", "v", "--from-unit", "2", "--to-unit", "1"])).toThrow("to-unit");
    expect(() => parseCliArgs(["a.md", "--topic", "t", "--version", "v", "--to-unit", "1.5"])).toThrow("to-unit");
  });

  it("confirm を解釈する (同節2粒度の409を承知で通す口)", () => {
    const a = parseCliArgs(["a.md", "--topic", "t", "--version", "v", "--write", "--confirm"]);
    expect(a.confirm).toBe(true);
    const b = parseCliArgs(["a.md", "--topic", "t", "--version", "v", "--write"]);
    expect(b.confirm).toBe(false);
  });
});

describe("buildIdem (ヘッダーに載せる冪等キーの `ASCII` 保証)", () => {
  const meta: IngestMeta = {
    topic: "memory-api",
    file: "0001-personal-memory-search-engine.md",
    version: "8ee95c7",
    type: "fact",
    scopeType: "project",
    scopeId: "memory_api",
  };
  const jpUnit: IngestUnit = {
    granularity: "section",
    sectionId: "冒頭部",
    sectionTitle: "冒頭部",
    ordinal: 1,
    text: "x",
  };

  it("日本語 `sectionId` でもキーは `ASCII` のみになる", () => {
    const key = buildIdem(meta, jpUnit);
    expect(/^[\x20-\x7e]+$/.test(key)).toBe(true);
  });

  it("`ASCII` の `sectionId` はそのまま載る (可読性)", () => {
    const key = buildIdem(meta, { ...jpUnit, sectionId: "sec-1" });
    expect(key).toBe("ingest:memory-api/0001-personal-memory-search-engine.md@8ee95c7#sec-1/section/1");
  });

  it("同じ単位からは常に同じキーが出る (再送の冪等)", () => {
    expect(buildIdem(meta, jpUnit)).toBe(buildIdem(meta, jpUnit));
  });
});

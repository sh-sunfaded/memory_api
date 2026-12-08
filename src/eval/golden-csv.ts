// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// golden.csv の読み (golden.ts から分離した純関数, フェーズ3)。
// 列は名前で読む: q・scope (任意, "type:id")・expected_id・tense (任意)。
// 旧形式 (q,expected_id / q,scope,expected_id) もそのまま読める。
// tense は時制ラベル (0004 §8 決定18a): current / past / ever。

export type Tense = "current" | "past" | "ever";
export type GoldenRow = {
  q: string;
  scope: { type: string; id: string };
  expected: string;
  tense: Tense | null;
};

export const GOLDEN_SCOPE = { type: "project", id: "memory_api" } as const;
const TENSES: readonly string[] = ["current", "past", "ever"];

// 引用符を含む最小CSV行パーサ(golden.csvの""対応)
export const splitCsvLine = (line: string): string[] => {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
};

const parseScope = (s: string): { type: string; id: string } | null => {
  const m = s.match(/^(project|user):([^\s:]+)$/);
  return m ? { type: m[1], id: m[2] } : null;
};

export const parseGoldenCsv = (raw: string): GoldenRow[] => {
  const lines = raw.split(/\r?\n/).map((s) => s.trim()).filter((s) => s !== "");
  if (lines.length === 0) throw new Error("golden.csv が空");
  const header = splitCsvLine(lines[0]).map((s) => s.toLowerCase());
  const col = (name: string): number => header.findIndex((h) => h.startsWith(name));
  const iq = col("q"), iscope = col("scope"), iexp = col("expected"), itense = col("tense");
  if (iq < 0 || iexp < 0) throw new Error("golden.csv の見出しに q と expected_id が要る");
  const rows: GoldenRow[] = [];
  for (const line of lines.slice(1)) {
    const cols = splitCsvLine(line);
    if (cols.every((c) => c === "")) continue;
    const q = cols[iq] ?? "", expected = cols[iexp] ?? "";
    if (q === "" || expected === "") { console.error("skip (q/expected_id 欠け): " + line); continue; }
    const tenseRaw = itense >= 0 ? (cols[itense] ?? "") : "";
    if (tenseRaw !== "" && !TENSES.includes(tenseRaw)) {
      throw new Error(`golden.csv の tense が不正: ${tenseRaw} (current/past/ever)`);
    }
    rows.push({
      q,
      scope: (iscope >= 0 ? parseScope(cols[iscope] ?? "") : null) ?? { ...GOLDEN_SCOPE },
      expected,
      tense: tenseRaw === "" ? null : (tenseRaw as Tense),
    });
  }
  return rows;
};

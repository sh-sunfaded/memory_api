// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// 投入単位の分割器 (0002 §1工程3「投入器」・仕様会議第2回採決の2粒度:
// 見出し区切り+節内固定長)。Knowledge本文 (Knowledgeが正本) を検索用の
// 派生コピーへ切る純関数で、DB・埋め込みに依存しない。

export type Granularity = "section" | "fixed";

export type IngestUnit = {
  granularity: Granularity;
  /** 文書内で一意な節識別子 (版リンク3点組の出所 ref の末尾に載る) */
  sectionId: string;
  /** 見出し文言そのもの (title の材料。冠は build 側で付ける) */
  sectionTitle: string;
  /** 粒度内の分割位置 (1始まり。section 粒度は 10000 字超の分割で 2 以降) */
  ordinal: number;
  /** 区切った本文 (section 粒度は見出し行込み、fixed 粒度は冠の見出し行込み) */
  text: string;
};

export type ChunkOptions = {
  /** 節内固定長の粒度の目安文字数 (仮置き。粒度較正は埋め込み模型と対、0002 §14) */
  chunkChars?: number;
};

/** 節内固定長の既定 (仮置き・採決待ち「粒度較正」で較正対象) */
export const DEFAULT_CHUNK_CHARS = 1200;
/** POST /memory の content 上限と同じ値 (api 側の正本と一致させておく) */
export const CONTENT_MAX_CHARS = 10000;
/** section 粒度の title 基準 (api 側の title 上限 200 と同じ) */
const TITLE_MAX_CHARS = 200;

type Section = {
  id: string;
  title: string;
  /** 見出し行 ("## 節A"。冒頭部は空文字) */
  headingLine: string;
  /** 見出し行を除いた本文 */
  body: string;
  /** 見出し行込みの節全文 */
  full: string;
};

/** 見出し文言 → 節識別子。空白は - 、記号は除去、80 字で切り詰め */
const slugify = (title: string): string => {
  const s = title
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\w\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff-]/g, "");
  return s.slice(0, 80) || "mudai";
};

/** 空行区切りで節を切り出す。区切りは ## の見出し行のみ (# と ### は本文扱い) */
const splitSections = (text: string): Section[] => {
  const lines = text.split("\n");
  const usedIds = new Map<string, number>();
  const uniqueId = (base: string): string => {
    const n = (usedIds.get(base) ?? 0) + 1;
    usedIds.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  };
  const add = (out: Section[], title: string, headingLine: string, bodyLines: string[]): void => {
    const body = bodyLines.join("\n").trim();
    const full = headingLine === "" ? body : `${headingLine}\n\n${body}`;
    if (full.trim() === "") return;
    const id = headingLine === "" ? uniqueId("intro") : uniqueId(slugify(title));
    out.push({ id, title, headingLine, body, full });
  };

  const sections: Section[] = [];
  const preambleLines: string[] = [];
  let currentTitle = "";
  let currentHeading = "";
  let bodyLines: string[] = [];

  for (const line of lines) {
    // S8786 (SonarCloud指摘, 2026-12-09): /^##[ \t]+(.*)$/ はバックトラッキングが
    // 超線形になるため、前置き判定で同じ意味 (## + 空白1字以上) を保つ。
    const headingMatch = line.startsWith("## ") || line.startsWith("##\t");
    if (headingMatch) {
      if (currentHeading !== "") add(sections, currentTitle, currentHeading, bodyLines);
      currentTitle = line.slice(3).trim();
      currentHeading = line.trimEnd();
      bodyLines = [];
    } else if (currentHeading === "") {
      preambleLines.push(line);
    } else {
      bodyLines.push(line);
    }
  }
  // 最終節を閉じ、冒頭部を先頭に置く (見出し本文は文書の並び順どおり)
  if (currentHeading !== "") add(sections, currentTitle, currentHeading, bodyLines);
  const out: Section[] = [];
  add(out, "冒頭部", "", preambleLines);
  out.push(...sections);
  return out;
};

/** 文字数上限を守りながら行境界優先で分割する (1 行が上限超なら直前の累積と結合して文字で切る) */
const splitByChars = (text: string, limit: number): string[] => {
  const lines = text.split("\n");
  const pieces: string[] = [];
  let current = "";
  const pushCurrent = (): void => {
    if (current.trim() !== "") pieces.push(current.trim());
    current = "";
  };
  for (const line of lines) {
    if (line.length > limit) {
      // 1 行が上限超: 累積と結合して文字単位で切る (見出しのみの空片を出さない)
      const combined = current === "" ? line : `${current}\n${line}`;
      let rest = combined;
      while (rest.length > limit) {
        pieces.push(rest.slice(0, limit));
        rest = rest.slice(limit);
      }
      current = rest;
      continue;
    }
    if (current !== "" && current.length + 1 + line.length > limit) pushCurrent();
    if (current === "") {
      current = line;
    } else {
      current = `${current}\n${line}`;
    }
  }
  pushCurrent();
  return pieces;
};

/**
 * Knowledge本文を2粒度の投入単位へ分割する。
 * 粒度1 (section): 見出し区切り。見出し行込みの節全文 (10000字超は分割)。
 * 粒度2 (fixed): 節本文を chunkChars 以内に行境界優先で分割し、各片に見出し行を冠する。
 */
export const chunkMarkdown = (text: string, opts: ChunkOptions = {}): IngestUnit[] => {
  const chunkChars = opts.chunkChars ?? DEFAULT_CHUNK_CHARS;
  if (!Number.isInteger(chunkChars) || chunkChars < 1) {
    throw new Error("chunkChars は 1 以上の整数で指定してください");
  }
  const sections = splitSections(text);
  const units: IngestUnit[] = [];
  for (const sec of sections) {
    // 粒度1: 見出し区切り (content 上限を超える節は行境界優先で分割)
    const sectionPieces = sec.full.length > CONTENT_MAX_CHARS
      ? splitByChars(sec.full, CONTENT_MAX_CHARS)
      : [sec.full];
    sectionPieces.forEach((piece, i) => {
      units.push({
        granularity: "section",
        sectionId: sec.id,
        sectionTitle: sec.title,
        ordinal: i + 1,
        text: piece,
      });
    });
    // 粒度2: 節内固定長 (見出し文言を冠して各片が自己完結する)
    if (sec.body.trim() === "") continue;
    const fixedPieces = splitByChars(sec.body, chunkChars);
    fixedPieces.forEach((piece, i) => {
      const crowned = sec.headingLine === "" ? piece : `${sec.headingLine}\n\n${piece}`;
      units.push({
        granularity: "fixed",
        sectionId: sec.id,
        sectionTitle: sec.title,
        ordinal: i + 1,
        text: crowned,
      });
    });
  }
  return units;
};

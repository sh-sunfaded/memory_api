// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// 版リンク3点組 (出所・時点・方法。仕様会議第2回採決②) を投入単位に付け、
// POST /memory の body 形式へ組む純関数。api 側の Zod 正本
// (WriteMemoryObject) と構造を合わせるが、unit テストが api 本体を
// import しなくて済むよう型はここで Lite 版として持つ。

import type { IngestUnit } from "./chunker";

export type MemoryTypeLite = "constraint" | "decision" | "fact" | "preference" | "todo";
export type ScopeTypeLite = "project" | "user";
export type EvidenceKindLite = "conversation" | "document" | "issue" | "pull_request" | "ticket" | "url";

export type EvidenceLite = {
  kind: EvidenceKindLite;
  ref: string;
  quote?: string;
};

export type IngestMeta = {
  /** knowledge のトピック名 (例: memory-api) */
  topic: string;
  /** 対象ファイル名 (例: KNOWLEDGE.md) */
  file: string;
  /** 文書の版・時点 (ISO日付か git SHA。版リンク3点組の「時点」) */
  version: string;
  type: MemoryTypeLite;
  scopeType: ScopeTypeLite;
  scopeId: string;
};

export type WriteRequest = {
  type: MemoryTypeLite;
  scope: { type: ScopeTypeLite; id: string };
  title: string;
  content: string;
  evidence: EvidenceLite[];
  tags: string[];
};

/** title 上限 (api 側の WriteMemoryObject.title と同じ) */
const TITLE_MAX_CHARS = 200;
/** quote の切り詰め幅 (EvidenceItem.ref/quote の上限 2000 字に対し十分小さい) */
const QUOTE_MAX_CHARS = 120;

/** 粒度と分割位置を title へ写す (section 続きは「(続きN)」、fixed は「#N」) */
const titleOf = (unit: IngestUnit): string => {
  const base = unit.granularity === "section"
    ? unit.ordinal === 1 ? unit.sectionTitle : `${unit.sectionTitle} (続き${unit.ordinal})`
    : `${unit.sectionTitle} #${unit.ordinal}`;
  return base.length > TITLE_MAX_CHARS ? `${base.slice(0, TITLE_MAX_CHARS - 3)}…` : base;
};

/** 改行・連続空白を空白へ整形した冒頭引用 (検索側で区切りの特定に使う) */
const quoteOf = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, QUOTE_MAX_CHARS);

/**
 * 投入単位を POST /memory の body へ組む。版リンク3点組の写像:
 * 出所+時点 = evidence.ref (knowledge://<topic>/<file>@<version>#<sectionId>)、
 * 方法 = tags (投入器識別 knowledge-ingest と粒度 granularity:*)。
 */
export const buildWriteRequest = (unit: IngestUnit, meta: IngestMeta): WriteRequest => {
  const ref = `knowledge://${meta.topic}/${meta.file}@${meta.version}#${unit.sectionId}`;
  return {
    type: meta.type,
    scope: { type: meta.scopeType, id: meta.scopeId },
    title: titleOf(unit),
    content: unit.text,
    evidence: [{ kind: "document", ref, quote: quoteOf(unit.text) }],
    tags: ["knowledge-ingest", `granularity:${unit.granularity}`],
  };
};

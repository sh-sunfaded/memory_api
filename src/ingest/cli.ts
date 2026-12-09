// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// 投入の自動化 (仕様会議第2回採決①「投入単位と投入の自動化」) の口。
// Knowledge本文の md ファイルを2粒度に切り、版リンク3点組を付けて
// POST /memory へ流す。実行は `devhost` 側の本人が行う (EMBEDDING_API_KEY
// が要るため Vibe 側からは書けない。M14 基線確定後に投入する)。

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { basename } from "node:path";
import { createHash } from "node:crypto";
import { chunkMarkdown } from "./chunker";
import { buildWriteRequest } from "./build";
import { nearDupCandidates, refineCandidates, SIMHASH_PARAMS } from "./simhash";
import type { RefinedPair } from "./simhash";
import type { IngestUnit } from "./chunker";
import type { IngestMeta, MemoryTypeLite, ScopeTypeLite, WriteRequest } from "./build";

export type IngestMode = "print" | "dry-run" | "write";

export type CliArgs = {
  file: string;
  topic: string;
  version: string;
  type: MemoryTypeLite;
  scopeType: ScopeTypeLite;
  scopeId: string;
  chunkChars: number;
  fromUnit: number | null;
  toUnit: number | null;
  mode: IngestMode;
  confirm: boolean;
  baseUrl: string;
  token: string;
};

const MEMORY_TYPES: readonly MemoryTypeLite[] = ["constraint", "decision", "fact", "preference", "todo"];
const SCOPE_TYPES: readonly ScopeTypeLite[] = ["project", "user"];
/** chunkChars の天井 (冠の見出し込みでも `content` 上限 10000 に触れない余裕) */
const CHUNK_CHARS_MAX = 9000;

/** 引数を解析する (純関数・unit テストの対象)。env は main 側で読む。 */
export const parseCliArgs = (argv: string[]): CliArgs => {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      topic: { type: "string" },
      version: { type: "string" },
      type: { type: "string" },
      "scope-type": { type: "string" },
      "scope-id": { type: "string" },
      "chunk-chars": { type: "string" },
      "from-unit": { type: "string" },
      "to-unit": { type: "string" },
      "dry-run": { type: "boolean" },
      write: { type: "boolean" },
      confirm: { type: "boolean" },
      "base-url": { type: "string" },
      token: { type: "string" },
    },
  });
  const file = positionals[0] ?? "";
  if (file === "") throw new Error("対象の md ファイルを指定してください");
  if (values.topic == null) throw new Error("--topic (knowledge のトピック名) が必須です");
  if (values.version == null) throw new Error("--version (文書の版・時点) が必須です");
  if (values["dry-run"] === true && values.write === true) {
    throw new Error("--dry-run と --write は排他です");
  }
  const type = (values.type ?? "fact") as MemoryTypeLite;
  if (!MEMORY_TYPES.includes(type)) throw new Error(`--type は ${MEMORY_TYPES.join("/")} のどれかです`);
  const scopeType = (values["scope-type"] ?? "project") as ScopeTypeLite;
  if (!SCOPE_TYPES.includes(scopeType)) throw new Error("--scope-type は project/user のどれかです");
  const chunkCharsRaw = values["chunk-chars"] == null ? "1200" : values["chunk-chars"];
  const chunkChars = Number(chunkCharsRaw);
  if (!Number.isInteger(chunkChars) || chunkChars < 1 || chunkChars > CHUNK_CHARS_MAX) {
    throw new Error(`--chunk-chars は 1〜${CHUNK_CHARS_MAX} の整数で指定してください`);
  }
  const fromUnit = values["from-unit"] == null ? null : Number(values["from-unit"]);
  if (fromUnit !== null && (!Number.isInteger(fromUnit) || fromUnit < 1)) {
    throw new Error("--from-unit は 1 以上の整数で指定してください");
  }
  const toUnit = values["to-unit"] == null ? null : Number(values["to-unit"]);
  if (toUnit !== null && (!Number.isInteger(toUnit) || toUnit < 1)) {
    throw new Error("--to-unit は 1 以上の整数で指定してください");
  }
  if (fromUnit !== null && toUnit !== null && toUnit < fromUnit) {
    throw new Error("--to-unit は --from-unit 以上にしてください");
  }
  const mode: IngestMode = values.write === true ? "write" : values["dry-run"] === true ? "dry-run" : "print";
  return {
    file,
    topic: values.topic,
    version: values.version,
    type,
    scopeType,
    scopeId: values["scope-id"] ?? values.topic,
    chunkChars,
    fromUnit,
    toUnit,
    mode,
    confirm: values.confirm === true,
    baseUrl: values["base-url"] ?? "",
    token: values.token ?? "",
  };
};

/**
 * 単位配列を通し番号 (1 始まり) の範囲で選ぶ (rate limit 60/h の窓あたり投入に分割するため。
 * IngestUnit.ordinal は粒度内・節内の番号なので混同注意)
 */
export const selectUnits = (units: IngestUnit[], from: number | null, to: number | null): IngestUnit[] => {
  if (from !== null && to !== null && to < from) {
    throw new Error("--to-unit は --from-unit 以上にしてください");
  }
  return units.filter((_, i) => (from === null || i + 1 >= from) && (to === null || i + 1 <= to));
};

/**
 * 非`ASCII`の部分はsha256短縮hashに替えて、HTTPヘッダーに載せられるキーを作る
 * (idempotency-keyヘッダーは`ByteString`で、日本語を含むと投入が落ちるため。
 * ASCIIの部分はそのまま残して可読性を保つ)
 */
const asciiOrHash = (s: string): string =>
  /^[\x20-\x7e]*$/.test(s) ? s : `h${createHash("sha256").update(s).digest("hex").slice(0, 12)}`;

/** 単位ごとの冪等キー (同じ単位の再送を無害にする) */
export const buildIdem = (meta: IngestMeta, u: IngestUnit): string =>
  `ingest:${asciiOrHash(meta.topic)}/${asciiOrHash(meta.file)}@${asciiOrHash(meta.version)}#${asciiOrHash(u.sectionId)}/${u.granularity}/${u.ordinal}`;

// S8786 (SonarCloud指摘, 2026-12-09): 末尾スラッシュの除去は正規表現なしの後ろ走査で行う。
const stripTrailingSlashes = (s: string): string => {
  let end = s.length;
  while (end > 0 && s[end - 1] === "/") end -= 1;
  return s.slice(0, end);
};

/** 1件を POST /memory へ送る (dry_run も同じ口で予行演習する。confirm は類似409を承知で通す) */
const postMemory = async (
  baseUrl: string,
  token: string,
  req: WriteRequest,
  idem: string,
  dryRun: boolean,
  confirm: boolean,
): Promise<unknown> => {
  // S8703 (SonarCloud指摘, 2026-12-09): 投入先はCLI引数由来なので http/https に限る。
  let target: URL;
  try {
    target = new URL(baseUrl);
  } catch {
    throw new Error(`--base-url がURLとして解析できません: ${baseUrl}`);
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error(`--base-url は http/https である必要があります: ${target.protocol}`);
  }
  const res = await fetch(`${stripTrailingSlashes(baseUrl)}/memory`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "idempotency-key": idem,
    },
    body: JSON.stringify({ ...req, dry_run: dryRun, confirm }),
  });
  const json: unknown = await res.json().catch(() => null);
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(`POST /memory が ${res.status} を返しました: ${JSON.stringify(json)}`);
  }
  return json;
};

/** 単位の表示キー (節/粒度/位置) */
export const unitKey = (u: IngestUnit): string => `${u.sectionId}/${u.granularity}/${u.ordinal}`;

/** 近複製の事前表示の1行 (純関数・unit テストの対象) */
export const formatNearDup = (p: RefinedPair, titles: Readonly<Record<string, string>>): string => {
  const verdict = p.verdict === "conflict" ? "409見込み (--confirm が要る)"
    : p.verdict === "distinct" ? "別物 (類似ガード未満)" : "未精査 (埋め込み無し)";
  const cos = p.cosine === null ? "-" : p.cosine.toFixed(3);
  return `近複製候補: ${titles[p.a]} ~ ${titles[p.b]} (hamming ${p.hamming}, cos ${cos}) → ${verdict}`;
};

/**
 * 近複製検知の二段構え (0004 §5 決定10): 選んだ単位どうしを Simhash で候補化し、
 * EMBEDDING_* があれば埋め込みコサインで精査して、投入前に 409 の見込みを表示する。
 * 既存記憶との衝突は従来どおり API の dry_run (would_conflict) が示す。
 */
const reportNearDups = async (units: IngestUnit[], requests: WriteRequest[]): Promise<void> => {
  const keys = units.map(unitKey);
  const pairs = nearDupCandidates(units.map((u, i) => ({ key: keys[i], text: requests[i].content })));
  const texts: Record<string, string> = {};
  const titles: Record<string, string> = {};
  keys.forEach((k, i) => { texts[k] = `${requests[i].title}\n${requests[i].content}`; titles[k] = requests[i].title; });
  const canEmbed = ["EMBEDDING_BASE_URL", "EMBEDDING_API_KEY", "EMBEDDING_MODEL"].every((n) => (process.env[n] ?? "") !== "");
  const embedFn = canEmbed
    ? async (t: string): Promise<number[]> => (await (await import("../../api/[...path]")).embed(t)).embedding
    : null;
  const refined = await refineCandidates(pairs, texts, embedFn);
  console.error(`近複製検知 (Simhash ${SIMHASH_PARAMS.bits}bit・k=${SIMHASH_PARAMS.k}・hamming≦${SIMHASH_PARAMS.hammingMax}`
    + `${canEmbed ? `・cos≧${SIMHASH_PARAMS.cosineMin}で精査` : "・埋め込み精査なし"}): 候補 ${refined.length} 組`);
  for (const p of refined) console.error(formatNearDup(p, titles));
};

export const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));
  const baseUrl = args.baseUrl === "" ? process.env.MEMORY_API_BASE_URL ?? "" : args.baseUrl;
  const token = args.token === "" ? process.env.MEMORY_API_TOKEN ?? "" : args.token;
  const meta: IngestMeta = {
    topic: args.topic,
    file: basename(args.file),
    version: args.version,
    type: args.type,
    scopeType: args.scopeType,
    scopeId: args.scopeId,
  };
  const text = readFileSync(args.file, "utf8");
  const allUnits = chunkMarkdown(text, { chunkChars: args.chunkChars });
  const units = selectUnits(allUnits, args.fromUnit, args.toUnit);
  if (units.length === 0) {
    throw new Error(`単位が選択されませんでした (範囲: ${args.fromUnit}〜${args.toUnit}、全体は ${allUnits.length} 単位)`);
  }
  const requests = units.map((u) => buildWriteRequest(u, meta));
  const idems = units.map((u) => buildIdem(meta, u));

  if (args.mode === "print") {
    console.log(JSON.stringify(requests, null, 2));
    return;
  }
  if (baseUrl === "" || token === "") {
    throw new Error("--base-url / --token または env (MEMORY_API_BASE_URL / MEMORY_API_TOKEN) が必要です");
  }
  const dryRun = args.mode === "dry-run";
  if (dryRun) await reportNearDups(units, requests);
  let ok = 0;
  let conflicts = 0;
  for (let i = 0; i < requests.length; i += 1) {
    const res = await postMemory(baseUrl, token, requests[i], idems[i], dryRun, args.confirm) as { dry_run?: boolean; would_conflict?: boolean };
    if (res.would_conflict === true) conflicts += 1;
    ok += 1;
    console.error(`[${ok}/${requests.length}] ${requests[i].title}${res.would_conflict === true ? " (衝突候補)" : ""}`);
  }
  console.error(`完了: ${ok} 件 (${dryRun ? "dry-run" : "write"})${conflicts > 0 ? `・衝突候補 ${conflicts} 件` : ""}`);
};

// CLI として直接実行されたときだけ main を走らせる (vitest の import では動かない)
if (process.argv[1] !== undefined && process.argv[1].endsWith("cli.ts")) {
  await main();
}

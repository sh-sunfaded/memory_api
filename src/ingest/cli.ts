// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// 投入の自動化 (仕様会議第2回採決①「投入単位と投入の自動化」) の口。
// Knowledge本文の md ファイルを2粒度に切り、版リンク3点組を付けて
// POST /memory へ流す。実行は devhost 側の本人が行う (EMBEDDING_API_KEY
// が要るため Vibe 側からは書けない。M14 基線確定後に投入する)。

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { basename } from "node:path";
import { chunkMarkdown } from "./chunker";
import { buildWriteRequest } from "./build";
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
  mode: IngestMode;
  baseUrl: string;
  token: string;
};

const MEMORY_TYPES: readonly MemoryTypeLite[] = ["constraint", "decision", "fact", "preference", "todo"];
const SCOPE_TYPES: readonly ScopeTypeLite[] = ["project", "user"];
/** chunkChars の天井 (冠の見出し込みでも content 上限 10000 に触れない余裕) */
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
      "dry-run": { type: "boolean" },
      write: { type: "boolean" },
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
  const mode: IngestMode = values.write === true ? "write" : values["dry-run"] === true ? "dry-run" : "print";
  return {
    file,
    topic: values.topic,
    version: values.version,
    type,
    scopeType,
    scopeId: values["scope-id"] ?? values.topic,
    chunkChars,
    mode,
    baseUrl: values["base-url"] ?? "",
    token: values.token ?? "",
  };
};

/** 1件を POST /memory へ送る (dry_run も同じ口で予行演習する) */
const postMemory = async (
  baseUrl: string,
  token: string,
  req: WriteRequest,
  idem: string,
  dryRun: boolean,
): Promise<unknown> => {
  const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/memory`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "idempotency-key": idem,
    },
    body: JSON.stringify({ ...req, dry_run: dryRun }),
  });
  const json: unknown = await res.json().catch(() => null);
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(`POST /memory が ${res.status} を返しました: ${JSON.stringify(json)}`);
  }
  return json;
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
  const units = chunkMarkdown(text, { chunkChars: args.chunkChars });
  const requests = units.map((u) => buildWriteRequest(u, meta));
  const idems = units.map((u) => `ingest:${meta.topic}/${meta.file}@${meta.version}#${u.sectionId}/${u.granularity}/${u.ordinal}`);

  if (args.mode === "print") {
    console.log(JSON.stringify(requests, null, 2));
    return;
  }
  if (baseUrl === "" || token === "") {
    throw new Error("--base-url / --token または env (MEMORY_API_BASE_URL / MEMORY_API_TOKEN) が必要です");
  }
  const dryRun = args.mode === "dry-run";
  let ok = 0;
  let conflicts = 0;
  for (let i = 0; i < requests.length; i += 1) {
    const res = await postMemory(baseUrl, token, requests[i], idems[i], dryRun) as { dry_run?: boolean; would_conflict?: boolean };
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

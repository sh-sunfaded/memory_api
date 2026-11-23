// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { Schema } from "effect";
import { CorrectMemory, ContextQuery, SearchMemory, WriteMemory } from "../../api/[...path]";

// AI読み口（MCP/Function Calling）の inputSchema 生成。
// M07b: zod-to-json-schema を捨て、Effect Schema v4 の toJsonSchemaDocument に
// 置き換えた。型も Schema に一本化（§12.1 防衛条項2: 型の重複を持たない）。
// 業務規則 (typeRuleIssues・排他) はサーバー側の decode 後検査が担うので
// スキーマ出力には乗らない (旧 zod superRefine も乗っていなかった)。
const S = (schema: Schema.Constraint): Record<string, unknown> => {
  const doc = Schema.toJsonSchemaDocument(schema);
  const defs = doc.definitions as Record<string, unknown>;
  // 参照 (definitions) が空なら通常の object スキーマだけ。埋まっていれば
  // $ref が指せるように definitions を同じ面に展開する。
  return Object.keys(defs).length > 0 ? { ...defs, ...doc.schema } : { ...doc.schema };
};

// write TOOL は呼び出し側が id を指定しないので id だけ抜く。
// (旧 zod の _def.schema.omit 相当。業務規則は decode 後検査側にある)
const WriteMemoryPublic = WriteMemory.mapFields(({ id: _omitId, ...rest }) => rest);

const tools = [
  {
    name: "memory_search",
    description: "記憶を意味検索して「なぜ」に答える。判断前に必ず呼ぶ。",
    inputSchema: S(SearchMemory),
  },
  {
    name: "memory_context",
    description: "前提の要約（制約＋直近の決定）を取得。会話の冒頭で渡す。",
    inputSchema: S(ContextQuery),
  },
  {
    name: "memory_write",
    description: "決定・事実・制約・好み・TODOを書く。decisionはevidence+reason必須。類似0.85超は409で差し戻される。",
    inputSchema: S(WriteMemoryPublic),
  },
  {
    name: "memory_correct",
    description: "記憶を訂正する。旧内容はrevision履歴にsnapshotとして残る。",
    inputSchema: S(CorrectMemory),
  },
];

mkdirSync("mcp", { recursive: true });
writeFileSync("mcp/tools.json", JSON.stringify({ tools }, null, 2));
console.log("mcp/tools.json written (" + tools.length + " tools)");

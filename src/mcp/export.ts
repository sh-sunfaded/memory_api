// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { buildMcpTools } from "../../api/[...path]";

// mcp/tools.json の生成 (npm run mcp)。工具広告の正本は server 本体
// (api/[...path].ts, ADR-0014) に移り、ここは書き出し専用になった。
// H6 (null 枝の正直化) と H7 (anyOf 整形) とその経緯も正本側の注釈を参照。
// tools.json (この出力) と tools/list (POST /mcp) が同じ物を返すことを
// src/test/mcp.test.ts が toEqual で固定している。

export const buildTools = buildMcpTools;
export type Tool = import("../../api/[...path]").Tool;

// npm run mcp として実行されたときだけ書き出す (vitest 等からの import では書かない)
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tools = buildTools();
  mkdirSync("mcp", { recursive: true });
  writeFileSync("mcp/tools.json", JSON.stringify({ tools }, null, 2));
  console.log("mcp/tools.json written (" + tools.length + " tools)");
}

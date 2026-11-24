// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// H6 (2026-11-24 報告書): MCP inputSchema の null広告が実行時の受理と
// 一致することを往復で固定する (export.ts の広告正直化の回帰検査)。
// H7 (改訂4, 2026-11-24): あわせて全 anyOf が配列形であることを固定する
// (旧実装は1枝に畳んだ anyOf をオブジェクト形で残した)。
import { describe, expect, it } from "vitest";
import { buildTools } from "../mcp/export";
import { ContextQuery, CorrectMemory, SearchMemory, WriteMemory, parseBody } from "../../api/[...path]";

const advertisesNull = (node: unknown, depth = 0): boolean => {
  if (depth > 8 || node === null || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some((m) => advertisesNull(m, depth + 1));
  const o = node as Record<string, unknown>;
  if (o.type === "null") return true;
  if (Array.isArray(o.type) && o.type.includes("null")) return true;
  return Object.values(o).some((v) => advertisesNull(v, depth + 1));
};

const searchBase = { q: "x", scope: { type: "project", id: "x" } };
const contextBase = { scope: { type: "project", id: "x" } };
const writeBase = { type: "fact", scope: { type: "project", id: "x" }, title: "t", content: "c" } as Record<string, unknown>;
const correctBase = { id: "00000000-0000-0000-0000-000000000000" } as Record<string, unknown>;

const schemaOf: Record<string, unknown> = {
  memory_search: SearchMemory,
  memory_context: ContextQuery,
  memory_write: WriteMemory.mapFields(({ id: _omitId, ...rest }) => rest),
  memory_correct: CorrectMemory,
};
const baseOf: Record<string, Record<string, unknown>> = {
  memory_search: searchBase,
  memory_context: contextBase,
  memory_write: writeBase,
  memory_correct: correctBase,
};

const acceptsNull = async (schema: unknown, base: Record<string, unknown>, key: string): Promise<boolean> => {
  const r = await parseBody(schema as Parameters<typeof parseBody>[0])({ ...base, [key]: null });
  return r.success;
};

describe("H6: MCP 広告と実行時の null 整合", () => {
  it("全ツール・全項目で 広告(null可) == 実行時(null受理)", async () => {
    const tools = await buildTools();
    expect(tools.length).toBe(4);
    for (const tool of tools) {
      const props = (tool.inputSchema as Record<string, unknown>).properties as Record<string, unknown>;
      for (const key of Object.keys(props)) {
        const ad = advertisesNull(props[key]);
        const rt = await acceptsNull(schemaOf[tool.name], baseOf[tool.name], key);
        expect({ tool: tool.name, key, 広告: ad, 実行時: rt })
          .toEqual({ tool: tool.name, key, 広告: rt, 実行時: rt });
      }
    }
  });

  it("write: ttl_days はnull広告どおり受理、reason/supersedes は広告せず拒否", async () => {
    const tools = await buildTools();
    const write = tools.find((t) => t.name === "memory_write")!;
    const props = write.inputSchema.properties as Record<string, unknown>;
    expect(advertisesNull(props.ttl_days)).toBe(true);
    expect(advertisesNull(props.reason)).toBe(false);
    expect(advertisesNull(props.supersedes)).toBe(false);
    expect(await acceptsNull(schemaOf.memory_write, writeBase, "ttl_days")).toBe(true);
    expect(await acceptsNull(schemaOf.memory_write, writeBase, "reason")).toBe(false);
    expect(await acceptsNull(schemaOf.memory_write, writeBase, "supersedes")).toBe(false);
  });

  it("correct: reason/ttl_days はnull受理、title/content/note/evidence は拒否", async () => {
    const tools = await buildTools();
    const correct = tools.find((t) => t.name === "memory_correct")!;
    const props = correct.inputSchema.properties as Record<string, unknown>;
    expect(advertisesNull(props.reason)).toBe(true);
    expect(advertisesNull(props.ttl_days)).toBe(true);
    for (const key of ["title", "content", "note", "evidence"]) {
      expect(advertisesNull(props[key])).toBe(false);
      expect(await acceptsNull(schemaOf.memory_correct, correctBase, key)).toBe(false);
    }
  });

  it("evidence 入れ子の quote も null を広告しない (実行時も拒否)", async () => {
    const tools = await buildTools();
    const write = tools.find((t) => t.name === "memory_write")!;
    const props = write.inputSchema.properties as Record<string, unknown>;
    expect(advertisesNull(props.evidence)).toBe(false);
    const r = await parseBody(WriteMemory)({
      ...writeBase,
      evidence: [{ kind: "url", ref: "https://e.example/1", quote: null }],
    });
    expect(r.success).toBe(false);
  });
});

describe("H7: anyOf は必ず配列形 (1枝は親へ展開済み)", () => {
  // 深さ無制限の全域走査: definitions 含め、どこに潜んでいても検査する
  const unionKeys = ["anyOf", "oneOf", "allOf"];
  const assertUnionsAreArrays = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      node.forEach((m, i) => assertUnionsAreArrays(m, path + "[" + i + "]"));
      return;
    }
    if (typeof node !== "object" || node === null) return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (unionKeys.includes(k)) {
        expect({ path: path + "." + k, isArray: Array.isArray(v) }).toEqual({ path: path + "." + k, isArray: true });
      }
      assertUnionsAreArrays(v, path + "." + k);
    }
  };

  it("全ツールの inputSchema 全域で anyOf/oneOf/allOf は全て配列", async () => {
    const tools = await buildTools();
    expect(tools.length).toBe(4);
    for (const tool of tools) {
      assertUnionsAreArrays(tool.inputSchema, tool.name);
    }
  });
});

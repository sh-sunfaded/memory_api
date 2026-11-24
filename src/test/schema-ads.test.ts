// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// H6 (2026-11-24 報告書): MCP inputSchema の null広告が実行時の受理と
// 一致することを往復で固定する (export.ts の広告正直化の回帰検査)。
// H7 (改訂4, 2026-11-24): 全 anyOf が配列形であることを固定する。
// zod 戻し (ADR-0013) に伴い、実行時の受理は素の parseBody で問う。
import { describe, expect, it } from "vitest";
import { z } from "zod";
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

// H7: JSON Schema の anyOf は配列でなければならない。「anyOf: { 枝 }」の
// オブジェクト形 (枝が1本に畳まれた残骸) が無いかを全木で検査する。
const everyAnyOfIsArray = (node: unknown, depth = 0): boolean => {
  if (depth > 8 || node === null || typeof node !== "object") return true;
  if (Array.isArray(node)) return node.every((m) => everyAnyOfIsArray(m, depth + 1));
  const o = node as Record<string, unknown>;
  for (const [k, v] of Object.entries(o)) {
    if (k === "anyOf" && !Array.isArray(v)) return false;
    if (!everyAnyOfIsArray(v, depth + 1)) return false;
  }
  return true;
};

const searchBase = { q: "x", scope: { type: "project", id: "x" } };
const contextBase = { scope: { type: "project", id: "x" } };
const writeBase = { type: "fact", scope: { type: "project", id: "x" }, title: "t", content: "c" } as Record<string, unknown>;
const correctBase = { id: "00000000-0000-0000-0000-000000000000" } as Record<string, unknown>;

// WriteMemory は superRefine 付き ZodEffects なので内側の ZodObject を取り出す
// (export.ts の writeTool と同じ形。広告からは id を抜く)。
const WriteMemoryObject = (WriteMemory as unknown as { _def: { schema: z.ZodObject<z.ZodRawShape> } })._def.schema;
const writeTool = WriteMemoryObject.omit({ id: true }) as unknown as Parameters<typeof parseBody>[0];

const schemaOf: Record<string, unknown> = {
  memory_search: SearchMemory,
  memory_context: ContextQuery,
  memory_write: writeTool,
  memory_correct: CorrectMemory,
};
const baseOf: Record<string, Record<string, unknown>> = {
  memory_search: searchBase as Record<string, unknown>,
  memory_context: contextBase as Record<string, unknown>,
  memory_write: writeBase,
  memory_correct: correctBase,
};

const acceptsNull = (schema: unknown, base: Record<string, unknown>, key: string): boolean => {
  const r = parseBody(schema as Parameters<typeof parseBody>[0])({ ...base, [key]: null });
  return r.success;
};

describe("H6/H7: MCP 広告と実行時の整合 (zod版)", () => {
  it("全ツール・全項目で 広告(null可) == 実行時(null受理)", () => {
    const tools = buildTools();
    expect(tools.length).toBe(4);
    for (const tool of tools) {
      const props = (tool.inputSchema as Record<string, unknown>).properties as Record<string, unknown>;
      for (const key of Object.keys(props)) {
        const ad = advertisesNull(props[key]);
        const rt = acceptsNull(schemaOf[tool.name], baseOf[tool.name], key);
        expect({ tool: tool.name, key, 広告: ad, 実行時: rt })
          .toEqual({ tool: tool.name, key, 広告: rt, 実行時: rt });
      }
    }
  });

  it("write: ttl_days はnull広告どおり受理、reason/supersedes は広告せず拒否", () => {
    const tools = buildTools();
    const write = tools.find((t) => t.name === "memory_write")!;
    const props = write.inputSchema.properties as Record<string, unknown>;
    expect(advertisesNull(props.ttl_days)).toBe(true);
    expect(advertisesNull(props.reason)).toBe(false);
    expect(advertisesNull(props.supersedes)).toBe(false);
    expect(acceptsNull(schemaOf.memory_write, writeBase, "ttl_days")).toBe(true);
    expect(acceptsNull(schemaOf.memory_write, writeBase, "reason")).toBe(false);
    expect(acceptsNull(schemaOf.memory_write, writeBase, "supersedes")).toBe(false);
  });

  it("correct: reason/ttl_days はnull受理、title/content/note/evidence は拒否", () => {
    const tools = buildTools();
    const correct = tools.find((t) => t.name === "memory_correct")!;
    const props = correct.inputSchema.properties as Record<string, unknown>;
    expect(advertisesNull(props.reason)).toBe(true);
    expect(advertisesNull(props.ttl_days)).toBe(true);
    for (const key of ["title", "content", "note", "evidence"]) {
      expect(advertisesNull(props[key])).toBe(false);
      expect(acceptsNull(schemaOf.memory_correct, correctBase, key)).toBe(false);
    }
  });

  it("evidence 入れ子の quote も null を広告しない (実行時も拒否)", () => {
    const tools = buildTools();
    const write = tools.find((t) => t.name === "memory_write")!;
    const props = write.inputSchema.properties as Record<string, unknown>;
    expect(advertisesNull(props.evidence)).toBe(false);
    const r = parseBody(WriteMemory)({
      ...(writeBase as Record<string, unknown>),
      evidence: [{ kind: "url", ref: "https://e.example/1", quote: null }],
    });
    expect(r.success).toBe(false);
  });

  it("H7: 全ツールの anyOf は配列形 (オブジェクト形の畳み残しが無い)", () => {
    const tools = buildTools();
    for (const tool of tools) {
      expect(everyAnyOfIsArray(tool.inputSchema)).toBe(true);
    }
  });
});

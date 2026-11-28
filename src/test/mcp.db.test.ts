// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// ADR-0014 (2026-11-26): POST /mcp (streamable HTTP 改訂 2025-06-18・stateless)
// の契約検査。工具広告 (tools/list) と tools.json (buildMcpTools) の一致、
// 書込系が内部転送で既存経路 (RBAC・窓・reflog) を通ること、工具単位の
// write ガード、409差戻しの isError 化、dry_run・idempotency_key の橋渡しまで。
import { afterAll, describe, expect, it } from "vitest";
import { app, buildMcpTools } from "../../api/[...path]";
import { closeDb, req, scope, tokens } from "./helpers";

afterAll(async () => {
  await closeDb();
});

const rpc = (token: string | undefined, body: unknown, headers: Record<string, string> = {}) =>
  req("POST", "/mcp", { token, body, headers });

const call = (token: string, name: string, args: Record<string, unknown>) =>
  rpc(token, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } });

// content[0].text (JSON 文字列) を工具結果として parse する
const payload = (r: { json: any }): any => JSON.parse(r.json.result.content[0].text);

describe("MCP endpoint (ADR-0014): プロトコル基礎", () => {
  it("無認証は 401 (既存経路と同じ契約)", async () => {
    const r = await rpc(undefined, { jsonrpc: "2.0", id: 1, method: "initialize" });
    expect(r.status).toBe(401);
    expect(r.json?.title).toBe("unauthorized");
  });

  it("initialize: protocolVersion 2025-06-18・serverInfo・tools 能力を告知、id を echo", async () => {
    const t = await tokens();
    const r = await rpc(t.reader, {
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", clientInfo: { name: "vitest", version: "0" } },
    });
    expect(r.status).toBe(200);
    expect(r.json?.result?.protocolVersion).toBe("2025-06-18");
    expect(r.json?.result?.serverInfo).toEqual({ name: "memory_api", version: "0.1.0" });
    expect(r.json?.result?.capabilities?.tools).toBeDefined();
    expect(r.json?.id).toBe(1);
  });

  it("ping は空 result。id の echo は文字列も疎通", async () => {
    const t = await tokens();
    const r = await rpc(t.reader, { jsonrpc: "2.0", id: "abc", method: "ping" });
    expect(r.status).toBe(200);
    expect(r.json?.result).toEqual({});
    expect(r.json?.id).toBe("abc");
  });

  it("notifications/* は 202・本文なし (stateless: 再応答は無い)", async () => {
    const t = await tokens();
    const r = await rpc(t.reader, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(r.status).toBe(202);
    expect(r.text).toBe("");
  });

  it("JSON が破れていると 400 -32700", async () => {
    const t = await tokens();
    const r = await req("POST", "/mcp", { token: t.reader, headers: { "content-type": "application/json" } });
    expect(r.status).toBe(400);
    expect(r.json?.error?.code).toBe(-32700);
  });

  it("batch (配列) は 400 -32600 (2025-06-18 改訂では batching 廃止)", async () => {
    const t = await tokens();
    const r = await rpc(t.reader, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(r.status).toBe(400);
    expect(r.json?.error?.code).toBe(-32600);
  });

  it("未知 method は 200 -32601 (能力は tools のみ)", async () => {
    const t = await tokens();
    const r = await rpc(t.reader, { jsonrpc: "2.0", id: 2, method: "resources/list" });
    expect(r.status).toBe(200);
    expect(r.json?.error?.code).toBe(-32601);
  });

  it("GET /mcp は 405 (SSE 提供なし)", async () => {
    const t = await tokens();
    const r = await req("GET", "/mcp", { token: t.reader });
    expect(r.status).toBe(405);
  });

  it("CORS: OPTIONS は 204 + 許可 header、POST 応答にも access-control-allow-origin", async () => {
    // Connect ダイアログはブラウザ側 fetch で検証する (rinka 実測)。preflight を退避させる。
    const o = await app.request("/mcp", {
      method: "OPTIONS",
      headers: { origin: "https://chat.mistral.ai", "access-control-request-headers": "authorization" },
    });
    expect(o.status).toBe(204);
    expect(o.headers.get("access-control-allow-origin")).toBe("*");
    expect(o.headers.get("access-control-allow-methods")).toContain("POST");
    const t = await tokens();
    const p = await app.request("/mcp", {
      method: "POST",
      headers: { authorization: "Bearer " + t.reader, "content-type": "application/json", origin: "https://vibe.mistral.ai" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(p.status).toBe(200);
    expect(p.headers.get("access-control-allow-origin")).toBe("*");
  });
  it("P3: MCP_ALLOWED_ORIGINS がある時は許可リスト内の Origin だけ echo する", async () => {
    // forks pool なので env 差し替えはファイル内に閉じる (必ず finally で戻す)。
    const saved = process.env.MCP_ALLOWED_ORIGINS;
    process.env.MCP_ALLOWED_ORIGINS = "https://chat.mistral.ai, https://vibe.mistral.ai";
    try {
      const t = await tokens();
      const inList = await app.request("/mcp", {
        method: "POST",
        headers: { authorization: "Bearer " + t.reader, "content-type": "application/json", origin: "https://vibe.mistral.ai" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(inList.status).toBe(200);
      expect(inList.headers.get("access-control-allow-origin")).toBe("https://vibe.mistral.ai");
      const notInList = await app.request("/mcp", {
        method: "POST",
        headers: { authorization: "Bearer " + t.reader, "content-type": "application/json", origin: "https://evil.example" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      });
      expect(notInList.status).toBe(200);
      // 許可リスト外には allow-origin を出さない (ブラウザ側が遮断する)
      expect(notInList.headers.get("access-control-allow-origin")).toBe(null);
    } finally {
      if (saved === undefined) delete process.env.MCP_ALLOWED_ORIGINS;
      else process.env.MCP_ALLOWED_ORIGINS = saved;
    }
  });
  it("P3: MCP_ALLOWED_ORIGINS 未設定なら従来どおり * に戻る", async () => {
    const saved = process.env.MCP_ALLOWED_ORIGINS;
    delete process.env.MCP_ALLOWED_ORIGINS;
    try {
      const t = await tokens();
      const p = await app.request("/mcp", {
        method: "POST",
        headers: { authorization: "Bearer " + t.reader, "content-type": "application/json", origin: "https://any.example" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" }),
      });
      expect(p.status).toBe(200);
      expect(p.headers.get("access-control-allow-origin")).toBe("*");
    } finally {
      if (saved !== undefined) process.env.MCP_ALLOWED_ORIGINS = saved;
    }
  });
});

describe("MCP endpoint (ADR-0014): 工具広告", () => {
  it("tools/list: 4工具で、広告は buildMcpTools (tools.json 正本) と完全一致", async () => {
    const t = await tokens();
    const r = await rpc(t.reader, { jsonrpc: "2.0", id: 3, method: "tools/list" });
    expect(r.status).toBe(200);
    expect(r.json?.result?.tools).toEqual(buildMcpTools());
    expect(r.json?.result?.tools?.map((x: any) => x.name).sort()).toEqual(
      ["memory_context", "memory_correct", "memory_search", "memory_write"],
    );
  });

  it("memory_correct の広告は id 必須 (旧広告に宛先が無かった補整)", () => {
    const tools = buildMcpTools();
    const correct = tools.find((x) => x.name === "memory_correct")!;
    expect(correct.inputSchema.required).toEqual(["id"]);
    expect((correct.inputSchema.properties as Record<string, unknown>).id).toBeDefined();
  });

  it("memory_write の広告に idempotency_key (任意) と dry_run がある", () => {
    const tools = buildMcpTools();
    const write = tools.find((x) => x.name === "memory_write")!;
    const props = write.inputSchema.properties as Record<string, unknown>;
    expect(props.idempotency_key).toBeDefined();
    expect(props.dry_run).toBeDefined();
    // H6: idempotency_key は実行時に null を拒否するので、広告にも null 枝は無い
    expect(JSON.stringify(props.idempotency_key)).not.toContain("null");
    // required に冪等欄は入らない (任意)
    expect(write.inputSchema.required).not.toContain("idempotency_key");
  });
});

describe("MCP endpoint (ADR-0014): 読み取り工具", () => {
  it("memory_search: 検索結果 JSON が content[0].text に載る (read 権で通る)", async () => {
    const t = await tokens();
    const title = "MCP検索の対象";
    const content = "この記憶が tools/call 経由で引ける。";
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("mcpsearch"), title, content },
    });
    expect(w.status).toBe(201);
    const r = await call(t.reader, "memory_search", { scope: scope("mcpsearch"), q: title + "\n" + content });
    expect(r.status).toBe(200);
    expect(r.json?.result?.isError).toBe(false);
    expect(payload(r).results[0].id).toBe(w.json?.id);
  });

  it("memory_context: est_tokens が浮かぶ (GET 経路の橋渡し)", async () => {
    const t = await tokens();
    await req("POST", "/memory", {
      token: t.writer,
      body: { type: "constraint", scope: scope("mcpctx"), title: "MCP制約", content: "MCP経由でも計上が載る" },
    });
    const r = await call(t.reader, "memory_context", { scope: scope("mcpctx") });
    expect(r.status).toBe(200);
    expect(r.json?.result?.isError).toBe(false);
    expect(Number(payload(r).est_tokens)).toBeGreaterThan(0);
    expect(payload(r).constraints.length).toBe(1);
  });
});

describe("MCP endpoint (ADR-0014): 書込工具", () => {
  it("memory_write: 201 の記憶が content に載り、読み戻せる", async () => {
    const t = await tokens();
    const r = await call(t.writer, "memory_write", {
      type: "fact", scope: scope("mcpwrite"), title: "MCP書込の事実", content: "tools/call 経由で作る",
    });
    expect(r.status).toBe(200);
    expect(r.json?.result?.isError).toBe(false);
    const created = payload(r);
    expect(created.status).toBe("active");
    const g = await req("GET", "/memory/" + created.id, { token: t.reader });
    expect(g.status).toBe(200);
    expect(g.json?.content).toBe("tools/call 経由で作る");
  });

  it("memory_write: idempotency_key 再送は同 id (家規4の引き数→header 橋渡し)", async () => {
    const t = await tokens();
    const args = { type: "fact", scope: scope("mcpidem"), title: "MCP冪等", content: "同じキーで二度呼ぶ", idempotency_key: "mcp-idem-key-1" };
    const r1 = await call(t.writer, "memory_write", args);
    const r2 = await call(t.writer, "memory_write", args);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(payload(r2).id).toBe(payload(r1).id);
  });

  it("read 権限では memory_write は isError (工具単位の RANK ガード)", async () => {
    const t = await tokens();
    const r = await call(t.reader, "memory_write", {
      type: "fact", scope: scope("mcpdeny"), title: "拒否", content: "readでは書けない",
    });
    expect(r.status).toBe(200);
    expect(r.json?.result?.isError).toBe(true);
    expect(r.json?.result?.content?.[0]?.text).toContain("write");
  });

  it("409差戻しは isError + candidates/next_actions を本文で返す (ADR-0004 の保存)", async () => {
    const t = await tokens();
    const body = { type: "fact", scope: scope("mcpconf"), title: "MCP重複の事実", content: "同じ内容で409を起こす" };
    const w = await req("POST", "/memory", { token: t.writer, body });
    expect(w.status).toBe(201);
    const r = await call(t.writer, "memory_write", body);
    expect(r.status).toBe(200);
    expect(r.json?.result?.isError).toBe(true);
    const parsed = payload(r);
    expect(parsed.title).toBe("similar memories exist");
    expect(parsed.candidates[0].id).toBe(w.json?.id);
    expect(Array.isArray(parsed.next_actions)).toBe(true);
  });

  it("memory_write dry_run は保存せず衝突だけ予測、DB には 1 件だけ残る", async () => {
    const t = await tokens();
    const body = { type: "fact", scope: scope("mcpdry"), title: "MCP dry_run の事実", content: "保存されない本文" };
    const w = await call(t.writer, "memory_write", body);
    expect(payload(w).status).toBe("active");
    const d = await call(t.writer, "memory_write", { ...body, dry_run: true });
    expect(d.json?.result?.isError).toBe(false);
    const dry = payload(d);
    expect(dry.dry_run).toBe(true);
    expect(dry.would_conflict).toBe(true);
    expect(Array.isArray(dry.next_actions)).toBe(true);
    const s = await call(t.reader, "memory_search", { scope: scope("mcpdry"), q: body.title + "\n" + body.content });
    expect(payload(s).results.length).toBe(1);
  });

  it("memory_correct: id 宛先に PATCH が回り revision +1", async () => {
    const t = await tokens();
    const w = await req("POST", "/memory", {
      token: t.writer,
      body: { type: "fact", scope: scope("mcpcorr"), title: "訂正前", content: "訂正される前の本文" },
    });
    const r = await call(t.writer, "memory_correct", { id: w.json?.id, content: "訂正後の本文", note: "MCP経由の訂正" });
    expect(r.status).toBe(200);
    expect(r.json?.result?.isError).toBe(false);
    const fixed = payload(r);
    expect(fixed.revision).toBe(2);
    expect(fixed.content).toBe("訂正後の本文");
  });

  it("memory_correct: 対象 id が無い引き数は isError に検証 detail が載る", async () => {
    const t = await tokens();
    const r = await call(t.writer, "memory_correct", { content: "宛先が無い訂正" });
    expect(r.status).toBe(200);
    expect(r.json?.result?.isError).toBe(true);
    const parsed = payload(r);
    expect(parsed.title).toBe("validation");
    expect(parsed.detail[0].path).toBe("id");
  });
});

describe("MCP endpoint (ADR-0014): 引き数の機械検査", () => {
  it("検証落ち (q 無し) は isError に {path,message} が載る", async () => {
    const t = await tokens();
    const r = await call(t.reader, "memory_search", { scope: scope("mcpbad") });
    expect(r.status).toBe(200);
    expect(r.json?.result?.isError).toBe(true);
    const parsed = payload(r);
    expect(parsed.title).toBe("validation");
    expect(parsed.detail[0].path).toBe("q");
  });

  it("未知工具は 200 -32602", async () => {
    const t = await tokens();
    const r = await call(t.reader, "memory_nothing", {});
    expect(r.status).toBe(200);
    expect(r.json?.error?.code).toBe(-32602);
  });

  it("arguments が配列だと 200 -32602", async () => {
    const t = await tokens();
    const r = await rpc(t.reader, {
      jsonrpc: "2.0", id: 9, method: "tools/call",
      params: { name: "memory_search", arguments: [] },
    });
    expect(r.status).toBe(200);
    expect(r.json?.error?.code).toBe(-32602);
  });
});

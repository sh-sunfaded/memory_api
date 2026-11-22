// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// OpenAI互換 /embeddings を Gemini native embedContent へ変換するアダプタ。
//
// 为什么要单独拿出这个文件: PostgreSQL的 schema 是 vector(1536) 固定,
// Gemini (gemini-embedding-001) 的默认输出是3072维度。因此需要
// outputDimensionality: 1536 的指定,但 server 本体 (api/[...path].ts)
// 发送的是 OpenAI 型 {model, input} 且不带 dimensions。
// 所以让 EMBEDDING_BASE_URL 指向 https://<本番host>/api,
// 由本适配器接收 /api/embeddings 并强制转为1536维度。
//
// 构成上的约束 (2026-11 实测):
// - 相对 import 一切失败 (NFT 只 bundle node_modules) → 完全自包含
// - api/ 的文件系统路由只抓取单段路径 → 本文件的 /api/embeddings 是单段 ✓
//   (server本体的 catch-all 是 /api/:path, 静态路由优先, 所以这里不会被拦走)
//
// 认证: server 本体的 embed() 会附加 Authorization: Bearer ${EMBEDDING_API_KEY},
// 因此本适配器只接受带有与 EMBEDDING_API_KEY 完全一致的 Bearer 的调用
// (= 仅限 server 本体自身使用)。

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

async function toGemini1536(key: string, model: string, text: string): Promise<number[]> {
  const r = await fetch(`${GEMINI_BASE}/models/${model}:embedContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      content: { parts: [{ text }] },
      outputDimensionality: 1536,
    }),
  });
  if (!r.ok) {
    const detail = await r.text().catch(() => "");
    throw new Error(`gemini ${r.status}: ${detail.slice(0, 400)}`);
  }
  const j: any = await r.json();
  const values = j?.embedding?.values;
  if (!Array.isArray(values)) throw new Error("gemini: embedding.values not found");
  const out = values.map((v: unknown) => (typeof v === "number" ? v : Number(v)));
  if (out.length !== 1536) throw new Error(`gemini: expected 1536 dims, got ${out.length}`);
  return out;
}

export default async function handler(req: any, res: any) {
  // 契约双保险 (2026-11 本番实测: legacy (req, res) 已到达)
  const isWeb = typeof req?.arrayBuffer === "function" && typeof res?.end !== "function";
  const respond = (status: number, body: unknown) => {
    const payload = JSON.stringify(body);
    if (isWeb) return new Response(payload, { status, headers: { "content-type": "application/json" } });
    res.writeHead(status, { "content-type": "application/json" });
    res.end(payload);
    return undefined;
  };

  try {
    const key = process.env.EMBEDDING_API_KEY ?? "";
    const model = process.env.EMBEDDING_MODEL ?? "gemini-embedding-001";
    if (!/^[A-Za-z0-9.-]+$/.test(model)) return respond(400, { error: { message: "invalid model", type: "invalid_request_error" } });
    const auth = String(req.headers?.authorization ?? "");
    if (!key || auth !== `Bearer ${key}`) {
      return respond(401, { error: { message: "unauthorized", type: "invalid_request_error" } });
    }
    if (String(req.method ?? "") !== "POST") return respond(405, { error: { message: "POST only" } });

    const raw = await new Promise<string>((resolve, reject) => {
      if (isWeb) return req.text().then(resolve, reject);
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });

    const body: { input?: string | string[] } = JSON.parse(raw);
    const inputs = Array.isArray(body.input) ? body.input.map(String) : [String(body.input ?? "")];
    if (inputs.length > 64) return respond(400, { error: { message: "too many inputs", type: "invalid_request_error" } });

    const data: Array<{ object: string; index: number; embedding: number[] }> = [];
    for (let i = 0; i < inputs.length; i++) {
      const text = inputs[i];
      if (!text.trim()) return respond(400, { error: { message: `empty input at index ${i}`, type: "invalid_request_error" } });
      const embedding = await toGemini1536(key, model, text);
      data.push({ object: "embedding", index: i, embedding });
    }

    return respond(200, {
      object: "list",
      model,
      data,
      usage: { prompt_tokens: 0, total_tokens: 0 },
    });
  } catch (e) {
    return respond(502, { error: { message: e instanceof Error ? e.message : String(e), type: "invalid_request_error" } });
  }
}
export const config = { runtime: "nodejs" };

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// OpenAI互換 /embeddings を Gemini native embedContent へ変換するアダプタ。
//
// なぜこのファイルを独立させているか: PostgreSQLのschemaはvector(1536)固定だが、
// Gemini (gemini-embedding-001) の既定の出力は3072次元。そのため
// outputDimensionality: 1536 の指定が要るが、server本体 (api/[...path].ts) は
// OpenAI型 {model, input} を送ってくるだけで dimensions を持たない。
// よって EMBEDDING_BASE_URL を https://<本番host>/api に向けさせ、
// このアダプタが /api/embeddings を受けて1536次元へ強制変換する。
//
// 構成上の制約 (2026-11 実測):
// - 相対importはすべて失敗する (NFTはnode_modulesしかbundleしない) → 完全自己完結
// - api/ のファイルシステムルーティングは単一段のパスしか掴まない → 本ファイルの /api/embeddings は単一段 ✓
//   (server本体のcatch-allが /api/:path なので、静的ルートが優先され、ここが横取りされることは無い)
//
// 認証: server本体の embed() は Authorization: Bearer ${EMBEDDING_API_KEY} を付けてくるので、
// このアダプタは EMBEDDING_API_KEY と完全に一致する Bearer の呼び出しだけを受け付ける
// (= server本体自身専用)。

import { createHash, timingSafeEqual } from "node:crypto";

// L14 (改訂4, 2026-11-24): Bearer 比較は定数時間で。素の === は先頭文字の
// 不一致で抜けるので、正解の先頭部分から時間差で情報が洩れる。長さ差も
// 計算時間に現れないよう SHA-256 を通してから timingSafeEqual に掛ける。
const safeEqual = (a: string, b: string): boolean => {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
};

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

const toGemini1536 = async (key: string, model: string, text: string): Promise<number[]> => {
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

// L7 (第1報, 2026-11-24): 名前付き handler にしてから default export する。
const handler = async (req: any, res: any) => {
  // 契約の二重安全策 (2026-11 本番実測: legacy (req, res) が実際に届く)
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
    if (!key || !safeEqual(auth, `Bearer ${key}`)) {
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

export default handler;

export const config = { runtime: "nodejs" };

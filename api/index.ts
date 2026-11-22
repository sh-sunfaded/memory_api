// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { app } from "../src/api/app";

// 2026-11-22 実測: このプロジェクトの zero-config ビルドは "Other" framework で
// 関数を legacy (req, res) 契約で叩いてくる(web-standard Request だけで書くと
// 無応答で maxDuration まで hang する)。両契約で応答する dual ハンドラにする。
// hono/vercel の handle は使わない。

function reqUrl(req: any): URL {
  const host = typeof req.headers?.get === "function"
    ? req.headers.get("host") ?? "localhost"
    : String(req.headers?.host ?? "localhost");
  return new URL(String(req.url || "/"), "https://" + host);
}

async function readBody(req: any): Promise<Buffer | undefined> {
  const method = String(req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return undefined;
  if (typeof req?.arrayBuffer === "function") return Buffer.from(await req.arrayBuffer());
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

async function handleWeb(request: Request): Promise<Response> {
  try {
    return await app.fetch(request);
  } catch (e) {
    return Response.json(
      { type: "https://memory.example/errors/internal", title: "internal", detail: String(e) },
      { status: 500 },
    );
  }
}

export default async function handler(req: any, res: any): Promise<Response | void> {
  const isWeb = typeof req?.arrayBuffer === "function" && typeof res?.end !== "function";
  if (isWeb) return handleWeb(req as unknown as Request);

  // legacy (IncomingMessage, ServerResponse)
  const url = reqUrl(req);
  const headers = new Headers();
  const raw = req.headers ?? {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string") {
      if (["host", "connection", "content-length", "transfer-encoding"].includes(k)) continue;
      headers.set(k, v);
    } else if (Array.isArray(v)) {
      for (const vv of v) headers.append(k, vv);
    }
  }
  const method = String(req.method ?? "GET").toUpperCase();
  const body = await readBody(req);
  const [pathname, search] = String(req.url || "/").split("?");

  let request: Request;
  if (body !== undefined) {
    // @ts-ignore duplex は undici の実験オプション
    request = new Request(new URL(pathname + (search ? "?" + search : ""), url.origin), {
      method, headers, body, duplex: "half",
    });
  } else {
    request = new Request(new URL(pathname + (search ? "?" + search : ""), url.origin), { method, headers });
  }

  const response = await handleWeb(request);
  res.statusCode = response.status;
  response.headers.forEach((v, k) => {
    if (k.toLowerCase() === "content-encoding") return;
    res.setHeader(k, v);
  });
  const buf = Buffer.from(await response.arrayBuffer());
  res.end(buf);
}

export const config = { runtime: "nodejs" };

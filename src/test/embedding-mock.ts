// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";

// テスト用の決定論的埋め込みモック (2026-11-23、M01 テスト基盤):
//   OpenAI互換 /embeddings の形で応答するローカルHTTPサーバ。
//   ベクトルはテキストの SHA-256 から決定論的に生成(同一テキスト=同一ベクトル、
//   異なるテキストはほぼ直交)。semantic品質はgolden評価(本番adapter)が担うので、
//   ここは経路検査(409ガード・埋め込み呼び出し・cos順位)に必要な決定性だけを保証する。

const DIM = 1536;

// 次索引 (0005 決定15) の列は vector(2560)。embedNext は既定で embeddingsリクエストに
// dimensions を乗せるので、モックは body.dimensions の指定があればその次元で返す
// (未指定なら従来どおり 1536。旧索引の経路検査は変わらない)。
export const mockEmbedding = (text: string, dim: number = DIM): number[] => {
  const out: number[] = [];
  let seed = createHash("sha256").update(text).digest();
  while (out.length < dim) {
    for (let i = 0; i + 1 < seed.length && out.length < dim; i += 2) {
      out.push((((seed[i] << 8) | seed[i + 1]) / 65535) * 2 - 1);
    }
    seed = createHash("sha256").update(seed).digest();
  }
  let norm = 0;
  for (const v of out) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return out.map((v) => v / norm);
}

export const startMockEmbeddings = async (): Promise<{ url: string; close(): Promise<void> }> => {
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      try {
        const auth = String(req.headers.authorization ?? "");
        if (auth !== "Bearer test-key") throw new Error("unauthorized");
        if (req.method !== "POST" || !(req.url ?? "").includes("/embeddings")) {
          throw new Error("not an embeddings request");
        }
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { input?: string | string[]; dimensions?: number };
        const inputs = Array.isArray(body.input) ? body.input.map(String) : [String(body.input ?? "")];
        const reqDim = Number(body.dimensions);
        const dim = Number.isFinite(reqDim) && reqDim > 0 ? reqDim : DIM;
        const data = inputs.map((t, i) => ({ object: "embedding", index: i, embedding: mockEmbedding(t, dim) }));
        const payload = JSON.stringify({
          object: "list",
          model: "mock-embedding",
          data,
          usage: { prompt_tokens: 0, total_tokens: 0 },
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(payload);
      } catch (e) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: e instanceof Error ? e.message : String(e) } }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr !== "object") throw new Error("mock embeddings: no address");
  const url = `http://127.0.0.1:${addr.port}`;
  return {
    url,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

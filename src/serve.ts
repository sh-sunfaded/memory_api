// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import "dotenv/config";
import { createServer } from "node:http";
import handler from "../api/[...path]";
import embedHandler from "../api/embeddings";

// ローカル開発サーバー (M07d, 2026-11-24: @hono/node-server は外した)。
// server 本体は api/[...path].ts に統合済み。default export が legacy
// (req, res) 契約を既に持っているので、そのまま node:http に載せる。
// "vercel dev" は dev スクリプトの再帰呼び出しで DEV_RECURSIVE_INVOCATION
// に落ちるので素の http サーバを使う (従来どおり)。
//
// さくら常駐 (2026-12-09): Vercel のファイルシステムルーティングは
// api/embeddings.ts を /api/embeddings へ自動で載せるが、この素の
// node:http server はそれを知らない。EMBEDDING_BASE_URL が自hostの
// /api を指していると /api/embeddings は404になり、検索・書込が全て
// 500に落ちる (さくら移管cutoverで実測)。よって /api/embeddings
// (と /embeddings) をここで先に横取りしてアダプタへ渡す。
// 本番 (Vercel) はこのファイルを使わないので影響なし。
const port = Number(process.env.PORT ?? 3000);
const server = createServer((req: any, res: any) => {
  const path = (req.url ?? "").split("?")[0];
  if (path === "/api/embeddings" || path === "/embeddings") {
    void embedHandler(req, res);
    return;
  }
  // S9383 (SonarCloud指摘, 2026-12-09): 浮きPromiseはvoid演算子で明示無視。
  void handler(req, res);
});
server.listen(port, () => {
  console.log("memory_api dev -> http://localhost:" + port + "/healthz");
});

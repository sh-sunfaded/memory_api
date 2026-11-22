// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 契約・env供給の正体を"実測"で取るためのcanary(検収後に削除)
export default async function handler(req: any, res: any) {
  const isWeb = typeof req?.arrayBuffer === "function" && typeof res?.end !== "function";
  const payload = JSON.stringify({
    pong: true,
    contract: isWeb ? "web" : "legacy",
    hasDb: (process.env.DATABASE_URL ?? "").length > 0,
    node: process.version,
    url: String(req.url ?? null),
    method: String(req.method ?? null),
  });
  if (isWeb) return new Response(payload, { headers: { "content-type": "application/json" } });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(payload);
}
export const config = { runtime: "nodejs" };

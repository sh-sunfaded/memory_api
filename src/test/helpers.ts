// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { randomBytes } from "node:crypto";
import { apiTokens, app, db, hashToken } from "../../api/[...path]";

// テスト用の共通道具 (M01): トークン播種・リクエスト補助・スコープ分離。
// 実行ごとにランダムな scope 接頭辞(RUN)を使い、同一DBでの再実行・並行実行に耐える。

export const RUN = "t" + Math.random().toString(36).slice(2, 8);
export const scope = (id: string) => ({ type: "project" as const, id: "test-" + RUN + "-" + id });

export type Auth = {
  admin: string;
  writer: string;
  reader: string;
}

let cached: Auth | null = null;

// forks プールは全テストファイルが同じDBを並行で扱う (CI)。
// 名前を共有して delete→insert で播種すると、他ファイルの tokens() の
// delete が使用中の行を一瞬消し、401 になる競合が実測された (M05)。
// よって名前は RUN (プロセス毎に一意) で分離し、delete は行わない。
export const tokens = async (): Promise<Auth> => {
  if (cached) return cached;
  const roles: Array<[keyof Auth, "admin" | "write" | "read"]> = [
    ["admin", "admin"],
    ["writer", "write"],
    ["reader", "read"],
  ];
  const out: Record<string, string> = {};
  for (const [k, role] of roles) {
    const secret = "mem-test-" + k + "-" + randomBytes(12).toString("hex");
    await db.insert(apiTokens).values({
      name: "test-" + RUN + "-" + k,
      role,
      tokenHash: hashToken(secret),
    });
    out[k] = secret;
  }
  cached = out as unknown as Auth;
  return cached;
}

// 1回限りのテスト専用トークン(レート制限の窓を汚さないため)
export const freshToken = async (name: string, role: "read" | "write" | "admin"): Promise<string> => {
  const secret = "mem-test-" + name + "-" + RUN + "-" + randomBytes(8).toString("hex");
  await db.insert(apiTokens).values({ name: "test-" + name + "-" + RUN, role, tokenHash: hashToken(secret) });
  return secret;
}

export type ReqResult = {
  status: number;
  json: any;
  text: string;
}

export const req = async (
  method: string,
  path: string,
  opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<ReqResult> => {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = "Bearer " + opts.token;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  Object.assign(headers, opts.headers);
  const res = await app.request(path, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

export const closeDb = async (): Promise<void> => {
  // serverのdbはlazy proxyで、function値はbindされて返る。postgresのSqlは
  // functionなので $client がbind済みになり end が消える。よって実体の有無は
  // 保証できない閉環なので、ベストエフォートに留め、無ければ Vitest の
  // worker終了に任せる (forks pool なので開いたsocketでもハングしない)。
  const client = (db as unknown as { $client?: { end?: () => Promise<void> } }).$client;
  if (typeof client?.end === "function") await client.end();
}

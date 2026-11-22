// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { createHmac, timingSafeEqual } from "node:crypto";
import { db } from "../db";
import { referenceLogs } from "../db/schema";
import { searchMemories } from "../lib/memories";
import { SearchMemory } from "../lib/zod";

// Slack 署名検証（v0=HMAC-SHA256(signingSecret, "v0:ts:body"))
export function verifySlackSignature(raw: string, sig: string | undefined, ts: string | undefined): boolean {
  const secret = process.env.SLACK_SIGNING_SECRET ?? "";
  if (!secret || !sig || !ts) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const mac = createHmac("sha256", secret).update("v0:" + ts + ":" + raw).digest("hex");
  const a = Buffer.from("v0=" + mac);
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function handleSlack(raw: string) {
  const params = new URLSearchParams(raw);
  const text = (params.get("text") ?? "").trim();
  if (!text) {
    return { response_type: "ephemeral", text: "使い方: /why <質問>  （例: /why なぜNeonなのか）" };
  }
  const scope = {
    type: process.env.DEFAULT_SCOPE_TYPE ?? "project",
    id: process.env.DEFAULT_SCOPE_ID ?? "memory_api",
  };
  const parsed = SearchMemory.safeParse({ scope, q: text, limit: 3 });
  if (!parsed.success) return { response_type: "ephemeral", text: "検索クエリが不正です" };

  try {
    const res = await searchMemories(parsed.data);
    await db.insert(referenceLogs).values({
      kind: "search", subject: "slack", scopeType: scope.type, scopeId: scope.id,
      query: text, resultCount: res.results.length,
    }).catch(() => {});
    if (res.results.length === 0) {
      return { response_type: "ephemeral", text: "該当する記憶は見つかりません: " + text };
    }
    const blocks = [
      { type: "section", text: { type: "mrkdwn", text: "*" + text + "* の記憶（" + res.results.length + "件）" } },
      ...res.results.map((r) => {
        const url = (r.evidence as Array<{ ref?: string }> | null)?.[0]?.ref;
        const title = url ? "<" + url + "|" + r.title + ">" : r.title;
        const body = r.content.length > 280 ? r.content.slice(0, 280) + "…" : r.content;
        return {
          type: "section",
          text: {
            type: "mrkdwn",
            text: "• *" + title + "*（" + r.type + " / 類似度 " + r.similarity.toFixed(3) + "）\n" + body,
          },
        };
      }),
    ];
    return { response_type: "in_channel", blocks };
  } catch (e) {
    return { response_type: "ephemeral", text: "検索に失敗しました: " + String(e) };
  }
}

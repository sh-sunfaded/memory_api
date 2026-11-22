// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 埋め込みはOpenAI互換 /embeddings への fetch のみ。モデル名はenvで固定（混在禁止, 仕様書 §3.5）
export interface EmbeddingResult { embedding: number[]; model: string }

export async function embed(text: string): Promise<EmbeddingResult> {
  const base = process.env.EMBEDDING_BASE_URL;
  const key = process.env.EMBEDDING_API_KEY;
  const model = process.env.EMBEDDING_MODEL;
  if (!base || !key || !model) {
    throw new Error("EMBEDDING_BASE_URL / EMBEDDING_API_KEY / EMBEDDING_MODEL が未設定");
  }
  const res = await fetch(base.replace(/\/+$/, "") + "/embeddings", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + key },
    body: JSON.stringify({ model, input: text.slice(0, 30000) }),
  });
  if (!res.ok) {
    throw new Error("embedding failed: HTTP " + res.status);
  }
  const json = (await res.json()) as { data: { embedding: number[] }[] };
  const embedding = json.data[0]?.embedding;
  if (!embedding) throw new Error("embedding failed: empty response");
  return { embedding, model };
}

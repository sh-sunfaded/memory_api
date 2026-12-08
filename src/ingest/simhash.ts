// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// 近複製検知の二段構え (0004 §5 決定10, フェーズ2)。
// 第一段 = Simhash (64bit・文字 k-gram の shingling) で近傍候補を生成、
// 第二段 = 埋め込みコサインで精査。投入器の --dry-run で投入前に表示し、
// API の類似ガード (0.85) による 409 を事前に知らせる。API 側のガードは
// 既定のまま (ここは表示だけで、書込の可否は変えない)。
// k=3 は 2026-12-09 askで本人確定。hamming 3・cos 0.85 は 0004 §5 の初期値で、
// フェーズ3 の較正レジストリに同じ窓で載せる。

import { createHash } from "node:crypto";

export const SIMHASH_PARAMS = { bits: 64, k: 3, hammingMax: 3, cosineMin: 0.85 } as const;

const MASK64 = (1n << 64n) - 1n;

/** 正規化 (NFKC・小文字化・空白除去) 後の文字 k-gram (重複込み)。k 字未満は全体を1片 */
export const shingles = (text: string, k: number = SIMHASH_PARAMS.k): string[] => {
  const chars = [...text.normalize("NFKC").toLowerCase().replace(/\s+/gu, "")];
  if (chars.length < k) return chars.length === 0 ? [] : [chars.join("")];
  const out: string[] = [];
  for (let i = 0; i + k <= chars.length; i += 1) out.push(chars.slice(i, i + k).join(""));
  return out;
};

const hash64 = (s: string): bigint =>
  BigInt("0x" + createHash("sha256").update(s).digest("hex").slice(0, 16));

/** 64bit Simhash (各片の64bit hash を出現回数で重み付けしてビットごとに多数決) */
export const simhash64 = (text: string, k: number = SIMHASH_PARAMS.k): bigint => {
  const acc = new Array<number>(64).fill(0);
  for (const sh of shingles(text, k)) {
    const h = hash64(sh);
    for (let b = 0; b < 64; b += 1) acc[b] += ((h >> BigInt(b)) & 1n) === 1n ? 1 : -1;
  }
  let out = 0n;
  for (let b = 0; b < 64; b += 1) if (acc[b] > 0) out |= 1n << BigInt(b);
  return out & MASK64;
};

export const hamming = (a: bigint, b: bigint): number => {
  let x = (a ^ b) & MASK64;
  let n = 0;
  while (x !== 0n) { x &= x - 1n; n += 1; }
  return n;
};

export type NearDupPair = { a: string; b: string; hamming: number };

/** 第一段: 投入単位どうしの Simhash 距離がしきい値以内の組を候補に挙げる */
export const nearDupCandidates = (
  items: ReadonlyArray<{ key: string; text: string }>,
  hammingMax: number = SIMHASH_PARAMS.hammingMax,
): NearDupPair[] => {
  const hs = items.map((it) => simhash64(it.text));
  const out: NearDupPair[] = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const d = hamming(hs[i], hs[j]);
      if (d <= hammingMax) out.push({ a: items[i].key, b: items[j].key, hamming: d });
    }
  }
  return out;
};

export type RefinedPair = NearDupPair & { cosine: number | null; verdict: "conflict" | "distinct" | "unrefined" };

const cosine = (x: number[], y: number[]): number => {
  let dot = 0, nx = 0, ny = 0;
  for (let i = 0; i < x.length; i += 1) { dot += x[i] * y[i]; nx += x[i] * x[i]; ny += y[i] * y[i]; }
  return nx === 0 || ny === 0 ? 0 : dot / Math.sqrt(nx * ny);
};

/**
 * 第二段: 候補の組だけを埋め込みコサインで精査する (本文ごとに埋め込みは1回)。
 * cos ≧ cosineMin は API の類似ガードで 409 になる見込み (conflict)。
 * 埋め込みが使えない環境 (embedFn = null) では unrefined として第一段の結果を返す。
 */
export const refineCandidates = async (
  pairs: readonly NearDupPair[],
  texts: Readonly<Record<string, string>>,
  embedFn: ((text: string) => Promise<number[]>) | null,
  cosineMin: number = SIMHASH_PARAMS.cosineMin,
): Promise<RefinedPair[]> => {
  if (embedFn === null) return pairs.map((p) => ({ ...p, cosine: null, verdict: "unrefined" }));
  const cache = new Map<string, Promise<number[]>>();
  const vec = (key: string): Promise<number[]> => {
    const t = texts[key];
    if (!cache.has(t)) cache.set(t, embedFn(t));
    return cache.get(t) as Promise<number[]>;
  };
  const out: RefinedPair[] = [];
  for (const p of pairs) {
    const c = cosine(await vec(p.a), await vec(p.b));
    out.push({ ...p, cosine: c, verdict: c >= cosineMin ? "conflict" : "distinct" });
  }
  return out;
};

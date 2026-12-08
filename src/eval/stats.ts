// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// 検収の検定 (0004 §8 決定8・18, フェーズ3)。0002 §12 の基本線: t検定、
// 順位に落とす場面は Wilcoxon。依存を増やさないため素の数値計算で持つ。

const lnGamma = (x: number): number => {
  // Lanczos 近似 (g=7, n=9)
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  const xx = x - 1;
  let a = c[0];
  const t = xx + 7.5;
  for (let i = 1; i < 9; i += 1) a += c[i] / (xx + i);
  return 0.5 * Math.log(2 * Math.PI) + (xx + 0.5) * Math.log(t) - t + Math.log(a);
};

// 正則化不完全ベータ関数の連分数 (Numerical Recipes betacf)
const betacf = (a: number, b: number, x: number): number => {
  const EPS = 1e-14, FPMIN = 1e-300;
  let c = 1, d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
};

const incBeta = (a: number, b: number, x: number): number => {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
};

/** t 分布の両側 p 値 */
export const tTwoSidedP = (t: number, df: number): number => {
  if (!Number.isFinite(t)) return 0;
  return incBeta(df / 2, 0.5, df / (df + t * t));
};

/** 標準正規の累積分布。erfc は Numerical Recipes の Chebyshev 近似 erfcc (相対誤差 < 1.2e-7) */
export const normalCdf = (z: number): number => {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.5 * x);
  const y = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418
    + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587
    + t * (-0.82215223 + t * 0.17087277)))))))));
  return z >= 0 ? 1 - y / 2 : y / 2;
};

export type TTestResult = { t: number; df: number; p: number; mean: number; sd: number };

/** 差の列に対する対応ありt検定 (両側) */
export const pairedTTest = (diffs: readonly number[]): TTestResult => {
  const n = diffs.length;
  const df = n - 1;
  const mean = n === 0 ? 0 : diffs.reduce((a, d) => a + d, 0) / n;
  const sd = n < 2 ? 0 : Math.sqrt(diffs.reduce((a, d) => a + (d - mean) ** 2, 0) / (n - 1));
  if (sd === 0) return { t: mean === 0 ? 0 : Infinity * Math.sign(mean), df, p: mean === 0 ? 1 : 0, mean, sd };
  const t = mean / (sd / Math.sqrt(n));
  return { t, df, p: tTwoSidedP(t, df), mean, sd };
};

export type WilcoxonResult = { n: number; wPlus: number; z: number; p: number };

/** Wilcoxon 符号付き順位検定 (両側、正規近似・連続補正・同順位補正、0差は除く) */
export const wilcoxonSignedRank = (diffs: readonly number[]): WilcoxonResult => {
  const nz = diffs.filter((d) => d !== 0).map((d) => ({ d, a: Math.abs(d) }))
    .sort((x, y) => x.a - y.a);
  const n = nz.length;
  if (n === 0) return { n: 0, wPlus: 0, z: 0, p: 1 };
  const ranks = new Array<number>(n);
  let tieTerm = 0;
  for (let i = 0; i < n;) {
    let j = i;
    while (j + 1 < n && nz[j + 1].a === nz[i].a) j += 1;
    const r = (i + j + 2) / 2;
    for (let k = i; k <= j; k += 1) ranks[k] = r;
    const tcount = j - i + 1;
    tieTerm += tcount ** 3 - tcount;
    i = j + 1;
  }
  const wPlus = nz.reduce((a, x, i) => a + (x.d > 0 ? ranks[i] : 0), 0);
  const mu = (n * (n + 1)) / 4;
  const sigma = Math.sqrt((n * (n + 1) * (2 * n + 1)) / 24 - tieTerm / 48);
  if (sigma === 0) return { n, wPlus, z: 0, p: 1 };
  const diff = wPlus - mu;
  const z = diff === 0 ? 0 : (diff - 0.5 * Math.sign(diff)) / sigma;
  return { n, wPlus, z, p: Math.min(1, 2 * (1 - normalCdf(Math.abs(z)))) };
};

const Z_975 = 1.959964;
const Z_80 = 0.841621;

/** 差 d を α=0.05 (両側)・検出力0.8 で検出するのに要る問い数 (差の sd から) */
export const powerN = (sd: number, d: number): number => {
  if (sd === 0) return 0;
  return Math.ceil((((Z_975 + Z_80) * sd) / d) ** 2);
};

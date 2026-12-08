// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import "dotenv/config";
import { readFile } from "node:fs/promises";
import { parseBody, SearchMemory, searchMemories, shouldRewrite } from "../../api/[...path]";
import { GOLDEN_SCOPE, parseGoldenCsv } from "./golden-csv";
import type { GoldenRow, Tense } from "./golden-csv";
import { TOP_K } from "./paired";

// golden評価 v2.2 (2026-11-23, さくらコンテスト準備):
//   - CSV は2形式を取る。旧: q,expected_id / 新: q,scope,expected_id (scopeは"type:id")
//   - 各検索の所要時間を測り、p50/p95 を報告する(移管前後の比較資料)
//   - 埋め込みリクエスト数を計上する(無料枠の予算表の種)
//   - --json を付けると report/ に機械可読レポートを書き出す
//   - v2.2: goldenのscopeは期待IDの通り project:memory_api に固定。DEFAULT_SCOPE_*
//     環境変数が予想外の値でも検収が揺れないようにした(vercel env pull事故の実測対応)。
//     CSVにscope列がある行はそちらを優先する。
// GATE は30件体制から効く(ADR-0001)。判定条件は旧版と同一。
// M06 (2026-11-24): splitCsvLine の引用符外の列が1字も蓄積されない欠損を修正。
//   else 節が無かったため旧2列CSV (q quoted / expected_id 素) も全行 skip で
//   golden eval が実行不能になっていた (node 実機再現で確定)。1行追加のみ。
const GATE_TOP1 = 0.7;
const GATE_TOP3 = 0.9;
// v3 (2026-12-09, 0004 フェーズ3): CSV は列名で読む (golden-csv.ts)。tense 列 (時制ラベル) を
// 読み、時制別の内訳・空振り率 (top-1/top-3)・書き直し第一段の救済率を report に載せる。
// 検索は top-10 まで取り順位を記録する (top-1/top-3 の判定式は不変)。終わりに明示的に終了する
// (DB プールが開いたままでプロセスが終わらなかった)。
const loadGolden = async (): Promise<GoldenRow[]> =>
  parseGoldenCsv(await readFile(new URL("../../data/golden.csv", import.meta.url), "utf8"));

const percentile = (sorted: number[], p: number): number => {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

const validScope = (s: { type: string; id: string }): boolean => {
  return s.type.trim() === "project" && s.id.trim() !== "";
}

const main = async () => {
  const asJson = process.argv.includes("--json");
  // 二重索引 (0004 §7 決定15・17, フェーズ4): --index next で次索引の golden を回す
  const ia = process.argv.indexOf("--index");
  const index = ia >= 0 && process.argv[ia + 1] === "next" ? "next" as const : "primary" as const;

  // Secretプレースホルダーの事前検出(vercel env pull は Secret 値を埋めない)
  for (const name of ["EMBEDDING_BASE_URL", "EMBEDDING_API_KEY", "EMBEDDING_MODEL"]) {
    const v = process.env[name];
    if (!v || v.includes("[SENSITIVE]")) {
      console.error("ENV-FAIL: " + name + " が未設定か [SENSITIVE] プレースホルダー。Vercel は Secret 値を pull しない(仕様)。ダッシュボードから .env へ手で貼ること");
      process.exit(2);
    }
  }

  const rows = await loadGolden();
  if (rows.length === 0) { console.error("golden.csv に有効行が無い"); process.exit(1); }

  let top1 = 0, top3 = 0;
  const misses: string[] = [];
  const latencies: number[] = [];
  type PerQuery = {
    q: string; tense: Tense | null; hit: boolean; top3_hit: boolean; rank: number | null; ms: number;
    rewrite_trigger: string | null; rewrite_rank: number | null;
  };
  const perQuery: PerQuery[] = [];

  for (const row of rows) {
    const scope = validScope(row.scope) ? { type: "project", id: row.scope.id.trim() } : GOLDEN_SCOPE;
    const parsed = parseBody(SearchMemory)({ scope, q: row.q, limit: TOP_K });
    if (!parsed.success) {
      console.error("invalid query: " + row.q
        + "\n  issues: " + JSON.stringify(parsed.error.issues));
      continue;
    }
    const t0 = performance.now();
    const res = await searchMemories(parsed.data, { index });
    const ms = performance.now() - t0;
    latencies.push(ms);
    const ids = res.results.map((r) => r.id);
    const idx = ids.indexOf(row.expected);
    const rank = idx < 0 ? null : idx + 1;
    const hit = rank === 1;
    const hit3 = rank !== null && rank <= 3;
    if (hit) top1++;
    if (hit3) top3++;
    else misses.push(row.q + " -> got: " + (ids[0] ?? "(none)"));
    // 書き直し第一段 (決定19): 発火条件の判定と、空振り (top-1 外) を書き直した時の順位
    const trigger = shouldRewrite(res.results);
    let rewriteRank: number | null = null;
    if (!hit || trigger !== null) {
      const rw = await searchMemories(parsed.data, { rewrite: "force", index });
      const j = rw.results.map((r) => r.id).indexOf(row.expected);
      rewriteRank = rw.rewrite.triggered ? (j < 0 ? null : j + 1) : rank;
    }
    perQuery.push({
      q: row.q, tense: row.tense, hit, top3_hit: hit3, rank, ms: Math.round(ms),
      rewrite_trigger: trigger, rewrite_rank: rewriteRank,
    });
  }

  if (latencies.length === 0) {
    console.error("検索が1件も実行できなかった(env・入力の問題)。上の ENV-FAIL / invalid 行を参照のこと");
    process.exit(2);
  }

  const top1Rate = top1 / rows.length;
  const top3Rate = top3 / rows.length;
  const sortedLat = [...latencies].sort((a, b) => a - b);
  const report = {
    date: new Date().toISOString(),
    index,
    model: process.env.EMBEDDING_MODEL ?? null,
    threshold: process.env.SIM_THRESHOLD ?? "0.85",
    queries: rows.length,
    top1: Number(top1Rate.toFixed(3)),
    top3: Number(top3Rate.toFixed(3)),
    latency_ms: {
      p50: Math.round(percentile(sortedLat, 50)),
      p95: Math.round(percentile(sortedLat, 95)),
      max: Math.round(sortedLat[sortedLat.length - 1] ?? 0),
    },
    embedding_requests: rows.length, // 検索1件 = 埋め込み1リクエスト(予算表の種。書き直しの追加分は除く)
    misses,
    by_tense: Object.fromEntries((["current", "past", "ever"] as const).map((t) => {
      const qs = perQuery.filter((x) => x.tense === t);
      return [t, { n: qs.length, top1: qs.filter((x) => x.hit).length, top3: qs.filter((x) => x.top3_hit).length }];
    })),
    // 空振りの選択的救済 (決定19): 空振り率と、空振りを書き直し第一段で救えた割合
    rescue: (() => {
      const miss1 = perQuery.filter((x) => !x.hit), miss3 = perQuery.filter((x) => !x.top3_hit);
      const ok1 = miss1.filter((x) => x.rewrite_rank === 1).length;
      const ok3 = miss3.filter((x) => x.rewrite_rank !== null && x.rewrite_rank <= 3).length;
      // QUERY_REWRITE=on だった場合 (発火した問いだけ書き直し結果に置き換わる) の成績
      const autoRank = (x: PerQuery) => (x.rewrite_trigger !== null ? x.rewrite_rank : x.rank);
      return {
        miss_rate_top1: Number((miss1.length / rows.length).toFixed(3)),
        miss_rate_top3: Number((miss3.length / rows.length).toFixed(3)),
        rescued_top1: ok1 + "/" + miss1.length,
        rescued_top3: ok3 + "/" + miss3.length,
        triggered: perQuery.filter((x) => x.rewrite_trigger !== null).length,
        auto_on: {
          top1: perQuery.filter((x) => autoRank(x) === 1).length,
          top3: perQuery.filter((x) => { const r = autoRank(x); return r !== null && r <= 3; }).length,
        },
      };
    })(),
    per_query: perQuery,
  };

  console.log("golden:", rows.length, "queries");
  console.log("top-1:", top1 + "/" + rows.length, "=", top1Rate.toFixed(2));
  console.log("top-3:", top3 + "/" + rows.length, "=", top3Rate.toFixed(2));
  console.log("latency(ms) p50:", report.latency_ms.p50, "p95:", report.latency_ms.p95, "max:", report.latency_ms.max);
  if (misses.length > 0) console.log("misses:\n  " + misses.join("\n  "));
  console.log("by tense:", JSON.stringify(report.by_tense));
  console.log("rescue:", JSON.stringify(report.rescue));

  // L4 (第1報, 2026-11-24): README「30件以上でゲート判定」との食い違いを解消。
  // ADR-0001 のとおりゲートは30件体制から効く (10件の暫定敷居は廃止)。
  if (rows.length < 30) {
    console.log("NOTE: 30件未満なので率は参考値。本戦は30件に育てる（ADR-0001）");
  } else {
    if (top1Rate < GATE_TOP1 || top3Rate < GATE_TOP3) {
      console.error("GATE FAILED: top1>=" + GATE_TOP1 + " top3>=" + GATE_TOP3);
      if (asJson) console.log(JSON.stringify(report, null, 2));
      process.exit(1);
    }
    console.log("GATE PASSED");
  }

  if (asJson) {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const now = new Date();
    const stamp = now.toISOString().slice(0, 16).replace(/[-:T]/g, "");
    mkdirSync("report", { recursive: true });
    writeFileSync("report/golden-" + stamp + ".json", JSON.stringify(report, null, 2));
    console.log("report written: report/golden-" + stamp + ".json");
  }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });

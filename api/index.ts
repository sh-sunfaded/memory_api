import { handle } from "hono/vercel";
import { app } from "../src/api/app";

// Vercel (Other framework) のzero-configは api/ 配下を /api/* に限定してしまい、
// [[...route]] の多セグメントが拾えない実測（2026-11-22）。なので:
//   1) 関数は常に /api (api/index.ts) として立てる
//   2) vercel.json の rewrite で全パスをここへ流す
// このとき runtime には「元のパス」が見える（hono 公式 Vercel レシピ）
export default handle(app);
export const config = { runtime: "nodejs" };

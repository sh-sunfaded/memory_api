import { handle } from "hono/vercel";
import { app } from "../src/api/app";

// Vercel Node Functions + Hono（仕様書 §12.2/§12.1 防衛条項1相当）
export default handle(app);
export const config = { runtime: "nodejs" };

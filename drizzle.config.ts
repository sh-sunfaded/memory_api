import "dotenv/config";
import { defineConfig } from "drizzle-kit";

// 接続先はNeon POOLED接続文字列 (…-pooler.gcp-…)
export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});

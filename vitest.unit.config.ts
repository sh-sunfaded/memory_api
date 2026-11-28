import { defineConfig } from "vitest/config";

// P5 (2026-11-28): DB が無い環境でも通る unit 層。DB が要るテストはファイ
// ル名を *.db.test.ts にする規約 (README「test の実行」) でこの層から外れる。
// 全テスト (CI と test:db) は vitest.config.ts のまま。
export default defineConfig({
  test: {
    include: ["src/test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "src/test/**/*.db.test.ts"],
    environment: "node",
    testTimeout: 30000,
    hookTimeout: 30000,
    pool: "forks",
    setupFiles: ["src/test/setup-unit.ts"],
  },
});

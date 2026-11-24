// 書式規約 (README「コード規約」、問題報告書第1報 L6、2026-11-24):
// function 宣言と interface 宣言を lint で塞ぎ、是正コミットの再発を防ぐ。
// 出典は tech-profile 2026-11-20。api と src への function 復活を CI 段階で止める。
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules/**", "data/**"] },
  {
    files: ["api/**/*.ts", "src/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaVersion: "latest", sourceType: "module" },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "func-style": ["error", "expression", { allowArrowFunctions: true }],
      "@typescript-eslint/consistent-type-definitions": ["error", "type"],
    },
  },
);

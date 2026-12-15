import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

// 專案刻意使用 <img>（next.config 已停用圖片最佳化）；讓既有的 disable 註解有對應規則
const nextStub = { rules: { "no-img-element": { create: () => ({}) } } };

export default tseslint.config(
  { ignores: ["**/dist/**", "**/.next/**", "**/.open-next/**", "**/.wrangler/**", "**/node_modules/**", "**/next-env.d.ts", ".claude/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "no-undef": "off",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-script-url": "error",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" }],
    },
  },
  {
    files: ["apps/web/**/*.tsx", "apps/web/**/*.ts"],
    plugins: { "react-hooks": reactHooks, "@next/next": nextStub },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "no-restricted-syntax": ["error", { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: "禁止直接輸出 HTML" }],
    },
  },
);

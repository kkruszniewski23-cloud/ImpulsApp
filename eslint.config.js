// audit K2: "lint" used to just be an alias for `tsc --noEmit` -- a
// typecheck, not a lint. Nothing here caught react-hooks/exhaustive-deps
// (which would have flagged a lot of section-F stale-closure bugs fixed
// this engagement), no-floating-promises, or unused-import cruft.
//
// This is a starting baseline, not a fully-tuned config: severities lean
// permissive (warn, not error) on rules likely to fire a lot across an
// existing ~15k-line codebase that was never linted before. Tighten
// individual rules to "error" incrementally as violations get cleared,
// rather than all at once.
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y";
import globals from "globals";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "server-dist/**",
      "android/**",
      "ios/**",
      "coverage/**",
      "functions/**",
      "node_modules/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  jsxA11y.flatConfigs.recommended,
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: { ...globals.browser, ...globals.es2021 },
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "off",
      "no-console": "off",
    },
  },
  {
    files: ["*.{ts,tsx}", "scripts/**/*.js"],
    languageOptions: {
      globals: { ...globals.node },
    },
  }
);

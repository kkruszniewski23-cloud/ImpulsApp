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
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "off",
      "no-console": "off",
      // audit K10: src/** ships to the browser (and into the Capacitor
      // native bundle) via Vite -- these packages are server-only (used
      // exclusively from server.ts/functions/), hold service-account-level
      // credentials or Node-only APIs, and have no business being
      // resolvable from client code. This doesn't replace reviewing what
      // actually ends up in the bundle, but it turns an accidental import
      // into a lint error instead of a silent client-bundle/secret-exposure
      // regression.
      "no-restricted-imports": ["error", {
        paths: [
          { name: "firebase-admin", message: "Server-only (service-account credentials). Use the Firebase client SDK (firebase/*) instead." },
          { name: "express", message: "Server-only. Not usable in a browser/Capacitor bundle." },
          { name: "helmet", message: "Server-only Express middleware." },
          { name: "nodemailer", message: "Server-only email transport; would pull SMTP credentials into the client bundle." },
          { name: "resend", message: "Server-only email transport; would pull the Resend API key into the client bundle." },
          { name: "dotenv", message: "Server-only; environment variables belong in server.ts/functions/, not the client bundle." },
          { name: "@google/genai", message: "Server-only; calls Gemini directly from the client would expose the API key." },
        ],
        patterns: [
          { group: ["firebase-admin/*"], message: "Server-only (service-account credentials). Use the Firebase client SDK (firebase/*) instead." },
        ],
      }],
    },
  },
  {
    files: ["*.{ts,tsx}", "scripts/**/*.js"],
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    // Standalone Node CommonJS scripts (cleanup.cjs and friends) -- not
    // matched by the `*.{ts,tsx}` block above (wrong extension) or the
    // src/**/*.{ts,tsx} browser block above that (wrong globals: `require`/
    // `process` aren't browser globals), so they had no-undef firing on
    // every single use of require/process/console.
    files: ["**/*.cjs"],
    languageOptions: {
      sourceType: "commonjs",
      globals: { ...globals.node },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // require() is the correct, idiomatic import mechanism in a .cjs
      // file -- this rule exists to push ESM `import` in contexts that
      // support it, not to flag a script that's deliberately CommonJS.
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    // The impulsapp.pl website's own script (website/assets/js/site.js): a
    // classic, non-module browser script deployed as-is, with no build step.
    files: ["website/**/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: { ...globals.browser },
    },
  }
);

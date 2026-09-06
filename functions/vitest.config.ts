import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // *.integration.test.ts files import ./admin (real firebase-admin, needs
    // the Firestore emulator running to do anything) -- excluded from the
    // default `npm test` so it keeps working with zero setup, exactly as it
    // always has for the pure-domain xp.test.ts/duel.test.ts files. Run
    // those via `npm run test:integration` instead (see vitest.integration.config.ts).
    include: ["src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/*.integration.test.ts"],
  },
});

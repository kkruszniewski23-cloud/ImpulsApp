import { defineConfig } from "vitest/config";

// Separate from vitest.config.ts on purpose: these tests import ./admin,
// which talks to a real Firestore instance (redirected to the local emulator
// via FIRESTORE_EMULATOR_HOST). Run with `npm run test:integration`, which
// wraps this in `firebase emulators:exec` so that env var is actually set --
// running it directly against production would be a real, if accidental, way
// to mutate the live database from a test run.
export default defineConfig({
  test: {
    include: ["src/**/*.integration.test.ts"],
  },
});

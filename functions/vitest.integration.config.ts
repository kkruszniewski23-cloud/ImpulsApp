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
    // Most files here use per-test random doc IDs and tolerate running
    // alongside each other fine, but leagues.integration.test.ts and
    // leagues.lockRelease.integration.test.ts both drive
    // processWeeklyLeagues.run(), which scans/writes the ENTIRE `users`
    // collection with no per-test namespacing (by design -- it's meant to
    // process every real user). Run in true file-level parallelism, one
    // file's in-flight scan can pick up (and reassign/increment) the
    // other's just-seeded user before that file's own run gets to it,
    // intermittently leaving leagues.integration.test.ts's assertion
    // "expected 100 to be +0" seeing an unreset value. Serializing all
    // files removes that class of cross-file race outright, at the cost of
    // this already-fast suite (a few seconds) no longer overlapping file
    // execution.
    fileParallelism: false,
  },
});

import { readFileSync } from "fs";
import { beforeAll, afterAll, beforeEach, describe, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from "@firebase/rules-unit-testing";

/**
 * Regression tests for audit C4: storage.rules let any signed-in user
 * read/write ANY path under avatars/ and post_images/, with no owner check,
 * size limit, or contentType validation.
 *
 * Run with `npm run test:rules` (wraps this in `firebase emulators:exec`,
 * which needs Java).
 */

let testEnv: RulesTestEnvironment;

const PROJECT_ID = "impuls-storage-rules-test";
const USER_A = "user-a";
const USER_B = "user-b";

const smallJpeg = new Blob([new Uint8Array(1024)], { type: "image/jpeg" });
const oversizedJpeg = new Blob([new Uint8Array(6 * 1024 * 1024)], { type: "image/jpeg" });
const htmlFile = new Blob([new Uint8Array(1024)], { type: "text/html" });

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    storage: {
      rules: readFileSync("storage.rules", "utf8"),
      host: "127.0.0.1",
      port: 9199,
    },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearStorage();
});

function asUser(uid: string) {
  return testEnv.authenticatedContext(uid).storage();
}
function asAnon() {
  return testEnv.unauthenticatedContext().storage();
}

// firebase.storage.Reference#put() returns an UploadTask, which is thenable
// at runtime but isn't typed as a Promise -- wrap it so assertFails/
// assertSucceeds (which expect a Promise) typecheck.
function put(ref: ReturnType<ReturnType<typeof asUser>["ref"]>, data: Blob) {
  return Promise.resolve(ref.put(data));
}

describe("audit C4 -- avatars/ had no owner check, size limit, or contentType validation", () => {
  it("blocks an unauthenticated write", async () => {
    await assertFails(put(asAnon().ref(`avatars/${USER_A}/1.jpg`), smallJpeg));
  });

  it("blocks a signed-in user from overwriting another user's avatar", async () => {
    await assertFails(put(asUser(USER_B).ref(`avatars/${USER_A}/1.jpg`), smallJpeg));
  });

  it("allows the owner to upload their own avatar", async () => {
    await assertSucceeds(put(asUser(USER_A).ref(`avatars/${USER_A}/1.jpg`), smallJpeg));
  });

  it("blocks an oversized upload", async () => {
    await assertFails(put(asUser(USER_A).ref(`avatars/${USER_A}/1.jpg`), oversizedJpeg));
  });

  it("blocks a non-image contentType (e.g. hosting an arbitrary HTML file)", async () => {
    await assertFails(put(asUser(USER_A).ref(`avatars/${USER_A}/1.jpg`), htmlFile));
  });

  it("still allows any signed-in user to read an avatar", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await put(ctx.storage().ref(`avatars/${USER_A}/1.jpg`), smallJpeg);
    });
    await assertSucceeds(asUser(USER_B).ref(`avatars/${USER_A}/1.jpg`).getDownloadURL());
  });
});

describe("audit (post-merge review finding #13) -- duel-proofs/ moved duel photo proofs out of Firestore", () => {
  it("blocks an unauthenticated write", async () => {
    await assertFails(put(asAnon().ref(`duel-proofs/${USER_A}/1.jpg`), smallJpeg));
  });

  it("blocks a signed-in user from writing under another user's uid", async () => {
    await assertFails(put(asUser(USER_B).ref(`duel-proofs/${USER_A}/1.jpg`), smallJpeg));
  });

  it("allows the owner to upload their own proof photo", async () => {
    await assertSucceeds(put(asUser(USER_A).ref(`duel-proofs/${USER_A}/1.jpg`), smallJpeg));
  });

  it("blocks an oversized upload", async () => {
    await assertFails(put(asUser(USER_A).ref(`duel-proofs/${USER_A}/1.jpg`), oversizedJpeg));
  });

  it("blocks a non-image contentType", async () => {
    await assertFails(put(asUser(USER_A).ref(`duel-proofs/${USER_A}/1.jpg`), htmlFile));
  });

  // audit runda 10 (MEDIUM): read used to be open to ANY signed-in app
  // user, not just the two duel participants -- narrowed via a
  // duelOpponentUid recorded as object metadata at upload time
  // (ActiveDuelScreen.tsx). These tests cover both the new, tighter
  // behavior AND the backward-compatibility grandfather clause for files
  // uploaded before this fix shipped (no metadata -> old, broader
  // behavior preserved, so an in-progress duel at deploy time doesn't
  // suddenly lock its own opponent out of already-uploaded proof photos).
  const USER_C = "user-c"; // a third account, not a participant in USER_A/USER_B's duel

  it("grandfathers pre-fix uploads: a proof photo with no duelOpponentUid metadata stays readable by ANY signed-in user", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await put(ctx.storage().ref(`duel-proofs/${USER_A}/1.jpg`), smallJpeg);
    });
    await assertSucceeds(asUser(USER_B).ref(`duel-proofs/${USER_A}/1.jpg`).getDownloadURL());
    await assertSucceeds(asUser(USER_C).ref(`duel-proofs/${USER_A}/1.jpg`).getDownloadURL());
  });

  it("allows the recorded opponent to read a proof photo uploaded WITH duelOpponentUid metadata", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.storage().ref(`duel-proofs/${USER_A}/1.jpg`).put(smallJpeg, {
        customMetadata: { duelOpponentUid: USER_B },
      });
    });
    await assertSucceeds(asUser(USER_B).ref(`duel-proofs/${USER_A}/1.jpg`).getDownloadURL());
  });

  it("blocks a non-opponent third user from reading a proof photo uploaded WITH duelOpponentUid metadata", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.storage().ref(`duel-proofs/${USER_A}/1.jpg`).put(smallJpeg, {
        customMetadata: { duelOpponentUid: USER_B },
      });
    });
    await assertFails(asUser(USER_C).ref(`duel-proofs/${USER_A}/1.jpg`).getDownloadURL());
  });

  it("still allows the owner to read their own proof photo uploaded WITH duelOpponentUid metadata", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.storage().ref(`duel-proofs/${USER_A}/1.jpg`).put(smallJpeg, {
        customMetadata: { duelOpponentUid: USER_B },
      });
    });
    await assertSucceeds(asUser(USER_A).ref(`duel-proofs/${USER_A}/1.jpg`).getDownloadURL());
  });
});

describe("audit C4 -- post_images/ was open to any signed-in user, unused by the app", () => {
  it("blocks a signed-in user from writing to post_images/", async () => {
    await assertFails(put(asUser(USER_A).ref("post_images/whatever.jpg"), smallJpeg));
  });

  it("blocks a signed-in user from reading post_images/", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await put(ctx.storage().ref("post_images/whatever.jpg"), smallJpeg);
    });
    await assertFails(asUser(USER_A).ref("post_images/whatever.jpg").getDownloadURL());
  });
});

describe("independent review, 2026-09-07 -- users/{uid}/** was open to unbounded, untyped uploads by the owner, unused by the app", () => {
  it("blocks the owner from writing an arbitrary file under their own users/ path", async () => {
    await assertFails(put(asUser(USER_A).ref(`users/${USER_A}/whatever.bin`), smallJpeg));
  });

  it("blocks the owner from reading their own users/ path", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await put(ctx.storage().ref(`users/${USER_A}/whatever.bin`), smallJpeg);
    });
    await assertFails(asUser(USER_A).ref(`users/${USER_A}/whatever.bin`).getDownloadURL());
  });
});

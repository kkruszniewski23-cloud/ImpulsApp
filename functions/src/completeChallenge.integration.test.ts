import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { completeChallenge } from "./completeChallenge";
import { db } from "./admin";

/**
 * Integration tests for audit finding #22's fix: completeChallenge used to
 * accept mediaUrl/mediaType with only a presence check -- any string of any
 * length/format landed straight into the created post document. These verify
 * the new format/length validation against the Firestore emulator.
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `completechallenge-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUser(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = freshId("user");
  await db.collection("users").doc(id).set({
    name: "Test User",
    level: 1,
    xp: 0,
    ...overrides,
  });
  return id;
}

function callableRequest<T>(data: T, uid: string): CallableRequest<T> {
  return {
    data,
    auth: { uid, token: {} as any, rawToken: "" },
    rawRequest: {} as any,
    acceptsStreaming: false,
  } as CallableRequest<T>;
}

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      "FIRESTORE_EMULATOR_HOST is not set -- these tests talk to a real Firestore instance and must only " +
      "ever run against the local emulator. Use `npm run test:integration` (from functions/) or " +
      "`npm run test:functions` (from the repo root), not `vitest run` directly."
    );
  }
});

describe("completeChallenge -- mediaUrl/mediaType validation (audit finding #22)", () => {
  it("rejects a mediaUrl that isn't a data: or https: URL", async () => {
    const uid = await seedUser();
    await expect(
      completeChallenge.run(
        callableRequest({ challengeId: "some-challenge", mediaUrl: "javascript:alert(1)" }, uid)
      )
    ).rejects.toThrow(/Nieprawidłowy format/);
  });

  it("rejects a mediaUrl over the length cap", async () => {
    const uid = await seedUser();
    const huge = "data:image/jpeg;base64," + "a".repeat(1_000_000);
    await expect(
      completeChallenge.run(callableRequest({ challengeId: "some-challenge", mediaUrl: huge }, uid))
    ).rejects.toThrow(/Nieprawidłowy format/);
  });

  it("rejects a mediaType that isn't image or video", async () => {
    const uid = await seedUser();
    await expect(
      completeChallenge.run(
        callableRequest(
          { challengeId: "some-challenge", mediaUrl: "data:image/jpeg;base64,abcd", mediaType: "exe" as any },
          uid
        )
      )
    ).rejects.toThrow(/Nieprawidłowy typ/);
  });

  it("accepts a well-formed base64 mediaUrl and completes the challenge", async () => {
    const uid = await seedUser({
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });
    const result = await completeChallenge.run(
      callableRequest({ challengeId: "ch-1", mediaUrl: "data:image/jpeg;base64,abcd", mediaType: "image" }, uid)
    );
    expect(result.post.mediaUrl).toBe("data:image/jpeg;base64,abcd");
    expect(result.post.mediaType).toBe("image");
  });
});

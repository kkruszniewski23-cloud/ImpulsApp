import { describe, it, expect } from "vitest";
import { db, storageBucket } from "./admin";
import { cleanupStorage } from "./storageCleanup";

// Needs the Storage emulator too (npm run test:functions starts it). Never
// runs against a real bucket: skipped unless the emulator host is set.
const hasStorageEmulator = !!process.env.FIREBASE_STORAGE_EMULATOR_HOST || !!process.env.STORAGE_EMULATOR_HOST;
const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!hasStorageEmulator)("decision after audit round 16: cleanupStorageOrphans", () => {
  it("deletes a replaced avatar and an expired duel proof, keeps current ones", async () => {
    const uid = `st-${Date.now()}`;
    const oldAvatar = `avatars/${uid}/1.jpg`;
    const currentAvatar = `avatars/${uid}/2.jpg`;
    const duelRef = db.collection("duels").doc();
    const oldProof = `duel-proofs/${uid}/${duelRef.id}-1-1.jpg`;
    for (const p of [oldAvatar, currentAvatar, oldProof]) {
      await storageBucket.file(p).save(Buffer.from("x"), { contentType: "image/jpeg" });
    }
    await db.collection("users").doc(uid).set({ name: "S", avatarUrl: `https://firebasestorage.googleapis.com/v0/b/x/o/${encodeURIComponent(currentAvatar)}?alt=media` });
    await duelRef.set({ status: "completed", updatedAt: new Date(Date.now() - 40 * DAY).toISOString(), player1DailyLogs: [], player2DailyLogs: [] });

    // Files were just uploaded, so evaluate "two months from now".
    await cleanupStorage(Date.now() + 60 * DAY);

    const exists = async (p: string) => (await storageBucket.file(p).exists())[0];
    expect(await exists(oldAvatar)).toBe(false);
    expect(await exists(currentAvatar)).toBe(true);
    expect(await exists(oldProof)).toBe(false);
  });
});

import { describe, it, expect, beforeAll, vi } from "vitest";

/**
 * Integration test for audit finding #27: sendStreakReminders used to await
 * one users/{uid}/private/pii read per matching candidate inside a
 * sequential for...of loop -- at a large enough candidate list (many users
 * sharing the same notification_time hour), that risked exceeding this
 * function's own timeoutSeconds: 300. The fix batches those reads with
 * Promise.all and matches results back to candidates by array index. This
 * test's main job is proving that index-based matching is correct -- each
 * user's fetched pii doc (and its notification_token) must end up paired
 * with THAT user, not some other user's, regardless of how many candidates
 * there are or what order Firestore happens to resolve the reads in.
 *
 * messaging.send is mocked -- this repo's emulator harness only starts the
 * Firestore emulator (see vitest.integration.config.ts), and a real FCM send
 * needs a real device token anyway. db (Firestore) is left real, pointed at
 * the emulator via FIRESTORE_EMULATOR_HOST.
 */
const sendMock = vi.fn().mockResolvedValue("fake-message-id");

vi.mock("./admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./admin")>();
  return {
    ...actual,
    messaging: { send: sendMock },
  };
});

const { sendStreakReminders } = await import("./streakReminders");
const { db } = await import("./admin");
const { getWarsawDayKey } = await import("./domain/xp");

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `streakrem-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

function currentWarsawHour(now: Date): number {
  return parseInt(
    new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Warsaw", hour: "numeric", hour12: false }).format(now),
    10
  );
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

describe("sendStreakReminders -- batched pii reads stay matched to the right user (audit finding #27)", () => {
  it("sends each of many matching users their own token, not a neighbor's", async () => {
    sendMock.mockClear();
    const now = new Date();
    const hour = currentWarsawHour(now);
    const notificationTime = `${String(hour).padStart(2, "0")}:00`;
    const todayDate = getWarsawDayKey(now);

    const userCount = 8;
    const userIds: string[] = [];
    for (let i = 0; i < userCount; i++) {
      const uid = freshId(`user${i}`);
      userIds.push(uid);
      await db.collection("users").doc(uid).set({
        notifications_enabled: true,
        notification_time: notificationTime,
        current_streak: 10 + i,
        // Completed yesterday, not yet today -- eligible (audit round 18:
        // eligibility is based on completion, not on opening the app).
        lastCompletedAt: new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString(),
        last_app_open_date: todayDate,
      });
      await db.collection("users").doc(uid).collection("private").doc("pii").set({
        notification_token: `token-for-${uid}`,
      });
    }

    // A user at the same hour who should NOT get a reminder (already
    // completed today) -- proves the pre-filter still runs before the batched read.
    const skippedUid = freshId("skipped");
    await db.collection("users").doc(skippedUid).set({
      notifications_enabled: true,
      notification_time: notificationTime,
      current_streak: 5,
      lastCompletedAt: now.toISOString(),
    });
    await db.collection("users").doc(skippedUid).collection("private").doc("pii").set({
      notification_token: `token-for-${skippedUid}`,
    });

    await sendStreakReminders.run({} as any);

    expect(sendMock).toHaveBeenCalledTimes(userCount);
    const sentTokens = sendMock.mock.calls.map((call) => (call[0] as { token: string }).token).sort();
    const expectedTokens = userIds.map((uid) => `token-for-${uid}`).sort();
    expect(sentTokens).toEqual(expectedTokens);
    expect(sentTokens).not.toContain(`token-for-${skippedUid}`);

    for (const uid of userIds) {
      const logSnap = await db.collection("notification_logs").doc(`log-streak-${uid}-${todayDate}`).get();
      expect(logSnap.exists).toBe(true);
      expect(logSnap.data()?.user_id).toBe(uid);
    }
  });
});

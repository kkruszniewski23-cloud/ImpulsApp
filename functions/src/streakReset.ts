import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions";
import { QueryDocumentSnapshot } from "firebase-admin/firestore";
import { db } from "./admin";
import { isStreakDefinitelyBroken } from "./domain/xp";

const USERS_PAGE_SIZE = 1000;
const WRITE_CONCURRENCY = 50;

/**
 * Audit round 19: users/{uid}.streak only changed on the next completion, so
 * a streak broken days ago kept showing as current in the widget, rankings
 * and other users' view of the profile. This zeroes every streak that can
 * no longer be continued (see isStreakDefinitelyBroken -- a streak that a
 * rest day could still save today is left alone).
 *
 * Each write carries a lastUpdateTime precondition: if the user completed a
 * challenge (or anything else touched the doc) after it was read here, the
 * write fails and the fresh state wins.
 */
export async function resetBrokenStreaks(now: Date = new Date()): Promise<number> {
  let reset = 0;
  let lastDoc: QueryDocumentSnapshot | undefined;
  for (;;) {
    let pageQuery = db
      .collection("users")
      .where("streak", ">", 0)
      .select("streak", "lastCompletedAt", "isRestDayActive", "restDayDate", "restDayDates", "availableRestDays")
      .limit(USERS_PAGE_SIZE);
    if (lastDoc) pageQuery = pageQuery.startAfter(lastDoc);
    const page = await pageQuery.get();
    if (page.empty) break;

    const broken = page.docs.filter((d) => isStreakDefinitelyBroken(d.data(), now));
    for (let i = 0; i < broken.length; i += WRITE_CONCURRENCY) {
      const results = await Promise.allSettled(
        broken.slice(i, i + WRITE_CONCURRENCY).map((d) =>
          d.ref.update({ streak: 0, current_streak: 0 }, { lastUpdateTime: d.updateTime })
        )
      );
      reset += results.filter((r) => r.status === "fulfilled").length;
    }

    lastDoc = page.docs[page.docs.length - 1];
    if (page.size < USERS_PAGE_SIZE) break;
  }
  return reset;
}

export const resetBrokenStreaksDaily = onSchedule(
  { schedule: "20 0 * * *", timeZone: "Europe/Warsaw", memory: "512MiB", timeoutSeconds: 540 },
  async () => {
    const reset = await resetBrokenStreaks();
    logger.info(`resetBrokenStreaksDaily: reset ${reset} broken streak(s).`);
  }
);

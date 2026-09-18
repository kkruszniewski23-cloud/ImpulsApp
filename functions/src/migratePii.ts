import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { FieldValue } from "firebase-admin/firestore";
import { db, isAdminUser, MAX_CALL_INSTANCES } from "./admin";

const PUBLIC_PII_FIELDS = ["email", "emailLowercase", "phone", "notification_token", "fcmToken", "aiInsight"] as const;
// audit (independent review, 2026-09-07, 4th audit round): PRIVATE_PII_FIELDS
// omitted "emailLowercase" -- this function's own doc comment promises to
// "copy those fields ... and strip them from the public doc", but any
// account that still had a public emailLowercase at migration time had it
// silently destroyed instead of relocated, since only fields present in
// BOTH lists get copied before the public-doc field is deleted below.
const PRIVATE_PII_FIELDS = ["email", "emailLowercase", "phone", "notification_token", "fcmToken", "aiInsight"] as const;

/**
 * audit C1 one-time cleanup: firestore.rules now rejects new writes of
 * email/emailLowercase/phone/notification_token/fcmToken/aiInsight on the
 * public users/{userId} doc, but that only stops *future* writes -- any
 * value already stored there before this fix shipped is still sitting in a
 * doc any signed-in user can get/list. This callable copies those fields
 * into users/{userId}/private/pii (owner-read-only) and strips them from the
 * public doc, for every existing user. Admin-only; safe to re-run (a user
 * with nothing to migrate is a no-op).
 */
export const migratePublicUserPii = onCall(
  // audit finding #34: this scans/rewrites the WHOLE users collection like
  // leagues.ts's processWeeklyLeagues and streakReminders.ts's
  // sendStreakReminders, both of which explicitly raise memory/timeoutSeconds
  // over the 256MiB/60s onCall v2 defaults for exactly that reason -- this
  // function was missing the same headroom despite doing the same kind of
  // work (already paginated in 300-doc pages, but still one single
  // invocation processing every page before returning).
  { memory: "512MiB", timeoutSeconds: 300, maxInstances: MAX_CALL_INSTANCES },
  async (request) => {
  if (!isAdminUser(request.auth)) {
    throw new HttpsError("permission-denied", "Ta operacja wymaga uprawnień administratora.");
  }

  let scanned = 0;
  let migrated = 0;
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  const PAGE_SIZE = 300;

  do {
    let pageQuery = db.collection("users").orderBy("__name__").limit(PAGE_SIZE);
    if (cursor) {
      pageQuery = pageQuery.startAfter(cursor);
    }
    const page = await pageQuery.get();
    if (page.empty) break;

    const batch = db.batch();
    let batchHasWrites = false;

    for (const userDoc of page.docs) {
      scanned++;
      const data = userDoc.data();
      const foundPublicPii = PUBLIC_PII_FIELDS.filter((f) => data[f] !== undefined);
      if (foundPublicPii.length === 0) continue;

      const privatePatch: Record<string, unknown> = {};
      for (const field of PRIVATE_PII_FIELDS) {
        if (data[field] !== undefined) {
          privatePatch[field] = data[field];
        }
      }
      privatePatch.updatedAt = new Date().toISOString();

      const piiRef = userDoc.ref.collection("private").doc("pii");
      batch.set(piiRef, privatePatch, { merge: true });

      const publicUnset: Record<string, FirebaseFirestore.FieldValue> = {};
      for (const field of foundPublicPii) {
        publicUnset[field] = FieldValue.delete();
      }
      batch.update(userDoc.ref, publicUnset);

      batchHasWrites = true;
      migrated++;
    }

    if (batchHasWrites) {
      await batch.commit();
    }

    cursor = page.docs[page.docs.length - 1];
    if (page.docs.length < PAGE_SIZE) break;
  } while (cursor);

  logger.info(`migratePublicUserPii: scanned ${scanned} users, migrated PII off the public doc for ${migrated}.`);
  return { scanned, migrated };
});

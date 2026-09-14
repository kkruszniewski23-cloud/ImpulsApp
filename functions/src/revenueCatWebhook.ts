import { onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { logger } from "firebase-functions";
import * as crypto from "crypto";
import { db } from "./admin";
import { computeActiveStateChanges } from "./domain/habits";

// Set once via: firebase functions:secrets:set REVENUECAT_WEBHOOK_SECRET
// Must match the "Authorization header value" configured for this webhook
// in the RevenueCat dashboard (Project Settings -> Integrations -> Webhooks).
const REVENUECAT_WEBHOOK_SECRET = defineSecret("REVENUECAT_WEBHOOK_SECRET");

// Must match REVENUECAT_CONFIG.entitlementId in src/utils/revenueCatService.ts.
const PRO_ENTITLEMENT_ID = "Impuls App Pro";

const GRANTING_EVENT_TYPES = new Set([
  "INITIAL_PURCHASE",
  "RENEWAL",
  "PRODUCT_CHANGE",
  "UNCANCELLATION",
  "NON_RENEWING_PURCHASE",
]);
const REVOKING_EVENT_TYPES = new Set(["EXPIRATION"]);
// CANCELLATION means auto-renew was turned off, not that access ended yet --
// the entitlement stays active until `expiration_at_ms`, so we only record
// the cancellation flag/end date and leave premiumPlan untouched here.
const CANCELLING_EVENT_TYPES = new Set(["CANCELLATION"]);

function timingSafeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * RevenueCat webhook: the single place that writes premiumPlan / paymentPlan /
 * subscriptionStartDate / subscriptionCancelled / subscriptionEndDate. The
 * client can no longer write these fields directly (see firestore.rules) --
 * this replaces that self-reported status with RevenueCat's own record of
 * what was actually paid for, on every platform (iOS/Android/web).
 */
export const revenueCatWebhook = onRequest(
  { secrets: [REVENUECAT_WEBHOOK_SECRET] },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).send("Method Not Allowed");
      return;
    }

    const expected = `Bearer ${REVENUECAT_WEBHOOK_SECRET.value()}`;
    const received = req.headers.authorization || "";
    if (!REVENUECAT_WEBHOOK_SECRET.value() || !timingSafeEqual(received, expected)) {
      logger.warn("RevenueCat webhook: rejected request with invalid Authorization header.");
      res.status(401).send("Unauthorized");
      return;
    }

    const event = req.body?.event;
    if (!event || typeof event.app_user_id !== "string" || !event.app_user_id) {
      logger.warn("RevenueCat webhook: payload missing event.app_user_id.", { body: req.body });
      res.status(200).send("ignored: missing app_user_id");
      return;
    }

    const uid: string = event.app_user_id;
    const eventType: string = event.type;
    const entitlementIds: string[] = event.entitlement_ids || [];
    const affectsProEntitlement =
      entitlementIds.length === 0 || entitlementIds.includes(PRO_ENTITLEMENT_ID);

    if (!affectsProEntitlement) {
      // Event concerns a different entitlement/product than the one this app gates on.
      res.status(200).send("ignored: entitlement not relevant");
      return;
    }

    // RevenueCat retries webhook deliveries that don't get a fast 2xx, and can
    // redeliver the same event -- the dedup record and the actual state write
    // must land in the same transaction, or a retry after a genuine failure
    // (partial write, then a thrown error) would be mistaken for a duplicate
    // and silently dropped instead of retried (audit B2).
    const eventId: string | undefined = event.id;
    const userRef = db.collection("users").doc(uid);
    const eventRef = eventId ? db.collection("revenuecat_processed_events").doc(eventId) : null;
    // Custom-habits feature: a tier change (premium <-> free) must freeze or
    // unfreeze habits beyond the new tier's limit in the SAME transaction as
    // the premiumPlan write, for the same reason the dedup record above is
    // -- a partial write (premiumPlan flips but habits don't, or vice
    // versa) on a genuine failure-then-retry would leave the two
    // permanently out of sync.
    // limit(50): a user can never legitimately have more habit docs than
    // MAX_HABITS_PREMIUM (createHabit.ts's create-time enforcement never
    // lets the active count exceed that) -- generous ceiling, not a real cap.
    const habitsQuery = db.collection("habits").where("userId", "==", uid).limit(50);

    try {
      const outcome = await db.runTransaction(async (tx) => {
        if (eventRef) {
          const eventSnap = await tx.get(eventRef);
          if (eventSnap.exists) {
            return "duplicate" as const;
          }
        }

        const userSnap = await tx.get(userRef);
        if (!userSnap.exists) {
          // Can legitimately happen: purchase completed before Firestore
          // profile creation finished, or a stale/test app_user_id.
          return "unknown-user" as const;
        }
        const u = userSnap.data()!;

        // audit (independent review, 2026-09-07): dedup above only catches
        // an exact repeat of the SAME event id. RevenueCat can also deliver
        // a genuinely different, older event out of order (e.g. a delayed
        // EXPIRATION replay for a billing cycle that's since been renewed,
        // or a dashboard resend) -- with no ordering check, that got applied
        // as "new" and could revert an active subscription back to free.
        // event_timestamp_ms is when RevenueCat generated the event, not the
        // subscription's own purchase/expiration time -- comparing it
        // against the last event actually applied tells us whether this one
        // is stale, regardless of event type.
        const eventTimestampMs: number | undefined =
          typeof event.event_timestamp_ms === "number" ? event.event_timestamp_ms : undefined;
        const lastAppliedMs = typeof u.lastRevenueCatEventAtMs === "number" ? u.lastRevenueCatEventAtMs : 0;
        if (eventTimestampMs !== undefined && eventTimestampMs < lastAppliedMs) {
          if (eventRef) tx.set(eventRef, { processedAt: new Date().toISOString(), uid, eventType, skippedAsStale: true });
          return "stale" as const;
        }

        const nowIso = new Date().toISOString();
        const trackingUpdate = eventTimestampMs !== undefined ? { lastRevenueCatEventAtMs: eventTimestampMs } : {};

        // Custom-habits feature: Firestore transactions require every read
        // to happen before any write, so this habits read -- needed by
        // both the GRANTING and REVOKING branches below -- has to run here,
        // ahead of the userRef update those branches make, rather than
        // inline inside them.
        const isTierChange = GRANTING_EVENT_TYPES.has(eventType) || REVOKING_EVENT_TYPES.has(eventType);
        const habitChanges = isTierChange
          ? computeActiveStateChanges(
              (await tx.get(habitsQuery)).docs.map((d) => ({
                id: d.id,
                createdAt: typeof d.data().createdAt === "string" ? d.data().createdAt : "",
                active: d.data().active !== false,
              })),
              GRANTING_EVENT_TYPES.has(eventType)
            )
          : [];

        if (GRANTING_EVENT_TYPES.has(eventType)) {
          const expirationMs = event.expiration_at_ms;
          tx.update(userRef, {
            premiumPlan: "premium",
            paymentPlan: event.product_id || "premium",
            subscriptionStartDate: event.purchased_at_ms
              ? new Date(event.purchased_at_ms).toISOString()
              : nowIso,
            subscriptionCancelled: false,
            subscriptionEndDate: expirationMs ? new Date(expirationMs).toISOString() : null,
            updatedAt: nowIso,
            ...trackingUpdate,
          });
          // Reactivate any habit frozen by a previous lapse -- create-time
          // enforcement never lets a user accumulate more than
          // MAX_HABITS_PREMIUM habits in the first place, so premium status
          // always means every existing habit fits.
          for (const change of habitChanges) {
            tx.update(db.collection("habits").doc(change.id), { active: change.active });
          }
        } else if (CANCELLING_EVENT_TYPES.has(eventType)) {
          const expirationMs = event.expiration_at_ms;
          tx.update(userRef, {
            subscriptionCancelled: true,
            subscriptionEndDate: expirationMs ? new Date(expirationMs).toISOString() : null,
            updatedAt: nowIso,
            ...trackingUpdate,
          });
        } else if (REVOKING_EVENT_TYPES.has(eventType)) {
          tx.update(userRef, {
            premiumPlan: "free",
            paymentPlan: "none",
            subscriptionCancelled: false,
            subscriptionEndDate: null,
            updatedAt: nowIso,
            ...trackingUpdate,
          });
          // Freeze every habit beyond the free-tier limit, keeping the
          // oldest (by createdAt) active -- see domain/habits.ts's own
          // comment for why oldest-first. Frozen habits stay read-only
          // (firestore.rules' `update` requires active==true, and
          // completeHabitAction.ts independently rejects them) until this
          // same reactivation runs again on a future GRANTING event, or the
          // user deletes enough of them to fit the free limit themselves.
          for (const change of habitChanges) {
            tx.update(db.collection("habits").doc(change.id), { active: change.active });
          }
        }

        if (eventRef) {
          tx.set(eventRef, { processedAt: nowIso, uid, eventType });
        }
        return "ok" as const;
      });

      if (outcome === "duplicate") {
        logger.info(`RevenueCat webhook: event ${eventId} already processed, skipping.`);
        res.status(200).send("ok: duplicate ignored");
        return;
      }
      if (outcome === "stale") {
        logger.info(`RevenueCat webhook: event ${eventId} (${eventType}) for uid ${uid} is older than the last applied event, skipping.`);
        res.status(200).send("ok: stale event ignored");
        return;
      }
      if (outcome === "unknown-user") {
        logger.warn(`RevenueCat webhook: no users/${uid} document for event ${eventType}.`);
        res.status(200).send("ignored: unknown user");
        return;
      }
      if (!GRANTING_EVENT_TYPES.has(eventType) && !CANCELLING_EVENT_TYPES.has(eventType) && !REVOKING_EVENT_TYPES.has(eventType)) {
        logger.info(`RevenueCat webhook: unhandled event type ${eventType}, no Firestore write.`);
      }

      res.status(200).send("ok");
    } catch (error) {
      logger.error(`RevenueCat webhook: error processing event for uid ${uid}:`, error);
      // 500 so RevenueCat retries -- this is a transient/our-side failure, not a bad event.
      res.status(500).send("internal error");
    }
  }
);

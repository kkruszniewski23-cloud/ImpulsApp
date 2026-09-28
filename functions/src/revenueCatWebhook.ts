import { onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { logger } from "firebase-functions";
import * as crypto from "crypto";
import { db } from "./admin";

// Security/perf audit (2026-09-18): mirrors admin.ts's MAX_CALL_INSTANCES
// reasoning, but this is externally-triggered (RevenueCat's own servers,
// not this app's users) -- a genuine burst here would mean RevenueCat
// replaying a large backlog, not organic user traffic, so a much smaller
// ceiling is appropriate.
const MAX_WEBHOOK_INSTANCES = 20;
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

/**
 * Audit round 20: RevenueCat reports a refund as a CANCELLATION with
 * cancel_reason CUSTOMER_SUPPORT (and a negative price) -- not necessarily
 * followed by an EXPIRATION event. Handled only as "cancelled", a refunded
 * subscriber kept premium forever. Such a cancellation, or any cancellation
 * whose access has already ended, revokes premium immediately.
 */
export function isImmediateRevocation(event: Record<string, unknown>, nowMs: number = Date.now()): boolean {
  if (event?.type !== "CANCELLATION") return false;
  const isRefund =
    event.cancel_reason === "CUSTOMER_SUPPORT" &&
    ((typeof event.price === "number" && event.price < 0) ||
      (typeof event.price_in_purchased_currency === "number" && event.price_in_purchased_currency < 0));
  const expirationMs = event.expiration_at_ms;
  const alreadyExpired = typeof expirationMs === "number" && expirationMs <= nowMs;
  return isRefund || alreadyExpired;
}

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
  { secrets: [REVENUECAT_WEBHOOK_SECRET], maxInstances: MAX_WEBHOOK_INSTANCES },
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
    // HIGH fix (audit round 16): TRANSFER events carry no app_user_id --
    // they list transferred_from / transferred_to instead -- so they fell
    // into the "missing app_user_id" branch below and were dropped. That is
    // exactly the event "Restore purchases" on a new account (or a
    // reinstall with a fresh Firebase uid) produces: the new account never
    // became premium server-side (every limit/bonus stayed free), while the
    // old account kept premium it no longer owned.
    if (event?.type === "TRANSFER") {
      try {
        const outcome = await applyTransfer(event);
        res.status(outcome === "unknown-user" ? 503 : 200).send(outcome === "unknown-user" ? "retry: user profile not yet created" : `ok: transfer ${outcome}`);
      } catch (error) {
        logger.error("RevenueCat webhook: error processing TRANSFER:", error);
        res.status(500).send("internal error");
      }
      return;
    }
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
          // profile creation finished, or a stale/test app_user_id. This
          // USED to answer 200 here, which told RevenueCat "delivered,
          // don't retry" -- premiumPlan is written ONLY by this webhook
          // (no client path ever syncs RevenueCat's own answer back to
          // Firestore), so a purchase that raced profile creation was lost
          // forever: the paying user stayed "free" until their NEXT
          // billing-cycle event, weeks or months later (security/perf
          // audit, 2026-09-18). Returning "unknown-user" now gets a
          // retryable (5xx) response below instead, so RevenueCat's own
          // retry schedule gives profile creation time to finish and
          // redelivers the same event once it has.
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
        // Security/perf audit (2026-09-18): was a strict `<` -- an event
        // with the EXACT SAME timestamp as the last one applied (RevenueCat
        // resending its own dashboard-triggered redelivery, or two events
        // stamped in the same millisecond) fell through as "new" instead of
        // being treated as the duplicate it effectively is. `<=` closes
        // that off; eventId-based dedup above still catches an exact
        // repeat, this only widens the timestamp-based check to match.
        if (eventTimestampMs !== undefined && lastAppliedMs > 0 && eventTimestampMs <= lastAppliedMs) {
          if (eventRef) tx.set(eventRef, { processedAt: new Date().toISOString(), uid, eventType, skippedAsStale: true });
          return "stale" as const;
        }
        if (eventTimestampMs === undefined && REVOKING_EVENT_TYPES.has(eventType)) {
          // No event_timestamp_ms means this specific event bypasses the
          // ordering protection above entirely -- for a REVOKING event that
          // matters, since a delayed/out-of-order EXPIRATION is exactly
          // what that protection exists to catch, and reverting an active
          // subscription to free on unverifiable ordering is the risky
          // direction (unlike GRANTING/CANCELLING, where acting on a
          // slightly-stale event is not a security downgrade). Logged, not
          // rejected -- RevenueCat is expected to always send this field in
          // production, so this is a canary for a malformed/unexpected
          // payload, not a normal code path.
          logger.warn(`RevenueCat webhook: REVOKING event ${eventType} for uid ${uid} has no event_timestamp_ms -- ordering cannot be verified.`);
        }

        const nowIso = new Date().toISOString();
        const trackingUpdate = eventTimestampMs !== undefined ? { lastRevenueCatEventAtMs: eventTimestampMs } : {};

        // Custom-habits feature: Firestore transactions require every read
        // to happen before any write, so this habits read -- needed by
        // both the GRANTING and REVOKING branches below -- has to run here,
        // ahead of the userRef update those branches make, rather than
        // inline inside them.
        const revokesNow = REVOKING_EVENT_TYPES.has(eventType) || isImmediateRevocation(event);
        const isTierChange = GRANTING_EVENT_TYPES.has(eventType) || revokesNow;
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
        } else if (revokesNow) {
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
        } else if (CANCELLING_EVENT_TYPES.has(eventType)) {
          const expirationMs = event.expiration_at_ms;
          tx.update(userRef, {
            subscriptionCancelled: true,
            subscriptionEndDate: expirationMs ? new Date(expirationMs).toISOString() : null,
            updatedAt: nowIso,
            ...trackingUpdate,
          });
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
        logger.warn(`RevenueCat webhook: no users/${uid} document for event ${eventType}, requesting retry.`);
        // 503 (not 200) so RevenueCat's own retry schedule redelivers this
        // event once profile creation has had time to finish -- see the
        // "unknown-user" comment above for why answering 200 here silently
        // lost a purchase that raced account creation (independent review,
        // this exact regression was caught twice before this fix actually
        // landed: 2026-09-18).
        res.status(503).send("retry: user profile not yet created");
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

// Firebase uids only -- RevenueCat also lists anonymous ids
// ("$RCAnonymousID:...") that have no users/ document by design.
function transferIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v)).slice(0, 10);
}

async function applyTransfer(event: Record<string, any>): Promise<"ok" | "duplicate" | "unknown-user" | "noop"> {
  const toIds = transferIds(event.transferred_to);
  const fromIds = transferIds(event.transferred_from).filter((id) => !toIds.includes(id));
  if (toIds.length === 0 && fromIds.length === 0) return "noop";

  const eventId: string | undefined = typeof event.id === "string" ? event.id : undefined;
  const eventRef = eventId ? db.collection("revenuecat_processed_events").doc(eventId) : null;
  const eventTimestampMs: number | undefined =
    typeof event.event_timestamp_ms === "number" ? event.event_timestamp_ms : undefined;

  return db.runTransaction(async (tx) => {
    if (eventRef && (await tx.get(eventRef)).exists) return "duplicate" as const;

    // All reads first (Firestore transactions), then all writes.
    const load = async (uid: string, granting: boolean) => {
      const ref = db.collection("users").doc(uid);
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const u = snap.data()!;
      const lastAppliedMs = typeof u.lastRevenueCatEventAtMs === "number" ? u.lastRevenueCatEventAtMs : 0;
      if (eventTimestampMs !== undefined && lastAppliedMs > 0 && eventTimestampMs <= lastAppliedMs) return null;
      const habits = (await tx.get(db.collection("habits").where("userId", "==", uid).limit(50))).docs.map((d) => ({
        id: d.id,
        createdAt: typeof d.data().createdAt === "string" ? d.data().createdAt : "",
        active: d.data().active !== false,
      }));
      return { ref, habitChanges: computeActiveStateChanges(habits, granting) };
    };
    const grants = await Promise.all(toIds.map((id) => load(id, true)));
    const revokes = await Promise.all(fromIds.map((id) => load(id, false)));

    // A receiving account whose profile doesn't exist yet: ask RevenueCat to
    // retry (same reasoning as the "unknown-user" branch of the main path).
    if (toIds.length > 0 && grants.every((g) => g === null)) {
      const anyExists = await Promise.all(toIds.map(async (id) => (await tx.get(db.collection("users").doc(id))).exists));
      if (!anyExists.some(Boolean)) return "unknown-user" as const;
    }

    const nowIso = new Date().toISOString();
    const trackingUpdate = eventTimestampMs !== undefined ? { lastRevenueCatEventAtMs: eventTimestampMs } : {};
    for (const g of grants) {
      if (!g) continue;
      // TRANSFER carries no product/expiry; the next RENEWAL/EXPIRATION for
      // this app_user_id fills those in.
      tx.update(g.ref, { premiumPlan: "premium", paymentPlan: "premium", subscriptionCancelled: false, updatedAt: nowIso, ...trackingUpdate });
      for (const c of g.habitChanges) tx.update(db.collection("habits").doc(c.id), { active: c.active });
    }
    for (const r of revokes) {
      if (!r) continue;
      tx.update(r.ref, { premiumPlan: "free", paymentPlan: "none", subscriptionCancelled: false, subscriptionEndDate: null, updatedAt: nowIso, ...trackingUpdate });
      for (const c of r.habitChanges) tx.update(db.collection("habits").doc(c.id), { active: c.active });
    }
    if (eventRef) tx.set(eventRef, { processedAt: nowIso, eventType: "TRANSFER", transferredTo: toIds, transferredFrom: fromIds });
    logger.info(`RevenueCat webhook: TRANSFER applied (to: ${toIds.join(",")}; from: ${fromIds.join(",")}).`);
    return "ok" as const;
  });
}

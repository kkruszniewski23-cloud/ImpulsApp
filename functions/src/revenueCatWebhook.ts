import { onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { logger } from "firebase-functions";
import * as crypto from "crypto";
import { db } from "./admin";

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

    try {
      const userRef = db.collection("users").doc(uid);
      const userDoc = await userRef.get();
      if (!userDoc.exists) {
        // Can legitimately happen: purchase completed before Firestore profile
        // creation finished, or a stale/test app_user_id. Log, don't retry-loop.
        logger.warn(`RevenueCat webhook: no users/${uid} document for event ${eventType}.`);
        res.status(200).send("ignored: unknown user");
        return;
      }

      const nowIso = new Date().toISOString();

      if (GRANTING_EVENT_TYPES.has(eventType)) {
        const expirationMs = event.expiration_at_ms;
        await userRef.update({
          premiumPlan: "premium",
          paymentPlan: event.product_id || "premium",
          subscriptionStartDate: event.purchased_at_ms
            ? new Date(event.purchased_at_ms).toISOString()
            : nowIso,
          subscriptionCancelled: false,
          subscriptionEndDate: expirationMs ? new Date(expirationMs).toISOString() : null,
          updatedAt: nowIso,
        });
      } else if (CANCELLING_EVENT_TYPES.has(eventType)) {
        const expirationMs = event.expiration_at_ms;
        await userRef.update({
          subscriptionCancelled: true,
          subscriptionEndDate: expirationMs ? new Date(expirationMs).toISOString() : null,
          updatedAt: nowIso,
        });
      } else if (REVOKING_EVENT_TYPES.has(eventType)) {
        await userRef.update({
          premiumPlan: "free",
          paymentPlan: "none",
          subscriptionCancelled: false,
          subscriptionEndDate: null,
          updatedAt: nowIso,
        });
      } else {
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

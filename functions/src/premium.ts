import * as crypto from "crypto";
import { db } from "./admin";

// Audit round 16 (HIGH): the 3-day free trial used to exist only in the
// client's React state (App.tsx forces premiumPlan "premium" locally while
// trialStartDate is < 3 days old), while every server-side limit checked
// only the Firestore premiumPlan the RevenueCat webhook writes. A trial user
// was shown Premium everywhere, yet a 2nd goal/habit/duel or the PRO XP
// bonus was rejected or silently withheld by the server. The trial start is
// already server-owned (claimTrialStartDate.ts writes trial_starts/{sha256
// (email)}, which firestore.rules make client-inaccessible), so the server
// can evaluate the same trial window itself from the caller's verified ID
// token email -- never from the client-writable users.trialStartDate.
export const TRIAL_DURATION_MS = 3 * 24 * 60 * 60 * 1000;

export function trialEmailKey(email: string): string {
  return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

export async function isTrialActiveForEmail(email: unknown, nowMs: number = Date.now()): Promise<boolean> {
  if (typeof email !== "string" || !email.trim()) return false;
  const snap = await db.collection("trial_starts").doc(trialEmailKey(email)).get();
  const start = snap.data()?.trialStartDate;
  if (typeof start !== "string") return false;
  const startMs = new Date(start).getTime();
  if (Number.isNaN(startMs)) return false;
  return nowMs >= startMs && nowMs - startMs < TRIAL_DURATION_MS;
}

// Decision after audit round 16: the trial is keyed by email, so it only
// counts for an email Firebase Auth marks verified (OTP-confirmed via
// server.ts, or Google/Apple) -- otherwise any made-up address was a fresh
// 3-day trial.
export async function isTrialActiveForToken(token: { email?: unknown; email_verified?: unknown } | undefined): Promise<boolean> {
  if (!token || token.email_verified !== true) return false;
  return isTrialActiveForEmail(token.email);
}

/** Paid premium (webhook-owned premiumPlan) or an active server-known trial. */
export async function hasPremiumAccess(userData: Record<string, unknown> | undefined, email: unknown): Promise<boolean> {
  if (userData?.premiumPlan === "premium") return true;
  return isTrialActiveForEmail(email);
}

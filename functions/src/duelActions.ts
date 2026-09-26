import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db, isAdminUser, storageBucket, MAX_CALL_INSTANCES } from "./admin";
import { isTrialActiveForToken } from "./premium";
import { applyLevelXpDelta, toTotalXp } from "./domain/xp";
import {
  initLogs,
  evaluateDuel,
  DailyLog,
  DuelPhase,
  DailyStatus,
  maxActiveDuelsForTier,
  isNonTerminalDuelStatus,
  ALLOWED_DUEL_DURATIONS,
  ALLOWED_VERIFICATION_TYPES,
  DUEL_REVIEW_TIMEOUT_MS,
} from "./domain/duel";

/**
 * Every action here runs inside a Firestore transaction and re-checks the
 * duel's current `status`/`phase` before doing anything -- that check-then-
 * write inside one transaction is what closes audit B10 (a duel could pay
 * out its XP pool twice if two clients both computed "I won" concurrently):
 * whichever call commits first moves the duel out of the pre-payout state,
 * so a concurrent second call re-reads the now-changed document, fails its
 * own precondition check, and never re-runs the payout. No separate
 * `payoutDone` flag is needed because of this.
 */

async function getUserOrThrow(tx: FirebaseFirestore.Transaction, userId: string) {
  const ref = db.collection("users").doc(userId);
  const snap = await tx.get(ref);
  if (!snap.exists) {
    throw new HttpsError("not-found", "Nie znaleziono profilu gracza.");
  }
  return { ref, data: snap.data()! };
}

const MAX_DUEL_STAKE = 1000000; // mirrors firestore.rules isValidDuel's xpPool bound

// audit finding #22: proofUrl/proofText used to be accepted with only a
// presence check -- any string of any length/format got written straight
// into the duel doc. proofUrl is a Firebase Storage download URL (post-merge
// review finding #13 moved duel photo proofs off base64-in-Firestore), so a
// real one is a bounded https:// URL; proofText is free-form user text
// shown directly to the opponent, capped the same way the client's other
// free-text fields are (firestore.rules' content.size() <= 5000 pattern).
const MAX_PROOF_URL_LENGTH = 2000;
const MAX_PROOF_TEXT_LENGTH = 1000;

// MEDIUM fix (independent audit round 8): the https:// prefix check alone
// accepted ANY https URL as "proof" -- a link to an unrelated image hosted
// anywhere on the internet passed just as well as a real upload, defeating
// the whole point of photo verification. A genuine proof photo is always a
// Firebase Storage download URL for THIS submitter's own
// duel-proofs/{uid}/ prefix (see ActiveDuelScreen.tsx's upload path, and
// storage.rules' matching owner-write scope) -- checking the host and path
// closes off submitting an arbitrary external image as if it were proof.
//
// Security/perf audit (2026-09-18): only the hostname (shared by every
// Firebase project on earth) and a loose `.includes()` on the path were
// checked -- the `{bucket}` segment in
// `/v0/b/{bucket}/o/duel-proofs%2F{uid}%2F...` was never verified, so a
// URL pointing at a bucket in a DIFFERENT Firebase project a duel
// participant controls themselves (with a matching duel-proofs/{ownUid}/
// path inside THEIR OWN project) still passed. Anchoring the path to this
// project's own bucket name closes that off.
const EXPECTED_PROOF_PATH_PREFIX = `/v0/b/${encodeURIComponent(storageBucket.name)}/o/duel-proofs%2F`;
function isValidProofUrl(value: unknown, uid: string): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_PROOF_URL_LENGTH) return false;
  if (!value.startsWith("https://")) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.hostname !== "firebasestorage.googleapis.com") return false;
  return parsed.pathname.startsWith(`${EXPECTED_PROOF_PATH_PREFIX}${uid}%2F`);
}

function isValidProofText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_PROOF_TEXT_LENGTH;
}

interface CreateDuelRequest {
  opponentId: string;
  challengeTitle: string;
  category?: string;
  stakeXp: number;
  physicalStake?: string;
  durationDays?: number;
  verificationType?: string;
}

/**
 * Creates a duel and debits the challenger's stake in one transaction.
 * CreateDuelModal.tsx used to call onAddXp(-stake) and addDoc() as two
 * separate, unrelated client calls with no rollback if the second one
 * failed (audit B11), and firestore.rules' isValidDuel only bounded xpPool
 * -- it never checked either player's actual balance, so a stake beyond
 * what the challenger (or opponent) could ever pay would still validate
 * (audit B12). Both close here: the balance checks are server-side reads
 * of the real documents, and the debit + duel creation either both commit
 * or neither does.
 */
export const createDuel = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const data = request.data as CreateDuelRequest;
  const opponentId = data?.opponentId;
  const challengeTitle = (data?.challengeTitle || "").trim();
  const stakeXp = Math.floor(Number(data?.stakeXp));

  if (!opponentId || typeof opponentId !== "string") {
    throw new HttpsError("invalid-argument", "Brak przeciwnika.");
  }
  if (opponentId === uid) {
    throw new HttpsError("invalid-argument", "Nie możesz wyzwać samego siebie.");
  }
  if (!challengeTitle || challengeTitle.length > 1000) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy tytuł wyzwania.");
  }
  if (!Number.isFinite(stakeXp) || stakeXp <= 0 || stakeXp > MAX_DUEL_STAKE) {
    throw new HttpsError("invalid-argument", "Nieprawidłowa wysokość stawki.");
  }
  // Audit round 16: these were stored unvalidated (any type/size) -- see
  // ALLOWED_DUEL_DURATIONS' comment. Non-string physicalStake also crashed
  // on .trim() with an opaque "internal" error.
  const requestedDuration = data?.durationDays == null ? 7 : Number(data.durationDays);
  if (!ALLOWED_DUEL_DURATIONS.includes(requestedDuration)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy czas trwania pojedynku.");
  }
  const verificationType = typeof data?.verificationType === "string" ? data.verificationType.toUpperCase() : "HONOR";
  if (!ALLOWED_VERIFICATION_TYPES.includes(verificationType)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy sposób weryfikacji.");
  }
  const category = typeof data?.category === "string" && data.category.trim() ? data.category.trim().slice(0, 50) : "Rozwój";
  const physicalStakeInput = typeof data?.physicalStake === "string" ? data.physicalStake : "";

  const duelRef = db.collection("duels").doc();
  // audit (independent review, 6th audit round): createDuel had NO rate
  // limiter of any kind -- a stale comment in checkNicknameAvailable.ts even
  // claimed this file already had one, but it never did. Every other
  // create-something-that-reaches-another-person action in this app
  // (reports, friend_requests, notifications, posts) has a cooldown backed
  // by rate_limits/{uid}; a scripted account could otherwise flood one
  // target with unlimited pending duel invites (each individually cheap at
  // stakeXp=1) with nothing to stop it.
  const MIN_DUEL_CREATION_INTERVAL_MS = 10_000;
  const limitRef = db.collection("rate_limits").doc(uid);
  // App Store release readiness review: this Admin-SDK call bypasses
  // firestore.rules' own isBlocked() check (that one only guards the
  // client-side friend_requests create rule), so a block has to be
  // enforced here explicitly too, in both directions -- otherwise a
  // blocked account could still challenge (or be challenged by) the
  // person who blocked them straight through this callable.
  const blockRefA = db.collection("blocked_users").doc(`block_${uid}_${opponentId}`);
  const blockRefB = db.collection("blocked_users").doc(`block_${opponentId}_${uid}`);
  // Monetization: how many duels a caller may have open at once (any status
  // other than "completed" -- see domain/duel.ts) differs by plan. Two
  // separate equality queries, not one -- Firestore can't OR player1Id==uid
  // with player2Id==uid in a single query -- mirroring deleteUserAccount.ts's
  // own "duels involving this uid" lookup. limit(50) is a defensive bound
  // (matches firestore.rules' own list-query cap elsewhere); the actual
  // tier limits below are at most 5, so this comfortably covers any real
  // account.
  const MAX_DUELS_TO_SCAN = 50;
  const asPlayer1Query = db.collection("duels").where("player1Id", "==", uid).limit(MAX_DUELS_TO_SCAN);
  const asPlayer2Query = db.collection("duels").where("player2Id", "==", uid).limit(MAX_DUELS_TO_SCAN);

  const trialActive = await isTrialActiveForToken(request.auth?.token);

  const result = await db.runTransaction(async (tx) => {
    const [{ ref: p1Ref, data: p1 }, { data: p2 }, limitSnap, blockSnapA, blockSnapB, asPlayer1Snap, asPlayer2Snap] = await Promise.all([
      getUserOrThrow(tx, uid),
      getUserOrThrow(tx, opponentId),
      tx.get(limitRef),
      tx.get(blockRefA),
      tx.get(blockRefB),
      tx.get(asPlayer1Query),
      tx.get(asPlayer2Query),
    ]);

    if (blockSnapA.exists || blockSnapB.exists) {
      throw new HttpsError("permission-denied", "Nie możesz wyzwać tego użytkownika.");
    }

    const lastDuelCreatedAt = limitSnap.data()?.lastDuelCreatedAt;
    if (typeof lastDuelCreatedAt === "string" && Date.now() - new Date(lastDuelCreatedAt).getTime() < MIN_DUEL_CREATION_INTERVAL_MS) {
      throw new HttpsError("resource-exhausted", "Zbyt wiele wyzwań w krótkim czasie. Odczekaj chwilę i spróbuj ponownie.");
    }

    const activeDuelCount =
      asPlayer1Snap.docs.filter((d) => isNonTerminalDuelStatus(d.data().status)).length +
      asPlayer2Snap.docs.filter((d) => isNonTerminalDuelStatus(d.data().status)).length;
    const isPremium = p1.premiumPlan === "premium" || trialActive;
    const activeDuelLimit = maxActiveDuelsForTier(isPremium);
    if (activeDuelCount >= activeDuelLimit) {
      throw new HttpsError(
        "resource-exhausted",
        isPremium
          ? `Masz już ${activeDuelLimit} otwartych pojedynków jednocześnie. Zakończ jeden z nich, aby wyzwać kogoś nowego.`
          : `Plan darmowy pozwala mieć tylko ${activeDuelLimit} otwarty pojedynek jednocześnie. Zakończ go lub przejdź na Premium, aby wyzwać kogoś nowego.`
      );
    }

    if (toTotalXp(p1.level, p1.xp) < stakeXp) {
      throw new HttpsError("failed-precondition", "Masz za mało XP, by założyć się o tyle punktów!");
    }
    if (toTotalXp(p2.level, p2.xp) < stakeXp) {
      throw new HttpsError("failed-precondition", "Ten użytkownik ma za mało XP, aby podjąć to wyzwanie.");
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const resolvedDurationDays = requestedDuration;
    const physicalStake = physicalStakeInput.trim().slice(0, 200) || "Duma i chwała";

    tx.set(limitRef, { lastDuelCreatedAt: nowIso }, { merge: true });
    tx.update(p1Ref, applyLevelXpDelta(p1, -stakeXp, now));
    tx.set(duelRef, {
      player1Id: uid,
      player1Name: p1.name || "Użytkownik",
      player1Nickname: p1.nickname || "uzytkownik",
      player1Avatar: p1.avatarUrl || "",
      player1Level: p1.level || 1,
      player1Streak: p1.streak || 0,
      player1Progress: 0,

      player2Id: opponentId,
      player2Name: p2.name || "Rywal",
      player2Nickname: p2.nickname || "rywal",
      player2Avatar: p2.avatarUrl || "",
      player2Level: p2.level || 1,
      player2Streak: p2.streak || 0,
      player2Progress: 0,

      challengeTitle,
      category,
      xpPool: stakeXp * 2,
      player1XpBet: stakeXp,
      player2XpBet: stakeXp,
      physicalStakes: [physicalStake],
      status: "pending",
      minimumDurationHours: resolvedDurationDays * 24,
      createdAt: nowIso,
      updatedAt: nowIso,

      challengerId: uid,
      opponentId,
      title: challengeTitle,
      durationDays: resolvedDurationDays,
      verificationType,
      stakeXP: stakeXp,
      totalPoolXP: stakeXp * 2,
      physicalStake,
    });

    return { duelId: duelRef.id, opponentNickname: p2.nickname || "rywal" };
  });

  logger.info(`createDuel: ${uid} created duel ${result.duelId} vs ${opponentId} for ${stakeXp} XP.`);
  return result;
});

function nowFallbackIso(): string {
  return new Date().toISOString();
}

const EARLY_SURRENDER_WINDOW_MS = 24 * 60 * 60 * 1000;
const RAISE_RESPONSE_WINDOW_MS = 24 * 60 * 60 * 1000;

interface DuelActionRequest {
  duelId: string;
  action: "accept_invite" | "decline_invite" | "cancel" | "raise_stake" | "accept_ultimatum" | "withdraw_raise" | "surrender" | "report_dispute";
  addedXp?: number;
  customReward?: string;
  reason?: string;
}

export const resolveDuelAction = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const data = request.data as DuelActionRequest;
  const duelId = data?.duelId;
  const action = data?.action;
  if (!duelId || !action) {
    throw new HttpsError("invalid-argument", "Brak duelId lub action.");
  }

  const duelRef = db.collection("duels").doc(duelId);

  const result = await db.runTransaction(async (tx) => {
    const duelSnap = await tx.get(duelRef);
    if (!duelSnap.exists) throw new HttpsError("not-found", "Nie znaleziono pojedynku.");
    const duel = duelSnap.data()!;

    const isPlayer1 = duel.player1Id === uid;
    const isPlayer2 = duel.player2Id === uid;
    if (!isPlayer1 && !isPlayer2) {
      throw new HttpsError("permission-denied", "Nie jesteś uczestnikiem tego pojedynku.");
    }

    const now = new Date();
    const nowIso = now.toISOString();

    // App Store release readiness review (independent audit round 7):
    // createDuel already checks blocked_users before an invite is created,
    // but nothing re-checked it here -- if either party blocked the other
    // AFTER an invite went out (or after a raised-stake ultimatum), the
    // other side could still commit to the duel via accept_invite/
    // accept_ultimatum, forcing days of further forced interaction
    // (submitDuelDay proof submission/approval) between two people one of
    // whom explicitly asked to never interact with the other again. Only
    // gated on the "commit to new/escalated interaction" actions --
    // decline_invite/cancel/surrender/report_dispute stay open regardless
    // of a block, since those are exit paths, not new contact.
    //
    // HIGH fix (security/perf audit round 15): 'raise_stake' was missing
    // from this gate -- it's the other action that forces new interaction
    // (an ultimatum + a push notification, see onDuelStakeRaised) onto the
    // other participant, exactly like accept_ultimatum, just from the
    // opposite side of that same exchange. Without this, a user could
    // block someone mid-duel (a fully supported case) and the blocked
    // party could still call raise_stake: the blocker's only two responses
    // become accept_ultimatum (already rejected by this same check) or
    // surrender/report_dispute -- forcing them to forfeit the XP pool or
    // file a dispute purely because the blocked side chose to escalate.
    if (action === "accept_invite" || action === "accept_ultimatum" || action === "raise_stake") {
      const otherId = isPlayer1 ? duel.player2Id : duel.player1Id;
      const [blockSnapA, blockSnapB] = await Promise.all([
        tx.get(db.collection("blocked_users").doc(`block_${uid}_${otherId}`)),
        tx.get(db.collection("blocked_users").doc(`block_${otherId}_${uid}`)),
      ]);
      if (blockSnapA.exists || blockSnapB.exists) {
        throw new HttpsError("permission-denied", "Nie możesz kontynuować tego pojedynku.");
      }
    }

    switch (action) {
      case "accept_invite": {
        if (!isPlayer2) throw new HttpsError("permission-denied", "Tylko wyzwany gracz może zaakceptować.");
        if (duel.status !== "pending") throw new HttpsError("failed-precondition", "Ten pojedynek nie oczekuje już na akceptację.");

        // Audit round 16: createDuel enforces the per-plan concurrent-duel
        // limit for the CHALLENGER only -- the accepting side was never
        // checked, so a free user could accept any number of invites and
        // hold many active duels at once. Counted here: every non-terminal
        // duel of the accepter except this one, ignoring invites they have
        // merely RECEIVED (still pending, not yet committed to).
        const [asP1Snap, asP2Snap] = await Promise.all([
          tx.get(db.collection("duels").where("player1Id", "==", uid).limit(50)),
          tx.get(db.collection("duels").where("player2Id", "==", uid).limit(50)),
        ]);
        const committedCount =
          asP1Snap.docs.filter((d) => isNonTerminalDuelStatus(d.data().status)).length +
          asP2Snap.docs.filter((d) => d.id !== duelId && isNonTerminalDuelStatus(d.data().status) && d.data().status !== "pending").length;
        const { ref: userRef, data: u } = await getUserOrThrow(tx, uid);
        const acceptLimit = maxActiveDuelsForTier(u.premiumPlan === "premium" || (await isTrialActiveForToken(request.auth?.token)));
        if (committedCount >= acceptLimit) {
          throw new HttpsError(
            "resource-exhausted",
            `Masz już ${committedCount} otwarty(e) pojedynek(i) -- limit Twojego planu to ${acceptLimit}. Zakończ któryś, aby przyjąć to wyzwanie.`
          );
        }
        const bet = duel.player2XpBet || 0;
        if (toTotalXp(u.level, u.xp) < bet) {
          throw new HttpsError("failed-precondition", "Masz za mało XP, aby zaakceptować to wyzwanie.");
        }

        tx.update(userRef, applyLevelXpDelta(u, -bet, now));
        tx.update(duelRef, { status: "active", startedAt: nowIso, updatedAt: nowIso });
        return { message: "Zaakceptowałeś pojedynek! Walka rozpoczyna się natychmiast." };
      }

      case "decline_invite": {
        if (!isPlayer2) throw new HttpsError("permission-denied", "Tylko wyzwany gracz może odrzucić.");
        if (duel.status !== "pending") throw new HttpsError("failed-precondition", "Tego zaproszenia nie da się już odrzucić.");

        const { ref: p1Ref, data: p1 } = await getUserOrThrow(tx, duel.player1Id);
        const refund = duel.player1XpBet || 0;

        tx.update(p1Ref, applyLevelXpDelta(p1, refund, now));
        tx.update(duelRef, { status: "completed", winnerId: "declined", winnerName: "Odrzucono wyzwanie", updatedAt: nowIso });
        return { message: `Odrzuciłeś wyzwanie. Zakład ${refund} XP wrócił do przeciwnika.` };
      }

      case "cancel": {
        if (!isPlayer1) throw new HttpsError("permission-denied", "Możesz anulować tylko własne wyzwania.");
        if (duel.status !== "pending") throw new HttpsError("failed-precondition", "Ten pojedynek nie jest już do anulowania.");

        const { ref: p1Ref, data: p1 } = await getUserOrThrow(tx, uid);
        const refund = duel.player1XpBet || 0;

        tx.update(p1Ref, applyLevelXpDelta(p1, refund, now));
        tx.delete(duelRef);
        return { message: `Anulowano wyzwanie. Zakład ${refund} XP wrócił na Twoje konto.` };
      }

      case "raise_stake": {
        if (duel.status !== "active") throw new HttpsError("failed-precondition", "Stawkę można podbić tylko w trakcie aktywnego pojedynku.");
        const addedXp = Math.floor(Number(data.addedXp));
        if (!Number.isFinite(addedXp) || addedXp <= 0) {
          throw new HttpsError("invalid-argument", "Nieprawidłowa kwota podbicia.");
        }

        // audit (independent review, 2026-09-07): MAX_DUEL_STAKE was only
        // ever enforced in createDuel -- raise_stake/accept_ultimatum could
        // ratchet a pool arbitrarily far past it with no ceiling at all.
        const projectedPool = (duel.xpPool || 0) + addedXp * 2;
        if (projectedPool > MAX_DUEL_STAKE) {
          throw new HttpsError("invalid-argument", "Ta podbitka przekroczyłaby maksymalną dozwoloną pulę pojedynku.");
        }

        const { ref: userRef, data: u } = await getUserOrThrow(tx, uid);
        if (toTotalXp(u.level, u.xp) < addedXp) {
          throw new HttpsError("failed-precondition", "Masz za mało XP, aby podbić stawkę o tyle punktów.");
        }

        tx.update(userRef, applyLevelXpDelta(u, -addedXp, now));
        tx.update(duelRef, {
          status: "pending_ultimatum",
          lastActionBy: uid,
          proposedAddedXp: addedXp,
          proposedReward: typeof data.customReward === "string" ? data.customReward.slice(0, 200) : "",
          raisedAt: nowIso,
          updatedAt: nowIso,
        });
        return { message: `Podbiłeś stawkę o +${addedXp} XP. Rywal musi wyrównać lub spasować.` };
      }

      case "accept_ultimatum": {
        if (duel.status !== "pending_ultimatum") throw new HttpsError("failed-precondition", "Nie ma aktywnego ultimatum do zaakceptowania.");
        if (duel.lastActionBy === uid) throw new HttpsError("failed-precondition", "Nie możesz zaakceptować własnego podbicia.");

        const proposedAddedXp = duel.proposedAddedXp || 0;
        const proposedReward = duel.proposedReward || "";
        // Defensive re-check mirroring raise_stake's own MAX_DUEL_STAKE
        // guard -- raise_stake is the only path that sets proposedAddedXp,
        // but this keeps the invariant enforced at the point the pool
        // actually grows too, not just at the point it was proposed.
        if ((duel.xpPool || 0) + proposedAddedXp * 2 > MAX_DUEL_STAKE) {
          throw new HttpsError("failed-precondition", "Ta pula przekroczyłaby maksymalny dozwolony limit.");
        }
        const { ref: userRef, data: u } = await getUserOrThrow(tx, uid);
        if (toTotalXp(u.level, u.xp) < proposedAddedXp) {
          throw new HttpsError("failed-precondition", "Masz za mało XP, by wyrównać podbicie rywala.");
        }

        const updatedPhysicalStakes = [...(duel.physicalStakes || [])];
        if (proposedReward.trim() !== "") updatedPhysicalStakes.push(proposedReward.trim());

        tx.update(userRef, applyLevelXpDelta(u, -proposedAddedXp, now));
        tx.update(duelRef, {
          status: "active",
          xpPool: (duel.xpPool || 0) + proposedAddedXp * 2,
          player1XpBet: (duel.player1XpBet || 0) + proposedAddedXp,
          player2XpBet: (duel.player2XpBet || 0) + proposedAddedXp,
          physicalStakes: updatedPhysicalStakes,
          proposedAddedXp: 0,
          proposedReward: "",
          updatedAt: nowIso,
        });
        return { message: `Zaakceptowałeś ultimatum! Pula XP wzrosła o ${proposedAddedXp * 2} XP.` };
      }

      // Audit round 16: a raise froze the duel ("pending_ultimatum" blocks
      // every submitDuelDay action) until the OTHER player answered -- if
      // they never did, the raiser's XP and the whole duel were stuck
      // forever. After 24h without an answer the raiser may take it back.
      case "withdraw_raise": {
        if (duel.status !== "pending_ultimatum") throw new HttpsError("failed-precondition", "Nie ma podbicia do wycofania.");
        if (duel.lastActionBy !== uid) throw new HttpsError("permission-denied", "Możesz wycofać tylko własne podbicie.");
        const raisedAtMs = new Date(duel.raisedAt || duel.updatedAt || 0).getTime();
        if (Date.now() - raisedAtMs < RAISE_RESPONSE_WINDOW_MS) {
          throw new HttpsError("failed-precondition", "Rywal ma 24h na odpowiedź. Spróbuj wycofać podbicie później.");
        }
        const refund = duel.proposedAddedXp || 0;
        const { ref: userRef, data: u } = await getUserOrThrow(tx, uid);
        if (refund > 0) tx.update(userRef, applyLevelXpDelta(u, refund, now));
        tx.update(duelRef, { status: "active", proposedAddedXp: 0, proposedReward: "", updatedAt: nowIso });
        return { message: `Wycofałeś podbicie. ${refund} XP wróciło na Twoje konto.` };
      }

      case "surrender": {
        if (duel.status !== "active" && duel.status !== "pending_ultimatum") {
          throw new HttpsError("failed-precondition", "Ten pojedynek nie jest już w toku.");
        }
        const winnerId = isPlayer1 ? duel.player2Id : duel.player1Id;
        const winnerName = isPlayer1 ? duel.player2Name : duel.player1Name;
        const pool = duel.xpPool || 0;

        // audit (independent review, 2026-09-07): an unmatched raise
        // (proposedAddedXp) is already debited from the raiser in
        // raise_stake, but only folded into xpPool once accept_ultimatum
        // runs. If the duel instead ends here (or via admin resolution)
        // while still "pending_ultimatum", that XP was never added to
        // anyone's balance -- simply destroyed. It was never actually
        // agreed to by both sides, so it's returned to whoever raised it
        // (lastActionBy), same treatment as any other unmatched stake
        // elsewhere in this file (decline_invite/cancel refund in full).
        const pendingRaise = duel.status === "pending_ultimatum" ? (duel.proposedAddedXp || 0) : 0;
        const raiserId = duel.lastActionBy;

        // Decision after audit round 17: surrendering within 24h of the start
        // is the XP-funnelling pattern (a second account concedes at once),
        // so nobody wins the pool: each player just gets their own stake
        // back, plus an unmatched raise to whoever raised it.
        const startedMs = duel.startedAt ? new Date(duel.startedAt).getTime() : NaN;
        if (Number.isFinite(startedMs) && Date.now() - startedMs < EARLY_SURRENDER_WINDOW_MS) {
          const p1 = await getUserOrThrow(tx, duel.player1Id);
          const p2 = await getUserOrThrow(tx, duel.player2Id);
          const p1Refund = (duel.player1XpBet || 0) + (raiserId === duel.player1Id ? pendingRaise : 0);
          const p2Refund = (duel.player2XpBet || 0) + (raiserId === duel.player2Id ? pendingRaise : 0);
          if (p1Refund > 0) tx.update(p1.ref, applyLevelXpDelta(p1.data, p1Refund, now));
          if (p2Refund > 0) tx.update(p2.ref, applyLevelXpDelta(p2.data, p2Refund, now));
          tx.update(duelRef, {
            status: "completed",
            winnerId: "cancelled",
            winnerName: "Anulowany",
            surrenderedBy: uid,
            updatedAt: nowIso,
          });
          return { message: "Poddałeś pojedynek w ciągu pierwszych 24h -- pojedynek anulowano, a obie strony odzyskały swoje stawki." };
        }

        const { ref: winnerRef, data: winner } = await getUserOrThrow(tx, winnerId);
        const raiserFetch = pendingRaise > 0 && raiserId && raiserId !== winnerId
          ? await getUserOrThrow(tx, raiserId)
          : null;

        if (raiserFetch) {
          tx.update(winnerRef, applyLevelXpDelta(winner, pool, now));
          tx.update(raiserFetch.ref, applyLevelXpDelta(raiserFetch.data, pendingRaise, now));
        } else {
          tx.update(winnerRef, applyLevelXpDelta(winner, pool + pendingRaise, now));
        }
        tx.update(duelRef, { status: "completed", winnerId, winnerName, updatedAt: nowIso });
        return {
          message: `Poddałeś pojedynek. Rywal zgarnia całą pulę: ${pool} XP.` +
            (raiserFetch ? ` Niewyrównane podbicie (${pendingRaise} XP) wróciło do gracza, który je zaproponował.` : "")
        };
      }

      case "report_dispute": {
        // F18: previously there was no way for a player to actually flag a
        // duel as disputed -- AdminPanel.tsx's "Aktywne spory" tab filtered
        // on status === "disputed", a value nothing in the codebase ever
        // wrote, so it always rendered empty. This is the missing write
        // path: either participant can flag an in-progress duel, which
        // freezes it (submitDuelDay/resolveDuelAction both require
        // status === "active"/"pending_ultimatum", so no further XP moves
        // until an admin resolves it via adminResolveDuel).
        if (duel.status !== "active" && duel.status !== "pending_ultimatum") {
          throw new HttpsError("failed-precondition", "Tylko aktywny pojedynek można zgłosić do sporu.");
        }
        const reason = (typeof data.reason === "string" ? data.reason : "").trim().slice(0, 500);
        tx.update(duelRef, {
          status: "disputed",
          disputeReportedBy: uid,
          disputeReason: reason,
          disputeReportedAt: nowIso,
          updatedAt: nowIso,
        });
        return { message: "Zgłoszono spór. Administrator rozstrzygnie pojedynek." };
      }

      default:
        throw new HttpsError("invalid-argument", `Nieznana akcja: ${action}`);
    }
  });

  logger.info(`resolveDuelAction: ${uid} performed ${action} on duel ${duelId}.`);
  return result;
});

interface SubmitDuelDayRequest {
  duelId: string;
  action: "submit" | "approve" | "reject" | "claim_missed_self" | "claim_missed_opponent" | "claim_review_timeout";
  dayNumber: number;
  proofUrl?: string;
  proofText?: string;
  rejectReason?: string;
}

/**
 * Handles the day-by-day proof workflow (submit/approve/reject/claim missed)
 * and, when a submission finishes the duel, the XP payout -- replaces
 * ActiveDuelScreen.tsx's saveLogsToFirestore, which ran this whole thing
 * (including the payout) on the client with no server check at all.
 */
export const submitDuelDay = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const data = request.data as SubmitDuelDayRequest;
  const { duelId, action, dayNumber } = data || ({} as SubmitDuelDayRequest);
  if (!duelId || !action || !Number.isInteger(dayNumber) || dayNumber < 1) {
    throw new HttpsError("invalid-argument", "Brak wymaganych parametrów.");
  }

  const duelRef = db.collection("duels").doc(duelId);

  const result = await db.runTransaction(async (tx) => {
    const duelSnap = await tx.get(duelRef);
    if (!duelSnap.exists) throw new HttpsError("not-found", "Nie znaleziono pojedynku.");
    const duel = duelSnap.data()!;

    const isPlayer1 = duel.player1Id === uid;
    const isPlayer2 = duel.player2Id === uid;
    if (!isPlayer1 && !isPlayer2) {
      throw new HttpsError("permission-denied", "Nie jesteś uczestnikiem tego pojedynku.");
    }
    if (duel.status !== "active") {
      throw new HttpsError("failed-precondition", "Ten pojedynek nie jest aktywny.");
    }

    const durationDays: number = duel.durationDays || 7;
    const phase: DuelPhase = duel.phase || "ONGOING";
    const currentDay: number = duel.currentDay || 1;
    const logLength = Math.max(durationDays, currentDay);

    let myLogs = initLogs(duel.player1DailyLogs, logLength);
    let opponentLogs = initLogs(duel.player2DailyLogs, logLength);
    if (!isPlayer1) {
      [myLogs, opponentLogs] = [initLogs(duel.player2DailyLogs, logLength), initLogs(duel.player1DailyLogs, logLength)];
    }

    const setStatus = (logs: DailyLog[], day: number, patch: Partial<DailyLog>): DailyLog[] =>
      logs.map((l) => (l.dayNumber === day ? { ...l, ...patch } : l));

    let message = "";

    switch (action) {
      case "submit": {
        if (phase === "COMPLETED") throw new HttpsError("failed-precondition", "Ten pojedynek już się zakończył.");
        // audit (independent review, 2026-09-07): unlike approve/reject,
        // this had no guard on the day's current status -- a player could
        // re-submit one of their OWN already-approved (or missed) days,
        // flipping a finalized day back to "submitted_for_review" and
        // forcing another opponent-approval round.
        //
        // 'rejected' explicitly allowed to resubmit (independent audit
        // round 8): the original fix above blocked ANY non-'pending'
        // status, including 'rejected' -- but ActiveDuelScreen.tsx's own
        // UI offers and labels a "Zgłoś ponownie do weryfikacji" (resubmit
        // for review) button specifically when status === 'rejected',
        // letting the player re-upload proof and press it. That call
        // always threw "Ten dzień został już rozstrzygnięty...", making a
        // rejected day a silent, permanent loss with a UI that promised
        // otherwise -- the only real recourse was report_dispute to a
        // human admin. 'approved'/'missed'/'submitted_for_review' stay
        // blocked: those are either genuinely final, or already awaiting
        // the opponent's own decision.
        const currentStatus = myLogs.find((l) => l.dayNumber === dayNumber)?.status;
        if (currentStatus && currentStatus !== "pending" && currentStatus !== "rejected") {
          throw new HttpsError("failed-precondition", "Ten dzień został już rozstrzygnięty i nie można go zgłosić ponownie.");
        }
        if (duel.startedAt) {
          const daysElapsed = Math.floor((Date.now() - new Date(duel.startedAt).getTime()) / (24 * 60 * 60 * 1000));
          const unlockedDayMax = Math.max(1, daysElapsed + 1);
          if (dayNumber > unlockedDayMax) {
            throw new HttpsError("failed-precondition", "Ten dzień jest jeszcze zablokowany.");
          }
        }
        const verificationType = (duel.verificationType || "HONOR").toUpperCase();
        if (verificationType === "PHOTO" && !isValidProofUrl(data.proofUrl, uid)) {
          throw new HttpsError("invalid-argument", "Brak zdjęcia potwierdzającego lub nieprawidłowy format.");
        }
        if (verificationType === "NOTE" && !isValidProofText(data.proofText)) {
          throw new HttpsError("invalid-argument", `Brak notatki z realizacji zadania lub przekroczono limit ${MAX_PROOF_TEXT_LENGTH} znaków.`);
        }
        myLogs = setStatus(myLogs, dayNumber, {
          status: "submitted_for_review" as DailyStatus,
          proofUrl: verificationType === "PHOTO" ? data.proofUrl : undefined,
          proofText: verificationType === "NOTE" ? data.proofText?.trim() : undefined,
          rejectReason: undefined,
          submittedAt: new Date().toISOString(),
        });
        message = `Wysłano dowód dla Dnia ${dayNumber}! Czekaj na zatwierdzenie przez przeciwnika.`;
        break;
      }
      case "approve": {
        const target = opponentLogs.find((l) => l.dayNumber === dayNumber);
        if (target?.status !== "submitted_for_review") {
          throw new HttpsError("failed-precondition", "Ten dzień nie czeka na weryfikację.");
        }
        opponentLogs = setStatus(opponentLogs, dayNumber, { status: "approved" as DailyStatus });
        message = `Zatwierdziłeś realizację Dnia ${dayNumber} dla przeciwnika!`;
        break;
      }
      case "reject": {
        // Audit round 16: a non-string crashed on .trim() ("internal"), and
        // the length was uncapped straight into the duel doc's logs array.
        const rejectReason = typeof data.rejectReason === "string" ? data.rejectReason.trim().slice(0, 500) : "";
        if (!rejectReason) throw new HttpsError("invalid-argument", "Podanie powodu odrzucenia jest wymagane.");
        const target = opponentLogs.find((l) => l.dayNumber === dayNumber);
        if (target?.status !== "submitted_for_review") {
          throw new HttpsError("failed-precondition", "Ten dzień nie czeka na weryfikację.");
        }
        opponentLogs = setStatus(opponentLogs, dayNumber, { status: "rejected" as DailyStatus, rejectReason });
        message = `Odrzuciłeś realizację Dnia ${dayNumber}.`;
        break;
      }
      case "claim_missed_self": {
        if (phase !== "SUDDEN_DEATH") throw new HttpsError("failed-precondition", "Zgłoszenie spóźnienia jest dostępne tylko w dogrywce.");
        // audit (independent review, 2026-09-07): unlike its sibling
        // claim_missed_opponent, this had no guard on the target day's
        // current status -- it could silently rewrite an already-approved
        // historical day back to "missed", corrupting the duel's own log
        // history (self-harming only, since myLogs is always the caller's
        // own array, but still a real data-integrity gap).
        const selfTarget = myLogs.find((l) => l.dayNumber === dayNumber);
        if (selfTarget?.status !== "pending") {
          throw new HttpsError("failed-precondition", "Ten dzień został już rozstrzygnięty.");
        }
        myLogs = setStatus(myLogs, dayNumber, { status: "missed" as DailyStatus });
        message = "Zgłoszono spóźnienie. Pojedynek zostanie rozstrzygnięty.";
        break;
      }
      case "claim_missed_opponent": {
        // HIGH fix (audit round 16): this used to be SUDDEN_DEATH-only, so
        // in the regular (ONGOING) phase an opponent who simply stopped
        // submitting left their days "pending" forever -- evaluateDuel
        // never finalized the duel, the pool stayed locked, and a free
        // user's single duel slot was blocked permanently. The 24h deadline
        // check below applies the same way in both phases.
        if (phase === "COMPLETED") throw new HttpsError("failed-precondition", "Ten pojedynek już się zakończył.");
        if (!duel.startedAt) throw new HttpsError("failed-precondition", "Brak daty rozpoczęcia pojedynku.");
        // audit (post-merge review): this used to only check phase/status,
        // with no check that the opponent's 24h submission window for
        // `dayNumber` had actually elapsed -- the same way `submit` above
        // gates dayNumber against unlockedDayMax. That let either player
        // enter sudden death and immediately claim the opponent "missed"
        // the very day sudden death started, winning the entire xpPool with
        // zero real wait. Mirrors submit's elapsed-time gate: a day's
        // window only closes once a full multiple of 24h since startedAt
        // has passed for that day number.
        {
          const dayDeadlineMs = new Date(duel.startedAt).getTime() + dayNumber * 24 * 60 * 60 * 1000;
          if (Date.now() < dayDeadlineMs) {
            throw new HttpsError("failed-precondition", "Termin 24h na przesłanie dowodu przez rywala jeszcze nie minął.");
          }
        }
        const target = opponentLogs.find((l) => l.dayNumber === dayNumber);
        if (target?.status !== "pending") {
          throw new HttpsError("failed-precondition", "Przeciwnik nie przegapił jeszcze tego dnia.");
        }
        opponentLogs = setStatus(opponentLogs, dayNumber, { status: "missed" as DailyStatus });
        message = "Zgłoszono spóźnienie rywala.";
        break;
      }
      // Audit round 16: the mirror-image stall -- the opponent never
      // approves or rejects a submitted proof. After 48h of silence the
      // submitter may claim the day approved.
      case "claim_review_timeout": {
        if (phase === "COMPLETED") throw new HttpsError("failed-precondition", "Ten pojedynek już się zakończył.");
        const own = myLogs.find((l) => l.dayNumber === dayNumber);
        if (own?.status !== "submitted_for_review") {
          throw new HttpsError("failed-precondition", "Ten dzień nie czeka na weryfikację.");
        }
        const submittedMs = new Date(own.submittedAt || duel.updatedAt || nowFallbackIso()).getTime();
        if (Date.now() - submittedMs < DUEL_REVIEW_TIMEOUT_MS) {
          throw new HttpsError("failed-precondition", "Rywal ma 48h na weryfikację dowodu. Spróbuj później.");
        }
        myLogs = setStatus(myLogs, dayNumber, { status: "approved" as DailyStatus });
        message = `Rywal nie zweryfikował Dnia ${dayNumber} w 48h -- dzień został zaliczony automatycznie.`;
        break;
      }
      default:
        throw new HttpsError("invalid-argument", `Nieznana akcja: ${action}`);
    }

    const p1Logs = isPlayer1 ? myLogs : opponentLogs;
    const p2Logs = isPlayer1 ? opponentLogs : myLogs;

    const evaluation = evaluateDuel(
      durationDays,
      phase,
      currentDay,
      duel.player1Id,
      duel.player1Name,
      duel.player2Id,
      duel.player2Name,
      p1Logs,
      p2Logs
    );

    const nowIso = new Date().toISOString();
    const updateData: { [key: string]: any } = {
      player1DailyLogs: evaluation.player1DailyLogs,
      player2DailyLogs: evaluation.player2DailyLogs,
      phase: evaluation.nextPhase,
      currentDay: evaluation.nextCurrentDay,
      player1Progress: evaluation.player1Progress,
      player2Progress: evaluation.player2Progress,
      updatedAt: nowIso,
    };

    if (evaluation.isDuelFinished) {
      updateData.status = "completed";
      updateData.winnerId = evaluation.winnerId;
      updateData.winnerName = evaluation.winnerName;

      // Audit round 16: `|| 100` minted 100 XP out of nothing whenever the
      // pool was legitimately 0 (e.g. after an admin refund +
      // restore_to_active). No XP may enter the economy here.
      const pool = typeof duel.xpPool === "number" ? duel.xpPool : 0;
      if (evaluation.winnerId === "tie") {
        // audit (independent review, 2026-09-07): Math.floor(pool/2) for
        // both players silently dropped 1 XP into the void whenever pool
        // was odd. Giving the remainder to player1 is arbitrary but
        // deterministic -- the point is no XP leaks out of the economy.
        const splitXp = Math.floor(pool / 2);
        const remainder = pool - splitXp * 2;
        const { ref: p1Ref, data: p1 } = await getUserOrThrow(tx, duel.player1Id);
        const { ref: p2Ref, data: p2 } = await getUserOrThrow(tx, duel.player2Id);
        tx.update(p1Ref, applyLevelXpDelta(p1, splitXp + remainder, new Date()));
        tx.update(p2Ref, applyLevelXpDelta(p2, splitXp, new Date()));
      } else {
        const { ref: winnerRef, data: winner } = await getUserOrThrow(tx, evaluation.winnerId);
        tx.update(winnerRef, applyLevelXpDelta(winner, pool, new Date()));
      }
    }

    tx.update(duelRef, updateData);
    return { message, isDuelFinished: evaluation.isDuelFinished, winnerId: evaluation.winnerId, winnerName: evaluation.winnerName };
  });

  logger.info(`submitDuelDay: ${uid} performed ${action} (day ${dayNumber}) on duel ${duelId}.`);
  return result;
});

interface AdminDuelActionRequest {
  duelId: string;
  action: "resolve_winner" | "cancel_with_refund" | "restore_to_active";
  winnerId?: string;
}

/**
 * Admin-only dispute resolution for duels. AdminPanel.tsx used to write
 * status/winnerId straight to /duels for this, which firestore.rules has
 * blocked outright since the player-facing B9/B10 fix (there's no isAdmin()
 * bypass on that collection) -- leaving these three actions silently broken
 * for actual admin use. Same transactional check-then-write pattern as
 * resolveDuelAction/submitDuelDay above, just gated on isAdminUser() instead
 * of duel participation.
 */
export const adminResolveDuel = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");
  if (!isAdminUser(request.auth)) {
    throw new HttpsError("permission-denied", "Ta operacja wymaga uprawnień administratora.");
  }

  const data = request.data as AdminDuelActionRequest;
  const duelId = data?.duelId;
  const action = data?.action;
  if (!duelId || !action) {
    throw new HttpsError("invalid-argument", "Brak duelId lub action.");
  }

  const duelRef = db.collection("duels").doc(duelId);

  const result = await db.runTransaction(async (tx) => {
    const duelSnap = await tx.get(duelRef);
    if (!duelSnap.exists) throw new HttpsError("not-found", "Nie znaleziono pojedynku.");
    const duel = duelSnap.data()!;
    const now = new Date();
    const nowIso = now.toISOString();

    switch (action) {
      case "resolve_winner": {
        if (duel.status === "completed") {
          throw new HttpsError("failed-precondition", "Ten pojedynek jest już zakończony.");
        }
        const winnerId = data.winnerId;
        if (!winnerId || (winnerId !== duel.player1Id && winnerId !== duel.player2Id)) {
          throw new HttpsError("invalid-argument", "winnerId musi być jednym z uczestników pojedynku.");
        }
        const winnerName = winnerId === duel.player1Id ? duel.player1Name : duel.player2Name;
        const pool = duel.xpPool || 0;

        // See the matching comment on resolveDuelAction's "surrender" --
        // an unmatched raise (proposedAddedXp) is never destroyed by any
        // finalization path, always returned to whoever proposed it.
        const pendingRaise = duel.status === "pending_ultimatum" ? (duel.proposedAddedXp || 0) : 0;
        const raiserId = duel.lastActionBy;

        const { ref: winnerRef, data: winner } = await getUserOrThrow(tx, winnerId);
        const raiserFetch = pendingRaise > 0 && raiserId && raiserId !== winnerId
          ? await getUserOrThrow(tx, raiserId)
          : null;

        if (raiserFetch) {
          tx.update(winnerRef, applyLevelXpDelta(winner, pool, now));
          tx.update(raiserFetch.ref, applyLevelXpDelta(raiserFetch.data, pendingRaise, now));
        } else {
          tx.update(winnerRef, applyLevelXpDelta(winner, pool + pendingRaise, now));
        }
        tx.update(duelRef, {
          status: "completed",
          winnerId,
          winnerName,
          disputeResolvedAt: nowIso,
          updatedAt: nowIso,
        });
        return { message: `Spór rozstrzygnięty! Zwycięzcą ogłoszono ${winnerName}, przyznano +${pool} XP.` };
      }

      case "cancel_with_refund": {
        // audit (post-merge review finding #16): the only guard used to be
        // "not already completed" -- which a "pending" duel (created via
        // createDuel, never accepted) also satisfies. createDuel sets
        // player2XpBet to the full stake at creation time even though
        // player 2 hasn't paid anything yet (that debit only happens in
        // resolveDuelAction's "accept_invite"), so calling this on a
        // pending invite refunded player 2 XP they never spent -- a free
        // windfall. Both stakes are only genuinely at risk once the duel
        // is active/disputed; a still-pending invite has its own, correct,
        // player1-only refund path already (resolveDuelAction's "cancel"),
        // callable by the challenger themselves.
        if (duel.status === "completed") {
          throw new HttpsError("failed-precondition", "Ten pojedynek jest już zakończony.");
        }
        if (duel.status !== "active" && duel.status !== "pending_ultimatum" && duel.status !== "disputed") {
          throw new HttpsError(
            "failed-precondition",
            "Ta akcja jest dostępna tylko dla aktywnych lub spornych pojedynków. Zaproszenie, które nie zostało jeszcze zaakceptowane, może anulować sam wyzywający."
          );
        }
        const p1Bet = duel.player1XpBet || 0;
        const p2Bet = duel.player2XpBet || 0;
        // See the matching comment on resolveDuelAction's "surrender" -- an
        // unmatched raise was already debited from the raiser but never
        // folded into either XpBet, so it has to be refunded on top of
        // whichever player's bet refund below matches lastActionBy.
        const pendingRaise = duel.status === "pending_ultimatum" ? (duel.proposedAddedXp || 0) : 0;

        // Firestore transactions require every read to happen before any
        // write -- both refund gets must run first, THEN both updates.
        // The previous get(p1)-write(p1)-get(p2)-write(p2) interleaving threw
        // "Firestore transactions require all reads to be executed before
        // all writes" on every real duel (both bets are non-zero for any
        // duel actually created via createDuel), making this action
        // completely non-functional in production. Caught by a new
        // integration test, not by any manual QA pass.
        const p1Refund = p1Bet > 0 ? await getUserOrThrow(tx, duel.player1Id) : null;
        const p2Refund = p2Bet > 0 ? await getUserOrThrow(tx, duel.player2Id) : null;

        if (p1Refund) {
          const extra = pendingRaise > 0 && duel.lastActionBy === duel.player1Id ? pendingRaise : 0;
          tx.update(p1Refund.ref, applyLevelXpDelta(p1Refund.data, p1Bet + extra, now));
        }
        if (p2Refund) {
          const extra = pendingRaise > 0 && duel.lastActionBy === duel.player2Id ? pendingRaise : 0;
          tx.update(p2Refund.ref, applyLevelXpDelta(p2Refund.data, p2Bet + extra, now));
        }

        tx.update(duelRef, {
          status: "completed",
          winnerId: "cancelled",
          winnerName: "Anulowano przez administratora (zwrot stawek)",
          disputeResolvedAt: nowIso,
          updatedAt: nowIso,
        });
        return { message: "Pojedynek został anulowany. Zwrócono stawki XP graczom." };
      }

      case "restore_to_active": {
        if (duel.status === "active") {
          throw new HttpsError("failed-precondition", "Ten pojedynek jest już aktywny.");
        }
        // Matches the original client behavior: does not claw back XP that a
        // prior resolution already paid out, only flips status back.
        //
        // audit (independent review, 6th audit round): a duel that finished
        // NATURALLY (via submitDuelDay's evaluateDuel) has both
        // status:"completed" AND phase:"COMPLETED" -- this only ever reset
        // `status`, leaving `phase` stuck at "COMPLETED" forever. Every
        // future submitDuelDay({action:"submit"}) call immediately throws
        // "Ten pojedynek już się zakończył." (phase === "COMPLETED" check),
        // so a duel "restored" from that state could never actually be
        // played again -- a permanently stuck zombie duel. Only reset when
        // genuinely needed (a disputed/cancelled duel's phase was never
        // "COMPLETED" to begin with, so this is a no-op for that path).
        //
        // Security/perf audit (2026-09-18): a duel restored from
        // status:"completed" (natural finish, surrender, a prior
        // resolve_winner, or a prior cancel_with_refund) had ALREADY paid
        // out its xpPool/stakes once -- restoring it to "active" without
        // touching those fields let a second surrender/resolve_winner/
        // cancel_with_refund pay the exact same amount out again, XP
        // created from nothing. A duel restored from status:"disputed"
        // never went through any of those payout paths (report_dispute only
        // fires from "active"/"pending_ultimatum"), so its pool is
        // genuinely still at stake and must NOT be touched. Zeroing the
        // payout-capable fields only on the "was completed" branch closes
        // the double-payout hole while still letting a previously-completed
        // duel become playable again (the actual, tested purpose of this
        // action) with nothing left to pay out a second time.
        const wasCompleted = duel.status === "completed";
        tx.update(duelRef, {
          status: "active",
          updatedAt: nowIso,
          ...(duel.phase === "COMPLETED" ? { phase: "ONGOING" } : {}),
          ...(wasCompleted ? { xpPool: 0, player1XpBet: 0, player2XpBet: 0, proposedAddedXp: 0 } : {}),
        });
        return { message: "Pojedynek został przywrócony do statusu aktywnego." };
      }

      default:
        throw new HttpsError("invalid-argument", `Nieznana akcja: ${action}`);
    }
  });

  logger.info(`adminResolveDuel: admin ${uid} performed ${action} on duel ${duelId}.`);
  return result;
});

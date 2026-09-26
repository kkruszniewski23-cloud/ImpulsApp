import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db, MAX_CALL_INSTANCES } from "./admin";
import { isTrialActiveForToken } from "./premium";
import {
  applyMainXp,
  applyAttributeXp,
  calculateLevelData,
  applyPeriodRollover,
  computeStreak,
  mapCategoryToAttribute,
  getWeekKey,
  getWarsawMonthKey,
  getWarsawDayKey,
  isGoldenDayForUser,
} from "./domain/xp";
import { clampRestDays } from "./domain/restDays";

interface CompleteChallengeRequest {
  challengeId: string;
  visibility?: "private" | "friends" | "public";
  mediaUrl?: string;
  mediaType?: "image" | "video";
}

/**
 * Server-side replacement for the direct Firestore batch.update() that used
 * to live in src/App.tsx's handleCompleteChallenge (audit F1: that write was
 * also silently rejected by firestore.rules for months because the rules'
 * allow-list didn't match the fields it wrote -- fixed separately in Etap 1).
 *
 * The client no longer gets to assert "I earned N XP" -- this function reads
 * the challenge that was actually assigned (users/{uid}.currentChallenge,
 * written server-... well, Admin-SDK-bypassed-rules at generation time) and
 * computes the reward from THAT, not from anything the caller sends. Fields
 * this function exclusively owns (removed from the client's firestore.rules
 * allow-list): completedCount, lastCompletedAt, streak, current_streak,
 * bodyXp/mindXp/workXp, bodyLevel/mindLevel/workLevel,
 * totalBodyXp/totalMindXp/totalWorkXp.
 *
 * xp/level/monthlyXp/weeklyXp/availableRestDays/isRestDayActive/restDayDate
 * are still nominally client-writable in the rules, because Pomodoro/focus
 * rewards (handleAwardXp) and the manual rest-day toggle (StreakCounterWidget)
 * also legitimately write them and haven't been migrated yet -- migrating
 * those, and duel XP (which shares handleAwardXp), is Milestone D.
 */
// Transition window for challenges drawn before challenge_issuance existed
// (only for accounts that have no issuance record at all yet).
const LEGACY_UNISSUED_CUTOFF_MS = Date.parse("2026-10-05T00:00:00Z");

interface IssuedChallenge {
  xp: number;
  requiredFocusMinutes: number;
  category: string;
  title: string;
}

function sanitizeIssued(src: Record<string, unknown>): IssuedChallenge {
  const num = (v: unknown, fallback: number, max: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : fallback;
  return {
    xp: num(src.xp, 50, 150),
    requiredFocusMinutes: num(src.requiredFocusMinutes, 0, 240),
    category: typeof src.category === "string" && src.category.trim() ? src.category.trim().slice(0, 50) : "Ogólne",
    title: typeof src.title === "string" && src.title.trim() ? src.title.trim().slice(0, 200) : "Wyzwanie dnia",
  };
}

// Audit round 16: any https:// URL used to be accepted as post media --
// an arbitrary external image (tracking pixel, offensive content hosted
// elsewhere) rendered in everyone's feed. Only Firebase Storage URLs now.
function isFirebaseStorageUrl(value: string): boolean {
  try {
    return new URL(value).hostname === "firebasestorage.googleapis.com";
  } catch {
    return false;
  }
}

export const completeChallenge = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Musisz być zalogowany.");
  }

  const data = request.data as CompleteChallengeRequest;
  const challengeId = data?.challengeId;
  if (!challengeId || typeof challengeId !== "string") {
    throw new HttpsError("invalid-argument", "Brak challengeId.");
  }
  // Decision after audit round 16: publishing to others requires a verified
  // email (firestore.rules' posts create does the same for client posts),
  // so an unverified account's completion post stays private.
  const requestedVisibility = data.visibility === "private" || data.visibility === "friends" ? data.visibility : "public";
  const visibility = request.auth?.token?.email_verified === true ? requestedVisibility : "private";

  // audit finding #22: mediaUrl/mediaType used to be trusted with only a
  // presence check -- any string, any length, landed straight in the post
  // doc. mediaUrl is a base64 data URL (Dashboard.tsx's compressImageAndGetURL
  // never uploads to Storage) or, if a future path ever migrates it there, a
  // Storage download URL -- either way it should look like one of those two
  // shapes and stay well under Firestore's 1 MiB total document size, with
  // headroom for the rest of the post's fields.
  const MAX_MEDIA_URL_LENGTH = 900_000;
  if (data.mediaUrl !== undefined) {
    const isPlausibleMediaUrl =
      typeof data.mediaUrl === "string" &&
      data.mediaUrl.length > 0 &&
      data.mediaUrl.length <= MAX_MEDIA_URL_LENGTH &&
      (/^data:(image|video)\//.test(data.mediaUrl) || isFirebaseStorageUrl(data.mediaUrl));
    if (!isPlausibleMediaUrl) {
      throw new HttpsError("invalid-argument", "Nieprawidłowy format lub zbyt duży rozmiar załączonych mediów.");
    }
    if (data.mediaType !== undefined && data.mediaType !== "image" && data.mediaType !== "video") {
      throw new HttpsError("invalid-argument", "Nieprawidłowy typ załączonych mediów.");
    }
  }

  const userRef = db.collection("users").doc(uid);
  const postRef = db.collection("posts").doc();

  // audit runda 10 (HIGH): the post created below never set `audience`, so
  // a "friends"-tier completion post was invisible to every real friend --
  // firestore.rules' posts `list`/`get` rule matches friends-tier reads via
  // `audience array-contains uid`, and Firestore never matches a query
  // against a field that's absent from the document at all. The author
  // still saw their own post (separate authorId branch), so this silently
  // broke "share with friends" for every challenge-completion post with no
  // error anywhere.
  //
  // The obvious-looking fix -- read `u.friends` off the user doc already
  // loaded below and use it as the audience -- would have been WRONG: that
  // field holds friend NAMES/nicknames for legacy display purposes (see
  // src/utils/friendsService.ts, src/App.tsx's resolveFriendUserIds), not
  // uids, and `audience array-contains` needs real uids to ever match
  // anything. getFriendsDuelsFeed.ts already solved this exact problem for
  // duels: the authoritative friend graph is `friend_requests` docs with
  // status=="accepted", the caller as either senderId or receiverId. Reused
  // verbatim here rather than duplicating a second, possibly-diverging
  // definition of "friend" in this file.
  //
  // Resolved before the transaction (not inside it): this data isn't
  // written by this function and a few seconds of staleness on "did a
  // friendship change register yet" is harmless, so there's no reason to
  // pay for two extra reads on every transaction retry.
  let friendUidsForAudience: string[] = [];
  if (visibility === "friends") {
    const [sentSnap, receivedSnap] = await Promise.all([
      db.collection("friend_requests").where("senderId", "==", uid).where("status", "==", "accepted").get(),
      db.collection("friend_requests").where("receiverId", "==", uid).where("status", "==", "accepted").get(),
    ]);
    const friendUids = new Set<string>();
    sentSnap.forEach((doc) => {
      const receiverId = doc.data().receiverId;
      if (typeof receiverId === "string") friendUids.add(receiverId);
    });
    receivedSnap.forEach((doc) => {
      const senderId = doc.data().senderId;
      if (typeof senderId === "string") friendUids.add(senderId);
    });
    friendUidsForAudience = Array.from(friendUids);
  }
  // Mirrors App.tsx's handleAddPost exactly: private -> only the author,
  // friends -> author + resolved friends, public -> no audience gate at all.
  const audience = visibility === "private"
    ? [uid]
    : visibility === "friends"
      ? [uid, ...friendUidsForAudience]
      : [];
  // audit (independent review, 6th audit round): the previous round's
  // MAX_CHALLENGE_BASE_XP cap only bounds how much a single call can be
  // worth -- it never limited how often this callable itself can be
  // invoked. currentChallenge is still fully client-writable content (no
  // server-side catalog to validate it against), so nothing stopped a
  // scripted client from looping updateDoc(currentChallenge: {...}) ->
  // completeChallenge -> repeat, with zero real activity, for effectively
  // unlimited XP in fixed 150-XP increments. App.tsx's own "3 draws/day"
  // limit (drawnChallengesThisDay) is UI-only and never checked here. This
  // mirrors awardRewardXp.ts's pomodoro_session daily-cap pattern (same
  // rate_limits/{uid} doc, same reasoning: a generous cap bounds the worst
  // case to a fixed amount per day instead of leaving call frequency
  // unlimited) rather than building a full server-side challenge catalog,
  // which is a larger, separate change.
  // Audit round 16: the app only ever lets a user complete ONE challenge a
  // day (App.tsx blocks picking another drawn challenge once one is done);
  // 2 leaves room for a challenge drawn before midnight and completed after
  // it, followed by that new day's own challenge.
  const MAX_CHALLENGE_COMPLETIONS_PER_DAY = 2;
  const limitRef = db.collection("rate_limits").doc(uid);
  // HIGH fix (audit round 16): currentChallenge is client-writable, so the
  // reward inputs read from it could be forged -- requiredFocusMinutes set
  // to 0 skipped the focus-lock requirement, xp was only clamped to 150, the
  // category picked which attribute got the XP, the title (unbounded) was
  // copied into a public post, and an entirely fabricated challenge could be
  // "completed". server.ts's /api/challenge/generate now records every
  // challenge it issues in challenge_issuance/{uid} (firestore.rules: no
  // client access at all); those issued values are what count here.
  const issuanceRef = db.collection("challenge_issuance").doc(uid);

  const trialActive = await isTrialActiveForToken(request.auth?.token);

  const result = await db.runTransaction(async (tx) => {
    const [userSnap, limitSnap, issuanceSnap, focusSessionsSnap] = await Promise.all([
      tx.get(userRef),
      tx.get(limitRef),
      tx.get(issuanceRef),
      tx.get(userRef.collection("focusSessions").where("challengeId", "==", challengeId).limit(100)),
    ]);
    if (!userSnap.exists) {
      throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
    }
    const u = userSnap.data() ?? {};

    const currentChallenge = u.currentChallenge;
    if (!currentChallenge || currentChallenge.id !== challengeId) {
      throw new HttpsError(
        "failed-precondition",
        "To nie jest Twoje aktualnie przypisane wyzwanie. Odśwież aplikację i spróbuj ponownie."
      );
    }
    if (currentChallenge.completed) {
      throw new HttpsError("already-exists", "To wyzwanie zostało już ukończone.");
    }

    const issued = issuanceSnap.data()?.issued?.[challengeId];
    let authoritative: IssuedChallenge;
    if (issued && typeof issued === "object") {
      if (issued.completed === true) {
        throw new HttpsError("already-exists", "To wyzwanie zostało już ukończone.");
      }
      authoritative = sanitizeIssued(issued);
    } else if (!issuanceSnap.exists && Date.now() < LEGACY_UNISSUED_CUTOFF_MS) {
      // Challenges generated before this record existed: accepted (with the
      // old clamps) only for a short transition window.
      authoritative = sanitizeIssued(currentChallenge);
    } else {
      throw new HttpsError(
        "failed-precondition",
        "Nie znaleziono tego wyzwania w rejestrze wydanych wyzwań. Wylosuj nowe wyzwanie i spróbuj ponownie."
      );
    }

    const limitData = limitSnap.data() || {};
    const todayKey = getWarsawDayKey(new Date());
    const sameDay = limitData.challengeCompletionsAwardedDay === todayKey;
    const completionsToday = sameDay ? limitData.challengeCompletionsAwardedCount || 0 : 0;
    if (completionsToday >= MAX_CHALLENGE_COMPLETIONS_PER_DAY) {
      throw new HttpsError(
        "resource-exhausted",
        "Osiągnięto dzienny limit ukończonych wyzwań. Wróć jutro po kolejne."
      );
    }

    // Focus-time-gated challenges (audit B13): focusMinutesSpent is only ever
    // written by endFocusSession, from real elapsed server time -- never
    // client-supplied -- so this check can't be satisfied by anything but a
    // genuinely completed Forest-lock session.
    //
    // HIGH fix (audit round 17): currentChallenge.focusMinutesSpent is still
    // a field on the client-writable users doc -- firestore.rules only stop
    // it from changing on the SAME challenge, so deleting currentChallenge
    // and writing it back with focusMinutesSpent: 999 passed the check with
    // no focus session at all. The minutes are now summed from the
    // server-only focusSessions records endFocusSession wrote for this
    // challenge.
    const requiredFocusMinutes = authoritative.requiredFocusMinutes;
    if (requiredFocusMinutes > 0) {
      const spentFocusMinutes = focusSessionsSnap.docs
        .filter((d) => d.data().status === "completed")
        .reduce((sum, d) => sum + (Number(d.data().elapsedMinutes) || 0), 0);
      if (spentFocusMinutes < requiredFocusMinutes) {
        throw new HttpsError(
          "failed-precondition",
          `To wyzwanie wymaga co najmniej ${requiredFocusMinutes} minut skupienia w trybie blokady (masz ${Math.round(spentFocusMinutes)} min).`
        );
      }
    }

    const now = new Date();

    // 1. Streak (Europe/Warsaw calendar days, not the caller's device clock).
    const { streak: newStreak, usedRestDay } = computeStreak(
      u.streak || 0,
      u.lastCompletedAt || null,
      !!u.isRestDayActive,
      u.restDayDate || null,
      now,
      u.restDayDates || []
    );

    // 2. Main XP/level.
    // Golden Day status is computed here, not trusted from
    // currentChallenge.isGolden/xpMultiplier -- those live on a document
    // field the client can write directly (needed for legitimate reasons,
    // like drawing a new challenge), so trusting a stored multiplier meant
    // nothing stopped someone from setting xpMultiplier to anything they
    // liked (audit B14). uid + calendar day always produces the same
    // result, so this can't be re-rolled by retrying either.
    const isPremium = u.premiumPlan === "premium" || trialActive;
    const isGoldenToday = isGoldenDayForUser(uid, getWarsawDayKey(now));
    const challengeMultiplier = isGoldenToday ? 3 : 1;
    // audit (independent review, 5th audit round): currentChallenge.xp was
    // trusted as-is here -- but currentChallenge itself IS client-writable
    // (firestore.rules' users/{userId} update rule keeps it in the owner
    // list for legitimate reasons like drawing a new challenge, and only
    // type-checks it as `is map` with a key-count cap, never a per-field
    // bound). This function's own header comment claims "the client no
    // longer gets to assert 'I earned N XP'" -- that was false: any
    // signed-in user could updateDoc their own currentChallenge.xp to an
    // arbitrary value directly (bypassing /api/challenge/generate entirely)
    // and then call this function for unlimited free XP. server.ts's own
    // calculateXpForDifficulty never returns more than 150 (expert
    // difficulty) for any legitimately-generated challenge -- clamping to
    // that same ceiling here bounds the exploit to, at most, the value a
    // genuine challenge could ever have carried, regardless of what the
    // client's own document actually contains.
    const MAX_CHALLENGE_BASE_XP = 150;
    const rawChallengeXp = authoritative.xp;
    const cappedChallengeXp = Math.max(0, Math.min(MAX_CHALLENGE_BASE_XP, rawChallengeXp));
    let baseXP = cappedChallengeXp * challengeMultiplier;
    if (isPremium) {
      baseXP = Math.ceil(baseXP * 1.1);
    }
    const bonusXP = newStreak;
    const totalAwardedXP = baseXP + bonusXP;

    const mainXp = applyMainXp(u.xp || 0, u.level || 1, totalAwardedXP);

    // 3. Attribute XP (Ciało/Umysł/Praca).
    const attribute = mapCategoryToAttribute(authoritative.category);
    const totals = {
      Ciało: u.totalBodyXp ?? u.bodyXp ?? 0,
      Umysł: u.totalMindXp ?? u.mindXp ?? 0,
      Praca: u.totalWorkXp ?? u.workXp ?? 0,
    };
    const attrResult = applyAttributeXp(totals[attribute], totalAwardedXP);
    totals[attribute] = attrResult.totalXp;

    // 4. Monthly/weekly rollover.
    const monthKey = getWarsawMonthKey(now);
    const monthly = applyPeriodRollover(u.monthlyXp || 0, u.lastXpUpdateMonth, monthKey, totalAwardedXP);
    const weekKey = getWeekKey(now);
    const weekly = applyPeriodRollover(u.weeklyXp || 0, u.lastXpUpdateWeek, weekKey, totalAwardedXP);

    // 5. Rest-day reward: +1 every 30-day streak milestone, capped by plan
    // (free: MAX_REST_DAYS_FREE, premium: MAX_REST_DAYS_PREMIUM -- see
    // domain/restDays.ts). The clamp only ever holds a stockpile back from
    // growing further; it never reduces an existing balance that's already
    // above the cap (e.g. a premium user who lapses to free keeps what they
    // already had until they spend it down, same "never claw back" spirit
    // as the habits-freeze logic in revenueCatWebhook.ts).
    const currentRestDays = u.availableRestDays !== undefined ? u.availableRestDays : 1;
    const earnedRestDay = newStreak % 30 === 0 && newStreak > (u.streak || 0);
    const newRestDays = earnedRestDay
      ? Math.max(currentRestDays, clampRestDays(currentRestDays + 1, isPremium))
      : currentRestDays;

    const nowIso = now.toISOString();
    // Overwrite with the server-computed values so what's stored/returned
    // matches what was actually awarded, regardless of what was there before.
    const completedChallenge = {
      ...currentChallenge,
      title: authoritative.title,
      category: authoritative.category,
      xp: authoritative.xp,
      requiredFocusMinutes: authoritative.requiredFocusMinutes,
      completed: true,
      completedAt: nowIso,
      isGolden: isGoldenToday,
      xpMultiplier: challengeMultiplier,
    };
    const drawnChallengesThisDay: any[] = Array.isArray(u.drawnChallengesThisDay) ? u.drawnChallengesThisDay : [];
    const updatedDrawn = drawnChallengesThisDay.map((c) => (c.id === challengeId ? completedChallenge : c));

    const userUpdate = {
      xp: mainXp.xp,
      level: mainXp.level,
      streak: newStreak,
      current_streak: newStreak,
      completedCount: (u.completedCount || 0) + 1,
      lastCompletedAt: nowIso,
      currentChallenge: completedChallenge,
      drawnChallengesThisDay: updatedDrawn,
      updatedAt: nowIso,
      monthlyXp: monthly.value,
      lastXpUpdateMonth: monthly.key,
      weeklyXp: weekly.value,
      lastXpUpdateWeek: weekly.key,
      availableRestDays: newRestDays,
      // audit (independent review, 2026-09-07): used to unconditionally
      // clear isRestDayActive/restDayDate on every completion, regardless
      // of whether the rest day was actually the thing that saved the
      // streak (`usedRestDay`, computed above). A user who activated a rest
      // day pre-emptively and then still completed on schedule (no gap to
      // bridge) had it silently voided for free. Only clear it when it was
      // genuinely consumed; otherwise leave it exactly as it was.
      ...(usedRestDay ? { isRestDayActive: false, restDayDate: "" } : {}),
      bodyXp: totals["Ciało"],
      mindXp: totals["Umysł"],
      workXp: totals["Praca"],
      // audit finding #43: was applyAttributeXp(totals[...], 0).level --
      // applyAttributeXp computes a level BEFORE and AFTER adding its amount
      // (to derive leveledUp), so calling it with 0 just to read .level ran
      // that whole before/after comparison twice for nothing.
      // calculateLevelData(totalXp).currentLevel is the direct way to get a
      // level from a cumulative XP total.
      bodyLevel: calculateLevelData(totals["Ciało"]).currentLevel,
      mindLevel: calculateLevelData(totals["Umysł"]).currentLevel,
      workLevel: calculateLevelData(totals["Praca"]).currentLevel,
      totalBodyXp: totals["Ciało"],
      totalMindXp: totals["Umysł"],
      totalWorkXp: totals["Praca"],
    };
    tx.update(userRef, userUpdate);
    tx.set(
      limitRef,
      { challengeCompletionsAwardedDay: todayKey, challengeCompletionsAwardedCount: completionsToday + 1 },
      { merge: true }
    );

    const nickname = u.nickname || u.name?.toLowerCase() || "uzytkownik";
    const post = {
      authorId: uid,
      authorName: u.name || "Użytkownik",
      authorNickname: nickname,
      authorLevel: mainXp.level,
      content: `${nickname} właśnie wykonał swoje zadanie! "${authoritative.title}"`,
      category: authoritative.category,
      likes: 0,
      commentsCount: 0,
      comments: [],
      visibility,
      audience,
      createdAt: nowIso,
      reactions: { like: [], great: [], how: [], exaggeration: [] },
      xpGained: totalAwardedXP,
      ...(data.mediaUrl ? { mediaUrl: data.mediaUrl, mediaType: data.mediaType || "image" } : {}),
    };
    tx.set(postRef, post);
    if (issuanceSnap.exists) {
      tx.set(issuanceRef, { issued: { [challengeId]: { completed: true, completedAt: nowIso } } }, { merge: true });
    }

    // audit (independent review, 4th audit round): completion history used
    // to exist only as a client-side localStorage array (App.tsx's
    // `history` state, never synced to Firestore) -- src/domain/badges.ts's
    // time-of-day/day-of-week badge conditions (b_szybki_start,
    // b_srodek_tygodnia, b_punktualny, s_przed_switem, g_nocny_cien) had no
    // server-queryable source of truth at all, so awardBadgeUnlocks could
    // only ever trust the client's own claim that one of them had unlocked.
    // This per-completion record (server clock, Admin-SDK-only, never
    // client-writable) is what awardBadgeUnlocks now queries instead.
    tx.set(userRef.collection("history").doc(), { completedAt: nowIso });

    return {
      xp: mainXp.xp,
      level: mainXp.level,
      leveledUp: mainXp.leveledUp,
      streak: newStreak,
      completedCount: userUpdate.completedCount,
      monthlyXp: monthly.value,
      weeklyXp: weekly.value,
      availableRestDays: newRestDays,
      earnedRestDay,
      bodyXp: totals["Ciało"],
      mindXp: totals["Umysł"],
      workXp: totals["Praca"],
      bodyLevel: userUpdate.bodyLevel,
      mindLevel: userUpdate.mindLevel,
      workLevel: userUpdate.workLevel,
      attributeLeveledUp: attrResult.leveledUp,
      leveledUpAttributeName: attrResult.leveledUp ? attribute : null,
      totalAwardedXP,
      postId: postRef.id,
      post,
    };
  });

  logger.info(`completeChallenge: ${uid} completed ${challengeId}, +${result.totalAwardedXP} XP.`);
  return result;
});

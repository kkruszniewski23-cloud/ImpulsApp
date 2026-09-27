import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db, authAdmin, MAX_CALL_INSTANCES_EXPENSIVE_READ } from "./admin";
import { applyXpDelta, toTotalXp, getWarsawDayKey, getWarsawDayOfWeek, getWarsawHour, XpFieldUpdate } from "./domain/xp";
import { BADGE_XP_BONUS } from "./domain/badgeCatalog";

interface ClientBadge {
  id: string;
  unlockedAt?: string;
  [key: string]: unknown;
}

interface AwardBadgeUnlocksRequest {
  badges: ClientBadge[];
}

const MAX_PROPOSED_BADGES = 100; // generous headroom over the real ~25-badge catalog
const MAX_HISTORY_ENTRIES = 3650; // ~10 years of one-completion-per-day, generous headroom
const MAX_OWN_POSTS = 5000; // generous headroom over any realistic per-user post count

// Security/perf audit (2026-09-18): every badge id whose verification in
// computeServerVerifiedUnlocks depends on historyCompletedAts/hasImagePost/
// ownPostStats below -- i.e. the ids that actually need historyQuery/
// hasImagePostQuery/ownPostStatsQuery to run at all. Kept as an explicit
// list (not derived) so it stays a visible, deliberate decision next to
// computeServerVerifiedUnlocks itself -- if a future badge condition starts
// reading one of those three inputs, it belongs in this set too.
const HISTORY_OR_POST_BACKED_BADGE_IDS = new Set([
  "b_szybki_start", "b_srodek_tygodnia", "b_punktualny", "s_przed_switem", "g_nocny_cien",
  "s_fotoreporter", "g_goracy_wpis", "p_ulubieniec_tlumow", "d_wielki_wplyw",
]);

// Audit round 18: the client's badge objects used to be stored as-is
// (`{...badge}`) in the PUBLIC users/{uid} document -- any extra field, and
// title/description strings of any length, so one call could inflate the
// document towards Firestore's 1 MiB limit (paid for by every leaderboard
// read of that user) or plant arbitrary text as a badge title. Only the
// display fields the app actually renders are kept, type-checked and
// length-capped; xpBonus always comes from the server catalog.
const BADGE_TIERS = new Set(["Bronze", "Silver", "Gold", "Platinum", "Diamond"]);
const MAX_BADGE_TITLE_LENGTH = 60;
const MAX_BADGE_DESCRIPTION_LENGTH = 200;
const MAX_BADGE_ICON_LENGTH = 40;

function isCatalogBadgeId(id: unknown): id is string {
  return typeof id === "string" && Object.prototype.hasOwnProperty.call(BADGE_XP_BONUS, id);
}

function boundedString(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

export function sanitizeBadge(badge: ClientBadge, id: string, unlockedAt?: string): ClientBadge {
  return {
    id,
    title: boundedString(badge.title, MAX_BADGE_TITLE_LENGTH),
    description: boundedString(badge.description, MAX_BADGE_DESCRIPTION_LENGTH),
    tier: typeof badge.tier === "string" && BADGE_TIERS.has(badge.tier) ? badge.tier : "Bronze",
    icon: boundedString(badge.icon, MAX_BADGE_ICON_LENGTH),
    xpBonus: BADGE_XP_BONUS[id],
    ...(unlockedAt ? { unlockedAt } : {}),
  };
}

interface OwnPostStatsShape {
  reactions?: Record<string, unknown>;
  commentsCount?: number;
}

function sumReactions(post: OwnPostStatsShape): number {
  return Object.values(post.reactions || {}).reduce(
    (sum: number, arr) => sum + (Array.isArray(arr) ? arr.length : 0),
    0
  );
}

/**
 * Independent, server-side re-derivation of which badge ids' unlock
 * conditions are ACTUALLY satisfied right now, using only data this
 * function itself fetched from Firestore/the user's own Admin-SDK-owned
 * fields -- never the client's own claim. Mirrors src/domain/badges.ts's
 * condition logic (audit: independent review, 4th audit round -- see that
 * file's own history for why the client-only version can't be trusted for
 * anything that pays out XP).
 *
 * b_pierwsze_slowo (comments given >= 1) is deliberately absent: comments
 * are appended by the client directly to posts.comments via arrayUnion
 * (firestore.rules' isValidFeedPost), not through a Cloud Function, so
 * there's no Admin-SDK checkpoint today that could verify "this user wrote
 * a comment" independently of trusting the client. Moving comment-adding
 * through a callable (mirroring awardReactionXp) would close this, but is a
 * larger, separate change for a single 50 XP badge -- until then, this
 * function simply never awards it (client can still show it as unlocked
 * cosmetically; see the `else if` branch below), rather than trusting an
 * unverifiable claim.
 */
function computeServerVerifiedUnlocks(params: {
  userData: FirebaseFirestore.DocumentData;
  historyCompletedAts: string[];
  hasImagePost: boolean;
  ownPostStats: OwnPostStatsShape[];
  reactionsGivenCount: number;
  reactedAuthorsCount: number;
  accountCreatedAt?: string;
}): Set<string> {
  const { userData, historyCompletedAts, hasImagePost, ownPostStats, reactionsGivenCount, reactedAuthorsCount } = params;
  const streak = userData.streak || 0;
  const completedCount = userData.completedCount || 0;
  const cumulativeXp = toTotalXp(userData.level || 1, userData.xp || 0);
  // Decision after audit round 16: users.created_at was client-writable, so
  // b_szybki_start ("completed on the day you registered") could be spoofed
  // by moving it. Firebase Auth's own account creation time is used instead.
  const createdAtStr: string | undefined = params.accountCreatedAt;

  const verified = new Set<string>();

  // Stats-only: streak/completedCount/level/xp are exclusively written by
  // Admin-SDK Cloud Functions (completeChallenge, awardRewardXp,
  // awardReactionXp, this function itself) -- trustworthy as-is.
  if (streak >= 3) verified.add("b_odkrywca");
  if (streak >= 14) verified.add("s_stabilny_krok");
  if (streak >= 1 && completedCount >= 8) verified.add("s_wielki_powrot");
  if (streak >= 60) verified.add("g_sila_nawykow");
  if (completedCount >= 50) verified.add("g_lowca_wyzwan");
  if (streak >= 180) verified.add("p_pol_roku_skupienia");
  if (cumulativeXp >= 50000) verified.add("p_weteran_xp");
  if (completedCount >= 200) verified.add("p_maratonczyk");
  if (streak >= 30) verified.add("p_zawsze_na_czas");
  if (streak >= 500) verified.add("d_wladca_czasu");
  if (cumulativeXp >= 250000) verified.add("d_gora_olimp");
  if (completedCount >= 500) verified.add("d_panteon_impulsu");

  // History-based (Warsaw calendar, from completeChallenge.ts's server-side
  // history subcollection -- only completions recorded AFTER that write
  // shipped are queryable here, so a genuinely-earning long-time user may
  // need one more qualifying completion post-migration before these unlock).
  if (
    createdAtStr &&
    historyCompletedAts.some((d) => getWarsawDayKey(new Date(d)) === getWarsawDayKey(new Date(createdAtStr)))
  ) {
    verified.add("b_szybki_start");
  }
  if (historyCompletedAts.some((d) => getWarsawDayOfWeek(new Date(d)) === 3)) verified.add("b_srodek_tygodnia");
  if (historyCompletedAts.some((d) => getWarsawHour(new Date(d)) === 12)) verified.add("b_punktualny");
  if (historyCompletedAts.some((d) => getWarsawHour(new Date(d)) < 6)) verified.add("s_przed_switem");
  const lateNightCount = historyCompletedAts.filter((d) => {
    const h = getWarsawHour(new Date(d));
    return h >= 22 || h < 2;
  }).length;
  if (lateNightCount >= 10) verified.add("g_nocny_cien");

  // Own-post-based. s_fotoreporter is a cheap existence-only query (see
  // hasImagePostQuery below); the rest need real per-post reaction/comment
  // counts, fetched via a projection query that never pulls mediaUrl (can be
  // up to ~900,000 chars of base64 per post -- see completeChallenge.ts's
  // MAX_MEDIA_URL_LENGTH) or the full `comments` array.
  if (hasImagePost) verified.add("s_fotoreporter");
  if (ownPostStats.some((p) => sumReactions(p) + (p.commentsCount || 0) > 20)) verified.add("g_goracy_wpis");
  if (ownPostStats.some((p) => sumReactions(p) >= 100)) verified.add("p_ulubieniec_tlumow");
  const totalReactionsReceived = ownPostStats.reduce((acc, p) => acc + sumReactions(p), 0);
  if (totalReactionsReceived >= 5000) verified.add("d_wielki_wplyw");

  // Reactions-given: server-maintained counters, see awardReactionXp.ts's
  // users/{uid}/private/badgeProgress doc (only counts reactions given
  // AFTER that tracking shipped, same caveat as the history-based badges).
  if (reactionsGivenCount >= 100) verified.add("g_hojny_darczynca");
  if (reactionsGivenCount >= 5000) verified.add("d_serce_spolecznosci");
  if (reactedAuthorsCount >= 5) verified.add("s_lodolamacz");

  return verified;
}

/**
 * App.tsx's "unified automatic badge monitoring" effect used to write
 * {xp, level, badges} straight to Firestore via updateDoc once
 * checkBadgeUnlocks (src/domain/badges.ts, pure but client-side) decided a
 * badge had newly unlocked. firestore.rules only type-checked xp/level, with
 * no upper bound, so removing them from the client-writable field list
 * (post-merge review finding #3) would otherwise have silently broken badge
 * XP bonuses entirely -- this Cloud Function is what that write now goes
 * through instead.
 *
 * audit (independent review, 4th audit round): this used to ONLY guarantee
 * that a given badge id could be awarded at most once ever, at its fixed
 * catalog XP value -- it never re-verified *why* the badge unlocked, so any
 * signed-in user could call this directly with all ~25 badge ids and
 * unlockedAt set, and free-ride the app's entire badge XP pool (~18,500 XP)
 * with zero corresponding activity. computeServerVerifiedUnlocks above now
 * independently re-derives, from data this function fetched itself, which
 * ids are ACTUALLY unlocked right now; only ids that are both in that set
 * AND claimed unlocked by the client ever get awarded or ledgered.
 *
 * audit (post-merge review finding #6, unchanged): the "once ever" part is
 * checked against `xpAwardedBadgeIds` -- a separate, server-owned,
 * append-only ledger the client never sees or sends -- so neither omitting
 * nor duplicating an id in the client's `badges` payload can replay a
 * reward. The `badges` array itself is still written for display purposes,
 * but reconstructed from the server's own existing entries plus only the
 * ids this call's ledger+verification checks actually approved -- an id the
 * client invents, one that fails server verification, or an
 * already-recorded unlock's unlockedAt/cosmetic fields the client tries to
 * alter are all dropped rather than persisted with the client's own claimed
 * unlockedAt (a failed-verification id is still stored, but as an explicitly
 * locked placeholder -- otherwise a fabricated claim for an unverifiable id
 * would still leave a fake "achieved" entry in the publicly displayed
 * badges array even though no XP was granted for it).
 *
 * memory/timeoutSeconds raised (independent review, 5th audit round): this
 * reads up to MAX_HISTORY_ENTRIES + MAX_OWN_POSTS documents per call, the
 * same order of magnitude leagues.ts/migratePii.ts/streakReminders.ts
 * already needed the same override for.
 */
export const awardBadgeUnlocks = onCall({ memory: "512MiB", timeoutSeconds: 120, maxInstances: MAX_CALL_INSTANCES_EXPENSIVE_READ }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const proposedBadges = (request.data as AwardBadgeUnlocksRequest)?.badges;
  if (!Array.isArray(proposedBadges)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowa lista odznak.");
  }
  if (proposedBadges.length > MAX_PROPOSED_BADGES) {
    throw new HttpsError("invalid-argument", "Zbyt wiele odznak w jednym żądaniu.");
  }

  const userRef = db.collection("users").doc(uid);
  const badgeProgressRef = userRef.collection("private").doc("badgeProgress");
  // audit (5th audit round): was .orderBy("completedAt","desc") -- b_szybki_start
  // needs proof of a completion on the account-CREATION day, the OLDEST
  // relevant entry. Descending order + a limit silently drops exactly that
  // entry once a user passes MAX_HISTORY_ENTRIES total completions, making
  // the badge permanently unverifiable for long-time users even though it
  // was genuinely earned. Ascending keeps the oldest entries instead; the
  // other (order-independent) conditions below are unaffected either way.
  const historyQuery = userRef.collection("history").orderBy("completedAt", "asc").limit(MAX_HISTORY_ENTRIES);
  // audit (5th audit round): was a single query fetching FULL post documents
  // (up to MAX_OWN_POSTS of them) just to check a handful of small fields --
  // posts can carry a base64 mediaUrl up to ~900,000 chars (completeChallenge.ts's
  // MAX_MEDIA_URL_LENGTH), so a user with a few hundred photo posts could
  // push a single call's fetched payload well past this function's memory
  // budget. Split into two projection queries that never pull mediaUrl's
  // actual value or the `comments` array: an existence-only check for
  // s_fotoreporter (mediaType is only ever set alongside mediaUrl -- see
  // completeChallenge.ts -- so this is equivalent without ever reading the
  // media itself), and a {reactions, commentsCount}-only projection for the
  // reaction-sum-based badges.
  const hasImagePostQuery = db
    .collection("posts")
    .where("authorId", "==", uid)
    .where("mediaType", "==", "image")
    .limit(1)
    .select();
  const ownPostStatsQuery = db
    .collection("posts")
    .where("authorId", "==", uid)
    .select("reactions", "commentsCount")
    .limit(MAX_OWN_POSTS);

  // Security/perf audit (2026-09-18, round 13): historyQuery/hasImagePostQuery/
  // ownPostStatsQuery together can read up to MAX_HISTORY_ENTRIES + MAX_OWN_POSTS
  // (8650) documents. They used to run INSIDE db.runTransaction below -- fine
  // for a single attempt, but userRef is the same document completeChallenge.ts,
  // awardRewardXp.ts and awardReactionXp.ts (via authorRef) all write in their
  // own transactions, so a collision here didn't just retry a cheap write, it
  // re-ran the entire 8650-document read phase from scratch, multiplying cost
  // 2-6x at scale for exactly the veteran/highly-active accounts most likely to
  // trigger this call AND collide with another writer. None of these three
  // queries are written by this function (or by anything else -- history/posts
  // are append-only from this function's point of view), so -- mirroring
  // completeChallenge.ts's friend_requests resolution above -- they're resolved
  // here as plain reads, before any transaction, and never retried.
  //
  // Consequence: verifiedUnlocks below is computed from a snapshot of userData/
  // badgeProgress that predates the transaction by however long these reads
  // take. That's harmless for every condition here: they're either monotonic
  // one-time achievements (once truly earned, BADGE_XP_BONUS pays it out
  // exactly once via the xpAwardedBadgeIds ledger re-checked fresh inside the
  // transaction below -- staleness can only delay an award to the next call,
  // never duplicate or fabricate one) or, for streak specifically, a rare
  // downward race (streak resets mid-call) that at worst credits a badge a few
  // hundred milliseconds after the streak that earned it actually broke --
  // the same tolerance completeChallenge.ts already accepts for friendship
  // staleness, and not exploitable for XP beyond a single legitimate badge's
  // fixed catalog value.
  const [userSnapPre, badgeProgressSnapPre] = await Promise.all([userRef.get(), badgeProgressRef.get()]);
  if (!userSnapPre.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
  const userDataPre = userSnapPre.data()!;
  const awardedIdsPre: string[] = Array.isArray(userDataPre.xpAwardedBadgeIds) ? userDataPre.xpAwardedBadgeIds : [];
  const alreadyAwardedPre = new Set(awardedIdsPre);

  const badgeProgressPre = badgeProgressSnapPre.data() || {};
  const reactionsGivenCount = typeof badgeProgressPre.reactionsGivenCount === "number" ? badgeProgressPre.reactionsGivenCount : 0;
  const reactedAuthorsCount = Array.isArray(badgeProgressPre.reactedAuthorIds) ? badgeProgressPre.reactedAuthorIds.length : 0;

  const needsHistoryOrPostData = proposedBadges.some(
    (b) => typeof b?.id === "string" && HISTORY_OR_POST_BACKED_BADGE_IDS.has(b.id) && !alreadyAwardedPre.has(b.id)
  );
  const [historySnap, hasImagePostSnap, ownPostStatsSnap] = needsHistoryOrPostData
    ? await Promise.all([historyQuery.get(), hasImagePostQuery.get(), ownPostStatsQuery.get()])
    : [null, null, null];
  const historyCompletedAts = historySnap
    ? historySnap.docs.map((d) => d.data().completedAt).filter((v): v is string => typeof v === "string")
    : [];
  const ownPostStats: OwnPostStatsShape[] = ownPostStatsSnap ? ownPostStatsSnap.docs.map((d) => d.data() as OwnPostStatsShape) : [];
  const hasImagePost = hasImagePostSnap ? !hasImagePostSnap.empty : false;

  let accountCreatedAt: string | undefined;
  try {
    const creationTime = (await authAdmin.getUser(uid)).metadata.creationTime;
    accountCreatedAt = creationTime ? new Date(creationTime).toISOString() : undefined;
  } catch (err) {
    logger.warn(`awardBadgeUnlocks: could not read Auth creation time for ${uid}.`, err);
  }

  const verifiedUnlocks = computeServerVerifiedUnlocks({
    accountCreatedAt,
    userData: userDataPre,
    historyCompletedAts,
    hasImagePost,
    ownPostStats,
    reactionsGivenCount,
    reactedAuthorsCount,
  });

  const result = await db.runTransaction(async (tx) => {
    // Cheap, single-doc read -- the only one left inside the transaction, so
    // a collision with completeChallenge/awardRewardXp/awardReactionXp now
    // costs one ordinary optimistic-concurrency retry, not a re-scan of up to
    // 8650 documents. alreadyAwarded is re-derived from THIS fresh read (not
    // alreadyAwardedPre above) -- that's what actually prevents a double
    // award, independent of how stale verifiedUnlocks is.
    const snap = await tx.get(userRef);
    if (!snap.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
    const userData = snap.data()!;
    const currentBadges: ClientBadge[] = userData.badges || [];
    const existingById = new Map(currentBadges.map((b) => [b.id, b]));
    const awardedIds: string[] = Array.isArray(userData.xpAwardedBadgeIds) ? userData.xpAwardedBadgeIds : [];
    const alreadyAwarded = new Set(awardedIds);

    // Dedupe by id within this single request (first occurrence wins) so a
    // repeated id in one payload can't count toward extraXpEarned more than
    // once -- membership in `alreadyAwarded` (checked once per unique id
    // below, then immediately added to a local copy) is what actually
    // prevents a repeat, this dedupe just avoids doing the same valid award
    // twice in one pass.
    const seenIds = new Set<string>();
    const nowIso = new Date().toISOString();
    let extraXpEarned = 0;
    const newlyAwardedIds: string[] = [];

    for (const badge of proposedBadges) {
      const id = isCatalogBadgeId(badge?.id) ? badge.id : null;
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      if (alreadyAwarded.has(id)) continue; // real ledger check -- not the client's own badges array

      if (badge.unlockedAt && verifiedUnlocks.has(id)) {
        extraXpEarned += BADGE_XP_BONUS[id];
        newlyAwardedIds.push(id);
        alreadyAwarded.add(id); // guards against the same id appearing again later in this same array
        // Server-forced unlockedAt (not the client's claimed timestamp) so a
        // fabricated past date can't be used to game any date-based display
        // (e.g. "earned this badge before anyone else"). Title/description/
        // tier/icon still come from the client -- no server copy of that
        // purely cosmetic catalog exists (see badgeCatalog.ts's own
        // comment), and none of it affects XP.
        existingById.set(id, sanitizeBadge(badge, id, nowIso));
      } else if (!existingById.has(id)) {
        // Not (yet) server-verified as unlocked: stored as an explicitly
        // locked placeholder regardless of what unlockedAt the client sent,
        // so a fabricated claim for an id that fails verification (or one
        // this function can't verify at all, like b_pierwsze_slowo) can't
        // leave a fake "achieved" entry sitting in the publicly displayed
        // badges array with no XP behind it.
        existingById.set(id, sanitizeBadge(badge, id));
      }
      // An id already present in existingById that isn't a new unlock is
      // left untouched: the client's copy of an already-recorded entry
      // (cosmetic fields, or an attempt to alter unlockedAt) is ignored.
    }

    // Entries stored before round 18 may still carry oversized/extra
    // fields or non-catalog ids -- normalized on this write too.
    const finalBadges = Array.from(existingById.values())
      .filter((b) => isCatalogBadgeId(b.id))
      .map((b) => sanitizeBadge(b, b.id, typeof b.unlockedAt === "string" ? b.unlockedAt : undefined));
    const xpUpdate: Partial<XpFieldUpdate> = extraXpEarned > 0 ? applyXpDelta(userData, extraXpEarned, new Date()) : {};
    const update = {
      badges: finalBadges,
      xpAwardedBadgeIds: [...awardedIds, ...newlyAwardedIds],
      ...xpUpdate,
      updatedAt: nowIso,
    };
    tx.update(userRef, update);
    // audit (5th audit round): used to spread only `...update` into the
    // response, so xp/level/monthlyXp/weeklyXp were entirely ABSENT from the
    // response whenever extraXpEarned was 0 (e.g. every call that only
    // proposes b_pierwsze_slowo, which never verifies). App.tsx's caller
    // unconditionally does `setStats(prev => ({...prev, xp: result.xp,
    // level: result.level, ...}))` with no `??` fallback on xp/level (unlike
    // monthlyXp/weeklyXp, which already had one) -- xp/level in local state
    // became `undefined`, rendering "undefined XP" and a NaN% progress bar
    // until an unrelated users/{uid} listener update happened to repair it.
    // Falling back to the pre-call values here keeps the response always
    // internally consistent, whether or not this call itself changed them.
    return {
      ...update,
      xp: xpUpdate.xp ?? (userData.xp || 0),
      level: xpUpdate.level ?? (userData.level || 1),
      monthlyXp: xpUpdate.monthlyXp ?? (userData.monthlyXp || 0),
      lastXpUpdateMonth: xpUpdate.lastXpUpdateMonth ?? (userData.lastXpUpdateMonth || ""),
      weeklyXp: xpUpdate.weeklyXp ?? (userData.weeklyXp || 0),
      lastXpUpdateWeek: xpUpdate.lastXpUpdateWeek ?? (userData.lastXpUpdateWeek || ""),
      extraXpEarned,
    };
  });

  logger.info(`awardBadgeUnlocks: ${uid} awarded ${result.extraXpEarned} XP for badge unlocks.`);
  return result;
});

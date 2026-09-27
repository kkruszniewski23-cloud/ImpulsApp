import { db } from "./admin";
import { applyLevelXpDelta } from "./domain/xp";

const ACTIVE_DUEL_STATUSES = new Set(["pending", "active", "pending_ultimatum", "disputed"]);

/**
 * Shared by deleteUserAccount.ts and banUser.ts (security/perf audit round
 * 15 -- extracted here so banUser.ts could reuse it): resolves every
 * active/pending duel a user who can no longer authenticate is part of.
 *
 * Originally written for account deletion (independent review, 2026-09-07):
 * leaving such a duel untouched left the OTHER participant permanently
 * stuck -- no one can ever authenticate as the unavailable party again to
 * approve/reject a submission or accept/decline an ultimatum, and every
 * payout path in duelActions.ts (submitDuelDay, surrender,
 * adminResolveDuel) reads BOTH participants' user docs via getUserOrThrow,
 * so once one can never act again the whole transaction stays stuck for the
 * survivor too, whose only escape is filing a dispute and waiting on an
 * admin. A banned account (Auth account disabled + refresh tokens revoked,
 * and there is no unbanUser anywhere in this codebase -- bans are
 * effectively permanent) is the exact same "can never authenticate again"
 * state as a deleted one, so it needs the same automatic, immediate
 * resolution rather than leaving the survivor to notice and file a dispute.
 *
 * `reason` only changes the Polish wording left on the duel record for the
 * survivor to see -- a banned account's duels must not claim the account
 * was deleted, and vice versa.
 *
 * Queries by a single equality field only (no composite index needed) and
 * filters status in memory -- this runs once per account deletion/ban, not
 * on a hot path.
 */
export async function resolveDuelsForUnavailableUser(uid: string, reason: "deleted" | "banned"): Promise<void> {
  const labels = reason === "deleted"
    ? { solo: "Anulowano (konto usunięte)", withSurvivor: "Anulowano (drugi gracz usunął konto)" }
    : { solo: "Anulowano (konto zbanowane)", withSurvivor: "Anulowano (drugi gracz został zbanowany)" };

  const [asP1, asP2] = await Promise.all([
    db.collection("duels").where("player1Id", "==", uid).get(),
    db.collection("duels").where("player2Id", "==", uid).get(),
  ]);
  const duelRefs = [...asP1.docs, ...asP2.docs]
    .filter((d) => ACTIVE_DUEL_STATUSES.has(d.data().status))
    .map((d) => d.ref);

  for (const duelRef of duelRefs) {
    await db.runTransaction(async (tx) => {
      const duelSnap = await tx.get(duelRef);
      if (!duelSnap.exists) return; // deleted/resolved concurrently
      const duel = duelSnap.data()!;
      if (!ACTIVE_DUEL_STATUSES.has(duel.status)) return; // already finalized since the query above

      const isP1 = duel.player1Id === uid;
      const survivorId: string | undefined = isP1 ? duel.player2Id : duel.player1Id;
      const nowIso = new Date().toISOString();

      if (!survivorId) {
        tx.update(duelRef, { status: "completed", winnerId: "cancelled", winnerName: labels.solo, updatedAt: nowIso });
        return;
      }

      // Give the survivor back their OWN bet -- not the unavailable user's,
      // which is moot since that account can't act regardless. A still-
      // "pending" (never accepted) invite is the one exception: only
      // player1's bet was actually debited at creation time (accept_invite
      // is what debits player2), so if the unavailable user was player1,
      // player2 never paid anything and gets nothing back here.
      let refund = isP1 ? (duel.player2XpBet || 0) : (duel.player1XpBet || 0);
      if (duel.status === "pending" && isP1) {
        refund = 0;
      }
      // An unmatched raise the survivor themselves proposed was already
      // debited from them and never folded into either XpBet above --
      // same treatment as resolveDuelAction's surrender/adminResolveDuel.
      if (duel.status === "pending_ultimatum" && duel.lastActionBy === survivorId) {
        refund += duel.proposedAddedXp || 0;
      }

      if (refund > 0) {
        const survivorRef = db.collection("users").doc(survivorId);
        const survivorSnap = await tx.get(survivorRef);
        if (survivorSnap.exists) {
          // Audit round 18: a stake refund returns XP the player already had,
          // so -- like every other duel XP movement (duelActions.ts) -- it
          // must not count as newly earned weekly/monthly ranking XP.
          tx.update(survivorRef, applyLevelXpDelta(survivorSnap.data()!, refund, new Date()));
        }
      }
      tx.update(duelRef, {
        status: "completed",
        winnerId: "cancelled",
        winnerName: labels.withSurvivor,
        updatedAt: nowIso,
      });
    });
  }
}

import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions";
import { db, storageBucket } from "./admin";
import { shouldDeleteAvatar, shouldDeleteDuelProof, duelIdFromProofPath, ProofDuelInfo } from "./domain/storageCleanup";

// Decision after audit round 16: see domain/storageCleanup.ts. Bounded per
// run (pages x page size) so a huge backlog is worked off over several days
// instead of risking the function timeout.
const PAGE_SIZE = 500;
const MAX_PAGES_PER_PREFIX = 10;

type BucketFile = { name: string; metadata: { timeCreated?: string }; delete: () => Promise<unknown> };

async function forEachFile(prefix: string, visit: (files: BucketFile[]) => Promise<void>): Promise<void> {
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES_PER_PREFIX; page++) {
    const [files, nextQuery] = await storageBucket.getFiles({ prefix, maxResults: PAGE_SIZE, autoPaginate: false, pageToken });
    await visit(files as unknown as BucketFile[]);
    pageToken = (nextQuery as { pageToken?: string } | null)?.pageToken;
    if (!pageToken) break;
  }
}

function createdMsOf(file: BucketFile): number {
  const t = file.metadata?.timeCreated ? Date.parse(file.metadata.timeCreated) : NaN;
  return Number.isFinite(t) ? t : Date.now(); // unknown age -> treated as fresh (kept)
}

export async function cleanupStorage(nowMs: number = Date.now()): Promise<{ avatars: number; proofs: number }> {
  let avatars = 0;
  let proofs = 0;

  const avatarUrlsByUid = new Map<string, string[]>();
  await forEachFile("avatars/", async (files) => {
    for (const file of files) {
      const uid = file.name.split("/")[1];
      if (!uid) continue;
      if (!avatarUrlsByUid.has(uid)) {
        const snap = await db.collection("users").doc(uid).get();
        const d = snap.data() || {};
        avatarUrlsByUid.set(uid, [d.avatarUrl, d.photoURL, d.photoUrl].filter((u): u is string => typeof u === "string"));
      }
      if (shouldDeleteAvatar({ filePath: file.name, createdMs: createdMsOf(file), nowMs, currentAvatarUrls: avatarUrlsByUid.get(uid)! })) {
        await file.delete().catch((err) => logger.warn(`cleanupStorage: failed to delete ${file.name}`, err));
        avatars++;
      }
    }
  });

  const duelCache = new Map<string, ProofDuelInfo | null>();
  await forEachFile("duel-proofs/", async (files) => {
    for (const file of files) {
      const duelId = duelIdFromProofPath(file.name);
      if (!duelId) continue;
      if (!duelCache.has(duelId)) {
        const snap = await db.collection("duels").doc(duelId).get();
        if (!snap.exists) {
          duelCache.set(duelId, null);
        } else {
          const d = snap.data()!;
          const logs = [...(Array.isArray(d.player1DailyLogs) ? d.player1DailyLogs : []), ...(Array.isArray(d.player2DailyLogs) ? d.player2DailyLogs : [])];
          duelCache.set(duelId, {
            status: d.status,
            updatedAt: d.updatedAt,
            referencedUrls: logs.map((l: { proofUrl?: unknown }) => l?.proofUrl).filter((u): u is string => typeof u === "string"),
          });
        }
      }
      if (shouldDeleteDuelProof({ filePath: file.name, createdMs: createdMsOf(file), nowMs, duel: duelCache.get(duelId)! })) {
        await file.delete().catch((err) => logger.warn(`cleanupStorage: failed to delete ${file.name}`, err));
        proofs++;
      }
    }
  });

  return { avatars, proofs };
}

export const cleanupStorageOrphans = onSchedule(
  { schedule: "15 4 * * *", timeZone: "Europe/Warsaw", memory: "512MiB", timeoutSeconds: 540 },
  async () => {
    const { avatars, proofs } = await cleanupStorage();
    logger.info(`cleanupStorageOrphans: deleted ${avatars} old avatar file(s) and ${proofs} duel proof file(s).`);
  }
);

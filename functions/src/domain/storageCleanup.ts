// Decision after audit round 16: storage.rules bound each upload's size/type
// and rate, but not how many files an account accumulates over time --
// replaced avatars and duel proofs were never deleted. These pure rules
// decide what the daily cleanupStorageOrphans job may delete.

const DAY_MS = 24 * 60 * 60 * 1000;
// Fresh uploads may not be referenced yet (the Firestore write that points
// at them lands right after the upload), so nothing this young is touched.
export const UPLOAD_GRACE_MS = DAY_MS;
// Unsubmitted/replaced proofs of a still-running duel.
export const UNREFERENCED_PROOF_RETENTION_MS = 7 * DAY_MS;
// Proofs of a finished duel stay viewable this long after it ends.
export const COMPLETED_DUEL_PROOF_RETENTION_MS = 30 * DAY_MS;

/** An avatar file is kept only while it is the user's current avatar. */
export function shouldDeleteAvatar(params: {
  filePath: string;
  createdMs: number;
  nowMs: number;
  currentAvatarUrls: string[];
}): boolean {
  if (params.nowMs - params.createdMs < UPLOAD_GRACE_MS) return false;
  const encoded = encodeURIComponent(params.filePath);
  return !params.currentAvatarUrls.some((url) => typeof url === "string" && (url.includes(encoded) || url.includes(params.filePath)));
}

/** duel-proofs/{uid}/{duelId}-{day}-{timestamp}.jpg -> duelId */
export function duelIdFromProofPath(filePath: string): string | null {
  const fileName = filePath.split("/").pop() || "";
  const duelId = fileName.split("-")[0];
  return duelId && /^[A-Za-z0-9_]+$/.test(duelId) ? duelId : null;
}

export interface ProofDuelInfo {
  status?: unknown;
  updatedAt?: unknown;
  referencedUrls: string[];
}

export function shouldDeleteDuelProof(params: {
  filePath: string;
  createdMs: number;
  nowMs: number;
  duel: ProofDuelInfo | null;
}): boolean {
  const { filePath, createdMs, nowMs, duel } = params;
  const age = nowMs - createdMs;
  if (age < UPLOAD_GRACE_MS) return false;
  if (!duel) return true; // duel deleted -- nothing can show this file any more
  if (duel.status === "completed") {
    const endedMs = typeof duel.updatedAt === "string" ? new Date(duel.updatedAt).getTime() : NaN;
    return Number.isFinite(endedMs) && nowMs - endedMs > COMPLETED_DUEL_PROOF_RETENTION_MS;
  }
  const encoded = encodeURIComponent(filePath);
  const referenced = duel.referencedUrls.some((url) => url.includes(encoded) || url.includes(filePath));
  return !referenced && age > UNREFERENCED_PROOF_RETENTION_MS;
}

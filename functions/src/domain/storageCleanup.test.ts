import { describe, it, expect } from "vitest";
import { shouldDeleteAvatar, shouldDeleteDuelProof, duelIdFromProofPath } from "./storageCleanup";

const DAY = 24 * 60 * 60 * 1000;
const now = Date.parse("2026-09-26T12:00:00Z");
const url = (path: string) => `https://firebasestorage.googleapis.com/v0/b/b/o/${encodeURIComponent(path)}?alt=media&token=t`;

describe("shouldDeleteAvatar", () => {
  it("keeps the current avatar", () => {
    const p = "avatars/u1/100.jpg";
    expect(shouldDeleteAvatar({ filePath: p, createdMs: now - 10 * DAY, nowMs: now, currentAvatarUrls: [url(p)] })).toBe(false);
  });
  it("deletes a replaced avatar older than a day", () => {
    expect(
      shouldDeleteAvatar({ filePath: "avatars/u1/100.jpg", createdMs: now - 2 * DAY, nowMs: now, currentAvatarUrls: [url("avatars/u1/200.jpg")] })
    ).toBe(true);
  });
  it("never touches a fresh upload", () => {
    expect(shouldDeleteAvatar({ filePath: "avatars/u1/100.jpg", createdMs: now - 1000, nowMs: now, currentAvatarUrls: [] })).toBe(false);
  });
});

describe("shouldDeleteDuelProof", () => {
  const p = "duel-proofs/u1/abc123-2-1700000000000.jpg";
  it("parses the duel id", () => {
    expect(duelIdFromProofPath(p)).toBe("abc123");
  });
  it("keeps a referenced proof of a running duel", () => {
    expect(shouldDeleteDuelProof({ filePath: p, createdMs: now - 20 * DAY, nowMs: now, duel: { status: "active", referencedUrls: [url(p)] } })).toBe(false);
  });
  it("deletes an unreferenced proof of a running duel after 7 days", () => {
    expect(shouldDeleteDuelProof({ filePath: p, createdMs: now - 8 * DAY, nowMs: now, duel: { status: "active", referencedUrls: [] } })).toBe(true);
    expect(shouldDeleteDuelProof({ filePath: p, createdMs: now - 3 * DAY, nowMs: now, duel: { status: "active", referencedUrls: [] } })).toBe(false);
  });
  it("deletes proofs 30 days after the duel ended, not before", () => {
    const ended31 = new Date(now - 31 * DAY).toISOString();
    const ended5 = new Date(now - 5 * DAY).toISOString();
    expect(shouldDeleteDuelProof({ filePath: p, createdMs: now - 40 * DAY, nowMs: now, duel: { status: "completed", updatedAt: ended31, referencedUrls: [url(p)] } })).toBe(true);
    expect(shouldDeleteDuelProof({ filePath: p, createdMs: now - 40 * DAY, nowMs: now, duel: { status: "completed", updatedAt: ended5, referencedUrls: [url(p)] } })).toBe(false);
  });
  it("keeps proofs of a disputed duel (admin may still need them)", () => {
    expect(shouldDeleteDuelProof({ filePath: p, createdMs: now - 60 * DAY, nowMs: now, duel: { status: "disputed", referencedUrls: [url(p)] } })).toBe(false);
  });
  it("deletes proofs whose duel no longer exists", () => {
    expect(shouldDeleteDuelProof({ filePath: p, createdMs: now - 2 * DAY, nowMs: now, duel: null })).toBe(true);
  });
});

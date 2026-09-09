import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { checkNicknameAvailable } from "./checkNicknameAvailable";
import { db } from "./admin";

/**
 * Integration tests for audit finding #35: checkNicknameAvailable is
 * intentionally unauthenticated (it must work before the caller has an
 * account), which previously meant zero rate limiting of any kind -- a
 * single scripted client could hammer it for free nickname enumeration or
 * cost. Added a per-IP in-memory rate limit; these confirm it actually
 * blocks a client that exceeds it, without touching normal availability
 * checks or other callers sharing the same function instance.
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `checknick-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

// Nicknames are capped at 30 chars by the function itself -- freshId()'s
// output (used everywhere else for Firestore doc ids, no such limit) is far
// too long, so tests that exercise real nickname strings need their own,
// shorter generator instead.
let nickSeq = 0;
function freshNickname(label: string): string {
  nickSeq += 1;
  return `${label}${nickSeq}${Math.random().toString(36).slice(2, 6)}`.toLowerCase().slice(0, 30);
}

function callableRequest(nickname: unknown, ip: string): CallableRequest<{ nickname: unknown }> {
  return {
    data: { nickname },
    auth: undefined,
    rawRequest: { ip, headers: {} } as any,
    acceptsStreaming: false,
  } as CallableRequest<{ nickname: unknown }>;
}

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      "FIRESTORE_EMULATOR_HOST is not set -- these tests talk to a real Firestore instance and must only " +
      "ever run against the local emulator. Use `npm run test:integration` (from functions/) or " +
      "`npm run test:functions` (from the repo root), not `vitest run` directly."
    );
  }
});

describe("checkNicknameAvailable -- per-IP rate limit (audit finding #35)", () => {
  it("reports availability correctly for a free and a taken nickname", async () => {
    const ip = freshId("ip");
    const takenLower = freshNickname("taken");
    await db.collection("users").doc(freshId("user")).set({ nicknameLowercase: takenLower });

    const freeResult = await checkNicknameAvailable.run(callableRequest(freshNickname("free"), ip));
    expect(freeResult.available).toBe(true);

    const takenResult = await checkNicknameAvailable.run(callableRequest(takenLower, ip));
    expect(takenResult.available).toBe(false);
  });

  it("blocks a client that exceeds the per-IP cap, and doesn't affect a different IP", async () => {
    const ip = freshId("ip");
    const otherIp = freshId("other-ip");

    // NICKNAME_CHECK_IP_MAX is 20 -- exhaust it from one IP.
    for (let i = 0; i < 20; i++) {
      const result = await checkNicknameAvailable.run(callableRequest(freshNickname(`n${i}`), ip));
      expect(result.available).toBe(true);
    }

    await expect(
      checkNicknameAvailable.run(callableRequest(freshNickname("n21"), ip))
    ).rejects.toThrow(/Zbyt wiele zapytań/);

    // A different IP is unaffected by the first one's exhausted budget.
    const otherResult = await checkNicknameAvailable.run(callableRequest(freshNickname("n22"), otherIp));
    expect(otherResult.available).toBe(true);
  });

  it("still validates nickname format even when the IP has budget left", async () => {
    const ip = freshId("ip");
    await expect(checkNicknameAvailable.run(callableRequest("ab", ip))).rejects.toThrow(/Nieprawidłowy format/);
    await expect(checkNicknameAvailable.run(callableRequest(123, ip))).rejects.toThrow(/Nickname jest wymagany/);
  });
});

// independent audit round 8: when rawRequest.ip is falsy, the fallback used
// to key the rate limiter by the RAW x-forwarded-for header string -- a
// script could reset its own budget on every call just by varying that
// header. Fixed to parse it and use only one trusted hop, not the raw string.
//
// independent audit round 9 (task #169): that hop was originally the LAST
// entry, by analogy with server.ts's Cloud Run "trust proxy: 1" finding --
// but Google's own Cloud Functions documentation describes THIS product's
// X-Forwarded-For as client-first, proxy-hops-after (see the long comment
// on clientIpFromForwardedFor in checkNicknameAvailable.ts for the sources
// and the reasoning this correction is based on). These tests were updated
// to match: the FIRST hop is now the trusted one, and a script varying a
// spoofed TRAILING entry must not reset its budget.
function forwardedForRequest(nickname: unknown, forwardedFor: string): CallableRequest<{ nickname: unknown }> {
  return {
    data: { nickname },
    auth: undefined,
    rawRequest: { ip: undefined, headers: { "x-forwarded-for": forwardedFor } } as any,
    acceptsStreaming: false,
  } as CallableRequest<{ nickname: unknown }>;
}

describe("checkNicknameAvailable -- x-forwarded-for fallback IP parsing (independent audit round 8, corrected round 9)", () => {
  it("still enforces the cap when a script varies a spoofed trailing hop on every call, since only the first hop is trusted", async () => {
    const realClientIp = freshId("real-client");

    for (let i = 0; i < 20; i++) {
      // Each call claims a DIFFERENT forged trailing hop, but the same real
      // (trusted) first hop -- a script must not be able to reset its budget
      // by varying anything after the first entry.
      const result = await checkNicknameAvailable.run(
        forwardedForRequest(freshNickname(`ff${i}`), `${realClientIp}, 1.2.3.${i}`)
      );
      expect(result.available).toBe(true);
    }

    await expect(
      checkNicknameAvailable.run(forwardedForRequest(freshNickname("ff21"), `${realClientIp}, 9.9.9.9`))
    ).rejects.toThrow(/Zbyt wiele zapytań/);
  });
});

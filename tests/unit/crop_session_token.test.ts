import { describe, it, expect } from "vitest";
import { issueResumeToken, verifyResumeToken } from "../../src/domain/crop/session-token.js";
import { randomUUID } from "node:crypto";

describe("Anonymous crop-session resume token (Phase-1 no-login hijack protection)", () => {
  it("issues a deterministic token for a given sessionId and verifies it successfully", () => {
    const sessionId = `crop_sess_${randomUUID()}`;
    const token = issueResumeToken(sessionId);
    expect(token).toBeTruthy();
    expect(verifyResumeToken(sessionId, token)).toBe(true);
  });

  it("rejects a token issued for a different sessionId", () => {
    const sessionA = `crop_sess_${randomUUID()}`;
    const sessionB = `crop_sess_${randomUUID()}`;
    const tokenForA = issueResumeToken(sessionA);
    expect(verifyResumeToken(sessionB, tokenForA)).toBe(false);
  });

  it("rejects a missing token", () => {
    const sessionId = `crop_sess_${randomUUID()}`;
    expect(verifyResumeToken(sessionId, undefined)).toBe(false);
  });

  it("rejects a garbage/forged token even if the sessionId is known", () => {
    const sessionId = `crop_sess_${randomUUID()}`;
    expect(verifyResumeToken(sessionId, "totally-forged-token")).toBe(false);
  });

  it("knowing sessionId alone is not enough to forge a valid token (no server secret leaked)", () => {
    // Simulates an attacker who has learned a real sessionId (e.g. from a log line) but not the
    // server-only CROP_SESSION_SECRET — they cannot compute a valid token themselves.
    const sessionId = `crop_sess_${randomUUID()}`;
    const guessedToken = Buffer.from(sessionId).toString("base64url"); // a plausible-looking guess
    expect(verifyResumeToken(sessionId, guessedToken)).toBe(false);
  });
});

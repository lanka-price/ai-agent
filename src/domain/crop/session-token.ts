import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "../../config/index.js";

/**
 * Anonymous crop-session hijack protection (see docs/public-ai-access.md).
 *
 * Phase 1 has no login, so `cropSessionId` alone cannot be the resume credential — session ids
 * can leak through logs, browser history, or a shared link, and anyone who obtains one must not
 * be able to answer someone else's crop questions. Rather than persist a second random secret
 * (which would need an additive Supabase migration this environment cannot apply — no DDL access
 * to the live database), the resume token is a deterministic HMAC of the session id keyed by a
 * server-only secret (`CROP_SESSION_SECRET`, never sent to any client). This gives the same
 * guarantee as a stored random token — unforgeable without the server secret — without a schema
 * change: anyone who learns `cropSessionId` still cannot compute a valid resume token.
 */
export function issueResumeToken(sessionId: string): string {
  return createHmac("sha256", config.cropSessionSecret).update(sessionId).digest("base64url");
}

export function verifyResumeToken(sessionId: string, suppliedToken: string | undefined): boolean {
  if (!suppliedToken) return false;
  const expected = issueResumeToken(sessionId);
  const expectedBuf = Buffer.from(expected);
  const suppliedBuf = Buffer.from(suppliedToken);
  if (expectedBuf.length !== suppliedBuf.length) return false;
  return timingSafeEqual(expectedBuf, suppliedBuf);
}

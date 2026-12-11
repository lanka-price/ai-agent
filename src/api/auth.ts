import { Request, Response, NextFunction } from "express";
import { getSupabasePublicClient } from "../infrastructure/database/supabase/client.js";
import { logger } from "../observability/logger.js";
import { config } from "../config/index.js";

export interface AuthenticatedUser {
  id: string;
  email?: string;
  role?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

/**
 * Verifies the caller's Supabase session JWT against Supabase Auth (not decoded/trusted locally).
 * Rejects missing/invalid/expired tokens. Never trusts a user id supplied in the request body.
 * This is the only authentication mechanism for AI endpoints — there is no separate login system.
 */
export async function requireSupabaseUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  // Test-only bypass: requires NODE_ENV=test AND an explicit shared secret set only in CI/test env
  // (never in a real deployment), so this can never accidentally disable auth in production.
  if (config.nodeEnv === "test" && config.testAuthBypassToken) {
    const bypass = req.header("x-test-auth-bypass");
    if (bypass && bypass === config.testAuthBypassToken) {
      req.user = { id: "test-user", email: "test@example.invalid", role: "test" };
      next();
      return;
    }
  }

  const header = req.header("authorization") ?? req.header("Authorization");
  if (!header || !header.startsWith("Bearer ")) {
    res.status(401).json({ error: "UNAUTHENTICATED", requestId: res.locals.requestId });
    return;
  }
  const token = header.slice("Bearer ".length).trim();
  if (!token) {
    res.status(401).json({ error: "UNAUTHENTICATED", requestId: res.locals.requestId });
    return;
  }

  try {
    const { data, error } = await getSupabasePublicClient().auth.getUser(token);
    if (error || !data?.user) {
      res.status(401).json({ error: "INVALID_TOKEN", requestId: res.locals.requestId });
      return;
    }
    req.user = {
      id: data.user.id,
      email: data.user.email ?? undefined,
      role: (data.user.app_metadata?.role as string | undefined) ?? undefined,
    };
    next();
  } catch (err: any) {
    logger.error({ error: err?.message, requestId: res.locals.requestId }, "Auth verification failed");
    res.status(503).json({ error: "AUTH_SERVICE_UNAVAILABLE", requestId: res.locals.requestId });
  }
}

/**
 * Phase-1 product requirement: price browsing, AI questions, research, and crop investigation
 * must all work WITHOUT an account or sign-in (see docs/public-ai-access.md). This middleware
 * implements "optional auth": a valid Supabase JWT is honored (req.user is attached) if present,
 * but its absence is not an error — the request proceeds as an anonymous public caller. A
 * SUPPLIED-BUT-INVALID token is still rejected with 401: a client that claims to be authenticated
 * must actually be, even though authentication itself is never required. This is the only
 * middleware used on the public AI endpoints; requireSupabaseUser above remains in place for
 * endpoints that must stay private (ingestion, MCP, admin).
 */
export async function resolveOptionalUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  // Test-only bypass, checked first regardless of whether an Authorization header is present —
  // mirrors requireSupabaseUser's ordering. Only ever active when NODE_ENV=test AND the shared
  // secret is explicitly set, so this can never affect a real deployment.
  if (config.nodeEnv === "test" && config.testAuthBypassToken) {
    const bypass = req.header("x-test-auth-bypass");
    if (bypass && bypass === config.testAuthBypassToken) {
      req.user = { id: "test-user", email: "test@example.invalid", role: "test" };
      next();
      return;
    }
  }

  const header = req.header("authorization") ?? req.header("Authorization");
  if (!header) {
    next();
    return;
  }
  if (!header.startsWith("Bearer ") || !header.slice("Bearer ".length).trim()) {
    res.status(401).json({ error: "INVALID_TOKEN", requestId: res.locals.requestId });
    return;
  }
  const token = header.slice("Bearer ".length).trim();

  try {
    const { data, error } = await getSupabasePublicClient().auth.getUser(token);
    if (error || !data?.user) {
      res.status(401).json({ error: "INVALID_TOKEN", requestId: res.locals.requestId });
      return;
    }
    req.user = {
      id: data.user.id,
      email: data.user.email ?? undefined,
      role: (data.user.app_metadata?.role as string | undefined) ?? undefined,
    };
    next();
  } catch (err: any) {
    // A supplied token that we genuinely cannot verify (Auth service unreachable) must not be
    // silently treated as anonymous — that would let a client bypass verification by timing an
    // outage. It is rejected, not downgraded to public access.
    logger.error({ error: err?.message, requestId: res.locals.requestId }, "Optional auth verification failed");
    res.status(503).json({ error: "AUTH_SERVICE_UNAVAILABLE", requestId: res.locals.requestId });
  }
}

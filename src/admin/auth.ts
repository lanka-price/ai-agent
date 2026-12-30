import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";

export function readAdminToken(): string | undefined {
  const value = process.env.ADMIN_TOKEN?.trim();
  return value && value.length >= 24 ? value : undefined;
}

export function adminActor(): string {
  return process.env.ADMIN_ACTOR?.trim() || "admin";
}

/** Hash both sides so unequal lengths still take the same compare path. */
export function tokensMatch(provided: string, expected: string): boolean {
  const left = createHash("sha256").update(provided).digest();
  const right = createHash("sha256").update(expected).digest();
  return timingSafeEqual(left, right);
}

export function presentedAdminToken(req: Request): string {
  const header = req.header("x-admin-token")?.trim();
  if (header) return header;
  const auth = req.header("authorization") ?? "";
  return auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const expected = readAdminToken();
  if (!expected) {
    res.status(503).json({ error: "ADMIN_DISABLED", requestId: res.locals.requestId });
    return;
  }
  const provided = presentedAdminToken(req);
  if (!provided || !tokensMatch(provided, expected)) {
    res.status(401).json({ error: "ADMIN_UNAUTHORIZED", requestId: res.locals.requestId });
    return;
  }
  next();
}

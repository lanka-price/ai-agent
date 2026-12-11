export interface RateLimiter {
  /** Returns the request count in the current window for `key`, after incrementing it. */
  hit(key: string): { count: number; limit: number };
}

/**
 * SINGLE_INSTANCE_ONLY: state is an in-process Map, so limits are per-process. This is correct
 * for a single Express instance (current deployment) but will under-count (allow more traffic
 * than intended) once the API runs behind multiple instances/replicas. Before horizontal scaling,
 * replace this with a shared-store implementation (e.g. Redis INCR + EXPIRE) behind this same
 * interface — callers do not need to change.
 */
export class InMemoryRateLimiter implements RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(private readonly limit: number = 60, private readonly windowMs: number = 60_000) {}

  public hit(key: string): { count: number; limit: number } {
    const now = Date.now();
    const entry = this.windows.get(key);
    const current = !entry || now - entry.start >= this.windowMs ? { start: now, count: 1 } : { ...entry, count: entry.count + 1 };
    this.windows.set(key, current);
    return { count: current.count, limit: this.limit };
  }
}

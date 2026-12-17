/**
 * Small, optional short-lived cache for expensive external research queries (web search +
 * extraction). Not a general-purpose caching system — a single TTL map keyed on normalized
 * request shape, intended only to avoid re-fetching identical external research within a short
 * window when multiple users (or repeated turns) ask the same question.
 *
 * Freshness safety: queries that reference "today"/"now"/current-day concepts (in English,
 * Sinhala, or Tamil) are never cached beyond a very short window, since a cached answer to a
 * "what is happening today" question can become wrong within minutes.
 */

const DEFAULT_TTL_MS = 10 * 60_000;
const VOLATILE_TTL_MS = 60_000;

const VOLATILE_PATTERN = /\btoday\b|\bnow\b|\bcurrent(ly)?\b|අද|දැන්|இன்று|இப்போது/i;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class ShortLivedCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();

  constructor(private readonly maxEntries = Infinity) {}

  public buildKey(parts: {
    question: string;
    language?: string;
    commodityId?: string | number;
    marketId?: string | number;
    extra?: unknown;
  }): string {
    const normalizedQuestion = parts.question.trim().toLowerCase().replace(/\s+/g, " ");
    return JSON.stringify({
      q: normalizedQuestion,
      lang: parts.language ?? "en",
      commodity: parts.commodityId ?? null,
      market: parts.marketId ?? null,
      extra: parts.extra ?? null,
    });
  }

  public get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  public set(key: string, value: T, rawQuestion: string): void {
    const ttl = VOLATILE_PATTERN.test(rawQuestion) ? VOLATILE_TTL_MS : DEFAULT_TTL_MS;
    this.store.delete(key);
    if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next();
      if (!oldest.done) this.store.delete(oldest.value);
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttl });
  }
}

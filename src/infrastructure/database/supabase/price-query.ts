import { ApplicationError } from "../../../domain/errors.js";
import type { PriceCoverage, PriceDimensions } from "../../../domain/price.js";
import { logger } from "../../../observability/logger.js";

const COVERAGE_TTL_MS = 6 * 60 * 60 * 1000;
const coverageCache = new Map<string, { expiresAt: number; value: PriceCoverage }>();

export function unfilteredCoverage(query: PriceDimensions): boolean {
  return query.marketId === undefined && !query.sourceId && !query.priceType && !query.unit && !query.date && !query.startDate && !query.endDate;
}

export function cachedCoverage(query: PriceDimensions): PriceCoverage | undefined {
  if (!unfilteredCoverage(query)) return undefined;
  const cached = coverageCache.get(`commodity:${query.commodityId}`);
  return cached && cached.expiresAt > Date.now() ? cached.value : undefined;
}

export function rememberCoverage(query: PriceDimensions, value: PriceCoverage): void {
  if (!unfilteredCoverage(query)) return;
  coverageCache.set(`commodity:${query.commodityId}`, { expiresAt: Date.now() + COVERAGE_TTL_MS, value });
}

export function resetCoverageCacheForTests(): void {
  coverageCache.clear();
}

export function isTimeout(error: { message?: string; code?: string } | null): boolean {
  return /57014|statement timeout|canceling statement|timeout/i.test(`${error?.code ?? ""} ${error?.message ?? ""}`);
}

export async function withOneRetry<T>(tool: string, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    const cause = error instanceof ApplicationError ? error.details?.cause : error instanceof Error ? error.message : String(error);
    logger.warn({ tool, error: cause }, "Price query failed; retrying once");
    await new Promise((resolve) => setTimeout(resolve, 400));
    return operation();
  }
}

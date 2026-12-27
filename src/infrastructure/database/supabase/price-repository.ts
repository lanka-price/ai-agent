import { PriceRepository } from "../../../application/ports/price-repository.js";
import { ApplicationError, databaseUnavailable } from "../../../domain/errors.js";
import { HistoryPage, HistoryQuery, PriceCoverage, PriceDimensions, PriceObservation } from "../../../domain/price.js";
import { equivalentUnits } from "../../../domain/price-unit.js";
import { logger } from "../../../observability/logger.js";
import { getSupabasePublicClient } from "./client.js";
import { cachedCoverage, isTimeout, rememberCoverage, withOneRetry } from "./price-query.js";

interface HistoricalPriceRow {
  id: number | string;
  date: string;
  commodity_id: number;
  commodity_name: string;
  commodity_category: string;
  market_id: number;
  market_name: string;
  district: string | null;
  province: string | null;
  price_low: number | null;
  price_high: number | null;
  price_avg: number;
  source_id: string;
  source_pdf: string;
  price_type: string;
  unit: string;
}

const SELECT_COLUMNS =
  "id,date,commodity_id,commodity_name,commodity_category,market_id,market_name,district,province,price_low,price_high,price_avg,source_id,source_pdf,price_type,unit";

function assertDate(value: string | undefined, field: string): void {
  if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ApplicationError("INVALID_QUERY", `${field} must use YYYY-MM-DD format.`);
  }
}

function mapRow(row: HistoricalPriceRow): PriceObservation {
  return {
    id: String(row.id),
    date: row.date,
    commodity: { id: row.commodity_id, name: row.commodity_name, category: row.commodity_category, unit: row.unit },
    market: { id: row.market_id, name: row.market_name, district: row.district, province: row.province },
    priceLow: row.price_low,
    priceHigh: row.price_high,
    priceAverage: row.price_avg,
    sourceId: row.source_id,
    sourcePdf: row.source_pdf,
    priceType: row.price_type,
    unit: row.unit,
  };
}

function applyDimensions(builder: any, query: PriceDimensions): any {
  let result = builder.eq("commodity_id", query.commodityId);
  if (query.marketId !== undefined) result = result.eq("market_id", query.marketId);
  if (query.sourceId) result = result.eq("source_id", query.sourceId);
  if (query.priceType) result = result.eq("price_type", query.priceType);
  if (query.unit) result = result.in("unit", equivalentUnits(query.unit));
  if (query.date) result = result.lte("date", query.date);
  if (query.startDate) result = result.gte("date", query.startDate);
  if (query.endDate) result = result.lte("date", query.endDate);
  return result;
}

export class SupabasePriceRepository implements PriceRepository {
  public async latest(query: PriceDimensions): Promise<PriceObservation[]> {
    assertDate(query.date, "date");
    let request = applyDimensions(
      getSupabasePublicClient()
        .from("historical_prices")
        .select(SELECT_COLUMNS)
        .order("date", { ascending: false })
        .order("id", { ascending: false }),
      query
    ).limit(100);
    const { data, error } = await request;
    if (error) {
      logger.warn({ tool: "price.latest", error: error.message, code: error.code }, "Price database query failed");
      throw databaseUnavailable(error);
    }
    const rows = (data ?? []) as unknown as HistoricalPriceRow[];
    if (rows.length === 0) return [];
    const latestDate = rows[0].date;
    return rows.filter((row) => row.date === latestDate).map(mapRow);
  }

  public async history(query: HistoryQuery): Promise<HistoryPage> {
    assertDate(query.startDate, "startDate");
    assertDate(query.endDate, "endDate");
    assertDate(query.cursor?.date, "cursor.date");
    const limit = Math.max(1, Math.min(query.limit, 500));
    let request = applyDimensions(
      getSupabasePublicClient()
        .from("historical_prices")
        .select(SELECT_COLUMNS)
        .order("date", { ascending: false })
        .order("id", { ascending: false }),
      query
    );
    if (query.cursor) {
      request = request.or(`date.lt.${query.cursor.date},and(date.eq.${query.cursor.date},id.lt.${query.cursor.id})`);
    }
    const { data, error } = await request.limit(limit + 1);
    if (error) {
      logger.warn({ tool: "price.history", error: error.message, code: error.code }, "Price database query failed");
      throw databaseUnavailable(error);
    }
    const rows = ((data ?? []) as unknown as HistoricalPriceRow[]).map(mapRow);
    const hasNext = rows.length > limit;
    const pageRows = rows.slice(0, limit);
    const last = pageRows.at(-1);
    return {
      rows: pageRows,
      nextCursor: hasNext && last ? { date: last.date, id: last.id } : undefined,
    };
  }

  public async coverage(query: PriceDimensions): Promise<PriceCoverage> {
    const cached = cachedCoverage(query);
    if (cached) return cached;
    const value = await withOneRetry("price.coverage", () => this.readCoverage(query));
    rememberCoverage(query, value);
    return value;
  }

  private async readCoverage(query: PriceDimensions): Promise<PriceCoverage> {
    const client = getSupabasePublicClient();
    const countRequest = applyDimensions(client.from("historical_prices").select("id", { count: "exact", head: true }), query);
    const earliestRequest = applyDimensions(
      client.from("historical_prices").select("date").order("date", { ascending: true }).order("id", { ascending: true }).limit(1),
      query
    );
    const latestRequest = applyDimensions(
      client.from("historical_prices").select("date").order("date", { ascending: false }).order("id", { ascending: false }).limit(1),
      query
    );
    const [countResult, earliestResult, latestResult] = await Promise.all([countRequest, earliestRequest, latestRequest]);
    const error = countResult.error ?? earliestResult.error ?? latestResult.error;
    if (error) {
      logger.warn({ tool: "price.coverage", error: error.message, code: error.code, timeout: isTimeout(error) }, "Price database query failed");
      throw databaseUnavailable(error);
    }
    return {
      recordCount: countResult.count ?? 0,
      earliestDate: earliestResult.data?.[0]?.date,
      latestDate: latestResult.data?.[0]?.date,
    };
  }
}

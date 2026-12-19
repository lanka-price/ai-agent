import { CommodityRepository } from "../application/ports/commodity-repository.js";
import { MarketRepository } from "../application/ports/market-repository.js";
import { PriceRepository } from "../application/ports/price-repository.js";
import { ApplicationError } from "../domain/errors.js";
import { FreshnessStatus, HistoryCursor, PriceObservation } from "../domain/price.js";
import { Evidence } from "../schemas/evidence.js";
import { calculateMarketSpread, calculatePercentageChange, calculateSummaryStatistics, MarketComparisonResult, SummaryStatistics } from "../graphs/market/analytics.js";
import { commodityRepository, marketRepository, priceRepository } from "../infrastructure/database/repositories.js";

export const NO_VERIFIED_PRICE_MESSAGE = "No verified price data available.";
const DEFAULT_PAGE_SIZE = 200;
const MAX_ANALYTICS_ROWS = 5_000;

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, mapper: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await mapper(items[index]);
    }
  }));
  return results;
}

export interface GetCurrentPriceParams {
  productId: string;
  marketId?: string;
  date?: string | Date;
  sourceOrganization?: string;
  priceType?: string;
  unit?: string;
}

export interface CurrentPriceData {
  priceRowId: string;
  sourcePdf: string;
  productId: string;
  productName: string;
  marketId: string;
  marketName: string;
  product: { id: string; nameEn: string; nameSi: string; nameTa: string };
  market: { id: string; nameEn: string; nameSi: string; nameTa: string };
  date: string;
  observedDate: string;
  ageDays: number;
  modalPrice: number;
  minPrice: number | null;
  maxPrice: number | null;
  unit: string;
  priceType: string;
  sourceOrganization: string;
  sourceType: string;
  sourceDocumentId?: string;
  source: { organization: string; sourceType: string; documentId?: string; sourceUrl?: string; publishedAt?: string; retrievedAt?: string };
  freshnessStatus: FreshnessStatus;
  dataQuality: "verified" | "incomplete";
}

export interface CurrentPriceResult {
  found: boolean;
  status: FreshnessStatus | "NO_DATA" | "AMBIGUOUS_DIMENSIONS";
  message?: string;
  data?: CurrentPriceData;
  observations?: CurrentPriceData[];
}

export interface GetHistoricalPricesParams {
  productId: string;
  marketId?: string;
  district?: string;
  sourceOrganization?: string;
  priceType?: string;
  startDate?: Date;
  endDate?: Date;
  unit?: string;
  aggregation?: "daily" | "weekly" | "monthly" | "yearly" | "raw";
  limit?: number;
  cursor?: HistoryCursor;
}

export interface HistoricalPriceSeriesItem {
  id?: string;
  date: string;
  modalPrice: number;
  minPrice: number | null;
  maxPrice: number | null;
  unit: string;
  priceType: string;
  sourceOrganization: string;
  marketId: string;
  marketName: string;
  sourcePdf?: string;
  dataQuality: "verified" | "incomplete" | "aggregated";
}

export interface HistoricalPricesResult {
  found: boolean;
  productId: string;
  productName?: string;
  marketId?: string;
  series: HistoricalPriceSeriesItem[];
  nextCursor?: HistoryCursor;
  coverage: { recordCount: number; earliestDate?: string; latestDate?: string; completenessRatio: number };
  missingPeriods: string[];
  sourceBreakdown: Record<string, number>;
  unit: string;
  statistics: SummaryStatistics;
}

export interface ComparePeriodsParams {
  productId: string;
  marketId: string;
  sourceOrganization?: string;
  priceType?: string;
  unit?: string;
  basePeriod: { start: Date; end: Date; label?: string };
  comparisonPeriod: { start: Date; end: Date; label?: string };
}

export interface PeriodStats { label: string; startDate: string; endDate: string; recordCount: number; statistics: SummaryStatistics }
export interface ComparePeriodsResult {
  productId: string;
  marketId: string;
  basePeriod: PeriodStats;
  comparisonPeriod: PeriodStats;
  percentageChangeMean: number;
  percentageChangeMedian: number;
  direction: "up" | "down" | "stable";
  summary: string;
}

export interface DataCoverageResult {
  product: string;
  markets: string[];
  earliestDate?: string;
  latestDate?: string;
  sources: string[];
  availableSources: string[];
  availablePriceTypes: string[];
  availableUnits: string[];
  availableMarkets: Array<{ id: string; name: string; recordCount: number }>;
  coverageByYear: Record<string, number>;
  recordCount: number;
  missingRanges: string[];
}

export interface HistoricalSearchHit {
  type: "price_record" | "source_document";
  id: string;
  title: string;
  snippet: string;
  organization: string;
  date?: string;
  metadata: Record<string, any>;
}

function dateOnly(value: string | Date | undefined): string | undefined {
  if (!value) return undefined;
  if (typeof value === "string") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new ApplicationError("INVALID_QUERY", "Date must use YYYY-MM-DD format.");
    return value;
  }
  if (Number.isNaN(value.getTime())) throw new ApplicationError("INVALID_QUERY", "Invalid date.");
  return value.toISOString().slice(0, 10);
}

function colomboToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function freshness(date: string): FreshnessStatus {
  const ageDays = observationAgeDays(date);
  if (ageDays <= 2) return "CURRENT_VERIFIED";
  if (ageDays <= 14) return "LAST_KNOWN";
  return "STALE";
}

function observationAgeDays(date: string): number {
  return Math.max(0, Math.floor((Date.parse(`${colomboToday()}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000));
}

function toCurrent(row: PriceObservation): CurrentPriceData {
  return {
    priceRowId: row.id,
    sourcePdf: row.sourcePdf,
    productId: String(row.commodity.id),
    productName: row.commodity.name,
    marketId: String(row.market.id),
    marketName: row.market.name,
    product: { id: String(row.commodity.id), nameEn: row.commodity.name, nameSi: row.commodity.name, nameTa: row.commodity.name },
    market: { id: String(row.market.id), nameEn: row.market.name, nameSi: row.market.name, nameTa: row.market.name },
    date: row.date,
    observedDate: row.date,
    ageDays: observationAgeDays(row.date),
    modalPrice: row.priceAverage,
    minPrice: row.priceLow,
    maxPrice: row.priceHigh,
    unit: row.unit,
    priceType: row.priceType,
    sourceOrganization: row.sourceId,
    sourceType: "official_dataset",
    sourceDocumentId: row.sourcePdf,
    source: {
      organization: row.sourceId,
      sourceType: "official_dataset",
      documentId: row.sourcePdf,
      sourceUrl: /^https?:\/\//i.test(row.sourcePdf) ? row.sourcePdf : undefined,
    },
    freshnessStatus: freshness(row.date),
    dataQuality: row.priceLow === null || row.priceHigh === null ? "incomplete" : "verified",
  };
}

function toSeries(row: PriceObservation): HistoricalPriceSeriesItem {
  return {
    id: row.id, date: row.date, modalPrice: row.priceAverage, minPrice: row.priceLow, maxPrice: row.priceHigh,
    unit: row.unit, priceType: row.priceType, sourceOrganization: row.sourceId,
    marketId: String(row.market.id), marketName: row.market.name, sourcePdf: row.sourcePdf,
    dataQuality: row.priceLow === null || row.priceHigh === null ? "incomplete" : "verified",
  };
}

function aggregate(rows: PriceObservation[], period: "weekly" | "monthly" | "yearly"): HistoricalPriceSeriesItem[] {
  const buckets = new Map<string, PriceObservation[]>();
  for (const row of rows) {
    const date = new Date(`${row.date}T00:00:00Z`);
    let periodKey = row.date;
    if (period === "yearly") periodKey = row.date.slice(0, 4);
    if (period === "monthly") periodKey = row.date.slice(0, 7);
    if (period === "weekly") {
      const monday = new Date(date);
      monday.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
      periodKey = monday.toISOString().slice(0, 10);
    }
    const dimensionKey = `${periodKey}|${row.market.id}|${row.sourceId}|${row.priceType}|${row.unit}`;
    buckets.set(dimensionKey, [...(buckets.get(dimensionKey) ?? []), row]);
  }
  return [...buckets.entries()].map(([key, bucket]) => {
    const [periodKey] = key.split("|");
    const stats = calculateSummaryStatistics(bucket.map((row) => row.priceAverage));
    const first = bucket[0];
    return {
      date: periodKey, modalPrice: stats.mean, minPrice: stats.min, maxPrice: stats.max,
      unit: first.unit, priceType: first.priceType, sourceOrganization: first.sourceId,
      marketId: String(first.market.id), marketName: first.market.name, dataQuality: "aggregated" as const,
    };
  }).sort((a, b) => b.date.localeCompare(a.date));
}

export class AgricultureDataService {
  constructor(
    private readonly prices: PriceRepository = priceRepository,
    private readonly commodities: CommodityRepository = commodityRepository,
    private readonly markets: MarketRepository = marketRepository
  ) {}

  public async getCurrentPrice(params: GetCurrentPriceParams): Promise<CurrentPriceResult> {
    let commodity;
    let market;
    try {
      commodity = await this.commodities.resolve(params.productId);
      market = params.marketId ? await this.markets.resolve(params.marketId) : undefined;
    } catch (error) {
      if (error instanceof ApplicationError && error.code === "NO_DATA") {
        return { found: false, status: "NO_DATA", message: error.message, observations: [] };
      }
      throw error;
    }
    const rows = await this.prices.latest({
      commodityId: commodity.id, marketId: market?.id, date: dateOnly(params.date),
      sourceId: params.sourceOrganization, priceType: params.priceType, unit: params.unit,
    });
    if (!rows.length) return { found: false, status: "NO_DATA", message: NO_VERIFIED_PRICE_MESSAGE, observations: [] };
    const observations = rows.map(toCurrent);
    if (observations.length !== 1) {
      return {
        found: true, status: "AMBIGUOUS_DIMENSIONS",
        message: "Multiple verified observations exist. Specify market, sourceOrganization, priceType, and unit.", observations,
      };
    }
    return { found: true, status: observations[0].freshnessStatus, data: observations[0], observations };
  }

  public async getHistoricalPrices(params: GetHistoricalPricesParams): Promise<HistoricalPricesResult> {
    const commodity = await this.commodities.resolve(params.productId);
    const market = params.marketId ? await this.markets.resolve(params.marketId) : undefined;
    if (params.district && market && market.district?.toLocaleLowerCase() !== params.district.toLocaleLowerCase()) {
      throw new ApplicationError("INVALID_QUERY", "The requested market is not in the requested district.");
    }
    const aggregation = params.aggregation ?? "raw";
    const page = await this.prices.history({
      commodityId: commodity.id, marketId: market?.id, sourceId: params.sourceOrganization,
      priceType: params.priceType, unit: params.unit, startDate: dateOnly(params.startDate), endDate: dateOnly(params.endDate),
      limit: Math.min(params.limit ?? DEFAULT_PAGE_SIZE, 500), cursor: params.cursor,
    });
    const aggregationRows = aggregation !== "raw" && aggregation !== "daily" ? await this.allBoundedRows(params) : page.rows;
    let series = aggregationRows.map(toSeries);
    if (aggregation !== "raw" && aggregation !== "daily") series = aggregate(aggregationRows, aggregation);
    const stats = calculateSummaryStatistics(aggregationRows.map((row) => row.priceAverage));
    const sourceBreakdown: Record<string, number> = {};
    for (const row of aggregationRows) sourceBreakdown[row.sourceId] = (sourceBreakdown[row.sourceId] ?? 0) + 1;
    const coverage = await this.prices.coverage({
      commodityId: commodity.id, marketId: market?.id, sourceId: params.sourceOrganization,
      priceType: params.priceType, unit: params.unit, startDate: dateOnly(params.startDate), endDate: dateOnly(params.endDate),
    });
    return {
      found: page.rows.length > 0, productId: String(commodity.id), productName: commodity.name,
      marketId: market ? String(market.id) : undefined, series, nextCursor: aggregation === "raw" || aggregation === "daily" ? page.nextCursor : undefined,
      coverage: { ...coverage, completenessRatio: page.rows.length ? 1 : 0 }, missingPeriods: [], sourceBreakdown,
      unit: params.unit ?? (new Set(page.rows.map((row) => row.unit)).size === 1 ? page.rows[0]?.unit ?? "" : "multiple"), statistics: stats,
    };
  }

  private async allBoundedRows(params: GetHistoricalPricesParams): Promise<PriceObservation[]> {
    const commodity = await this.commodities.resolve(params.productId);
    const market = params.marketId ? await this.markets.resolve(params.marketId) : undefined;
    const rows: PriceObservation[] = [];
    let cursor: HistoryCursor | undefined;
    do {
      const page = await this.prices.history({
        commodityId: commodity.id, marketId: market?.id, sourceId: params.sourceOrganization,
        priceType: params.priceType, unit: params.unit, startDate: dateOnly(params.startDate), endDate: dateOnly(params.endDate),
        limit: 500, cursor,
      });
      rows.push(...page.rows);
      cursor = page.nextCursor;
      if (rows.length >= MAX_ANALYTICS_ROWS && cursor) {
        throw new ApplicationError("QUERY_TOO_BROAD", `Analytics queries are limited to ${MAX_ANALYTICS_ROWS} filtered rows.`);
      }
    } while (cursor);
    return rows;
  }

  public async compareMarkets(productId: string, marketIds: string[]): Promise<MarketComparisonResult> {
    const list: Array<{ marketId: string; marketName: string; modalPrice: number; minPrice: number | null; maxPrice: number | null; unit: string }> = [];
    for (const marketId of marketIds) {
      const result = await this.getCurrentPrice({ productId, marketId, sourceOrganization: "HARTI", priceType: "wholesale", unit: "Rs/kg" });
      if (result.data) list.push({ marketId: result.data.market.id, marketName: result.data.market.nameEn, modalPrice: result.data.modalPrice, minPrice: result.data.minPrice, maxPrice: result.data.maxPrice, unit: result.data.unit });
    }
    return calculateMarketSpread(list);
  }

  public async compareSeason(params: { productId: string; marketId: string; date?: string; unit?: string }) {
    const result = await this.getCurrentPrice({ ...params, priceType: "wholesale" });
    const choices = (result.observations ?? []).filter((row) => !params.date || row.observedDate === params.date);
    const quote = choices.find((row) => row.sourceOrganization === "HARTI") ?? choices[0];
    if (!quote) return undefined;
    const anchor = new Date(`${quote.observedDate}T00:00:00Z`);
    const priorYear = anchor.getUTCFullYear() - 1;
    const month = anchor.getUTCMonth();
    const priorEnd = new Date(Date.UTC(priorYear, month, Math.min(anchor.getUTCDate(), new Date(Date.UTC(priorYear, month + 1, 0)).getUTCDate())));
    const daysBefore = (date: Date, days: number) => new Date(date.getTime() - days * 86_400_000);
    const filters = { productId: params.productId, marketId: params.marketId, sourceOrganization: quote.sourceOrganization,
      priceType: quote.priceType, unit: quote.unit };
    const window = async (end: Date) => {
      const start = daysBefore(end, 29);
      const rows = await this.allBoundedRows({ ...filters, startDate: start, endDate: end });
      const byDate = new Map<string, PriceObservation>();
      for (const row of rows) {
        if (Number.isFinite(row.priceAverage) && row.priceAverage > 0 && !byDate.has(row.date)) byDate.set(row.date, row);
      }
      const values = [...byDate.values()];
      return { start: dateOnly(start)!, end: dateOnly(end)!, count: values.length,
        mean: values.length ? values.reduce((sum, row) => sum + row.priceAverage, 0) / values.length : null,
        evidenceRefs: values.map((row) => `price:${row.id}`) };
    };
    const [recent, lastYear] = await Promise.all([window(anchor), window(priorEnd)]);
    const previous = lastYear.count ? undefined : await window(daysBefore(anchor, 30));
    return { quote, recent, lastYear, previous };
  }

  public async comparePeriods(params: ComparePeriodsParams): Promise<ComparePeriodsResult> {
    const filters = { productId: params.productId, marketId: params.marketId, sourceOrganization: params.sourceOrganization ?? "HARTI", priceType: params.priceType ?? "wholesale", unit: params.unit ?? "Rs/kg" };
    const [baseRows, comparisonRows] = await Promise.all([
      this.allBoundedRows({ ...filters, startDate: params.basePeriod.start, endDate: params.basePeriod.end }),
      this.allBoundedRows({ ...filters, startDate: params.comparisonPeriod.start, endDate: params.comparisonPeriod.end }),
    ]);
    if (!baseRows.length || !comparisonRows.length) throw new ApplicationError("NO_DATA", NO_VERIFIED_PRICE_MESSAGE);
    const baseStats = calculateSummaryStatistics(baseRows.map((row) => row.priceAverage));
    const comparisonStats = calculateSummaryStatistics(comparisonRows.map((row) => row.priceAverage));
    const percentageChangeMean = calculatePercentageChange(baseStats.mean, comparisonStats.mean);
    const percentageChangeMedian = calculatePercentageChange(baseStats.median, comparisonStats.median);
    const direction = percentageChangeMean > 2 ? "up" : percentageChangeMean < -2 ? "down" : "stable";
    const baseLabel = params.basePeriod.label ?? "Current Period";
    const comparisonLabel = params.comparisonPeriod.label ?? "Previous Period";
    return {
      productId: params.productId, marketId: params.marketId,
      basePeriod: { label: baseLabel, startDate: dateOnly(params.basePeriod.start)!, endDate: dateOnly(params.basePeriod.end)!, recordCount: baseRows.length, statistics: baseStats },
      comparisonPeriod: { label: comparisonLabel, startDate: dateOnly(params.comparisonPeriod.start)!, endDate: dateOnly(params.comparisonPeriod.end)!, recordCount: comparisonRows.length, statistics: comparisonStats },
      percentageChangeMean, percentageChangeMedian, direction,
      summary: `${params.productId} at ${params.marketId}: ${baseLabel} mean was Rs. ${baseStats.mean} versus Rs. ${comparisonStats.mean} in ${comparisonLabel} (${percentageChangeMean > 0 ? "+" : ""}${percentageChangeMean}%).`,
    };
  }

  public async getMarketStatistics(productId: string, marketId: string) {
    const current = await this.getCurrentPrice({ productId, marketId, sourceOrganization: "HARTI", priceType: "wholesale", unit: "Rs/kg" });
    if (!current.data) throw new ApplicationError("NO_DATA", NO_VERIFIED_PRICE_MESSAGE);
    const month = Number(current.data.date.slice(5, 7));
    const rows = await this.allBoundedRows({ productId, marketId, sourceOrganization: "HARTI", priceType: "wholesale", unit: "Rs/kg", startDate: new Date("2015-01-01"), endDate: new Date(`${current.data.date.slice(0, 4)}-12-31`) });
    const currentYear = Number(current.data.date.slice(0, 4));
    const sameMonthBaseline = rows.filter((row) => Number(row.date.slice(5, 7)) === month && Number(row.date.slice(0, 4)) < currentYear);
    const byYear = new Map<number, PriceObservation[]>();
    for (const row of sameMonthBaseline) {
      const year = Number(row.date.slice(0, 4));
      byYear.set(year, [...(byYear.get(year) ?? []), row]);
    }
    const yearly = [...byYear.entries()]
      .map(([year, yearRows]) => ({ year, price: calculateSummaryStatistics(yearRows.map((row) => row.priceAverage)).mean, organization: "HARTI" }))
      .sort((a, b) => b.year - a.year)
      .slice(0, 5)
      .sort((a, b) => a.year - b.year);
    const stats = calculateSummaryStatistics(yearly.map((row) => row.price));
    const percentile = yearly.length ? Math.round((yearly.filter((row) => row.price <= current.data!.modalPrice).length / yearly.length) * 100) : 0;
    return { productId, marketId, currentPrice: current.data.modalPrice, historicalMonthMedian: stats.median, historicalMonthMean: stats.mean, historicalPercentile: percentile, isUnusual: percentile >= 85 || percentile <= 15, fiveYearSameMonthPrices: yearly, summary: `Current price is at the ${percentile}th percentile of the prior five same-month yearly averages.` };
  }

  public async getMarketAnalytics(productId: string, marketId: string, sourceOrganization = "HARTI", priceType = "wholesale", unit = "Rs/kg", date?: string) {
    const current = await this.getCurrentPrice({ productId, marketId, sourceOrganization, priceType, unit, date });
    if (!current.data) throw new ApplicationError("NO_DATA", NO_VERIFIED_PRICE_MESSAGE);
    const anchor = new Date(`${current.data.observedDate}T00:00:00Z`);
    const start = new Date(anchor);
    start.setUTCFullYear(anchor.getUTCFullYear() - 6);
    const rows = await this.allBoundedRows({ productId, marketId, sourceOrganization, priceType, unit, startDate: start, endDate: anchor });
    const between = (from: Date, to: Date) => rows.filter((row) => {
      const value = Date.parse(`${row.date}T00:00:00Z`);
      return value >= from.getTime() && value <= to.getTime();
    });
    const daysBefore = (days: number) => new Date(anchor.getTime() - (days - 1) * 86_400_000);
    const monthStart = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1));
    const previousMonthStart = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - 1, 1));
    const previousMonthEnd = new Date(monthStart.getTime() - 86_400_000);
    const priorYearStart = new Date(Date.UTC(anchor.getUTCFullYear() - 1, anchor.getUTCMonth(), 1));
    const lastDayOfPriorYearMonth = new Date(Date.UTC(anchor.getUTCFullYear() - 1, anchor.getUTCMonth() + 1, 0)).getUTCDate();
    const priorYearComparableEnd = new Date(Date.UTC(anchor.getUTCFullYear() - 1, anchor.getUTCMonth(), Math.min(anchor.getUTCDate(), lastDayOfPriorYearMonth)));
    const summarize = (windowRows: PriceObservation[], expectedDays: number) => {
      const values = windowRows.map((row) => row.priceAverage);
      const stats = calculateSummaryStatistics(values);
      const mean = stats.mean;
      const variance = values.length ? values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length : 0;
      return {
        ...stats,
        volatilityPercent: mean ? Math.round((Math.sqrt(variance) / mean) * 10_000) / 100 : 0,
        observedDays: new Set(windowRows.map((row) => row.date)).size,
        expectedDays,
        coverageRatio: expectedDays ? Math.min(1, new Set(windowRows.map((row) => row.date)).size / expectedDays) : 0,
      };
    };
    const window7 = between(daysBefore(7), anchor);
    const window30 = between(daysBefore(30), anchor);
    const mtd = between(monthStart, anchor);
    const previousMonth = between(previousMonthStart, previousMonthEnd);
    const priorYearMonth = between(priorYearStart, priorYearComparableEnd);
    const baselineRows = rows.filter((row) => {
      const date = new Date(`${row.date}T00:00:00Z`);
      return date.getUTCMonth() === anchor.getUTCMonth() && date.getUTCFullYear() < anchor.getUTCFullYear() && date.getUTCFullYear() >= anchor.getUTCFullYear() - 5;
    });
    const mtdStats = summarize(mtd, anchor.getUTCDate());
    const priorYearStats = summarize(priorYearMonth, anchor.getUTCDate());
    const baselineStats = summarize(baselineRows, anchor.getUTCDate() * 5);
    const percentile = baselineRows.length
      ? Math.round((baselineRows.filter((row) => row.priceAverage <= current.data!.modalPrice).length / baselineRows.length) * 100)
      : 0;
    return {
      dimensions: { commodity: current.data.productName, market: current.data.marketName, sourceOrganization, priceType, unit },
      current: { rowId: current.data.priceRowId, observedDate: current.data.observedDate, value: current.data.modalPrice, ageDays: current.data.ageDays, freshnessStatus: current.data.freshnessStatus },
      windows: {
        sevenDay: summarize(window7, 7), thirtyDay: summarize(window30, 30), monthToDate: mtdStats,
        previousMonth: summarize(previousMonth, previousMonthEnd.getUTCDate()), sameMonthPreviousYear: priorYearStats,
        fiveYearSameMonthBaseline: baselineStats,
      },
      monthOverMonthPercent: calculatePercentageChange(mtdStats.mean, summarize(previousMonth, previousMonthEnd.getUTCDate()).mean),
      yearOverYearPercent: calculatePercentageChange(mtdStats.mean, priorYearStats.mean),
      historicalPercentile: percentile,
    };
  }

  public async getAvailableDataCoverage(productId: string): Promise<DataCoverageResult> {
    const commodity = await this.commodities.resolve(productId);
    const overall = await this.prices.coverage({ commodityId: commodity.id });
    const allMarkets = await this.markets.list();
    const sourceNames = ["HARTI", "CBSL"];
    const priceTypes = ["wholesale", "retail"];
    const units = ["Rs/kg", "Rs/egg"];
    const firstYear = Number(overall.earliestDate?.slice(0, 4));
    const lastYear = Number(overall.latestDate?.slice(0, 4));
    const years = Number.isFinite(firstYear) && Number.isFinite(lastYear)
      ? Array.from({ length: lastYear - firstYear + 1 }, (_, index) => firstYear + index)
      : [];
    const marketCounts = await mapWithConcurrency(allMarkets, 4, async (market) => ({ market, coverage: await this.prices.coverage({ commodityId: commodity.id, marketId: market.id }) }));
    const sourceCounts = await mapWithConcurrency(sourceNames, 2, async (value) => ({ value, coverage: await this.prices.coverage({ commodityId: commodity.id, sourceId: value }) }));
    const typeCounts = await mapWithConcurrency(priceTypes, 2, async (value) => ({ value, coverage: await this.prices.coverage({ commodityId: commodity.id, priceType: value }) }));
    const unitCounts = await mapWithConcurrency(units, 2, async (value) => ({ value, coverage: await this.prices.coverage({ commodityId: commodity.id, unit: value }) }));
    const yearCounts = await mapWithConcurrency(years, 4, async (year) => ({ year, coverage: await this.prices.coverage({ commodityId: commodity.id, startDate: `${year}-01-01`, endDate: `${year}-12-31` }) }));
    const availableSources = sourceCounts.filter(({ coverage }) => coverage.recordCount > 0).map(({ value }) => value);
    const availablePriceTypes = typeCounts.filter(({ coverage }) => coverage.recordCount > 0).map(({ value }) => value);
    const availableUnits = unitCounts.filter(({ coverage }) => coverage.recordCount > 0).map(({ value }) => value);
    const availableMarkets = marketCounts.filter(({ coverage }) => coverage.recordCount > 0).map(({ market, coverage }) => ({ id: String(market.id), name: market.name, recordCount: coverage.recordCount }));
    const coverageByYear = Object.fromEntries(yearCounts.map(({ year, coverage }) => [String(year), coverage.recordCount]));
    const missingRanges = yearCounts.filter(({ coverage }) => coverage.recordCount === 0).map(({ year }) => `${year}-01-01/${year}-12-31`);
    return {
      product: commodity.name,
      markets: availableMarkets.map(({ name }) => name),
      earliestDate: overall.earliestDate, latestDate: overall.latestDate,
      sources: availableSources, availableSources, availablePriceTypes, availableUnits, availableMarkets, coverageByYear,
      recordCount: overall.recordCount, missingRanges,
    };
  }

  public async searchHistoricalRecords(query: string, limit = 5): Promise<HistoricalSearchHit[]> {
    const candidates = await this.commodities.search(query, Math.max(1, Math.min(limit, 20)));
    const hits: HistoricalSearchHit[] = [];
    for (const commodity of candidates) {
      const page = await this.prices.history({ commodityId: commodity.id, limit: 1 });
      const row = page.rows[0];
      if (row) hits.push({ type: "price_record", id: row.id, title: `${commodity.name} in ${row.market.name} (${row.date})`, snippet: `Average ${row.priceAverage} ${row.unit}; ${row.priceType}; source ${row.sourceId}.`, organization: row.sourceId, date: row.date, metadata: { ...toSeries(row) } });
    }
    return hits.slice(0, limit);
  }

  public async getPriceEvidence(productId: string, marketId: string): Promise<Evidence[]> {
    const current = await this.getCurrentPrice({ productId, marketId, sourceOrganization: "HARTI", priceType: "wholesale", unit: "Rs/kg" });
    if (!current.data) return [];
    const data = current.data;
    return [{
      id: `ev_price_${data.product.id}_${data.market.id}_${data.date}_${data.source.organization}`,
      type: "price_db", claimText: `${data.product.nameEn} ${data.priceType} average price in ${data.market.nameEn} was ${data.modalPrice} ${data.unit} on ${data.date}, reported by ${data.source.organization}.`,
      sourceId: data.source.documentId, sourceUrl: data.source.sourceUrl, sourceTitle: data.source.documentId,
      relevance: 1, authority: 1, freshness: data.freshnessStatus === "CURRENT_VERIFIED" ? 1 : data.freshnessStatus === "LAST_KNOWN" ? 0.8 : 0.5,
      retrievedAt: new Date(), metadata: { ...data },
    }];
  }
}

export const agricultureDataService = new AgricultureDataService();

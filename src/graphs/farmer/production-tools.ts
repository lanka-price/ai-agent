import { calculatePercentageChange } from "../market/analytics.js";
import { ApplicationError } from "../../domain/errors.js";
import { agricultureDataService } from "../../services/data_intelligence.js";
import { PriceTools } from "../../tools/price/index.js";
import { WeatherTool } from "../../tools/weather/index.js";
import { RAGService } from "../../tools/rag/index.js";
import { DuckDuckGoWebSearchProvider } from "../../search/discovery/web-search-provider.js";
import { FetchEngine } from "../../search/fetch/engine.js";
import { isFixtureReference } from "../../ingestion/fixture-guard.js";
import { classifySourceUrl } from "../../ingestion/source-policy.js";
import { classificationFromPercentile } from "./price-position.js";
import { readPriceMovement, type PriceMovement } from "./price-movement.js";
import { guideCrop, guideResult, readCropGuide } from "./official-guides.js";
import { readPriceForecast } from "./price-forecast.js";
import { researchPriceDrivers } from "./price-drivers.js";
import { ShortLivedCache } from "../../services/research-cache.js";
import { researchCropProblem } from "./crop-research.js";
import { searchAgriCorpus, warningIsActive } from "./agri-search.js";
import { askedWarnings, districtInText, findSituationFallback } from "./warning-fallback.js";
import type { PriceFacts } from "./price-answer.js";
import { htmlToBlocks, imagesFromHtml, selectBlocks } from "./evidence-ir.js";
import { resolvePlace } from "./locations.js";
import { searchText, selectEvidence, type RetrievalNeed } from "./relevance.js";
import type { FarmerTools, ToolContext, ToolEnvelope, ToolExecutionRecord } from "./types.js";

const archiveCache = new Map<string, { at: number; envelope: ToolEnvelope }>();
const ARCHIVE_TTL_MS = 10 * 60 * 1000;

function districtFrom(prior: ToolExecutionRecord[]): string | undefined {
  const record = [...prior].reverse().find((item) => item.name === "resolve_location" && item.envelope.status === "OK");
  const data = record?.envelope.data;
  if (!data || typeof data !== "object" || !("district" in data)) return undefined;
  const district = (data as { district?: unknown }).district;
  return typeof district === "string" ? district : undefined;
}

function activeNeed(ctx: ToolContext): RetrievalNeed | undefined {
  if (!ctx.need) return undefined;
  const district = ctx.need.district || districtFrom(ctx.prior);
  if (!district || district === ctx.need.district || ctx.need.query.includes(district)) return { ...ctx.need, district };
  return { ...ctx.need, district, query: `${ctx.need.query} ${district}`.slice(0, 300) };
}

function readArchiveCache(key: string): ToolEnvelope | undefined {
  const row = archiveCache.get(key);
  if (!row) return undefined;
  if (Date.now() - row.at > ARCHIVE_TTL_MS) {
    archiveCache.delete(key);
    return undefined;
  }
  return { ...row.envelope, meta: { ...row.envelope.meta, cacheHit: true } };
}

function rememberArchive(key: string, envelope: ToolEnvelope): void {
  if (archiveCache.size >= 500) {
    const oldest = archiveCache.keys().next().value;
    if (oldest !== undefined) archiveCache.delete(oldest);
  }
  archiveCache.set(key, { at: Date.now(), envelope });
}

function fail(tool: string, error: unknown): ToolEnvelope {
  if (error instanceof ApplicationError && error.code === "AMBIGUOUS_ENTITY") {
    const candidates = (error.details?.candidates as Array<{ id: number; name: string }> | undefined) ?? [];
    return {
      status: "AMBIGUOUS",
      data: { options: candidates.map((candidate) => ({ id: String(candidate.id), label: candidate.name })) },
      warnings: [error.message],
      nextActions: ["ask the farmer which one"],
      meta: { tool, latencyMs: 0 },
    };
  }
  if (error instanceof ApplicationError && (error.code === "NO_DATA" || error.code === "INVALID_QUERY")) {
    return { status: "NO_DATA", warnings: [error.message], meta: { tool, latencyMs: 0 } };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { status: "ERROR", warnings: [message.slice(0, 300)], meta: { tool, latencyMs: 0 } };
}

function facts(data: {
  productId: string; productName: string; marketId: string; marketName: string; date: string;
  observedDate: string; ageDays: number; modalPrice: number; minPrice: number | null; maxPrice: number | null;
  unit: string; priceType: string; sourceOrganization: string; sourceType: string; sourceDocumentId?: string;
  freshnessStatus: string; dataQuality: "verified" | "incomplete"; priceRowId: string;
}): PriceFacts & { priceRowId: string } {
  return {
    productId: data.productId,
    productName: data.productName,
    marketId: data.marketId,
    marketName: data.marketName,
    date: data.date,
    observedDate: data.observedDate,
    ageDays: data.ageDays,
    modalPrice: data.modalPrice,
    minPrice: data.minPrice,
    maxPrice: data.maxPrice,
    unit: data.unit,
    priceType: data.priceType,
    sourceOrganization: data.sourceOrganization,
    sourceType: data.sourceType,
    sourceDocumentId: data.sourceDocumentId,
    freshnessStatus: data.freshnessStatus,
    dataQuality: data.dataQuality,
    priceRowId: data.priceRowId,
  };
}

type ObservedSeries = {
  sourceOrganization: string;
  priceType: string;
  unit: string;
  observedDate: string;
  modalPrice: number;
  productName: string;
  marketName: string;
};

async function observedSeries(commodity: string, market: string, anchor?: ToolContext["priceObservation"], priceType = "wholesale"): Promise<ObservedSeries | undefined> {
  if (anchor?.productName === commodity && anchor.marketName === market && anchor.priceType) {
    return { ...anchor, observedDate: anchor.observedDate ?? anchor.date, priceType: anchor.priceType };
  }
  const found = await agricultureDataService.getCurrentPrice({ productId: commodity, marketId: market });
  const all = found.data ? [found.data] : found.observations ?? [];
  // Some markets publish only one kind of price; the answer always names the kind it used.
  const matching = all.filter((option) => option.priceType === priceType);
  const options = matching.length ? matching : all;
  if (!options.length) return undefined;
  let chosen = options[0];
  if (options.length > 1) {
    let bestCount = -1;
    for (const option of options.slice(0, 4)) {
      const history = await agricultureDataService.getHistoricalPrices({
        productId: commodity,
        marketId: market,
        sourceOrganization: option.sourceOrganization,
        priceType: option.priceType,
        unit: option.unit,
        startDate: new Date("2018-01-01"),
        endDate: new Date(),
        limit: 1,
      });
      const count = history.coverage.recordCount;
      if (count > bestCount) {
        chosen = option;
        bestCount = count;
      }
    }
  }
  return {
    sourceOrganization: chosen.sourceOrganization,
    priceType: chosen.priceType,
    unit: chosen.unit,
    observedDate: chosen.observedDate,
    modalPrice: chosen.modalPrice,
    productName: chosen.productName,
    marketName: chosen.marketName,
  };
}

function keepOfficial<T extends { url?: string; title?: string; text?: string }>(rows: T[]): T[] {
  return rows.filter((row) => !isFixtureReference(row));
}

/** Archive rows keep video fields on metadata; the search_rag block shape is the same as a corpus hit. */
function archiveVideo(hit: {
  title?: string;
  video_url?: unknown;
  video_title?: unknown;
  thumbnail_url?: unknown;
  video_duration_seconds?: unknown;
  metadata?: Record<string, unknown>;
}): { video_url?: string; video_title?: string; thumbnail_url?: string; video_duration_seconds?: number } {
  const meta = hit.metadata ?? {};
  const videoUrl = typeof hit.video_url === "string" ? hit.video_url : typeof meta.video_url === "string" ? meta.video_url : undefined;
  if (!videoUrl || !/^https:\/\//i.test(videoUrl)) return {};
  const videoTitle = typeof hit.video_title === "string" ? hit.video_title : typeof meta.video_title === "string" ? meta.video_title : hit.title;
  const thumbnail = typeof hit.thumbnail_url === "string" ? hit.thumbnail_url : typeof meta.thumbnail_url === "string" ? meta.thumbnail_url : undefined;
  const duration = typeof hit.video_duration_seconds === "number" ? hit.video_duration_seconds
    : typeof meta.video_duration_seconds === "number" ? meta.video_duration_seconds : undefined;
  return {
    video_url: videoUrl,
    ...(videoTitle ? { video_title: videoTitle } : {}),
    ...(thumbnail && /^https:\/\//i.test(thumbnail) ? { thumbnail_url: thumbnail } : {}),
    ...(duration ? { video_duration_seconds: duration } : {}),
  };
}

const rag = new RAGService();
const search = new DuckDuckGoWebSearchProvider();
const fetcher = new FetchEngine();
const priceDriverCache = new ShortLivedCache<ToolEnvelope>(128);

export const productionTools: FarmerTools = {
  async call(name, args, ctx: ToolContext): Promise<ToolEnvelope> {
    try {
      switch (name) {
        case "read_crop_guide": {
          // The official crop guide in the farmer's language: the list of entries, or one entry in full.
          const started = Date.now();
          const crop = guideCrop(String(args.crop ?? ""));
          const guide = crop ? await readCropGuide(crop, ctx.language, fetcher) : undefined;
          return { ...guideResult(guide, args, ctx.language), meta: { tool: name, latencyMs: Date.now() - started } };
        }
        case "get_price_forecast":
          return await readPriceForecast({ commodity: String(args.commodity), market: typeof args.market === "string" ? args.market : undefined });
        case "get_price_movement":
          return await readPriceMovement({
            commodity: String(args.commodity), market: String(args.market),
            date: typeof args.date === "string" ? args.date : undefined,
            unit: typeof args.unit === "string" ? args.unit : undefined,
          }, agricultureDataService);
        case "research_price_drivers": {
          const observation = ctx.prior.find((record) => record.name === "get_price_movement" && record.envelope.status === "OK");
          if (!observation?.envelope.data) return { status: "NO_DATA", meta: { tool: name, latencyMs: 0 } };
          const movement = observation.envelope.data as PriceMovement;
          const key = priceDriverCache.buildKey({
            question: movement.priceRowId,
            extra: [movement.sourceDocumentId, ctx.budgets.maxFetchedSources, ctx.budgets.maxWebSearches],
          });
          const cached = priceDriverCache.get(key);
          if (cached) return { ...cached, meta: { ...cached.meta, latencyMs: 0 } };
          const result = await researchPriceDrivers(movement, ctx, { rag, search, fetcher });
          if (result.status === "OK" || (result.data as { sourceDocumentUrl?: string } | undefined)?.sourceDocumentUrl) {
            priceDriverCache.set(key, result, movement.priceRowId);
          }
          return result;
        }
        case "get_current_price": {
          const marketName = typeof args.market === "string" ? args.market : "Dambulla";
          const series = await observedSeries(String(args.commodity), marketName, undefined, args.priceType === "retail" ? "retail" : "wholesale");
          const result = await agricultureDataService.getCurrentPrice({
            productId: String(args.commodity),
            marketId: marketName,
            sourceOrganization: series?.sourceOrganization,
            priceType: series?.priceType,
            unit: series?.unit,
          });
          if (!result.found || !result.data) return { status: "NO_DATA", warnings: [result.message || "No verified price data available."], meta: { tool: name, latencyMs: 0 } };
          const row = facts(result.data);
          return { status: "OK", data: row, evidenceRefs: [`price:${row.priceRowId}`], meta: { tool: name, latencyMs: 0 } };
        }
        case "get_price_history": {
          const days = typeof args.days === "number" ? args.days : 30;
          const marketName = typeof args.market === "string" ? args.market : "Dambulla";
          const series = await observedSeries(String(args.commodity), marketName);
          if (!series) return { status: "NO_DATA", warnings: ["No verified price data available."], nextActions: ["get_data_coverage"], meta: { tool: name, latencyMs: 0 } };
          const result = await PriceTools.getPriceHistory({
            productId: String(args.commodity),
            marketId: marketName,
            days,
            sourceOrganization: series.sourceOrganization,
            priceType: series.priceType as "wholesale" | "retail",
            unit: series.unit,
          });
          if (!result.found || result.history.length < 2) return { status: "NO_DATA", warnings: ["Not enough observed prices for that window."], nextActions: ["get_data_coverage"], meta: { tool: name, latencyMs: 0 } };
          const latest = result.history[0];
          const earliest = result.history[result.history.length - 1];
          const changePercent = earliest.modalPrice ? Math.round(((latest.modalPrice - earliest.modalPrice) / earliest.modalPrice) * 10_000) / 100 : 0;
          return {
            status: "OK",
            data: {
              count: result.history.length,
              earliest: { date: earliest.date, modalPrice: earliest.modalPrice },
              latest: { date: latest.date, modalPrice: latest.modalPrice },
              changePercent,
              direction: changePercent > 2 ? "up" : changePercent < -2 ? "down" : "flat",
              points: result.history.slice(0, 8).map((point) => ({ date: point.date, modalPrice: point.modalPrice, minPrice: point.minPrice, maxPrice: point.maxPrice })),
            },
            evidenceRefs: result.history.slice(0, 8).map((point) => `price:${point.date}`),
            meta: { tool: name, latencyMs: 0 },
          };
        }
        case "compare_markets": {
          const result = await PriceTools.compareMarkets({ productId: String(args.commodity), marketIds: args.markets as string[] });
          if (!result.comparisons.length) return { status: "NO_DATA", warnings: ["No observed prices for those markets."], meta: { tool: name, latencyMs: 0 } };
          return {
            status: "OK",
            data: {
              productName: result.productName,
              markets: result.comparisons.map((row) => ({ marketName: row.marketName, modalPrice: row.modalPrice, minPrice: row.minPrice, maxPrice: row.maxPrice, date: row.date, unit: row.unit })),
            },
            evidenceRefs: result.comparisons.map((row) => `price:${row.marketId}:${row.date}`),
            meta: { tool: name, latencyMs: 0 },
          };
        }
        case "compare_commodities": {
          const result = await PriceTools.compareCommodities({
            marketId: String(args.market),
            productIds: args.commodities as string[],
          });
          if (!result.comparisons.length) {
            return { status: "NO_DATA", warnings: ["No observed prices for those crops at that market."], meta: { tool: name, latencyMs: 0 } };
          }
          return {
            status: "OK",
            data: {
              marketName: result.marketName,
              crops: result.comparisons.map((row) => ({
                productName: row.productName,
                modalPrice: row.modalPrice,
                minPrice: row.minPrice,
                maxPrice: row.maxPrice,
                date: row.date,
                unit: row.unit,
              })),
            },
            evidenceRefs: result.comparisons.map((row) => `price:${row.productId}:${row.date}`),
            meta: { tool: name, latencyMs: 0 },
          };
        }
        case "compare_periods": {
          const marketName = String(args.market);
          if (args.span === "year") {
            const result = await agricultureDataService.compareSeason({
              productId: String(args.commodity), marketId: marketName,
              date: typeof args.date === "string" ? args.date : ctx.priceObservation?.observedDate,
              unit: typeof args.unit === "string" ? args.unit : ctx.priceObservation?.unit,
            });
            if (!result) return { status: "NO_DATA", meta: { tool: name, latencyMs: 0 } };
            const { quote, recent, lastYear, previous } = result;
            const earlier = lastYear.count ? lastYear : previous;
            const changePercent = recent.mean != null && earlier?.mean != null
              ? calculatePercentageChange(recent.mean, earlier.mean) : undefined;
            return {
              status: changePercent !== undefined ? "OK" : "NO_DATA",
              data: {
                commodity: quote.productName, market: quote.marketName, source: quote.sourceOrganization,
                priceType: quote.priceType, unit: quote.unit, observedDate: quote.observedDate, modalPrice: quote.modalPrice,
                comparison: earlier === lastYear ? "year" : "previous30",
                recentMean: recent.mean, recentCount: recent.count, recentStart: recent.start, recentEnd: recent.end,
                earlierMean: earlier?.mean, earlierCount: earlier?.count, earlierStart: earlier?.start, earlierEnd: earlier?.end,
                lastYearStart: lastYear.start, lastYearEnd: lastYear.end, lastYearCount: lastYear.count, changePercent,
              },
              evidenceRefs: [...new Set([`price:${quote.priceRowId}`, ...recent.evidenceRefs, ...(earlier?.evidenceRefs ?? [])])],
              meta: { tool: name, latencyMs: 0 },
            };
          }
          const series = await observedSeries(String(args.commodity), marketName, ctx.priceObservation);
          if (!series) return { status: "NO_DATA", warnings: ["No verified price data available."], meta: { tool: name, latencyMs: 0 } };
          if (args.span === "month") {
            const analytics = await agricultureDataService.getMarketAnalytics(
              String(args.commodity), marketName, series.sourceOrganization, series.priceType, series.unit, series.observedDate,
            );
            const previous = analytics.windows.previousMonth;
            const currentWindow = analytics.windows.monthToDate;
            if (!previous.observedDays) {
              return {
                status: "NO_DATA",
                warnings: [`No ${series.priceType} ${series.unit} observations from ${series.sourceOrganization} for the previous month.`],
                data: { commodity: analytics.dimensions.commodity, market: analytics.dimensions.market, modalPrice: analytics.current.value, observedDate: analytics.current.observedDate },
                meta: { tool: name, latencyMs: 0 },
              };
            }
            const change = analytics.monthOverMonthPercent;
            return {
              status: "OK",
              data: {
                commodity: analytics.dimensions.commodity,
                market: analytics.dimensions.market,
                source: series.sourceOrganization,
                priceType: series.priceType,
                unit: series.unit,
                observedDate: analytics.current.observedDate,
                modalPrice: analytics.current.value,
                recentMean: currentWindow.mean,
                earlierMean: previous.mean,
                recentCount: currentWindow.observedDays,
                earlierCount: previous.observedDays,
                changePercent: change,
                direction: change > 2 ? "up" : change < -2 ? "down" : "flat",
                comparison: "month",
              },
              evidenceRefs: [`price:${analytics.current.rowId}`],
              meta: { tool: name, latencyMs: 0 },
            };
          }
          const recent = typeof args.recentDays === "number" ? args.recentDays : 30;
          const earlier = typeof args.earlierDays === "number" ? args.earlierDays : 30;
          const end = new Date();
          const recentStart = new Date(end.getTime() - recent * 86_400_000);
          const earlierEnd = new Date(recentStart.getTime() - 86_400_000);
          const earlierStart = new Date(earlierEnd.getTime() - earlier * 86_400_000);
          const result = await agricultureDataService.comparePeriods({
            productId: String(args.commodity),
            marketId: marketName,
            sourceOrganization: series.sourceOrganization,
            priceType: series.priceType,
            unit: series.unit,
            basePeriod: { start: recentStart, end, label: `last ${recent} days` },
            comparisonPeriod: { start: earlierStart, end: earlierEnd, label: `previous ${earlier} days` },
          });
          return {
            status: "OK",
            data: {
              commodity: series.productName,
              market: series.marketName,
              source: series.sourceOrganization,
              priceType: series.priceType,
              unit: series.unit,
              direction: result.direction,
              changePercent: result.percentageChangeMean,
              recentMean: result.basePeriod.statistics.mean,
              earlierMean: result.comparisonPeriod.statistics.mean,
              recentCount: result.basePeriod.recordCount,
              earlierCount: result.comparisonPeriod.recordCount,
              statement: result.summary,
            },
            meta: { tool: name, latencyMs: 0 },
          };
        }
        case "get_market_statistics": {
          const marketName = typeof args.market === "string" ? args.market : "Dambulla";
          const series = await observedSeries(String(args.commodity), marketName, ctx.priceObservation);
          if (!series) return { status: "NO_DATA", warnings: ["No verified price data available."], meta: { tool: name, latencyMs: 0 } };
          const result = await agricultureDataService.getMarketAnalytics(
            String(args.commodity), marketName, series.sourceOrganization, series.priceType, series.unit, series.observedDate,
          );
          const baseline = result.windows.fiveYearSameMonthBaseline;
          const position = classificationFromPercentile(baseline.observedDays, result.historicalPercentile, baseline.median);
          const statement = position.classification === "insufficient_history"
            ? `${result.dimensions.commodity} at ${result.dimensions.market} was ${result.current.value} ${series.unit} on ${result.current.observedDate} from ${series.sourceOrganization}. Only ${position.count} earlier observations for the same month exist for this ${series.priceType} series, so unusualness is not classified.`
            : `${result.dimensions.commodity} at ${result.dimensions.market} was ${result.current.value} ${series.unit} on ${result.current.observedDate} from ${series.sourceOrganization} ${series.priceType}. Across ${position.count} earlier observations for the same month, the median is ${position.median} and this price is at percentile ${position.percentile}, classified as ${position.classification}.`;
          return {
            status: "OK",
            data: {
              commodity: result.dimensions.commodity,
              market: result.dimensions.market,
              source: series.sourceOrganization,
              priceType: series.priceType,
              unit: series.unit,
              observedDate: result.current.observedDate,
              modalPrice: result.current.value,
              ...(result.windows.previousMonth.observedDays ? { monthOverMonthPercent: result.monthOverMonthPercent } : {}),
              ...(result.windows.sameMonthPreviousYear.observedDays ? { yearOverYearPercent: result.yearOverYearPercent } : {}),
              historicalPercentile: position.percentile,
              sameMonthMedian: position.median,
              sameMonthCount: position.count,
              classification: position.classification,
              statement,
            },
            evidenceRefs: [`price:${result.current.rowId}`],
            meta: { tool: name, latencyMs: 0 },
          };
        }
        case "get_data_coverage": {
          const result = await agricultureDataService.getAvailableDataCoverage(String(args.commodity));
          return {
            status: result.recordCount ? "OK" : "NO_DATA",
            data: { product: result.product, earliestDate: result.earliestDate, latestDate: result.latestDate, recordCount: result.recordCount, markets: result.markets.slice(0, 8) },
            meta: { tool: name, latencyMs: 0 },
          };
        }
        case "get_weather_data": {
          const location = String(args.location);
          const result = await WeatherTool.getWeatherData({ location, daysBack: 7 });
          const asked = ctx.need?.originalMessage ?? "";
          const district = resolvePlace(location)?.district ?? districtFrom(ctx.prior);
          const situationFallback = askedWarnings(asked).length
            ? await findSituationFallback(asked, districtInText(location) ?? district ?? districtInText(asked) ?? ctx.need?.district)
            : undefined;
          if (result.status !== "OK" || !result.current) {
            return {
              status: "UNAVAILABLE",
              ...(situationFallback ? { data: { situationFallback }, evidenceRefs: [situationFallback.id] } : {}),
              warnings: [result.message], nextActions: ["discover_sources for official seasonal guidance", "do not invent rainfall"], meta: { tool: name, latencyMs: 0 },
            };
          }
          let activeWarnings: Array<{
            event_type?: string;
            district?: string;
            severity?: "low" | "moderate" | "high" | "critical" | null;
            issued_at?: string;
            valid_until?: string;
            title: string;
            source_url: string;
          }> = [];
          if (district) {
            const query = `active disaster warnings weather flood landslide ${district}`;
            const warningNeed: RetrievalNeed = {
              ...(ctx.need ?? { task: "weather", query, informationNeeds: ["active disaster warnings"], originalMessage: query }),
              district,
              query,
              originalMessage: query,
            };
            const warnings = await searchAgriCorpus(query, warningNeed, ctx.judgeEvidence);
            if (warnings.kind === "hit") {
              const now = Date.now();
              activeWarnings = warnings.blocks.flatMap((block) => {
                if (!warningIsActive({ doc_type: block.doc_type ?? "disaster_warning", valid_until: block.valid_until, issued_at: block.issued_at, published_date: block.published_date }, now)) return [];
                return [{
                  event_type: block.event_type,
                  district: block.district,
                  severity: block.severity,
                  issued_at: block.issued_at,
                  valid_until: block.valid_until,
                  title: block.title,
                  source_url: block.url,
                }];
              });
            }
          }
          return {
            status: "OK",
            data: {
              location: result.current.location,
              source: result.current.source,
              observedAt: result.current.observedAt,
              ...(result.current.condition ? { condition: result.current.condition } : {}),
              ...(result.current.temperatureC !== undefined ? { temperatureC: result.current.temperatureC } : {}),
              ...(result.current.humidityPct !== undefined ? { humidityPct: result.current.humidityPct } : {}),
              ...(result.current.rainfallMm !== undefined ? { rainfallMm: result.current.rainfallMm } : {}),
              ...(activeWarnings.length ? { activeWarnings } : {}),
              ...(situationFallback ? { situationFallback } : {}),
            },
            evidenceRefs: [`weather:${result.current.location}`, ...activeWarnings.map((warning) => `warning:${warning.source_url}`),
              ...(situationFallback ? [situationFallback.id] : [])],
            meta: { tool: name, latencyMs: 0 },
          };
        }
        case "resolve_location": {
          const place = resolvePlace(String(args.query ?? ""));
          if (!place) {
            return { status: "NO_DATA", warnings: ["That place is not in the administrative list."], nextActions: ["discover_sources"], meta: { tool: name, latencyMs: 0 } };
          }
          return {
            status: "OK",
            data: {
              name: place.name,
              district: place.district,
              province: place.province,
              latitude: place.latitude,
              longitude: place.longitude,
              source: place.source,
              note: "This locates the place. It does not assign an agro-ecological zone or a crop.",
              scope: ["location_identity", "administrative_boundary"],
              authorityDomains: ["geography"],
            },
            evidenceRefs: [`geo:${place.district.toLowerCase()}`],
            meta: { tool: name, latencyMs: 0 },
          };
        }
        case "search_rag":
        case "get_agriculture_lesson_evidence":
        case "get_crop_guidance":
        case "get_crop_calendar": {
          const need = activeNeed(ctx);
          const query = searchText(String(args.query ?? args.topic ?? ""), need);
          const cacheKey = JSON.stringify([name, query, ctx.language, need]);
          const cached = readArchiveCache(cacheKey);
          if (cached) return cached;
          let corpusMiss: string | undefined;
          if (name === "search_rag") {
            const corpus = await searchAgriCorpus(query, need, ctx.judgeEvidence);
            if (corpus.kind === "hit") {
              const envelope: ToolEnvelope = {
                status: "OK",
                data: { note: "Matching evidence only. These blocks are not a crop recommendation.", blocks: corpus.blocks },
                evidenceRefs: corpus.blocks.map((block) => block.id),
                meta: { tool: name, latencyMs: 0 },
              };
              rememberArchive(cacheKey, envelope);
              return envelope;
            }
            corpusMiss = corpus.reason;
          }
          const hits = keepOfficial(await rag.search({ query, topK: 8 }));
          const kept = await selectEvidence(hits.map((hit) => ({
            id: hit.evidenceId,
            title: hit.title,
            text: hit.text,
            source: hit.sourceOrganization,
            url: hit.url,
            ...archiveVideo(hit),
          })), need, ctx.judgeEvidence);
          if (!kept.length) {
            return {
              status: "NO_DATA",
              warnings: ["No archived page matched this place and question."],
              meta: { tool: name, latencyMs: 0, ...(corpusMiss ? { corpusMiss } : {}) },
            };
          }
          const envelope: ToolEnvelope = {
            status: "OK",
            data: {
              note: "Matching evidence only. These blocks are not a crop recommendation.",
              blocks: kept.slice(0, 3).map((hit) => ({
                id: hit.id,
                title: hit.title,
                source: hit.source,
                text: hit.text.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim().slice(0, 280),
                url: typeof hit.url === "string" ? hit.url : undefined,
                relevanceType: hit.relevance.relevanceType,
                ...archiveVideo(hit),
              })),
            },
            evidenceRefs: kept.map((hit) => hit.id),
            meta: { tool: name, latencyMs: 0, ...(corpusMiss ? { corpusMiss } : {}) },
          };
          // A timed-out corpus search is not cached, so the next call can retry the corpus.
          if (corpusMiss !== "UNAVAILABLE") rememberArchive(cacheKey, envelope);
          return envelope;
        }
        case "discover_sources": {
          const need = activeNeed(ctx);
          const query = searchText(String(args.query), need);
          const hits = await search.search(query, 6);
          const freshnessMatters = args.freshnessMatters === true;
          const candidates = hits.filter((hit) => classifySourceUrl(hit.url).decision !== "REJECTED").map((hit) => {
            const policy = classifySourceUrl(hit.url);
            const titleTerms = query.toLowerCase().split(/\s+/).filter((term) => term.length > 2 && hit.title.toLowerCase().includes(term)).length;
            const ageBoost = freshnessMatters && hit.publishedAt ? Math.max(0, 1 - (Date.now() - hit.publishedAt.getTime()) / (365 * 86_400_000)) : 0;
            const relevanceScore = titleTerms + (hit.snippet?.toLowerCase().includes(query.toLowerCase().slice(0, 24)) ? 1 : 0);
            return {
              sourceId: hit.canonicalUrl || hit.url,
              url: hit.url,
              title: hit.title,
              organization: hit.sourceDomain,
              publishedAt: hit.publishedAt?.toISOString(),
              sourceType: policy.decision === "TRUSTED" ? "official" : "other",
              relevanceScore,
              authorityScore: hit.authorityScore,
              freshnessScore: ageBoost,
              snippet: hit.snippet?.slice(0, 180),
              rank: relevanceScore * 2 + hit.authorityScore + ageBoost,
            };
          }).filter((candidate) => !isFixtureReference(candidate)).sort((a, b) => b.rank - a.rank);
          const kept = await selectEvidence(candidates.map((candidate) => ({
            id: candidate.url,
            title: candidate.title,
            text: candidate.snippet ?? "",
            source: candidate.organization,
          })), need, ctx.judgeEvidence);
          const allowed = new Set(kept.map((item) => item.id));
          const visible = candidates.filter((candidate) => !need || allowed.has(candidate.url)).slice(0, 3).map(({ rank: _rank, ...candidate }) => candidate);
          if (!visible.length) return { status: "NO_DATA", warnings: ["No source matched this place and question."], meta: { tool: name, latencyMs: 0 } };
          return { status: "OK", data: { candidates: visible }, meta: { tool: name, latencyMs: 0 } };
        }
        case "inspect_source": {
          const url = String(args.url);
          const policy = classifySourceUrl(url);
          if (policy.decision === "REJECTED") return { status: "ERROR", warnings: ["That address is not allowed."], meta: { tool: name, latencyMs: 0 } };
          const fetched = await fetcher.fetch(url, { timeoutMs: 8000, maxRetries: 0, maxSizeInBytes: 1_000_000 });
          if (!fetched.html) return { status: "ERROR", warnings: [fetched.error || "The page could not be read."], nextActions: ["inspect a different source"], meta: { tool: name, latencyMs: 0 } };
          const selected = selectBlocks(htmlToBlocks(fetched.html, url), searchText(String(args.query), activeNeed(ctx)), ctx.budgets.maxEvidenceBlocks);
          const need = activeNeed(ctx);
          const kept = await selectEvidence(selected.map((block) => ({
            id: block.id,
            title: block.headingPath?.join(" "),
            text: block.text ?? "",
          })), need, ctx.judgeEvidence);
          const allowed = new Set(kept.map((item) => item.id));
          const blocks = selected.filter((block) => !need || allowed.has(block.id)).slice(0, 3).map((block) => ({
            id: block.id,
            type: block.type,
            headingPath: block.headingPath,
            text: block.text?.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim().slice(0, 280),
            url,
            table: block.table,
            relevance: block.relevance,
          }));
          if (!blocks.length) return { status: "NO_DATA", warnings: ["The page had no block that matched the question."], nextActions: ["inspect a different source"], meta: { tool: name, latencyMs: 0 } };
          return { status: "OK", data: { url, sourceType: policy.decision, blocks }, evidenceRefs: blocks.map((block) => block.id), meta: { tool: name, latencyMs: fetched.durationMs } };
        }
        case "inspect_document": {
          const url = String(args.url);
          const policy = classifySourceUrl(url);
          if (policy.decision === "REJECTED") return { status: "ERROR", warnings: ["That address is not allowed."], meta: { tool: name, latencyMs: 0 } };
          const fetched = await fetcher.fetch(url, { timeoutMs: 12_000, maxRetries: 0, maxSizeInBytes: 8_000_000 });
          if (!fetched.body || !fetched.contentType.includes("pdf")) {
            return { status: "NO_DATA", warnings: ["That address did not return a PDF."], nextActions: ["inspect_source for an HTML page"], meta: { tool: name, latencyMs: fetched.durationMs } };
          }
          const { PdfExtractor } = await import("../../ingestion/pdf/extractor.js");
          let extracted;
          try {
            extracted = await new PdfExtractor().extract(fetched.body, fetched.finalUrl, { language: ctx.language });
          } catch (error) {
            if (error instanceof Error && error.message.startsWith("PDF_PARSE_FAILED")) {
              return { status: "NO_DATA", warnings: [error.message], meta: { tool: name, latencyMs: fetched.durationMs } };
            }
            throw error;
          }
          const query = String(args.query).toLowerCase();
          const pages = extracted.pages
            .map((page) => ({
              pageNumber: page.pageNumber,
              text: page.text.slice(0, 500),
              extractionMethod: page.extractionMethod,
              ...(page.ocrConfidence !== undefined ? { ocrConfidence: page.ocrConfidence } : {}),
            }))
            .filter((page) => page.text.toLowerCase().includes(query.slice(0, 24)) || extracted.pages.length <= 2)
            .slice(0, 3);
          const tables = extracted.tables.slice(0, 4).map((table) => ({
            pageNumber: table.pageNumber,
            title: table.tableTitle,
            headers: table.headers,
            row: table.row,
          }));
          if (!pages.length && !tables.length) return { status: "NO_DATA", warnings: extracted.warnings.length ? extracted.warnings : ["The PDF had no usable text."], meta: { tool: name, latencyMs: fetched.durationMs } };
          return {
            status: "OK",
            data: { url: fetched.finalUrl, title: extracted.title, pageCount: extracted.pageCount, pages, tables },
            warnings: extracted.warnings,
            evidenceRefs: pages.map((page) => `pdf:${extracted.title}:p${page.pageNumber}`),
            meta: { tool: name, latencyMs: fetched.durationMs },
          };
        }
        case "discover_images": {
          const query = String(args.query);
          const hits = await search.search(`${query} site:gov.lk`, 4);
          const images: Array<{ url: string; caption?: string; source: string }> = [];
          for (const hit of hits) {
            if (images.length >= 4) break;
            const policy = classifySourceUrl(hit.url);
            if (policy.decision === "REJECTED") continue;
            const fetched = await fetcher.fetch(hit.url, { timeoutMs: 8000, maxRetries: 0, maxSizeInBytes: 1_000_000 });
            if (!fetched.html) continue;
            images.push(...imagesFromHtml(fetched.html, fetched.finalUrl).slice(0, 2));
          }
          if (!images.length) return { status: "NO_DATA", warnings: ["No captioned official image was found. An image would not confirm a diagnosis."], meta: { tool: name, latencyMs: 0 } };
          return { status: "OK", data: { images: images.slice(0, 4), note: "Images illustrate a source page. They are not a confirmed diagnosis." }, meta: { tool: name, latencyMs: 0 } };
        }
        case "investigate_crop_problem":
          return await researchCropProblem(String(args.crop ?? ctx.need?.crop ?? ""), String(args.problem), ctx, { fetcher, rag, search });
        default:
          return { status: "ERROR", warnings: [`Unknown tool ${name}.`], meta: { tool: name, latencyMs: 0 } };
      }
    } catch (error) {
      return fail(name, error);
    }
  },
};

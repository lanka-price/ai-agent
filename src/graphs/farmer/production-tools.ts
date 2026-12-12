import { ApplicationError } from "../../domain/errors.js";
import { agricultureDataService } from "../../services/data_intelligence.js";
import { PriceTools } from "../../tools/price/index.js";
import { WeatherTool } from "../../tools/weather/index.js";
import { RAGService } from "../../tools/rag/index.js";
import { DuckDuckGoWebSearchProvider } from "../../search/discovery/web-search-provider.js";
import { FetchEngine } from "../../search/fetch/engine.js";
import { classifySourceUrl } from "../../ingestion/source-policy.js";
import { LankaPriceStateSchema } from "../../schemas/state.js";
import type { PriceFacts } from "./price-answer.js";
import { htmlToBlocks, imagesFromHtml, selectBlocks } from "./evidence-ir.js";
import { resolvePlace } from "./locations.js";
import type { FarmerTools, ToolContext, ToolEnvelope } from "./types.js";

const archiveCache = new Map<string, { at: number; envelope: ToolEnvelope }>();
const ARCHIVE_TTL_MS = 10 * 60 * 1000;

function readArchiveCache(key: string): ToolEnvelope | undefined {
  const row = archiveCache.get(key);
  if (!row) return undefined;
  if (Date.now() - row.at > ARCHIVE_TTL_MS) {
    archiveCache.delete(key);
    return undefined;
  }
  return row.envelope;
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

const rag = new RAGService();
const search = new DuckDuckGoWebSearchProvider();
const fetcher = new FetchEngine();

export const productionTools: FarmerTools = {
  async call(name, args, ctx: ToolContext): Promise<ToolEnvelope> {
    try {
      switch (name) {
        case "get_current_price": {
          const result = await agricultureDataService.getCurrentPrice({
            productId: String(args.commodity),
            marketId: typeof args.market === "string" ? args.market : "Dambulla",
            sourceOrganization: "HARTI",
            priceType: "wholesale",
            unit: "Rs/kg",
          });
          if (!result.found || !result.data) return { status: "NO_DATA", warnings: [result.message || "No verified price data available."], meta: { tool: name, latencyMs: 0 } };
          const row = facts(result.data);
          return { status: "OK", data: row, evidenceRefs: [`price:${row.priceRowId}`], meta: { tool: name, latencyMs: 0 } };
        }
        case "get_price_history": {
          const days = typeof args.days === "number" ? args.days : 30;
          const result = await PriceTools.getPriceHistory({
            productId: String(args.commodity),
            marketId: typeof args.market === "string" ? args.market : "Dambulla",
            days,
            sourceOrganization: "HARTI",
            priceType: "wholesale",
            unit: "Rs/kg",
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
        case "compare_periods": {
          const recent = typeof args.recentDays === "number" ? args.recentDays : 30;
          const earlier = typeof args.earlierDays === "number" ? args.earlierDays : 30;
          const end = new Date();
          const recentStart = new Date(end.getTime() - recent * 86_400_000);
          const earlierEnd = new Date(recentStart.getTime() - 86_400_000);
          const earlierStart = new Date(earlierEnd.getTime() - earlier * 86_400_000);
          const result = await agricultureDataService.comparePeriods({
            productId: String(args.commodity),
            marketId: String(args.market),
            basePeriod: { start: recentStart, end, label: `last ${recent} days` },
            comparisonPeriod: { start: earlierStart, end: earlierEnd, label: `previous ${earlier} days` },
          });
          return {
            status: "OK",
            data: {
              direction: result.direction,
              changePercent: result.percentageChangeMean,
              recentMean: result.basePeriod.statistics.mean,
              earlierMean: result.comparisonPeriod.statistics.mean,
              recentCount: result.basePeriod.recordCount,
              earlierCount: result.comparisonPeriod.recordCount,
            },
            meta: { tool: name, latencyMs: 0 },
          };
        }
        case "get_market_statistics": {
          const result = await agricultureDataService.getMarketAnalytics(String(args.commodity), typeof args.market === "string" ? args.market : "Dambulla");
          return {
            status: "OK",
            data: {
              commodity: result.dimensions.commodity,
              market: result.dimensions.market,
              observedDate: result.current.observedDate,
              modalPrice: result.current.value,
              monthOverMonthPercent: result.monthOverMonthPercent,
              yearOverYearPercent: result.yearOverYearPercent,
              historicalPercentile: result.historicalPercentile,
              sameMonthMedian: result.windows.fiveYearSameMonthBaseline.median,
              unusual: result.historicalPercentile >= 85 || result.historicalPercentile <= 15,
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
          const result = await WeatherTool.getWeatherData({ location: String(args.location), daysBack: 7 });
          if (result.status !== "OK" || !result.current) {
            return { status: "UNAVAILABLE", warnings: [result.message], nextActions: ["discover_sources for official seasonal guidance", "do not invent rainfall"], meta: { tool: name, latencyMs: 0 } };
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
            },
            evidenceRefs: [`weather:${result.current.location}`],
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
          const query = String(args.query ?? args.topic ?? "");
          const cacheKey = `${name}:${query}`;
          const cached = readArchiveCache(cacheKey);
          if (cached) return cached;
          const hits = await rag.search({ query, topK: 4 });
          if (!hits.length) return { status: "NO_DATA", warnings: ["Nothing in the ingested bulletins matched."], nextActions: ["discover_sources"], meta: { tool: name, latencyMs: 0 } };
          const envelope: ToolEnvelope = {
            status: "OK",
            data: {
              note: "Evidence blocks only. These are not a crop recommendation.",
              blocks: hits.slice(0, ctx.budgets.maxEvidenceBlocks).map((hit) => ({ id: hit.evidenceId, title: hit.title, source: hit.sourceOrganization, text: hit.text.slice(0, 500), url: hit.url })),
            },
            evidenceRefs: hits.map((hit) => hit.evidenceId),
            meta: { tool: name, latencyMs: 0 },
          };
          archiveCache.set(cacheKey, { at: Date.now(), envelope });
          return envelope;
        }
        case "discover_sources": {
          const query = String(args.query);
          const hits = await search.search(query, 6);
          const freshnessMatters = args.freshnessMatters === true;
          const candidates = hits.map((hit) => {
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
          }).sort((a, b) => b.rank - a.rank).slice(0, 5).map(({ rank: _rank, ...candidate }) => candidate);
          if (!candidates.length) return { status: "NO_DATA", warnings: ["No source candidates."], nextActions: ["answer with the limitation that no source was found"], meta: { tool: name, latencyMs: 0 } };
          return { status: "OK", data: { candidates }, meta: { tool: name, latencyMs: 0 } };
        }
        case "inspect_source": {
          const url = String(args.url);
          const policy = classifySourceUrl(url);
          if (policy.decision === "REJECTED") return { status: "ERROR", warnings: ["That address is not allowed."], meta: { tool: name, latencyMs: 0 } };
          const fetched = await fetcher.fetch(url, { timeoutMs: 8000, maxRetries: 0, maxSizeInBytes: 1_000_000 });
          if (!fetched.html) return { status: "ERROR", warnings: [fetched.error || "The page could not be read."], nextActions: ["inspect a different source"], meta: { tool: name, latencyMs: 0 } };
          const blocks = selectBlocks(htmlToBlocks(fetched.html, url), String(args.query), ctx.budgets.maxEvidenceBlocks).map((block) => ({
            id: block.id,
            type: block.type,
            headingPath: block.headingPath,
            text: block.text?.slice(0, 500),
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
        case "investigate_crop_problem": {
          const { CropInvestigationGraphRunner } = await import("../crop/index.js");
          const runner = new CropInvestigationGraphRunner();
          const state = LankaPriceStateSchema.parse({
            requestId: `crop_${Date.now()}`,
            userMessage: String(args.problem),
            language: ctx.language,
            entities: { crops: typeof args.crop === "string" ? [args.crop] : [], markets: [], locations: [] },
          });
          const started = await runner.start(state);
          const response = started.state.response;
          if (response?.type === "question") {
            return {
              status: "NEEDS_USER",
              data: {
                sessionId: response.sessionId,
                questionId: response.questionId,
                questionText: response.questionText,
                turnIndex: response.turnIndex,
                purpose: response.purpose,
              },
              meta: { tool: name, latencyMs: 0 },
            };
          }
          if (response && "content" in response && typeof response.content === "string") {
            return { status: "OK", data: { summary: response.content.slice(0, 800) }, meta: { tool: name, latencyMs: 0 } };
          }
          return { status: "OK", data: { summary: "The crop investigation finished without a further question." }, meta: { tool: name, latencyMs: 0 } };
        }
        default:
          return { status: "ERROR", warnings: [`Unknown tool ${name}.`], meta: { tool: name, latencyMs: 0 } };
      }
    } catch (error) {
      return fail(name, error);
    }
  },
};

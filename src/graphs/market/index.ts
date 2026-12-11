import { LankaPriceState } from "../../schemas/state.js";
import { PriceTools, NO_VERIFIED_PRICE_MESSAGE } from "../../tools/price/index.js";
import {
  calculateSummaryStatistics,
  calculateVolatility,
  calculateMovingAverage,
  detectAnomalies,
  calculatePercentageChange,
  calculateMarketSpread,
} from "./analytics.js";
import { EvidenceStore } from "../../evidence/store.js";
import { ResearchGraphRunner } from "../research/index.js";
import { ClaimVerificationEngine } from "../../claims/verifier.js";
import { PriceResponseSchema, TrendResponseSchema, ComparisonResponseSchema } from "../../schemas/response.js";
import { agricultureDataService } from "../../services/data_intelligence.js";

export class MarketGraphRunner {
  private researchRunner = new ResearchGraphRunner();
  private claimVerifier = new ClaimVerificationEngine();

  public async run(state: LankaPriceState): Promise<LankaPriceState> {
    if (!state.toolResults) {
      state.toolResults = [];
    }
    const crops = state.entities.crops;
    const markets = state.entities.markets;

    // An unresolved crop is never replaced with a different commodity.
    if (crops.length === 0) {
      state.response = {
        type: "answer", language: state.language, content: NO_VERIFIED_PRICE_MESSAGE,
        verifiedClaims: [], sources: [], actions: [],
      };
      return state;
    }

    const productId = crops[0];
    const marketId = markets.length > 0 ? markets[0] : "dambulla_dec";

    // Display names are replaced by canonical database names as soon as a query resolves.
    let productName = productId;
    let marketName = marketId;

    // 1. Check for Market Comparison Request
    if (state.intent === "MARKET_COMPARISON" || markets.length > 1) {
      const compareMarketIds = markets.length > 1 ? markets : ["dambulla_dec", "pettah_wh"];
      const compData = await PriceTools.compareMarkets({
        productId,
        marketIds: compareMarketIds,
      });
      productName = compData.productName;

      state.toolResults.push({
        toolName: "compare_markets",
        input: { productId, marketIds: compareMarketIds },
        output: compData,
        timestamp: new Date(),
        success: true,
      });

      if (compData.comparisons.length === 0) {
        state.response = {
          type: "answer",
          language: state.language,
          content: NO_VERIFIED_PRICE_MESSAGE,
          verifiedClaims: [],
          sources: [],
          actions: [],
        };
        return state;
      }

      const spread = calculateMarketSpread(compData.comparisons);
      const summaryText =
        state.language === "si"
          ? `${productName} සඳහා මිල සැසඳීම: වැඩිම මිල ${spread.highestMarket} හිද (රු. ${spread.markets[spread.markets.length - 1]?.modalPrice}), අඩුම මිල ${spread.lowestMarket} හිද (රු. ${spread.markets[0]?.modalPrice}) වාර්තා වේ. වෙළඳපොළ පරතරය ${spread.spreadPercentage}%.`
          : `Price comparison for ${productName}: Highest at ${spread.highestMarket} (Rs. ${spread.markets[spread.markets.length - 1]?.modalPrice}), lowest at ${spread.lowestMarket} (Rs. ${spread.markets[0]?.modalPrice}). Market spread is ${spread.spreadPercentage}%.`;

      state.response = ComparisonResponseSchema.parse({
        type: "comparison",
        language: state.language,
        product: { id: productId, name: productName },
        date: compData.comparisons[0]?.date || new Date().toISOString().split("T")[0],
        markets: spread.markets,
        spreadPercentage: spread.spreadPercentage,
        highestMarket: spread.highestMarket,
        lowestMarket: spread.lowestMarket,
        summary: summaryText,
        actions: [
          { id: "act_trend", label: "View 30-Day Trend", actionType: "inspect" },
          { id: "act_learn", label: "Supply Chain Insights", actionType: "learn" },
        ],
      });
      return state;
    }

    const qLower = state.userMessage.toLowerCase();
    const isPeriodComp =
      qLower.includes("last year") ||
      qLower.includes("last month") ||
      qLower.includes("past month") ||
      qLower.includes("past 30") ||
      qLower.includes("year-on-year") ||
      qLower.includes("month-on-month") ||
      qLower.includes("ගිය අවුරුද්ද") ||
      qLower.includes("ගිය මාස") ||
      qLower.includes("පසුගිය මාස") ||
      qLower.includes("கடந்த மாத") ||
      qLower.includes("கடந்த வருட") ||
      qLower.includes("கடந்த 30") ||
      (qLower.includes("compare") && (qLower.includes("september") || qLower.includes("month") || qLower.includes("year")));

    if (isPeriodComp) {
      try {
        const pComp = await agricultureDataService.comparePeriods({
          productId,
          marketId,
          basePeriod: { start: new Date(Date.now() - 30 * 86400000), end: new Date() },
          comparisonPeriod: { start: new Date(Date.now() - 395 * 86400000), end: new Date(Date.now() - 365 * 86400000) },
        });
        if (!state.toolResults.some((t) => t.toolName === "compare_periods")) {
          state.toolResults.push({
            toolName: "compare_periods",
            input: { productId, marketId },
            output: pComp,
            timestamp: new Date(),
            success: true,
          });
        }
      } catch {
        // ignore
      }
    }

    // 2. Query DB for latest price record if not pure historical analysis
    const isPureHistorical =
      state.intent === "PRICE_TREND" &&
      !qLower.includes("today") &&
      !qLower.includes("current") &&
      !qLower.includes("අද") &&
      !qLower.includes("ඉන්‍ර");

    let currentPriceData: any = null;

    if (!isPureHistorical) {
      const priceResult = await agricultureDataService.getCurrentPrice({ productId, marketId });
      state.toolResults.push({
        toolName: "get_current_price",
        input: { productId, marketId },
        output: priceResult,
        timestamp: new Date(),
        success: priceResult.found,
      });

      if (!priceResult.found || !priceResult.data) {
        if (state.intent === "PRICE_LOOKUP") {
          state.response = {
            type: "answer",
            language: state.language,
            content: NO_VERIFIED_PRICE_MESSAGE,
            verifiedClaims: [],
            sources: [],
            actions: [],
          };
          return state;
        }
      } else {
        currentPriceData = priceResult.data;
        productName = priceResult.data.product.nameEn;
        marketName = priceResult.data.market.nameEn;
        state.evidence.push(
          EvidenceStore.fromPriceRecord({
            productId,
            productName,
            marketId,
            marketName,
            date: new Date(currentPriceData.date),
            modalPrice: currentPriceData.modalPrice,
            minPrice: currentPriceData.minPrice,
            maxPrice: currentPriceData.maxPrice,
            unit: currentPriceData.unit,
          })
        );
      }
    }

    // 3. Simple Price Lookup without Explanation or Trend
    if (state.intent === "PRICE_LOOKUP" && currentPriceData) {
      const summary =
        state.language === "si"
          ? `${currentPriceData.date} දින ${marketName} හි ${productName} තොග මිල: රු. ${currentPriceData.modalPrice} / ${currentPriceData.unit} (අවම: රු. ${currentPriceData.minPrice}, උපරිම: රු. ${currentPriceData.maxPrice}) [මූලාශ්‍රය: ${currentPriceData.source.organization}].`
          : `Verified wholesale price for ${productName} at ${marketName} on ${currentPriceData.date}: Rs. ${currentPriceData.modalPrice} per ${currentPriceData.unit} (Range: Rs. ${currentPriceData.minPrice} - ${currentPriceData.maxPrice}) [Source: ${currentPriceData.source.organization}].`;

      state.response = PriceResponseSchema.parse({
        type: "price",
        language: state.language,
        product: { id: productId, name: productName },
        market: { id: marketId, name: marketName },
        date: currentPriceData.date,
        modalPrice: currentPriceData.modalPrice,
        minPrice: currentPriceData.minPrice,
        maxPrice: currentPriceData.maxPrice,
        unit: currentPriceData.unit,
        freshnessStatus: currentPriceData.freshnessStatus,
        formattedSummary: summary,
        isAvailable: true,
        sourceOrganization: currentPriceData.source.organization,
        sourceType: currentPriceData.source.sourceType,
        sourceDocumentId: currentPriceData.source.documentId,
        dataQuality: currentPriceData.dataQuality,
        actions: [
          { id: "act_trend", label: "View Trend", actionType: "inspect" },
          { id: "act_compare", label: "Compare Markets", actionType: "inspect" },
        ],
      });
      return state;
    }

    // 4. Need Analytics and/or Explanation
    const historyResult = await agricultureDataService.getHistoricalPrices({
      productId,
      marketId,
      sourceOrganization: "HARTI",
      priceType: "wholesale",
      unit: "Rs/kg",
      aggregation: "raw",
    });
    const history = historyResult.series;
    productName = historyResult.productName ?? productName;
    marketName = history[0]?.marketName ?? marketName;
    if (!state.toolResults.some((t) => t.toolName === "get_price_history")) {
      state.toolResults.push({
        toolName: "get_price_history",
        input: { productId, marketId, aggregation: "raw" },
        output: historyResult,
        timestamp: new Date(),
        success: true,
      });
    }

    // Fetch multi-year historical statistics baseline
    const statsResult = await agricultureDataService.getMarketStatistics(
      productId,
      marketId
    );
    if (!state.toolResults.some((t) => t.toolName === "get_market_statistics")) {
      state.toolResults.push({
        toolName: "get_market_statistics",
        input: { productId, marketId },
        output: statsResult,
        timestamp: new Date(),
        success: true,
      });
    }

    let percentageChange = 0;
    let volatility = 0;
    let movingAvg7d: number | undefined;
    let movingAvg30d: number | undefined;
    let anomalies: any[] = [];

    if (history.length > 1) {
      const series = history.map((h) => ({ date: new Date(h.date), price: h.modalPrice }));
      const prices = history.map((h) => h.modalPrice);

      percentageChange = calculatePercentageChange(
        prices[0],
        prices[prices.length - 1]
      );
      volatility = calculateVolatility(prices);
      movingAvg7d = calculateMovingAverage(series, 7);
      movingAvg30d = calculateMovingAverage(series, 30);
      anomalies = detectAnomalies(series);
    }

    let explanationText: string | undefined;

    // 5. Need Explanation? Branch to Research Graph
    if (state.intent === "PRICE_EXPLANATION") {
      const researchQuery = `Sri Lanka ${productName} price increase supply weather factors ${marketName}`;
      const researchSubState = await this.researchRunner.run({
        ...state,
        userMessage: researchQuery,
      });

      // Integrate research evidence, sources, and tool results into state without duplicates
      state.evidence.push(...researchSubState.evidence);
      state.sources.push(...researchSubState.sources);
      for (const tr of researchSubState.toolResults) {
        if (!state.toolResults.some((t) => t.toolName === tr.toolName && JSON.stringify(t.input) === JSON.stringify(tr.input))) {
          state.toolResults.push(tr);
        }
      }
      // Verify causal claims (strict correlation vs causation guard)
      const draftClaims = [
        {
          id: "claim_price_rise",
          claimText: `${productName} price increased by ${percentageChange}% over the month in ${marketName}.`,
          claimType: "factual_price",
        },
        ...researchSubState.claims.map((c) => ({
          id: c.id,
          claimText: c.claimText,
          claimType: c.claimType,
        })),
      ];

      const verificationResult = this.claimVerifier.verifyClaims(draftClaims, state.evidence);
      state.claims = verificationResult.claims.filter((c) => c.status !== "UNSUPPORTED");

      const latestPrice = currentPriceData?.modalPrice || history[history.length - 1]?.modalPrice || 0;
      const startPrice = history[0]?.modalPrice || latestPrice;

      const verifiedCauses = verificationResult.claims.filter((claim) => claim.causalLinkVerified);
      const causalConclusion = verifiedCauses.length > 0
        ? verifiedCauses.map((claim) => claim.claimText).join(" ")
        : state.language === "si"
          ? "මෙම මිල වෙනසට හේතුවක් ලෙස සැපයුම, අස්වනු හෝ ප්‍රවාහන බලපෑමක් සම්බන්ධ කරන ප්‍රමාණවත් විශ්වාසනීය සාක්ෂි හමු නොවීය."
          : "Insufficient causal evidence: no reliable compatible source linked this price movement to a supply, harvest, or transport mechanism.";
      explanationText = state.language === "si"
        ? `${marketName} හි ${productName} මිල පසුගිය මාසය තුළ ${percentageChange}% කින් වෙනස් වී ඇත (රු. ${startPrice} සිට රු. ${latestPrice} දක්වා). ${causalConclusion}`
        : `Wholesale prices of ${productName} in ${marketName} changed by ${percentageChange}% over the month (from Rs. ${startPrice} to Rs. ${latestPrice}/kg). ${causalConclusion}`;
    }

    const direction = percentageChange > 2 ? "up" : percentageChange < -2 ? "down" : "stable";

    state.response = TrendResponseSchema.parse({
      type: "trend",
      language: state.language,
      product: { id: productId, name: productName },
      market: { id: marketId, name: marketName },
      period: "30 Days",
      percentageChange,
      direction,
      volatility,
      movingAverage7d: movingAvg7d,
      movingAverage30d: movingAvg30d,
      anomaliesDetected: anomalies,
      historicalContext: {
        fiveYearSameMonthMean: statsResult.historicalMonthMean,
        fiveYearSameMonthMedian: statsResult.historicalMonthMedian,
        percentileRank: statsResult.historicalPercentile,
        isUnusual: statsResult.isUnusual,
        dataCoverage: statsResult.fiveYearSameMonthPrices.map((p) => p.year.toString()).join(", "),
        sources: currentPriceData?.source?.organization ? [currentPriceData.source.organization] : ["HARTI"],
      },
      explanation: explanationText,
      actions: [
        { id: "act_learn", label: "Learn Price Factors", actionType: "learn" },
        { id: "act_sources", label: "View Official Sources", actionType: "show_sources" },
      ],
    });

    return state;
  }
}

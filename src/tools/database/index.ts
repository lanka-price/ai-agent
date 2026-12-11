import { z } from "zod";
import { agricultureDataService } from "../../services/data_intelligence.js";

export const GetCurrentPriceToolSchema = z.object({
  product: z.string().describe("Canonical product identifier, e.g. 'chilli_green', 'tomato', 'onion_big'"),
  market: z.string().optional().describe("Canonical market identifier, e.g. 'dambulla_dec', 'pettah_wh'"),
  date: z.string().optional().describe("Observation date YYYY-MM-DD"),
  sourceOrganization: z.string().optional().describe("Exact source dimension, e.g. HARTI or CBSL"),
  priceType: z.enum(["wholesale", "retail"]).optional(),
  unit: z.string().default("Rs/kg"),
});

export const GetPriceHistoryToolSchema = z.object({
  product: z.string().describe("Canonical product identifier"),
  market: z.string().optional().describe("Canonical market identifier"),
  district: z.string().optional(),
  sourceOrganization: z.string().optional().describe("Filter by organization, e.g. 'HARTI', 'Department of Agriculture'"),
  startDate: z.string().optional().describe("Start date YYYY-MM-DD"),
  endDate: z.string().optional().describe("End date YYYY-MM-DD"),
  aggregation: z.enum(["daily", "weekly", "monthly", "yearly", "raw"]).default("daily"),
  priceType: z.enum(["wholesale", "retail"]).optional(),
  unit: z.string().default("Rs/kg"),
});

export const CompareMarketPricesToolSchema = z.object({
  product: z.string().describe("Canonical product identifier"),
  marketIds: z.array(z.string()).min(1).describe("List of market identifiers to compare"),
});

export const ComparePricePeriodsToolSchema = z.object({
  product: z.string().describe("Canonical product identifier"),
  market: z.string().default("dambulla_dec").describe("Canonical market identifier"),
  basePeriodStart: z.string().describe("Base period start YYYY-MM-DD"),
  basePeriodEnd: z.string().describe("Base period end YYYY-MM-DD"),
  basePeriodLabel: z.string().optional(),
  comparisonPeriodStart: z.string().describe("Comparison period start YYYY-MM-DD"),
  comparisonPeriodEnd: z.string().describe("Comparison period end YYYY-MM-DD"),
  comparisonPeriodLabel: z.string().optional(),
});

export const SearchHistoricalDataToolSchema = z.object({
  query: z.string().describe("Search terms across price records, reports, organizations, and years"),
  limit: z.number().default(5),
});

export const GetDataCoverageToolSchema = z.object({
  product: z.string().describe("Canonical product identifier"),
});

export const GetPriceEvidenceToolSchema = z.object({
  product: z.string().describe("Canonical product identifier"),
  market: z.string().default("dambulla_dec").describe("Canonical market identifier"),
});

export class DatabaseTools {
  public static async getCurrentPrice(input: z.infer<typeof GetCurrentPriceToolSchema>) {
    return agricultureDataService.getCurrentPrice({
      productId: input.product,
      marketId: input.market,
      date: input.date,
      sourceOrganization: input.sourceOrganization ?? "HARTI",
      priceType: input.priceType ?? "wholesale",
      unit: input.unit,
    });
  }

  public static async getPriceHistory(input: z.infer<typeof GetPriceHistoryToolSchema>) {
    return agricultureDataService.getHistoricalPrices({
      productId: input.product,
      marketId: input.market,
      district: input.district,
      sourceOrganization: input.sourceOrganization,
      priceType: input.priceType,
      startDate: input.startDate ? new Date(input.startDate) : undefined,
      endDate: input.endDate ? new Date(input.endDate) : undefined,
      aggregation: input.aggregation,
      unit: input.unit,
    });
  }

  public static async compareMarketPrices(input: z.infer<typeof CompareMarketPricesToolSchema>) {
    return agricultureDataService.compareMarkets(input.product, input.marketIds);
  }

  public static async comparePricePeriods(input: z.infer<typeof ComparePricePeriodsToolSchema>) {
    return agricultureDataService.comparePeriods({
      productId: input.product,
      marketId: input.market,
      basePeriod: {
        start: new Date(input.basePeriodStart),
        end: new Date(input.basePeriodEnd),
        label: input.basePeriodLabel,
      },
      comparisonPeriod: {
        start: new Date(input.comparisonPeriodStart),
        end: new Date(input.comparisonPeriodEnd),
        label: input.comparisonPeriodLabel,
      },
    });
  }

  public static async searchHistoricalData(input: z.infer<typeof SearchHistoricalDataToolSchema>) {
    return agricultureDataService.searchHistoricalRecords(input.query, input.limit);
  }

  public static async searchMarketReports(input: z.infer<typeof SearchHistoricalDataToolSchema>) {
    return agricultureDataService.searchHistoricalRecords(input.query, input.limit);
  }

  public static async searchSourceDocuments(input: z.infer<typeof SearchHistoricalDataToolSchema>) {
    return agricultureDataService.searchHistoricalRecords(input.query, input.limit);
  }

  public static async getDataCoverage(input: z.infer<typeof GetDataCoverageToolSchema>) {
    return agricultureDataService.getAvailableDataCoverage(input.product);
  }

  public static async getPriceEvidence(input: z.infer<typeof GetPriceEvidenceToolSchema>) {
    return agricultureDataService.getPriceEvidence(input.product, input.market);
  }
}

import { tool } from "@langchain/core/tools";

export const getCurrentPriceTool = tool(
  async (input) => {
    const res = await agricultureDataService.getCurrentPrice({
      productId: input.productId || input.product || "",
      marketId: input.marketId || input.market,
      date: input.date,
      sourceOrganization: input.sourceOrganization ?? "HARTI",
      priceType: input.priceType ?? "wholesale",
      unit: input.unit ?? "Rs/kg",
    });
    return JSON.stringify(res);
  },
  {
    name: "get_current_price",
    description: "Get latest verified price with source organization, document, and quality metadata",
    schema: z.object({
      productId: z.string().optional(),
      product: z.string().optional(),
      marketId: z.string().optional(),
      market: z.string().optional(),
      date: z.string().optional(),
      sourceOrganization: z.string().optional(),
      priceType: z.enum(["wholesale", "retail"]).optional(),
      unit: z.string().optional(),
    }),
  }
);

export const getHistoricalPricesTool = tool(
  async (input) => {
    const res = await agricultureDataService.getHistoricalPrices({
      productId: input.productId || input.product || "",
      marketId: input.marketId || input.market,
      sourceOrganization: input.sourceOrganization,
      startDate: input.startDate ? new Date(input.startDate) : undefined,
      endDate: input.endDate ? new Date(input.endDate) : undefined,
      aggregation: input.aggregation as any,
    });
    return JSON.stringify(res);
  },
  {
    name: "get_historical_prices",
    description: "Get historical price series with aggregation, statistics, and source coverage",
    schema: z.object({
      productId: z.string().optional(),
      product: z.string().optional(),
      marketId: z.string().optional(),
      market: z.string().optional(),
      sourceOrganization: z.string().optional(),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
      aggregation: z.string().optional(),
    }),
  }
);

export const compareMarketsTool = tool(
  async (input) => {
    const res = await agricultureDataService.compareMarkets(input.productId, input.marketIds);
    return JSON.stringify(res);
  },
  {
    name: "compare_markets",
    description: "Compare prices across multiple markets on a given date",
    schema: z.object({
      productId: z.string(),
      marketIds: z.array(z.string()),
    }),
  }
);

export const comparePeriodsTool = tool(
  async (input) => {
    const res = await agricultureDataService.comparePeriods({
      productId: input.productId,
      marketId: input.marketId,
      basePeriod: {
        start: new Date(input.baseStart),
        end: new Date(input.baseEnd),
        label: input.baseLabel,
      },
      comparisonPeriod: {
        start: new Date(input.comparisonStart),
        end: new Date(input.comparisonEnd),
        label: input.comparisonLabel,
      },
    });
    return JSON.stringify(res);
  },
  {
    name: "compare_periods",
    description: "Compare two date periods calculating percentage change and statistical shift",
    schema: z.object({
      productId: z.string(),
      marketId: z.string(),
      baseStart: z.string(),
      baseEnd: z.string(),
      baseLabel: z.string().optional(),
      comparisonStart: z.string(),
      comparisonEnd: z.string(),
      comparisonLabel: z.string().optional(),
    }),
  }
);

export const searchHistoricalDataTool = tool(
  async (input) => {
    const res = await agricultureDataService.searchHistoricalRecords(input.query, input.limit || 5);
    return JSON.stringify(res);
  },
  {
    name: "search_historical_data",
    description: "Search across historical price records, bulletins, and circulars",
    schema: z.object({
      query: z.string(),
      limit: z.number().optional(),
    }),
  }
);

export const getDataCoverageTool = tool(
  async (input) => {
    const res = await agricultureDataService.getAvailableDataCoverage(input.productId);
    return JSON.stringify(res);
  },
  {
    name: "get_data_coverage",
    description: "Inspect available historical date ranges, markets, and source organizations in the database",
    schema: z.object({
      productId: z.string(),
    }),
  }
);

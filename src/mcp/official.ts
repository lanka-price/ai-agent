import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { agricultureDataService } from "../services/data_intelligence.js";
import { agriRAGTool } from "../tools/rag/index.js";

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

export function createLankaPriceMcpServer(): McpServer {
  const server = new McpServer({ name: "lanka-price", version: "1.0.0" });
  server.registerTool("get_current_price", {
    description: "Read the latest real price observations with row-level provenance. Unspecified dimensions remain separated.",
    inputSchema: {
      product: z.string().min(1), market: z.string().optional(), source: z.string().optional(),
      priceType: z.enum(["wholesale", "retail"]).optional(), unit: z.string().optional(), date: z.string().optional(),
    },
  }, async (input) => textResult(await agricultureDataService.getCurrentPrice({
    productId: input.product, marketId: input.market, sourceOrganization: input.source,
    priceType: input.priceType, unit: input.unit, date: input.date,
  })));

  server.registerTool("get_price_history", {
    description: "Read bounded, keyset-paginated price history without blending source/type/unit dimensions.",
    inputSchema: {
      product: z.string().min(1), market: z.string().optional(), source: z.string().optional(),
      priceType: z.enum(["wholesale", "retail"]).optional(), unit: z.string().optional(),
      from: z.string().optional(), to: z.string().optional(), limit: z.number().int().min(1).max(500).default(200),
      cursorDate: z.string().optional(), cursorId: z.string().optional(),
      aggregation: z.enum(["raw", "daily", "weekly", "monthly", "yearly"]).default("raw"),
    },
  }, async (input) => textResult(await agricultureDataService.getHistoricalPrices({
    productId: input.product, marketId: input.market, sourceOrganization: input.source,
    priceType: input.priceType, unit: input.unit,
    startDate: input.from ? new Date(input.from) : undefined, endDate: input.to ? new Date(input.to) : undefined,
    limit: input.limit, aggregation: input.aggregation,
    cursor: input.cursorDate && input.cursorId ? { date: input.cursorDate, id: input.cursorId } : undefined,
  })));

  server.registerTool("compare_markets", {
    description: "Compare one commodity across explicitly named markets using identical HARTI wholesale Rs/kg dimensions.",
    inputSchema: { product: z.string().min(1), markets: z.array(z.string()).min(1).max(18) },
  }, async (input) => textResult(await agricultureDataService.compareMarkets(input.product, input.markets)));

  server.registerTool("get_data_coverage", {
    description: "Return real record counts, date bounds, dimensions, markets, and yearly coverage.",
    inputSchema: { product: z.string().min(1) },
  }, async (input) => textResult(await agricultureDataService.getAvailableDataCoverage(input.product)));

  server.registerTool("search_sources", {
    description: "Hybrid FTS and semantic search over persistent agricultural source-document chunks with provenance.",
    inputSchema: {
      query: z.string().min(2).max(500), sourceOrganizations: z.array(z.string()).optional(),
      commodities: z.array(z.string()).optional(), markets: z.array(z.string()).optional(),
      language: z.enum(["si", "ta", "en", "mixed"]).optional(), limit: z.number().int().min(1).max(20).default(5),
    },
  }, async (input) => textResult(await agriRAGTool.retrieve({ ...input, topK: input.limit })));
  return server;
}

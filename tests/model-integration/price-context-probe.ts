import { productionTools } from "../../src/graphs/farmer/production-tools.js";
import type { ToolContext } from "../../src/graphs/farmer/types.js";

const ctx: ToolContext = {
  prior: [],
  language: "si",
  budgets: { maxIterations: 4, maxToolCalls: 4, maxWebSearches: 0, maxFetchedSources: 0, maxEvidenceBlocks: 4, maxRuntimeMs: 20000 },
  webSearches: 0,
  fetches: 0,
};

const onion = await productionTools.call("get_market_statistics", { commodity: "Big Onion", market: "Narahenpita" }, ctx);
const rice = await productionTools.call("compare_periods", { commodity: "Nadu Rice", market: "Narahenpita", span: "year" }, ctx);
const rag = await productionTools.call("search_rag", { query: "documents that support the price" }, ctx);
const blocks = ((rag.data as { blocks?: Array<{ url?: string; title?: string }> } | undefined)?.blocks ?? []);
console.log(JSON.stringify({
  onion: { status: onion.status, data: onion.data, warnings: onion.warnings },
  rice: { status: rice.status, data: rice.data, warnings: rice.warnings },
  fixtureHits: blocks.filter((block) => /invalid|persistence fixture|essential_items/i.test(`${block.url} ${block.title}`)).length,
  ragStatus: rag.status,
  ragTitles: blocks.map((block) => block.title).slice(0, 4),
}, null, 2));

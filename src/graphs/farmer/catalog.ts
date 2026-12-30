import { z } from "zod";
import { GUIDE_CROPS } from "./official-guides.js";
import { AskFarmerSchema, PresentAnswerSchema } from "./presentation.js";
import type { CapabilityGroup, FarmerToolSpec } from "./types.js";

const commodity = z.string().min(2).describe("Crop name. Use the open card only when screenContextApplies is true.");
const market = z.string().min(2).describe("Market name. Use the open card only when screenContextApplies is true.");

export const toolCatalog: FarmerToolSpec[] = [
  {
    name: "get_current_price",
    group: "MARKET",
    description: "Observed price for one crop at one market: wholesale unless priceType is retail. Use for a rupee figure. Never estimate.",
    schema: z.object({ commodity, market: market.optional(), priceType: z.enum(["wholesale", "retail"]).optional() }),
  },
  {
    name: "get_price_history",
    group: "MARKET",
    description: "Observed price series for one crop. Direction and percentages come from recorded rows.",
    schema: z.object({ commodity, market: market.optional(), days: z.number().int().min(7).max(365).default(30) }),
  },
  {
    name: "compare_markets",
    group: "MARKET",
    description: "Compare the latest observed price of one crop across named markets. Do not use for a single-market question.",
    schema: z.object({ commodity, markets: z.array(z.string().min(2)).min(2).max(6) }),
  },
  {
    name: "compare_commodities",
    group: "MARKET",
    description: "Compare the latest observed prices of several crops at one market. Use when the farmer asks which crop is higher at this market.",
    schema: z.object({ market, commodities: z.array(z.string().min(2)).min(2).max(6) }),
  },
  {
    name: "compare_periods",
    group: "MARKET",
    description: "Compare two observed windows for one crop at one market. Use span year for last year and span month for last month. The percentage is calculated by the server.",
    schema: z.object({
      commodity,
      market,
      span: z.enum(["window", "year", "month"]).optional(),
      recentDays: z.number().int().min(7).max(180).default(30),
      earlierDays: z.number().int().min(7).max(180).default(30),
    }),
  },
  {
    name: "get_market_statistics",
    group: "MARKET",
    description: "Where the latest observed price sits against earlier same-month records for the same crop, market, source, and unit. Use when the farmer asks if a price is high or unusual.",
    schema: z.object({ commodity, market: market.optional() }),
  },
  {
    name: "get_data_coverage",
    group: "MARKET",
    description: "Earliest and latest dates for which this crop has observed prices. Use when a history request might be outside the records.",
    schema: z.object({ commodity }),
  },
  {
    name: "get_weather_data",
    group: "WEATHER",
    description: "Observed weather for a place. If status is UNAVAILABLE, say weather is not available. Do not invent rainfall, and do not replace it with a season guess.",
    schema: z.object({ location: z.string().min(2) }),
  },
  {
    name: "resolve_location",
    group: "RESEARCH",
    description: "Look up a place the farmer named. Returns district, province, and a town centroid with a source. It does not say what to grow, and it does not assign a season. If NO_DATA, the place is not in the administrative list.",
    schema: z.object({ query: z.string().min(2).max(120) }),
  },
  {
    name: "get_crop_guidance",
    group: "RESEARCH",
    description: "Search the archive for crop suitability evidence. Returns source blocks, not a crop list. If NO_DATA, call discover_sources. Do not recommend a crop that is absent from the blocks.",
    schema: z.object({ query: z.string().min(3).max(300) }),
  },
  {
    name: "get_crop_calendar",
    group: "RESEARCH",
    description: "Search the archive for planting-calendar evidence. Returns source blocks. It does not convert the current month into Maha or Yala. If NO_DATA, call discover_sources.",
    schema: z.object({ query: z.string().min(3).max(300) }),
  },
  {
    name: "search_rag",
    group: "RESEARCH",
    description: "Search ingested official bulletins. Use for causes, policy, and cultivation guidance already in the archive. If status is NO_DATA, choose discover_sources. Do not treat an empty archive as proof that nothing is known.",
    schema: z.object({ query: z.string().min(3).max(300) }),
  },
  {
    name: "discover_sources",
    group: "RESEARCH",
    description: "Find source candidates. Returns titles, urls, and scores only. It does not return page text. Call inspect_source for a candidate you need to read. Set freshnessMatters true only when the question depends on recent events.",
    schema: z.object({
      query: z.string().min(3).max(300),
      freshnessMatters: z.boolean().default(false),
    }),
  },
  {
    name: "inspect_source",
    group: "RESEARCH",
    description: "Read one discovered source. Returns a few relevant blocks, never the raw page. Use the url from discover_sources.",
    schema: z.object({ url: z.string().url(), query: z.string().min(3).max(300) }),
  },
  {
    name: "investigate_crop_problem",
    group: "CROP",
    description: "Find trusted crop-specific symptom and non-chemical management evidence for a plant problem. Use the farmer’s crop and symptoms. A match does not confirm a field diagnosis.",
    schema: z.object({
      crop: z.string().min(2).optional(),
      problem: z.string().min(3).max(2000),
    }),
  },
  {
    name: "inspect_document",
    group: "DOCUMENT",
    description: "Read one PDF bulletin. Text pages stay as text. A page with no text layer is read by OCR and tagged. Returns page text and detected table rows with page numbers. Use a url from discover_sources. Do not invent cells that are not in the file.",
    schema: z.object({ url: z.string().url(), query: z.string().min(3).max(300) }),
  },
  {
    name: "discover_images",
    group: "IMAGE",
    description: "Find captioned images on official pages for a symptom, pest, or crop stage. Returns image URL, caption, and source page. An image is not a diagnosis.",
    schema: z.object({ query: z.string().min(3).max(300) }),
  },
  {
    name: "read_crop_guide",
    group: "RESEARCH",
    description: "Read the official Department of Agriculture guide for a crop, in the farmer's language. Without section it returns the list of pest and disease entries, each with a one-line summary. Call it again with the entry's section number to read that entry in full: what to look for, control, the products and doses the guide recommends, and its photos. Section \"harvest\" gives harvesting and post-harvest handling. Choose the crop key by the name the farmer used: "
      + GUIDE_CROPS.map((crop) => `${crop.key} = ${crop.names.en} / ${crop.names.si} / ${crop.names.ta}`).join("; ") + ".",
    schema: z.object({
      crop: z.enum(GUIDE_CROPS.map((crop) => crop.key) as [string, ...string[]]),
      // Gemini rejects the "const" that z.literal emits in a function declaration; enum is accepted everywhere.
      section: z.union([z.number().int().min(0).max(120), z.enum(["harvest"])]).optional()
        .describe('Entry number from the list, or "harvest". Leave it out to get the list.'),
    }),
  },
  {
    name: "ask_farmer",
    group: "RESEARCH",
    description: "Ask the farmer one question before researching, when a fact that would change the answer is still missing. Write the question in the farmer's language and two to five short tappable options, each one concrete answer on its own (for example one crop, not a group of crops), most likely first. Never ask for something already said in the conversation.",
    schema: AskFarmerSchema,
  },
  {
    name: "present_answer",
    group: "RESEARCH",
    description: "Present the final answer once the research is sufficient. Lead with the direct answer to what the farmer asked, then short sections: what to do now as steps in order, treatment or control, recovery, where to get help. Add up to four fact tiles, pictures only from tool results, and what is not confirmed.",
    schema: PresentAnswerSchema,
  },
  {
    name: "get_agriculture_lesson_evidence",
    group: "LEARNING",
    description: "Retrieve archived guidance for a farming topic the farmer asked to learn. Returns evidence blocks, not a lesson script. If NO_DATA, call discover_sources. Do not recycle an unrelated crop lesson.",
    schema: z.object({ topic: z.string().min(3).max(300) }),
  },
];

export function toolsFor(groups: CapabilityGroup[]): FarmerToolSpec[] {
  if (groups.length === 0) return toolCatalog;
  const wanted = new Set(groups);
  return toolCatalog.filter((tool) => wanted.has(tool.group));
}

export function schemaCharacters(tools: FarmerToolSpec[]): number {
  return JSON.stringify(tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    shape: Object.keys(tool.schema.shape),
  }))).length;
}

export function toolByName(name: string): FarmerToolSpec | undefined {
  return toolCatalog.find((tool) => tool.name === name);
}

/** Which tool schemas are visible. This does not choose the order of calls. */
export function groupsForQuestion(message: string): CapabilityGroup[] {
  const q = message.toLowerCase();
  const groups = new Set<CapabilityGroup>(["RESEARCH"]);
  if (/price|cost|\brs\b|rupee|expensive|cheap|\bhigh\b|rise|rose|fell|unusual|compare|last year|last month|what about|මිල|වසර|සාපේක්ෂ|අසාමාන්‍ය|விலை|ஆண்டு|அசாதாரண|කීයද/.test(q)) groups.add("MARKET");
  if (/rain|weather|වැස්|කාලගුණ|மழை|வானிலை|grow|plant|harvest|cultiv|vegetable|වව|වගා/.test(q)) groups.add("WEATHER");
  if (/leaf|curl|pest|disease|insect|spray|symptom|whitefly|රෝග|කොළ|நோய்|பூச்சி/.test(q)) groups.add("CROP");
  if (/pdf|bulletin|document|table|පත්‍රිකා|ஆவண/.test(q)) groups.add("DOCUMENT");
  if (/image|photo|picture|diagram|symptom|pest|disease|පින්තූර|படம்/.test(q)) groups.add("IMAGE");
  if (/teach|learn|how do i|how to|පාඩම|கற்று|cultiv/.test(q)) groups.add("LEARNING");
  return [...groups];
}

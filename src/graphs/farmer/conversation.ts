import type { ScreenContext } from "./types.js";
import { screenContextApplies, spotCommodity, spotMarket } from "./references.js";

export type AnalysisKind = "unusual" | "year" | "recent" | "none";

export interface ConversationFocus {
  commodity?: string;
  market?: string;
  location?: string;
  task?: string;
}

export interface ResolvedFocus extends ConversationFocus {
  cardApplies: boolean;
  analysis: AnalysisKind;
  explicitCommodity?: string;
  explicitMarket?: string;
}

const memory = new Map<string, ConversationFocus>();

const CULTIVATION = /grow|plant|cultivat|what vegetables|වවන්න|වගා|பயிரிட|வளர்க்க/i;
const UNUSUAL = /unusual|අසාමාන්‍ය|අසාමානය|அசாதாரண/i;
const YEAR = /last year|previous year|year ago|year-over-year|පසුගිය වසර|කලින් වසර|ගිය වසර|கடந்த ஆண்டு|சென்ற ஆண்டு/i;
const RECENT = /last month|previous month|higher than|lower than|පසුගිය මාස|කලින් මාස|கடந்த மாதம்/i;

export function priceAnalysisKind(message: string): AnalysisKind {
  if (UNUSUAL.test(message)) return "unusual";
  if (YEAR.test(message)) return "year";
  if (RECENT.test(message)) return "recent";
  return "none";
}

function mentionedMarket(message: string): string | undefined {
  const named = spotMarket(message);
  if (named) return named;
  const about = /\bwhat about\s+([A-Za-z][A-Za-z .'-]{2,40})\??\s*$/i.exec(message.trim());
  if (!about) return undefined;
  const phrase = about[1].trim();
  if (spotCommodity(phrase)) return undefined;
  return phrase;
}

export function recallFocus(sessionId?: string): ConversationFocus {
  if (!sessionId) return {};
  return memory.get(sessionId) ?? {};
}

export function rememberFocus(sessionId: string | undefined, focus: ConversationFocus): void {
  if (!sessionId) return;
  const previous = memory.get(sessionId) ?? {};
  memory.set(sessionId, {
    commodity: focus.commodity ?? previous.commodity,
    market: focus.market ?? previous.market,
    location: focus.location ?? previous.location,
    task: focus.task ?? previous.task,
  });
}

const PRICE_TOOLS = new Set(["get_current_price", "get_price_history", "compare_markets", "compare_commodities", "compare_periods", "get_market_statistics", "get_data_coverage"]);

/** The farmer's words and the open card choose the crop and market. A model argument does not. */
export function applyPriceFocus(name: string, args: Record<string, unknown>, focus: ResolvedFocus): Record<string, unknown> {
  if (!PRICE_TOOLS.has(name) || !focus.commodity) return { ...args };
  const next = { ...args };
  if (!focus.explicitCommodity) next.commodity = focus.commodity;
  if (focus.explicitMarket) next.market = focus.explicitMarket;
  else if (focus.market && name !== "compare_markets") next.market = focus.market;
  if (name === "compare_periods" && next.span == null) {
    if (focus.analysis === "year") next.span = "year";
    if (focus.analysis === "recent") next.span = "month";
  }
  return next;
}

export function clearConversationForTests(): void {
  memory.clear();
}

/**
 * The open card and the previous turn name a record. They are not a price observation.
 * An explicit crop or a cultivation question wins over the card.
 */
export function resolveFocus(message: string, screen?: ScreenContext, sessionId?: string): ResolvedFocus {
  const explicitCommodity = spotCommodity(message);
  const explicitMarket = mentionedMarket(message);
  const analysis = priceAnalysisKind(message);
  const cardApplies = screenContextApplies(message) && Boolean(screen?.commodityName || screen?.marketName);
  const cultivation = CULTIVATION.test(message) && !cardApplies;
  const remembered = recallFocus(sessionId);
  let commodity = explicitCommodity;
  let market = explicitMarket;
  if (!cultivation && cardApplies) {
    commodity = explicitCommodity ?? screen?.commodityName;
    market = explicitMarket ?? screen?.marketName;
  } else if (!cultivation && !explicitCommodity && (analysis !== "none" || /\bwhat about\b/i.test(message))) {
    commodity = remembered.commodity ?? screen?.commodityName;
    market = explicitMarket ?? remembered.market ?? screen?.marketName;
  }
  return { commodity, market, cardApplies, analysis, explicitCommodity, explicitMarket };
}

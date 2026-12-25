import type { ScreenContext } from "./types.js";
import { screenContextApplies, spotCommodity, spotMarket } from "./references.js";
import type { PriceFacts } from "./price-answer.js";

export type AnalysisKind = "unusual" | "year" | "recent" | "none";

export interface ConversationFocus {
  commodity?: string;
  market?: string;
  location?: string;
  crop?: string;
  task?: string;
  observation?: PriceFacts;
}

export interface ResolvedFocus extends ConversationFocus {
  cardApplies: boolean;
  analysis: AnalysisKind;
  explicitCommodity?: string;
  explicitMarket?: string;
}

const memory = new Map<string, { focus: ConversationFocus; expires: number }>();
const MAX_SESSIONS = 5_000;
const SESSION_TTL_MS = 30 * 60_000;

const CULTIVATION = /grow|plant|cultivat|what vegetables|වවන්න|වගා|பயிரிட|வளர்க்க/i;
const UNUSUAL = /unusual|අසාමාන්‍ය|අසාමානය|அசாதாரண|^is (?:that|this|it) high[?.!]*$/i;
const YEAR = /last year|previous year|year ago|year-over-year|පසුගිය වසර|කලින් වසර|ගිය වසර|ගිය අවුරුද්ද|கடந்த ஆண்டு|சென்ற ஆண்டு/i;
const RECENT = /last month|previous month|higher than|lower than|පසුගිය මාස|කලින් මාස|கடந்த மாதம்|\bkalin mase ekka compare karanna\b/i;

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
  const entry = memory.get(sessionId);
  if (!entry) return {};
  if (entry.expires > Date.now()) return entry.focus;
  memory.delete(sessionId);
  return {};
}

/**
 * True when this process holds a live focus entry for the session — whatever the focus contains.
 * recallFocus alone cannot answer this: it returns {} both for a missing session and for a live
 * entry whose focus is empty, and {} is truthy, so a plain recallFocus check would skip hydration
 * for every session. Session-memory hydration needs the entry-level signal instead.
 */
export function hasLiveFocus(sessionId: string): boolean {
  const entry = memory.get(sessionId);
  if (!entry) return false;
  if (entry.expires > Date.now()) return true;
  memory.delete(sessionId);
  return false;
}

export function rememberFocus(sessionId: string | undefined, focus: ConversationFocus): void {
  if (!sessionId) return;
  const previous = recallFocus(sessionId);
  const commodity = focus.commodity ?? previous.commodity;
  const market = focus.market ?? previous.market;
  const sameSeries = commodity === previous.commodity && market === previous.market;
  memory.delete(sessionId);
  memory.set(sessionId, { expires: Date.now() + SESSION_TTL_MS, focus: {
    commodity,
    market,
    location: focus.location ?? previous.location,
    crop: focus.crop ?? previous.crop,
    task: focus.task ?? previous.task,
    observation: focus.observation ?? (sameSeries ? previous.observation : undefined),
  } });
  if (memory.size > MAX_SESSIONS) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
}

const PRICE_TOOLS = new Set(["get_current_price", "get_price_history", "compare_markets", "compare_commodities", "compare_periods", "get_market_statistics", "get_data_coverage"]);

/** The farmer's words and the open card choose the crop and market. A model argument does not. */
export function applyPriceFocus(name: string, args: Record<string, unknown>, focus: ResolvedFocus): Record<string, unknown> {
  if (!PRICE_TOOLS.has(name) || !focus.commodity) return { ...args };
  const next = { ...args };
  if (name !== "compare_commodities") next.commodity = focus.commodity;
  if (focus.explicitMarket) next.market = focus.explicitMarket;
  else if (focus.market && name !== "compare_markets") next.market = focus.market;
  if (name === "compare_periods") {
    if (focus.analysis === "year") next.span = "year";
    if (focus.analysis === "recent") next.span = "month";
  }
  return next;
}

export function clearConversationForTests(): void {
  memory.clear();
}

/**
 * Durable-memory support (see src/graphs/farmer/session-memory.ts): the live focus entry exactly
 * as held in memory, with its own absolute expiry — not a copy with a refreshed TTL.
 */
export function snapshotFocus(sessionId: string | undefined): { focus: ConversationFocus; expiresAt: number } | undefined {
  if (!sessionId) return undefined;
  const entry = memory.get(sessionId);
  if (!entry || entry.expires <= Date.now()) return undefined;
  return { focus: entry.focus, expiresAt: entry.expires };
}

/** Restores a focus entry loaded from the durable store, keeping its original absolute expiry. */
export function restoreFocus(sessionId: string, focus: ConversationFocus, expiresAt: number): void {
  if (expiresAt <= Date.now()) return;
  memory.set(sessionId, { focus, expires: expiresAt });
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
    commodity = explicitCommodity ?? remembered.observation?.productName ?? screen?.commodityName;
    market = explicitMarket ?? remembered.observation?.marketName ?? screen?.marketName;
  } else if (!cultivation && !explicitCommodity && (analysis !== "none" || /\bwhat about\b/i.test(message))) {
    commodity = remembered.commodity ?? screen?.commodityName;
    market = explicitMarket ?? remembered.market ?? screen?.marketName;
  }
  const observation = commodity === remembered.commodity && market === remembered.market ? remembered.observation : undefined;
  return { commodity, market, cardApplies, analysis, explicitCommodity, explicitMarket, observation };
}

export function priceFollowup(message: string, focus: ResolvedFocus) {
  if (!focus.commodity || !focus.market) return undefined;
  const text = message.trim().replace(/[?.!]+$/u, "").trim();
  if (!/^(?:(?:(?:how does (?:this|that|it) )?compared? (?:with|to) )?(?:last year|last month)|is (?:this|that|it) (?:unusual|high)|මෙය අසාමාන්‍යද|පසුගිය වසරට සාපේක්ෂව මෙය කෙසේද|கடந்த ஆண்டுடன் ஒப்பிடும்போது இது எப்படி உள்ளது|kalin mase ekka compare karanna)$/iu.test(text)) return undefined;
  const analysis = focus.analysis;
  if (analysis === "none") return undefined;
  return {
    name: analysis === "unusual" ? "get_market_statistics" : "compare_periods",
    args: { commodity: focus.commodity, market: focus.market, ...(analysis === "unusual" ? {} : { span: analysis === "year" ? "year" : "month" }) },
  };
}

import { COMMODITY_ALIASES, MARKET_ALIASES } from "../../infrastructure/database/supabase/entity-resolution.js";
import type { ScreenContext } from "./types.js";

const commodityKeys = Object.keys(COMMODITY_ALIASES).sort((a, b) => b.length - a.length);
const marketKeys = Object.keys(MARKET_ALIASES).sort((a, b) => b.length - a.length);

function includesTerm(message: string, term: string): boolean {
  return message.toLocaleLowerCase("en").includes(term.toLocaleLowerCase("en"));
}

/** Longest alias wins. This names a commodity. It does not decide the task. */
export function spotCommodity(message: string): string | undefined {
  for (const key of commodityKeys) {
    if (includesTerm(message, key)) return COMMODITY_ALIASES[key];
  }
  return undefined;
}

export function spotMarket(message: string): string | undefined {
  for (const key of marketKeys) {
    if (includesTerm(message, key)) return MARKET_ALIASES[key];
  }
  return undefined;
}

/**
 * The open card is used when the farmer's words point at it.
 * Sinhala මෙය/මේක are the pronouns. Bare මේ also means "this week", so it is not a pointer.
 */
export function screenContextApplies(message: string): boolean {
  return /\b(this|that|it|these|those)\b|මෙය|මේක|ඒක|එය|එක|இது|அது|இந்த|அந்த/iu.test(message);
}

const PRICE_ASK = /price|how much|මිල|කීය|விலை|எவ்வளவு/i;
const NOT_A_PLAIN_LOOKUP = /why|because|reason|grow|plant|harvest|cultivat|disease|pest|curl|insect|teach|lesson|weather|rain|season|expensive|unusual|\bhigh\b|\blow\b|compare|versus|\bvs\b|document|source|support|bulletin|ලේඛන|ඇයි|වවන්න|අස්වැන්න|ஆவண|ஏன்|அறுவடை|பயிரிட/i;

/**
 * Only a direct "what is the price" question skips the model.
 * Anything explanatory, seasonal, or diagnostic stays on the tool-calling loop.
 */
const DIRECT_LOOKUP = /what(?:'s| is)(?: today's| the| this| current)?\b.{0,80}\bprice\b|මිල කීය|අද .{0,40}මිල|விலை என்ன|இன்றைய .{0,40}விலை/i;

export function isExplicitCurrentPrice(message: string, screen?: ScreenContext): boolean {
  const question = message.trim();
  if (!question || question.length > 280) return false;
  if (!DIRECT_LOOKUP.test(question) || !PRICE_ASK.test(question) || NOT_A_PLAIN_LOOKUP.test(question)) return false;
  if (spotCommodity(question)) return true;
  return screenContextApplies(question) && Boolean(screen?.commodityName);
}

const RETAIL = /\bretail\b|සිල්ලර|சில்லறை/i;

export function explicitPriceTarget(message: string, screen?: ScreenContext): { commodity: string; market: string; priceType?: "retail" } | undefined {
  if (!isExplicitCurrentPrice(message, screen)) return undefined;
  const named = spotCommodity(message);
  const commodity = named ?? (screenContextApplies(message) ? screen?.commodityName : undefined);
  if (!commodity) return undefined;
  const namedMarket = spotMarket(message);
  if (!namedMarket && /\b(?:at|in)\s+\p{L}/iu.test(message)) return undefined;
  const market = namedMarket ?? screen?.marketName ?? "Dambulla";
  return { commodity, market, ...(RETAIL.test(message) ? { priceType: "retail" as const } : {}) };
}

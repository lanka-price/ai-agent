import type { AgricultureDataService } from "../../services/data_intelligence.js";
import type { PriceFacts } from "./price-answer.js";
import { formatRupees } from "./price-format.js";
import { screenContextApplies, spotCommodity, spotMarket } from "./references.js";
import { recallFocus, resolveFocus } from "./conversation.js";
import type { FarmerInput, ToolContext, ToolEnvelope } from "./types.js";

const WHY = /\b(?:why|reason|reasons|caused|causing|mokk?ada|ai|ayi)\b|ඇයි|හේතුව|ஏன்|எதனால்|காரண/iu;
const PRICE = /\b(?:prices?|expensive|costs?|mila|ila|ganan)\b|මිල|ගණන්|விலை/iu;
const MOVEMENT = /\b(?:high|low|rose|rise|rising|surge|fall|fell|dropped?|up|down|wadi|wedi|adu)\b|වැඩි|අඩු|உயர|குறை/iu;

export function isPriceReasonQuestion(message: string, hasPriceContext: boolean): boolean {
  if (!WHY.test(message)) return false;
  if (PRICE.test(message)) return true;
  const cropSymptoms = /curl|wilt|yellow|spots|leaves|කොළ|இலை/i;
  return !cropSymptoms.test(message) && MOVEMENT.test(message) && (
    Boolean(spotCommodity(message)) || (hasPriceContext && screenContextApplies(message))
  );
}

export function priceMovementTarget(input: FarmerInput) {
  const focus = resolveFocus(input.message, input.screen, input.sessionId);
  const remembered = recallFocus(input.sessionId);
  const commodity = focus.explicitCommodity ?? input.screen?.commodityName ?? focus.commodity ?? remembered.commodity;
  const market = focus.explicitMarket ?? input.screen?.marketName ?? focus.market ?? remembered.market;
  const sameCard = Boolean(commodity && market && commodity === input.screen?.commodityName && market === input.screen?.marketName);
  return {
    commodity, market,
    date: input.message.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0] ?? (sameCard ? input.screen?.observedDate : undefined),
    unit: sameCard ? input.screen?.unit : undefined,
  };
}

export function shiftDay(date: string, days: number): string {
  const value = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

type Quote = { date: string; modalPrice: number };
export type PriceMovement = PriceFacts & { priceRowId: string; previous?: Quote; weekEarlier?: Quote; peers?: Array<{ marketName: string; modalPrice: number }> };

export async function readPriceMovement(args: {
  commodity: string; market: string; date?: string; unit?: string;
}, service: Pick<AgricultureDataService, "getCurrentPrice" | "getHistoricalPrices">): Promise<ToolEnvelope> {
  const meta = { tool: "get_price_movement", latencyMs: 0 };
  const date = args.date ? new Date(`${args.date}T00:00:00Z`) : undefined;
  if (date && (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== args.date)) {
    return { status: "NO_DATA", meta };
  }
  const filters = { productId: args.commodity, marketId: args.market, priceType: "wholesale", unit: args.unit };
  // The mobile board prefers HARTI. If that row is absent, resolve any other wholesale record for the same day and unit.
  const official = await service.getCurrentPrice({ ...filters, date, sourceOrganization: "HARTI" });
  const result = official.data ? official : await service.getCurrentPrice({ ...filters, date });
  const anchor = result.data ?? (result.observations?.length === 1 ? result.observations[0] : undefined);
  if (!anchor) return { status: "NO_DATA", meta };
  const last = shiftDay(anchor.observedDate, -1);
  const week = shiftDay(anchor.observedDate, -7);
  const data: PriceMovement = { ...anchor };
  const [history, otherMarkets] = await Promise.allSettled([
    service.getHistoricalPrices({
      ...filters, sourceOrganization: anchor.sourceOrganization, priceType: anchor.priceType, unit: anchor.unit,
      startDate: new Date(shiftDay(anchor.observedDate, -11)), endDate: new Date(last), limit: 30,
    }),
    service.getCurrentPrice({
      productId: args.commodity, sourceOrganization: anchor.sourceOrganization, priceType: anchor.priceType,
      unit: anchor.unit, date: new Date(anchor.observedDate),
    }),
  ]);
  const points = (history.status === "fulfilled" ? history.value.series : [])
    .filter((item) => item.date <= last && item.date >= shiftDay(anchor.observedDate, -11) &&
      item.sourceOrganization === anchor.sourceOrganization && item.priceType === anchor.priceType &&
      item.unit === anchor.unit && item.marketId === anchor.marketId)
    .sort((a, b) => b.date.localeCompare(a.date));
  const previous = points[0];
  const earlier = points.find((item) => item.date <= week);
  if (previous) data.previous = { date: previous.date, modalPrice: previous.modalPrice };
  if (earlier && earlier.date !== previous?.date) data.weekEarlier = { date: earlier.date, modalPrice: earlier.modalPrice };
  const peers = new Map<string, NonNullable<typeof result.data>>();
  if (otherMarkets.status === "fulfilled") {
    const candidates = otherMarkets.value.observations ?? (otherMarkets.value.data ? [otherMarkets.value.data] : []);
    for (const item of candidates) {
      if (item.marketId !== anchor.marketId && !peers.has(item.marketId) && item.observedDate === anchor.observedDate &&
        item.sourceOrganization === anchor.sourceOrganization && item.unit === anchor.unit && item.priceType === anchor.priceType) {
        peers.set(item.marketId, item);
      }
    }
  }
  const peerPrices = [...peers.values()].sort((a, b) => a.modalPrice - b.modalPrice);
  const comparisons = peerPrices.length > 1 ? [peerPrices[0], peerPrices.at(-1)!] : peerPrices;
  if (comparisons.length) data.peers = comparisons.map(({ marketName, modalPrice }) => ({ marketName, modalPrice }));
  const relatedIds = [previous?.id, earlier?.id, ...comparisons.map((item) => item.priceRowId)]
    .filter((id): id is string => Boolean(id));
  return { status: "OK", data, evidenceRefs: [anchor.priceRowId, ...new Set(relatedIds)].map((id) => `price:${id}`), meta };
}

export function priceMovementSummary(movement: PriceMovement, language: ToolContext["language"]): string {
  const { productName: crop, marketName: market, sourceOrganization: source, observedDate, date, unit, modalPrice } = movement;
  const money = formatRupees(modalPrice, unit);
  const when = observedDate ?? date;
  const comparison = [movement.previous, movement.weekEarlier].filter((point): point is Quote => Boolean(point))
    .map((point) => `${point.date} — ${formatRupees(point.modalPrice, unit)}`).join(" · ");
  const peerPrices = movement.peers?.map((item) => `${item.marketName} ${formatRupees(item.modalPrice, unit)}`).join(" · ");
  const earlier = movement.weekEarlier;
  const earlierDelta = earlier ? modalPrice - earlier.modalPrice : 0;
  const earlierChange = earlier ? formatRupees(Math.abs(earlierDelta), unit) : "";
  const previous = movement.previous;
  const delta = previous ? modalPrice - previous.modalPrice : undefined;
  const change = delta == null ? "" : formatRupees(Math.abs(delta), unit);
  if (language === "si") {
    const direction = delta == null ? "" : delta === 0 ? "පෙර වාර්තාවට සමානයි." : `පෙර වාර්තාවට වඩා ${change}කින් ${delta > 0 ? "වැඩි" : "අඩු"}යි.`;
    return `${market} හි ${crop} තොග මිල ${when} දින ${money} (${source}). ${direction} ${comparison ? `මෑත මිල ${comparison}.` : ""} ${peerPrices ? `එදින වෙනත් වෙළඳපොළ මිල ${peerPrices}.` : ""}`.trim();
  }
  if (language === "ta") {
    const direction = delta == null ? "" : delta === 0 ? "முந்தைய பதிவிலிருந்து மாறவில்லை." : `முந்தைய பதிவை விட ${change} ${delta > 0 ? "அதிகம்" : "குறைவு"}.`;
    return `${market} சந்தையில் ${when} அன்று ${crop} மொத்த விலை ${money} (${source}). ${direction} ${comparison ? `சமீப விலைகள் ${comparison}.` : ""} ${peerPrices ? `அன்றைய பிற சந்தை விலைகள் ${peerPrices}.` : ""}`.trim();
  }
  const older = earlier ? (earlierDelta === 0 ? `It matched the ${earlier.date} quote.` :
    `It was ${earlierChange} ${earlierDelta > 0 ? "above" : "below"} the ${earlier.date} quote of ${formatRupees(earlier.modalPrice, unit)}.`) : "";
  const prior = previous ? (delta === 0 ? `It matched the previous report on ${previous.date}.` :
    `It was ${change} ${modalPrice > previous.modalPrice ? "above" : "below"} the previous report of ${formatRupees(previous.modalPrice, unit)} on ${previous.date}.`) : "";
  return [`${source} recorded ${crop} at ${money} wholesale in ${market} on ${when}.`, prior, older,
    peerPrices ? `Same-day quotes from the same source at other markets were ${peerPrices}.` : ""].filter(Boolean).join(" ");
}

import { PriceResponseSchema, type StructuredResponse } from "../../schemas/response.js";
import type { Claim } from "../../schemas/claim.js";
import { formatRupees } from "./price-format.js";

export interface PriceFacts {
  productId: string;
  productName: string;
  marketId: string;
  marketName: string;
  date: string;
  observedDate?: string;
  ageDays?: number;
  modalPrice: number;
  minPrice: number | null;
  maxPrice: number | null;
  unit: string;
  priceType?: string;
  sourceOrganization: string;
  sourceType?: string;
  sourceDocumentId?: string;
  freshnessStatus: string;
  dataQuality?: string;
}

export function isPriceFacts(value: unknown): value is PriceFacts {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<PriceFacts>;
  return typeof row.modalPrice === "number" && typeof row.productName === "string" && typeof row.marketName === "string";
}

function priceKind(facts: PriceFacts, language: "en" | "si" | "ta"): string {
  const retail = facts.priceType === "retail";
  if (language === "si") return retail ? "සිල්ලර" : "තොග";
  if (language === "ta") return retail ? "சில்லறை" : "மொத்த";
  return retail ? "retail" : "wholesale";
}

export function officialPriceSentence(facts: PriceFacts, language: "en" | "si" | "ta"): string {
  const source = facts.sourceOrganization || "HARTI";
  const when = facts.observedDate || facts.date;
  const money = formatRupees(facts.modalPrice, facts.unit);
  const low = facts.minPrice ?? "unreported";
  const high = facts.maxPrice ?? "unreported";
  const kind = priceKind(facts, language);
  if (language === "si") {
    return `${facts.marketName} හි ${when} දින ${facts.productName} ${kind} මිල ${money} කි (පරාසය ${low}–${high}). [Source: ${source}]`;
  }
  if (language === "ta") {
    return `${facts.marketName} சந்தையில் ${when} அன்று ${facts.productName} ${kind} விலை ${money} (வரம்பு ${low}–${high}). [Source: ${source}]`;
  }
  return `The official ${kind} price for ${facts.productName} at ${facts.marketName} on ${when} is ${money} (range ${low}–${high}). [Source: ${source}]`;
}

export function priceResponse(facts: PriceFacts, language: "en" | "si" | "ta"): StructuredResponse {
  const summary = officialPriceSentence(facts, language);
  return PriceResponseSchema.parse({
    type: "price",
    language,
    product: { id: facts.productId, name: facts.productName },
    market: { id: facts.marketId, name: facts.marketName },
    date: facts.date,
    modalPrice: facts.modalPrice,
    minPrice: facts.minPrice,
    maxPrice: facts.maxPrice,
    unit: facts.unit,
    freshnessStatus: facts.freshnessStatus,
    formattedSummary: summary,
    isAvailable: true,
    sourceOrganization: facts.sourceOrganization,
    sourceType: facts.sourceType || "government_bulletin",
    sourceDocumentId: facts.sourceDocumentId,
    dataQuality: facts.dataQuality || "verified",
    actions: [],
  });
}

export function priceClaim(facts: PriceFacts): Claim {
  return {
    id: `claim_${facts.productId}_${facts.marketId}`,
    claimText: `${facts.productName} ${facts.priceType === "retail" ? "retail" : "wholesale"} price at ${facts.marketName} is ${formatRupees(facts.modalPrice, facts.unit)} on ${facts.observedDate || facts.date}`,
    claimType: "factual_price",
    status: "SUPPORTED",
    matchedEvidenceIds: [`price:${facts.productId}:${facts.marketId}:${facts.date}`],
    confidence: 1,
    reasoning: "Copied from the official price tool result.",
    causalLinkVerified: false,
  };
}

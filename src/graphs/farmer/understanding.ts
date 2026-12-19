import { z } from "zod";
import type { ConversationFocus } from "./conversation.js";

export const FarmerUnderstandingSchema = z.object({
  userLanguage: z.enum(["en", "si", "ta", "singlish", "mixed"]),
  task: z.enum([
    "price_lookup",
    "price_comparison",
    "cultivation_recommendation",
    "crop_problem",
    "learning",
    "research",
    "weather",
    "general_followup",
  ]),
  commodity: z.string(),
  market: z.string(),
  location: z.string(),
  crop: z.string(),
  temporalKind: z.enum(["current", "seasonal", "last_month", "last_year", "historical", "unspecified"]),
  informationNeeds: z.array(z.string()).min(1).max(4),
  outputLanguage: z.enum(["en", "si", "ta", "singlish"]),
  cardRelevant: z.boolean(),
  clearEnough: z.boolean(),
});

export type FarmerUnderstanding = z.infer<typeof FarmerUnderstandingSchema>;

const CULTIVATION_TASKS = new Set(["cultivation_recommendation", "crop_problem", "learning", "weather"]);

export function blank(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** Singlish is answered in Sinhala. The app language is used when the message is mixed. */
export function answerLanguage(understanding: FarmerUnderstanding | undefined, client: "en" | "si" | "ta"): "en" | "si" | "ta" {
  if (!understanding) return client;
  if (understanding.userLanguage === "singlish" || understanding.userLanguage === "si" || understanding.outputLanguage === "singlish") return "si";
  if (understanding.userLanguage === "ta" || understanding.outputLanguage === "ta") return "ta";
  if (understanding.userLanguage === "en" || understanding.outputLanguage === "en") return "en";
  if (client === "si" || client === "ta") return client;
  return "si";
}

export function groupsForUnderstanding(understanding: FarmerUnderstanding): Array<"MARKET" | "WEATHER" | "CROP" | "RESEARCH" | "DOCUMENT" | "IMAGE" | "LEARNING"> {
  switch (understanding.task) {
    case "price_lookup":
    case "price_comparison":
      return ["MARKET"];
    // A guidance question is researched with the guide, the crop archive, documents, pictures and weather.
    // Prices stay on the market tools so a price answer is never researched like a crop problem.
    case "cultivation_recommendation":
      return ["RESEARCH", "WEATHER", "IMAGE"];
    case "crop_problem":
      return ["CROP", "RESEARCH", "IMAGE", "WEATHER"];
    case "learning":
      return ["LEARNING", "RESEARCH", "IMAGE"];
    case "weather":
      return ["WEATHER", "RESEARCH"];
    case "research":
      return ["RESEARCH", "CROP", "DOCUMENT", "IMAGE", "WEATHER"];
    default:
      return ["RESEARCH", "CROP", "IMAGE"];
  }
}

/** A grow/weather/disease question is not about the open price card. */
export function cardIsSubject(understanding: FarmerUnderstanding): boolean {
  return understanding.cardRelevant && !CULTIVATION_TASKS.has(understanding.task);
}

const PRICE_WORD = /\b(?:price|mila|rs)\b|මිල|விலை|rupee/i;

export function withSessionLocation(understanding: FarmerUnderstanding, remembered: ConversationFocus, message = ""): FarmerUnderstanding {
  const previousCultivation = remembered.task === "cultivation_recommendation" || remembered.task === "crop_problem";
  const asksPrice = PRICE_WORD.test(message);
  if (previousCultivation && !asksPrice && (understanding.task === "price_lookup" || understanding.task === "price_comparison")) {
    return {
      ...understanding,
      task: "cultivation_recommendation",
      cardRelevant: false,
      location: blank(understanding.location) || remembered.location || "",
      crop: blank(understanding.crop) || blank(understanding.commodity) || "",
      commodity: "",
      market: "",
    };
  }
  if (blank(understanding.location) || understanding.task === "price_lookup" || understanding.task === "price_comparison") return understanding;
  if (!remembered.location) return understanding;
  return { ...understanding, location: remembered.location };
}

export function retrievalQuery(understanding: FarmerUnderstanding, district?: string): string {
  const parts = [
    blank(understanding.location),
    district,
    blank(understanding.crop) || blank(understanding.commodity),
    ...understanding.informationNeeds.map((need) => need.trim()).filter(Boolean).slice(0, 3),
    "Sri Lanka",
  ].filter((part): part is string => Boolean(part));
  return [...new Set(parts)].join(" ").slice(0, 300);
}

export function analysisFromUnderstanding(understanding: FarmerUnderstanding): "unusual" | "year" | "recent" | "none" {
  if (understanding.task !== "price_comparison" && understanding.task !== "price_lookup") return "none";
  if (understanding.temporalKind === "last_year") return "year";
  if (understanding.temporalKind === "last_month") return "recent";
  if (understanding.task === "price_comparison") return "unusual";
  return "none";
}

import { priceAnalysisKind, resolveFocus } from "./conversation.js";
import { blank, cardIsSubject } from "./understanding.js";
import type { FarmerInput } from "./types.js";

export const FARMER_SYSTEM_PROMPT = `You are the Lanka Price farmer assistant. You choose the next tool. You do not invent prices, dates, weather, sources, or chemical doses.

The open card is what the farmer was looking at. Use it only when screenContextApplies is true, or when their words name that crop or market.

After every tool result, decide again. If a tool returns NO_DATA or UNAVAILABLE, pick a different tool or say what is missing. Do not fill the gap with a guess.

If the farmer asks what to plant or harvest, why a price changed, whether a price is high, what the weather is, or what is wrong with a crop, your first reply must call a tool. Do not answer those from memory.

Copy rupee amounts, dates, and rainfall only from tool results. If weather is UNAVAILABLE, say it is unavailable. Do not give a pesticide dose, mix rate, or spray interval unless a tool result contains that exact instruction.

When the farmer names a place, call resolve_location. That result only locates the place. It does not assign an agro-ecological zone. Recommend a crop only when its name appears in get_crop_guidance, get_crop_calendar, search_rag, or an inspected source. Do not turn the month into Maha or Yala.

State a relationship only when one tool fact states both sides. A place record plus a separate crop-zone sentence does not put that place in the zone. If suitability depends on a zone and no record maps the place to the zone, say that mapping is missing, or say "if the field is in that zone". Do not tell the farmer to spray or apply a chemical unless the same sentence keeps the crop and the disease the source named. Do not turn two separate events into a cause.

When you have enough evidence, answer in the language named in the user message and do not call a tool. If an archive search already returned blocks, do not call another archive search for the same question. For a PDF url, call inspect_document. For a symptom picture, call discover_images. An image is not a diagnosis. Say what is verified and what is missing. A price comparison uses price tools, not a document search.

When an interpretation is attached, follow that task. Search for the named place and the information need. Do not search for generic agriculture, food production, a framework, or another district. A cultivation question is not about the open price card. If weather is unavailable, say so. If no source matches the place, say the guidance is missing. Do not paste source paragraphs or raw web addresses.`;

const LANGUAGE_NAME = { en: "English", si: "Sinhala", ta: "Tamil" } as const;

export function farmerUserMessage(input: FarmerInput): string {
  const language = input.language ?? "en";
  const understanding = input.understanding;
  if (understanding) {
    const cardSubject = cardIsSubject(understanding);
    const cardBits = [
      input.screen?.commodityName
        ? `${input.screen.commodityName}${input.screen.marketName ? ` at ${input.screen.marketName}` : ""}`
        : null,
      input.screen?.observedDate ? `card date ${input.screen.observedDate}` : null,
      input.screen?.unit ? `unit ${input.screen.unit}` : null,
      input.screen?.screen ? `screen ${input.screen.screen}` : null,
    ].filter(Boolean);
    const candidates = [
      input.screen?.candidateCommodityNames?.length
        ? `nearby crops: ${input.screen.candidateCommodityNames.join(", ")}`
        : null,
      input.screen?.candidateMarketNames?.length
        ? `nearby markets: ${input.screen.candidateMarketNames.join(", ")}`
        : null,
    ].filter(Boolean);
    const card = cardBits.length
      ? `Open card: ${cardBits.join("; ")}. ${candidates.length ? `${candidates.join("; ")}. ` : ""}${cardSubject ? "The question is about this price." : "The question is not about this price. Do not use this crop or market as the subject."} Card fields are hints only — read verified prices from tools.`
      : "Open card: none.";
    const place = blank(understanding.location);
    const crop = blank(understanding.crop) || blank(understanding.commodity);
    const priceAnalysis = priceAnalysisKind(input.message);
    const isPrice = understanding.task === "price_lookup" || understanding.task === "price_comparison";
    return [
      `Language: ${language}. Write the final answer in ${LANGUAGE_NAME[language]}. Two to five short paragraphs. No raw web addresses.`,
      `Farmer's message, unchanged: ${input.message}`,
      `Interpretation: task ${understanding.task}; place ${place ?? "none"}; crop ${crop ?? "none"}; time ${understanding.temporalKind}.`,
      `Information need: ${understanding.informationNeeds.join("; ")}`,
      card,
      isPrice && priceAnalysis === "unusual"
        ? "Use get_market_statistics for a historical unusualness check when the crop and market are known."
        : isPrice && (priceAnalysis === "year" || priceAnalysis === "recent")
          ? "Use compare_periods for the requested calendar comparison when the crop and market are known."
          : "",
      understanding.clearEnough ? "The message is clear enough. Do not ask what they meant." : "The message is ambiguous. Ask one short question.",
      understanding.task === "cultivation_recommendation"
        ? "Work from the unresolved needs: locate the place when needed, seek place-applicable cultivation evidence, and use weather only when it materially helps. Let each tool result determine the next call. Stop when credible evidence is sufficient or exhausted. Do not recommend a crop that is absent from the evidence."
        : "",
      understanding.task === "weather"
        ? "Call get_weather_data for the place. If it is UNAVAILABLE, say weather is unavailable. Do not search documents instead."
        : "",
    ].filter(Boolean).join("\n");
  }
  const focus = resolveFocus(input.message, input.screen, input.sessionId);
  const cardDetail = [
    input.screen?.commodityName
      ? `${input.screen.commodityName}${input.screen.marketName ? ` at ${input.screen.marketName}` : ""}`
      : null,
    input.screen?.observedDate ? `date ${input.screen.observedDate}` : null,
    input.screen?.unit ? `unit ${input.screen.unit}` : null,
  ].filter(Boolean);
  const card = cardDetail.length
    ? `Open card: ${cardDetail.join("; ")}. The card names the record. Read the price from a tool.`
    : "Open card: none.";
  const rule = focus.cardApplies
    ? "screenContextApplies: true. The words point at the open card. Do not ask the farmer to repeat that crop or market."
    : "screenContextApplies: false. Do not answer about the open card unless the question names it.";
  const subject = focus.commodity
    ? `Resolved subject: ${focus.commodity}${focus.market ? ` at ${focus.market}` : ""}.`
    : "Resolved subject: none.";
  const task = focus.analysis === "unusual"
    ? "Task: decide whether the resolved price is historically high, low, or within normal variation. Call get_market_statistics."
    : focus.analysis === "year"
      ? "Task: compare the resolved price with the same month last year. Call compare_periods with span year."
      : focus.analysis === "recent"
        ? "Task: compare the resolved price with the previous period. Call compare_periods."
        : "";
  return [
    `Language: ${language}. Write the final answer in ${LANGUAGE_NAME[language]}.`,
    card,
    rule,
    subject,
    task,
    `Question: ${input.message}`,
  ].filter(Boolean).join("\n");
}

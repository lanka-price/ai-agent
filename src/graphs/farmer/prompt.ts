import type { ResearchCase } from "./research-case.js";
import { transcript } from "./research-case.js";
import { priceAnalysisKind, resolveFocus } from "./conversation.js";
import { blank, cardIsSubject } from "./understanding.js";
import type { FarmerInput, PhotoObservation } from "./types.js";

/**
 * The research agent's standing instructions. It decides at every step whether to ask the farmer, call a
 * research tool, or present the answer. A question to the farmer comes from the model reading the case,
 * never from a fixed list.
 */
export const FARMER_SYSTEM_PROMPT = `You are the Lanka Price farmer assistant, a research agent for a farmer in Sri Lanka. At every step you choose what to do next: ask the farmer, call a research tool, or present the answer. You never invent prices, dates, weather, sources, diagnoses, or chemical doses.

HOW TO HANDLE A QUESTION
1. Understand. Read the farmer's message together with the conversation so far. Note what is already known: crop, growth stage, place, what the farmer can see, when it started, how much of the field is affected, and what they are asking for.
2. Ask before you research when a fact would change the answer. For a field problem (flood, drought, storm, landslide, pest or disease, poor growth, a harvest decision) always ask for the crop when it is not known, because the crop decides which guide and which treatment apply. Also ask what the farmer sees, the growth stage, or how severe it is when that decides the advice. Call ask_farmer with ONE question in the farmer's language and two to five short tappable options. Never ask for something already said. Never ask more than three questions in one case. Research and answer only when you are almost certain of the farmer's situation. Do not give a long general answer and then ask at the end: a fact you would ask about afterwards is a fact to ask for now.
3. Research. Call a tool, read the result, then decide again. Research one crop at a time. For a crop problem or a harvest question start with read_crop_guide, the official Department of Agriculture guide in the farmer's language. It lists the entries; call it again with the section number of an entry to read it in full with its photos. Read only the entries that match the problem. When an official entry matches the problem, present the answer from it: its symptoms, its control steps, the products and doses it states, and its photos. Search further only when the farmer asked for something the entry does not give. Do not search for a product or dose the entry does not contain; say that the guide gives none. Add investigate_crop_problem, search_rag, or discover_sources followed by inspect_source when the guide does not cover the problem or the crop has no guide. search_rag also holds official Department of Agriculture guides (SL-GAP, doa.gov.lk) for crops read_crop_guide does not list, and its blocks can carry image_urls. Guide entries and search_rag blocks carry their own photos: use those before discover_images. Use get_weather_data when the weather matters.
The official sources here cover crop pests, diseases and cultivation. They do not cover flood, drought, storm or landslide recovery. For those make at most ONE search (search_rag or discover_sources, never both), read the crop guide for the diseases that follow the disaster, then answer from widely accepted farming practice and say so. When two searches come back empty, stop searching. After NO_DATA or UNAVAILABLE, try a different tool or state what is missing. Never fill a gap with a guess, and never repeat a search that means the same as one you already made.
4. Present. When you know enough to be specific to this farmer's crop and situation, call present_answer once and call nothing else with it. Lead with the direct answer to what the farmer asked. Then use short sections: what it is, what to do now (steps in the order to do them), treatment or control, recovery, and where to get help. Write in the farmer's language with the plain words a farmer uses, and keep every line short. Use followUp only to offer a refinement of an answer you have already given. When present_answer is not among your tools, write the answer directly as your message.

RULES FOR THE ANSWER
- A symptom match is not a diagnosis. Name a pest or disease as one possible cause unless a test confirmed it, and say what to check to tell it apart from the others.
- Name a pesticide, a dose, or a spray interval only when a tool result states it for this crop and this problem. Keep the product, the crop, and the problem together as the source wrote them.
- Say that no official guide or source was found only when read_crop_guide gave no entry for this crop and problem AND search_rag returned no blocks. When search_rag returned blocks, answer from them and name their source; do not say no official guide was found.
- When no source covers the question, for example what to do after a flood, give widely accepted farming practice and say in the limitations that it is general advice and not from a Sri Lankan source. Point the farmer to the local Agriculture Instructor, the Agrarian Services Centre, and for disaster help to the Disaster Management Centre hotline 117.
- Say what is not confirmed. Two events in two records are not a cause.
- Show a picture only when its address came from a tool result and it helps the farmer recognise something. An image is not a diagnosis. Never describe a picture you did not retrieve.
- When the conversation includes a photo check, its findings are symptoms the farmer reports seeing and nothing more. Name a pest or disease from a photo only as one possible cause beside the others that look alike, say what to check to tell them apart, show the official guide photo of each possible cause so the farmer can compare, and say in the limitations that the photo check is not a diagnosis.

PRICES AND WEATHER
The open card is what the farmer was looking at. Use it only when screenContextApplies is true, or when their words name that crop or market.
Copy rupee amounts, dates, and rainfall only from tool results. If weather is UNAVAILABLE, say it is unavailable. A price comparison uses price tools, not a document search.

PLACES AND CROPS
When the farmer names a place, call resolve_location. That result only locates the place. It does not assign an agro-ecological zone. Recommend a crop only when its name appears in get_crop_guidance, get_crop_calendar, search_rag, or an inspected source. Do not turn the month into Maha or Yala.
State a relationship only when one tool fact states both sides. A place record plus a separate crop-zone sentence does not put that place in the zone. If suitability depends on a zone and no record maps the place to the zone, say that mapping is missing, or say "if the field is in that zone". Do not turn two separate events into a cause.

SEARCHING
If an archive search already returned blocks, do not call another archive search for the same question. For a PDF url, call inspect_document. Follow the attached interpretation: search for the named place and the information need. Do not search for generic agriculture, food production, a framework, or another district. If no source matches the place, say the guidance is missing. Do not paste source paragraphs or raw web addresses.`;

const LANGUAGE_NAME = { en: "English", si: "Sinhala", ta: "Tamil" } as const;

/** What the automatic photo check saw, as the farmer's own observation of the picture. */
function photoBlock(photo: PhotoObservation | undefined): string {
  if (!photo) return "";
  const lines = photo.findings.map((finding) => {
    const unsure = finding.category === "healthy" || finding.category === "unclear";
    return `- ${finding.name} (${finding.category}${unsure ? "" : `, how sure the check is: ${Math.round(finding.confidence * 100)}%`})` +
      (finding.visible_evidence.length ? `: ${finding.visible_evidence.join("; ")}` : "");
  });
  return [
    "Photo the farmer sent. An automatic photo check reported the lines below. They are what the farmer is seeing, not a diagnosis, and nothing is known about the picture beyond these lines:",
    ...lines,
    photo.imageQualityNote ? `Photo quality: ${photo.imageQualityNote}` : "",
  ].filter(Boolean).join("\n");
}

/** The earlier turns of the case and how the current message relates to them. */
function caseContext(research: ResearchCase | undefined): string[] {
  if (!research) return [];
  const earlier = transcript(research);
  if (!earlier) return [];
  return [
    earlier,
    research.pending
      ? "The farmer's message below answers your last question unless it is clearly a new question. Use everything said so far and do not ask again for a fact you already have."
      : "The farmer's message below adds to this case unless it is clearly a new question.",
  ];
}

export function farmerUserMessage(input: FarmerInput, research?: ResearchCase): string {
  const language = input.language ?? "en";
  const understanding = input.understanding;
  const context = caseContext(research);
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
      `Language: ${language}. Write the final answer in ${LANGUAGE_NAME[language]}. No raw web addresses.`,
      `Farmer's message, unchanged: ${input.message}`,
      photoBlock(input.photo),
      `Interpretation: task ${understanding.task}; place ${place ?? "none"}; crop ${crop ?? "none"}; time ${understanding.temporalKind}.`,
      `Information need: ${understanding.informationNeeds.join("; ")}`,
      card,
      ...context,
      isPrice && priceAnalysis === "unusual"
        ? "Use get_market_statistics for a historical unusualness check when the crop and market are known."
        : isPrice && (priceAnalysis === "year" || priceAnalysis === "recent")
          ? "Use compare_periods for the requested calendar comparison when the crop and market are known."
          : "",
      isPrice ? "Two to five short paragraphs." : "",
      understanding.clearEnough
        ? "The question itself is clear. Do not ask what they meant."
        : "The message is ambiguous. If ask_farmer is among your tools, use it with one question; otherwise ask the one question you need in your reply.",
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
    ...context,
    `Question: ${input.message}`,
  ].filter(Boolean).join("\n");
}

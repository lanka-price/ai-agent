import { describe, expect, it } from "vitest";
import { explicitPriceTarget, isExplicitCurrentPrice } from "../../src/graphs/farmer/references.js";
import { farmerUserMessage } from "../../src/graphs/farmer/prompt.js";
import { assessExcerpt, ndcgAt, precisionAt, rankExcerpts, reciprocalRank, selectEvidence, type RetrievalNeed } from "../../src/graphs/farmer/relevance.js";
import { resolvePlace } from "../../src/graphs/farmer/locations.js";
import { shouldReplaceCultivation } from "../../src/graphs/farmer/answer-quality.js";
import { answerLanguage, cardIsSubject, withSessionLocation, type FarmerUnderstanding } from "../../src/graphs/farmer/understanding.js";

const need: RetrievalNeed = {
  task: "cultivation_recommendation",
  location: "Welimada",
  district: "Badulla",
  query: "Welimada Badulla vegetable cultivation Sri Lanka",
  informationNeeds: ["Welimada vegetable cultivation", "crop suitability", "planting calendar"],
  originalMessage: "Man welimada me kale hadanda Hoda monada",
};

const candidates = [
  { id: "welimada", title: "Welimada vegetables", text: "Welimada vegetable cultivation guidance for cool-season crops in Badulla district." },
  { id: "badulla", title: "Badulla calendar", text: "Badulla district vegetable planting calendar for the current season." },
  { id: "anuradhapura", title: "Anuradhapura meeting", text: "Anuradhapura Provincial Council agriculture food promotion meeting." },
  { id: "framework", title: "Interoperability framework", text: "Government agriculture interoperability framework for data exchange between agencies." },
  { id: "paddy", title: "Low-country paddy", text: "Paddy land conservation in the low-country wet zone." },
  { id: "university", title: "Crop Science", text: "Faculty of Agriculture Department of Crop Science homepage and undergraduate courses." },
  { id: "venezuela", title: "FAO project", source: "FAORegionalOffice-LatinAmerica-RLC", text: "A project carried out by the Government of the Bolivarian Republic of Venezuela and FAO with funding from the GEF relies on leaders like Calixto. Crop season cultivation guidance for the current calendar." },
];

function labelOf(id: string): "DIRECTLY_RELEVANT" | "SUPPORTING" | "IRRELEVANT" {
  if (id === "welimada" || id === "badulla") return "DIRECTLY_RELEVANT";
  return "IRRELEVANT";
}

describe("retrieval relevance", () => {
  it("does not let a relevance judge promote an unrelated official page", async () => {
    const selected = await selectEvidence(candidates, need, async (items) => items.map(({ id }) => ({
      id,
      relevant: true,
      relevanceType: "direct" as const,
      matchedEntities: ["Welimada"],
      matchedNeeds: ["planting calendar"],
    })));
    expect(selected.map((item) => item.id)).toEqual(["welimada", "badulla"]);
  });

  it.each([
    ["crop_problem", ["curling", "whiteflies"], "Chilli crops with curling leaves and whiteflies require a differential assessment."],
    ["crop_problem", ["treatment", "blight"], "Tomato crop blight treatment guidance applies only after identifying the disease."],
    ["research", ["arrivals", "rainfall"], "Dambulla wholesale tomato arrivals dropped during rainfall."],
    ["price_comparison", ["wholesale", "observations"], "Historical tomato wholesale observations in Dambulla."],
    ["learning", ["drainage", "spacing"], "Carrot cultivation requires drainage and crop-specific row spacing."],
  ] as const)("ranks labeled %s evidence ahead of unrelated candidates", (task, informationNeeds, text) => {
    const benchmarkNeed = { ...need, task, crop: undefined, location: undefined, district: undefined, informationNeeds: [...informationNeeds] };
    const ranked = rankExcerpts([
      { id: "irrelevant", text: "Department contact details and office hours." },
      { id: "direct", text: `Sri Lanka: ${text}` },
    ], benchmarkNeed);
    const labels = ranked.map(({ id }) => id === "direct" ? "DIRECTLY_RELEVANT" : "IRRELEVANT");
    expect(ranked[0].relevance.relevant).toBe(true);
    expect(reciprocalRank(labels)).toBe(1);
    expect(ndcgAt(labels, 3)).toBe(1);
  });

  it("ranks Welimada and Badulla above unrelated official pages", () => {
    const ranked = rankExcerpts(candidates, need);
    const labels = ranked.map((item) => labelOf(item.id));
    expect(ranked[0].relevance.relevant).toBe(true);
    expect(ranked[0].id).toBe("welimada");
    expect(assessExcerpt(candidates[2], need).relevanceType).toBe("irrelevant");
    expect(assessExcerpt(candidates[3], need).relevant).toBe(false);
    expect(assessExcerpt(candidates[4], need).relevant).toBe(false);
    expect(assessExcerpt(candidates[5], need).relevant).toBe(false);
    expect(assessExcerpt(candidates[6], need).relevanceType).toBe("irrelevant");
    expect(precisionAt(ranked.map((item) => item.relevance), labels, 3)).toBeGreaterThanOrEqual(2 / 3);
    expect(precisionAt(ranked.map((item) => item.relevance), labels, 5)).toBeGreaterThanOrEqual(2 / 5);
    expect(reciprocalRank(labels)).toBe(1);
    expect(ndcgAt(labels, 3)).toBeGreaterThan(0.7);
    const shown = ranked.filter((item) => item.relevance.relevant);
    expect(shown.every((item) => labelOf(item.id) !== "IRRELEVANT")).toBe(true);
  });
});

describe("singlish request policy", () => {
  const understanding: FarmerUnderstanding = {
    userLanguage: "singlish",
    task: "cultivation_recommendation",
    commodity: "",
    market: "",
    location: "Welimada",
    crop: "",
    temporalKind: "seasonal",
    informationNeeds: ["Welimada vegetable cultivation"],
    outputLanguage: "singlish",
    cardRelevant: true,
    clearEnough: true,
  };

  it("answers Singlish in Sinhala and does not treat the price card as the crop", () => {
    expect(answerLanguage(understanding, "en")).toBe("si");
    expect(cardIsSubject(understanding)).toBe(false);
    expect(isExplicitCurrentPrice("Man welimada me kale hadanda Hoda monada")).toBe(false);
    expect(isExplicitCurrentPrice("me price eka wedi da?")).toBe(false);
    expect(isExplicitCurrentPrice("What is today's tomato price in Dambulla?")).toBe(true);
    expect(explicitPriceTarget("What is today's tomato price in Dambulla?")).toMatchObject({ commodity: "Tomato", market: "Dambulla" });
  });

  it("keeps a cultivation follow-up on the place and accepts a one-letter place slip", () => {
    expect(resolvePlace("Walimada")?.name).toBe("Welimada");
    expect(resolvePlace("bdulla")?.name).toBe("Badulla");
    const misread: FarmerUnderstanding = { ...understanding, task: "price_lookup", crop: "Carrot", commodity: "Carrot", cardRelevant: true, location: "" };
    const next = withSessionLocation(misread, { location: "Welimada", task: "cultivation_recommendation" }, "carrot hodada?");
    expect(next.task).toBe("cultivation_recommendation");
    expect(next.cardRelevant).toBe(false);
    expect(next.location).toBe("Welimada");
    expect(shouldReplaceCultivation(understanding, "Welimada is in Badulla District, Uva Province. කාලගුණ දත්ත නොමැත.", "si")).toBe(true);
  });

  it("passes the farmer's Singlish through to the model unchanged", () => {
    const message = "Man welimada me kale hadanda Hoda monada";
    const prompt = farmerUserMessage({
      message,
      language: "si",
      screen: { commodityName: "Carrot", marketName: "Keppetipola" },
      understanding,
    });
    expect(prompt).toContain(`Farmer's message, unchanged: ${message}`);
    expect(prompt).toContain("not about this price");
    expect(prompt).toContain("Write the final answer in Sinhala");
  });
});

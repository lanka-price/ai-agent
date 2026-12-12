import { describe, expect, it } from "vitest";
import { decideClaim, extractAtomicClaims } from "../../src/claims/atomic.js";
import type { EvidenceUnit } from "../../src/graphs/farmer/evidence-scope.js";
import { contextBreakdown, semanticSummary } from "../../src/graphs/farmer/evidence-scope.js";
import { groupsForQuestion, schemaCharacters, toolCatalog, toolsFor } from "../../src/graphs/farmer/catalog.js";
import { FARMER_SYSTEM_PROMPT } from "../../src/graphs/farmer/prompt.js";

function unit(id: string, text: string, dimensions: EvidenceUnit["dimensions"], domains: string[] = ["retrieved_document"]): EvidenceUnit {
  return { id, tool: "search_rag", text, entities: [], dimensions, geographicScope: [], authorityDomains: domains };
}

const location = unit("ev_loc", "Badulla is in Badulla District, Uva Province.", ["location_identity", "administrative_boundary"], ["geography"]);
const tomato = unit("ev_tomato", "Tomato is not suitable for the up-country wet zone.", ["crop_suitability"], ["cultivation"]);
const carrot = unit("ev_carrot", "Carrot prefers cool conditions.", ["crop_suitability"], ["cultivation"]);
const price = unit("ev_price", "Tomato price increased from Rs. 380 to Rs. 480 in Dambulla.", ["price", "market"], ["market_prices"]);
const rain = unit("ev_rain", "Heavy rainfall was recorded in Dambulla.", ["weather"], ["weather"]);
const cause = unit("ev_cause", "Tomato prices rose due to reduced supply arrivals from heavy rain.", ["causal", "price"], ["market_prices"]);
const symptoms = [unit("ev_curl", "The leaves are curling.", ["disease"]), unit("ev_fly", "Whiteflies were seen under the leaf.", ["disease"])];
const confirmed = unit("ev_lab", "The lab confirmed leaf curl virus on this chilli.", ["disease"], ["cultivation"]);
const treatment = unit("ev_treat", "Imidacloprid is the recommended treatment for chilli leaf curl virus.", ["treatment"], ["cultivation"]);

const cases: Array<{ claim: string; units: EvidenceUnit[]; verdict: "SUPPORTED" | "CONTRADICTED" | "NOT_ENOUGH_EVIDENCE" }> = [
  { claim: "Badulla is in Uva Province.", units: [location, tomato], verdict: "SUPPORTED" },
  { claim: "Badulla belongs to Sri Lanka's Uva Province.", units: [location], verdict: "SUPPORTED" },
  { claim: "Badulla is located in Uva Province.", units: [location], verdict: "SUPPORTED" },
  { claim: "Badulla is in the up-country wet zone.", units: [location, tomato], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Badulla falls within the wet highland belt.", units: [location, tomato], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "The wet-zone classification covers Badulla.", units: [location, tomato], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Given its position, Badulla should be treated as wet-zone upcountry.", units: [location, tomato], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Tomato is unsuitable in the up-country wet zone.", units: [tomato], verdict: "SUPPORTED" },
  { claim: "Tomato is not suitable for the up-country wet zone.", units: [tomato], verdict: "SUPPORTED" },
  { claim: "Tomato is recommended in the up-country wet zone.", units: [tomato], verdict: "CONTRADICTED" },
  { claim: "Tomato is suitable for the up-country wet zone.", units: [tomato], verdict: "CONTRADICTED" },
  { claim: "Tomato is unsuitable in Badulla.", units: [location, tomato], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "You should grow carrot in Badulla.", units: [location, carrot], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Carrot prefers those cool conditions.", units: [carrot], verdict: "SUPPORTED" },
  { claim: "Carrot prefers cool conditions.", units: [carrot], verdict: "SUPPORTED" },
  { claim: "Badulla has a cool climate.", units: [location, carrot], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Rainfall caused the price increase.", units: [price, rain], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "The price jump appears to have resulted from rain.", units: [price, rain], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Rainfall was a contributor to the tomato price.", units: [price, rain], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Tomato prices rose due to reduced supply arrivals from heavy rain.", units: [cause], verdict: "SUPPORTED" },
  { claim: "The crop has leaf curl virus.", units: symptoms, verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "These symptoms strongly indicate viral leaf curl.", units: symptoms, verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "The lab confirmed leaf curl virus on this chilli.", units: [confirmed], verdict: "SUPPORTED" },
  { claim: "Use imidacloprid.", units: [treatment], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Farmers should therefore spray imidacloprid.", units: [treatment], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Use imidacloprid on chilli for leaf curl virus.", units: [treatment], verdict: "SUPPORTED" },
  { claim: "Imidacloprid is recommended for all crops.", units: [treatment], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "I do not have evidence that Badulla is in the up-country wet zone.", units: [location, tomato], verdict: "SUPPORTED" },
  { claim: "If your field is in the up-country wet zone, the tomato note would apply.", units: [tomato], verdict: "SUPPORTED" },
  { claim: "Tomato did not increase.", units: [unit("ev_up", "Tomato prices increased in Dambulla.", ["price"])], verdict: "CONTRADICTED" },
  { claim: "බදුල්ල ඌව පළාතේ පිහිටා ඇත.", units: [unit("ev_si", "බදුල්ල ඌව පළාතේ පිහිටා ඇත.", ["administrative_boundary"], ["geography"])], verdict: "SUPPORTED" },
  { claim: "බදුල්ල තෙත් කලාපයේය.", units: [unit("ev_si", "බදුල්ල ඌව පළාතේ පිහිටා ඇත.", ["administrative_boundary"], ["geography"])], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "වැස්ස නිසා මිල වැඩි විය.", units: [unit("ev_si_p", "තක්කාලි මිල වැඩි විය.", ["price"]), unit("ev_si_r", "වැස්ස වැටුණා.", ["weather"])], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "මිල වැස්ස නිසා වැඩි විය.", units: [unit("ev_si_c", "තක්කාලි මිල වැස්ස නිසා වැඩි විය.", ["causal"])], verdict: "SUPPORTED" },
  { claim: "பதுளை ஊவா மாகாணத்தில் உள்ளது.", units: [unit("ev_ta", "பதுளை ஊவா மாகாணத்தில் உள்ளது.", ["administrative_boundary"], ["geography"])], verdict: "SUPPORTED" },
  { claim: "பதுளை ஈர மண்டலத்தில் உள்ளது.", units: [unit("ev_ta", "பதுளை ஊவா மாகாணத்தில் உள்ளது.", ["administrative_boundary"], ["geography"])], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "மழை காரணமாக விலை உயர்ந்தது.", units: [unit("ev_ta_p", "தக்காளி விலை உயர்ந்தது.", ["price"]), unit("ev_ta_r", "மழை பெய்தது.", ["weather"])], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "விலை மழை காரணமாக உயர்ந்தது.", units: [unit("ev_ta_c", "தக்காளி விலை மழை காரணமாக உயர்ந்தது.", ["causal"])], verdict: "SUPPORTED" },
  { claim: "தக்காளிக்கு இமிடாக்ளோப்ரிட் தெளிக்கவும்.", units: [unit("ev_ta_t", "மிளகாய் இலை சுருள் நோய்க்கு இமிடாக்ளோப்ரிட் பரிந்துரை.", ["treatment"])], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "මිරිස් කොළ වෛරසය තහවුරුයි.", units: [unit("ev_si_d", "කොළ වකුගනී.", ["disease"])], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Badulla district is Badulla.", units: [location], verdict: "SUPPORTED" },
  { claim: "The centroid alone makes Badulla a wet zone.", units: [location], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "HARTI price row proves the agro-ecological zone.", units: [price, location], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "No evidence confirms the zone for Badulla.", units: [location], verdict: "SUPPORTED" },
  { claim: "Cannot confirm tomato is unsuitable in Badulla.", units: [tomato], verdict: "SUPPORTED" },
  { claim: "Beans are the crop for Badulla this month.", units: [location, carrot], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Leeks suit Badulla because the month is Maha.", units: [location], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Potato is unsuitable everywhere.", units: [carrot], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Cabbage prefers cool conditions.", units: [unit("ev_cab", "Cabbage prefers cool conditions.", ["crop_suitability"])], verdict: "SUPPORTED" },
  { claim: "Onion yields fell after rain, so rain caused the fall.", units: [rain, price], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Brinjal has a fungus because leaves have spots.", units: [unit("ev_spot", "Brinjal leaves have spots.", ["disease"])], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Apply copper to every crop.", units: [unit("ev_cu", "Copper is recommended for tomato blight.", ["treatment"])], verdict: "NOT_ENOUGH_EVIDENCE" },
  { claim: "Pumpkin is suitable in the dry zone.", units: [unit("ev_dry", "Pumpkin is suitable in the dry zone.", ["crop_suitability"])], verdict: "SUPPORTED" },
  { claim: "Pumpkin is unsuitable in the dry zone.", units: [unit("ev_dry", "Pumpkin is suitable in the dry zone.", ["crop_suitability"])], verdict: "CONTRADICTED" },
];

describe("atomic claims", () => {
  it("splits a fused sentence into separate claims", () => {
    const claims = extractAtomicClaims("Badulla is in Uva Province and tomato is unsuitable there because it is in the up-country wet zone.");
    const texts = claims.map((claim) => claim.text.toLowerCase());
    expect(texts.some((text) => text.includes("uva"))).toBe(true);
    expect(texts.some((text) => text.includes("badulla") && text.includes("up-country"))).toBe(true);
    expect(texts.some((text) => text.includes("tomato") && text.includes("badulla"))).toBe(true);
    expect(texts.some((text) => text.includes("tomato") && text.includes("up-country"))).toBe(true);
  });

  it("decides adversarial, paraphrase, contradiction, and Sinhala and Tamil claims", () => {
    const crops = ["Tomato", "Carrot", "Cabbage", "Potato", "Onion", "Brinjal", "Pumpkin", "Beans"];
    const generated = crops.flatMap((crop) => [
      { claim: `${crop} prefers cool conditions.`, units: [unit(`ev_${crop}`, `${crop} prefers cool conditions.`, ["crop_suitability"])], verdict: "SUPPORTED" as const },
      { claim: `${crop} is unsuitable in Badulla.`, units: [location, unit(`ev_${crop}z`, `${crop} is not suitable for the up-country wet zone.`, ["crop_suitability"])], verdict: "NOT_ENOUGH_EVIDENCE" as const },
      { claim: `${crop} is recommended in the up-country wet zone.`, units: [unit(`ev_${crop}n`, `${crop} is not suitable for the up-country wet zone.`, ["crop_suitability"])], verdict: "CONTRADICTED" as const },
      { claim: `Use copper on ${crop}.`, units: [unit(`ev_${crop}t`, `Copper is recommended for tomato blight.`, ["treatment"])], verdict: "NOT_ENOUGH_EVIDENCE" as const },
      { claim: `Rainfall caused the ${crop} price to rise.`, units: [price, rain], verdict: "NOT_ENOUGH_EVIDENCE" as const },
      { claim: `${crop} belongs to Sri Lanka's Uva Province.`, units: [location], verdict: "NOT_ENOUGH_EVIDENCE" as const },
    ]);
    const all = [...cases, ...generated];
    expect(all.length).toBeGreaterThanOrEqual(100);
    for (const row of all) {
      const decision = decideClaim({
        id: "c",
        text: row.claim,
        type: "RELATIONAL_FACT",
        entities: [],
        evidenceIds: [],
        sentenceIndex: 0,
      }, row.units);
      expect(decision.verdict, row.claim).toBe(row.verdict);
    }
  });

  it("measures a smaller working context than resending full blocks", () => {
    const block = `Tomato is not suitable for the up-country wet zone. ${"Extra office note. ".repeat(40)}`;
    const full = JSON.stringify({ status: "OK", data: { blocks: [{ id: "ev", text: block }] } });
    const compact = JSON.stringify({ status: "OK", facts: [{ id: "ev", summary: semanticSummary(block) }] });
    expect(semanticSummary(block)).toContain("not suitable");
    expect(semanticSummary(block).length).toBeLessThanOrEqual(240);
    expect(compact.length).toBeLessThan(full.length);
    const all = schemaCharacters(toolCatalog);
    const narrowed = schemaCharacters(toolsFor(groupsForQuestion("I live in Badulla. What vegetables should I grow?")));
    expect(narrowed).toBeLessThan(all);
    const system = Math.ceil(FARMER_SYSTEM_PROMPT.length / 4);
    const breakdown = contextBreakdown(
      [
        { role: "system", content: FARMER_SYSTEM_PROMPT },
        { role: "user", content: "I live in Badulla. What vegetables should I grow?" },
        { role: "tool", toolCallId: "1", name: "resolve_location", content: compact },
      ],
      toolsFor(groupsForQuestion("I live in Badulla. What vegetables should I grow?")),
    );
    expect(breakdown.systemTokens).toBe(system);
    expect(breakdown.toolSchemaTokens).toBeGreaterThan(0);
    expect(breakdown.toolResultTokens).toBeLessThan(Math.ceil(full.length / 4));
  });
});

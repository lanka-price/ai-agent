import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { commodityRepository, marketRepository } from "../../src/infrastructure/database/repositories.js";

const base = process.env.FARMER_ACCEPTANCE_URL;
if (!base) throw new Error("Set FARMER_ACCEPTANCE_URL to the API under test.");
const [commodities, markets] = await Promise.all([commodityRepository.list(), marketRepository.list()]);

function card(commodity: string, market: string) {
  const commodityId = commodities.find((item) => item.name === commodity)?.id;
  const marketId = markets.find((item) => item.name === market)?.id;
  assert.ok(commodityId && marketId, `Missing catalog match for ${commodity} at ${market}`);
  return { commodityId, marketId };
}

type Context = ReturnType<typeof card>;
const carrot = card("Carrot", "Keppetipola");
const welimadaSession = `acceptance_${randomUUID()}`;
const forbidden = /fixtures\.lankaprice\.invalid|persistence fixture|interoperability framework|Anuradhapura Provincial|Latin America|low-country wet/i;
const cases: Array<{
  label: string; message: string; language: "en" | "si" | "ta"; context?: Context; sessionId?: string;
  expectedLanguage?: "en" | "si" | "ta"; pattern?: RegExp; tool?: string;
}> = [
  { label: "A", message: "What is today's tomato price in Dambulla?", language: "en", pattern: /Tomato.*Dambulla/i },
  { label: "B", message: "මෙය අසාමාන්‍යද?", language: "si", context: card("Big Onion", "Narahenpita"), tool: "get_market_statistics" },
  { label: "C", message: "පසුගිය වසරට සාපේක්ෂව මෙය කෙසේද?", language: "si", context: card("Nadu Rice", "Narahenpita"), tool: "compare_periods" },
  { label: "D", message: "Man welimada me kale hadanda hoda monada", language: "en", expectedLanguage: "si", context: carrot, sessionId: welimadaSession, tool: "resolve_location" },
  { label: "E", message: "carrot hodada?", language: "en", expectedLanguage: "si", context: carrot, sessionId: welimadaSession, pattern: /Welimada|වැලිමඩ/i },
  { label: "F", message: "weather eka balala kiyanna", language: "en", expectedLanguage: "si", context: carrot, sessionId: welimadaSession, tool: "get_weather_data" },
  { label: "G", message: "Is this unusual?", language: "en", pattern: /which|what|clarification/i },
  { label: "H", message: "වැලිමඩ මේ කාලේ වවන්න හොඳ මොනවාද?", language: "si", context: carrot, tool: "resolve_location" },
  { label: "I", message: "Welimada-ல இப்போ என்ன பயிரிடலாம்?", language: "ta", context: carrot, pattern: /[\u0B80-\u0BFF]/ },
];

for (const { label, expectedLanguage, pattern, tool, ...input } of cases) {
  const start = Date.now();
  try {
    const result = await fetch(new URL("/api/ai/query", base), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(90_000),
    });
    assert.equal(result.status, 200);
    const data = await result.json();
    const response = JSON.stringify(data.response);
    assert.equal(data.language, expectedLanguage ?? input.language);
    assert.doesNotMatch(response, forbidden);
    if (pattern) assert.match(response, pattern);
    if (tool) assert.ok(data.response?.usedTools?.includes(tool), `Expected ${tool}`);
    if (label === "A") assert.equal(data.response.type, "price");
    if (label === "D" || label === "E" || label === "F") assert.doesNotMatch(response, /Keppetipola|575\/kg/i);
    console.log(JSON.stringify({ label, requestId: data.requestId, ms: Date.now() - start, type: data.response.type, tools: data.response.usedTools, evidenceCount: data.evidenceCount }));
  } catch (error) {
    console.error(JSON.stringify({ label, ms: Date.now() - start, error: error instanceof Error ? error.message.slice(0, 300) : "Unknown error" }));
    process.exitCode = 1;
  }
}

import { handleFarmerQuery } from "../../src/graphs/farmer/runtime.js";
import type { FarmerInput } from "../../src/graphs/farmer/types.js";

const card = { commodityName: "Carrot", marketName: "Keppetipola" };

async function run(label: string, input: FarmerInput) {
  const started = Date.now();
  try {
    const output = await handleFarmerQuery(input);
    const body = JSON.stringify(output.response);
    const content = "content" in output.response ? output.response.content : "formattedSummary" in output.response ? output.response.formattedSummary : "";
    console.log(JSON.stringify({
      label,
      ms: Date.now() - started,
      language: output.language,
      tools: output.toolTrace,
      usage: output.usage,
      semantic: output.semantic,
      fixture: /fixtures\.lankaprice\.invalid|essential_items\.pdf|Anuradhapura Provincial|interoperability framework|low-country wet/i.test(body),
      answer: String(content).slice(0, 700),
    }));
    return output;
  } catch (error) {
    console.log(JSON.stringify({ label, error: error instanceof Error ? error.message : String(error) }));
    return undefined;
  }
}

const first = await run("welimada", {
  message: "Man welimada me kale hadanda Hoda monada",
  language: "en",
  screen: card,
  sessionId: "singlish-1",
});
await run("carrot-followup", {
  message: "carrot hodada?",
  language: "en",
  screen: card,
  sessionId: first?.sessionId ?? "singlish-1",
});
await run("weather-followup", {
  message: "weather eka balala kiyanna",
  language: "en",
  screen: card,
  sessionId: first?.sessionId ?? "singlish-1",
});
await run("price-high", {
  message: "me price eka wedi da?",
  language: "en",
  screen: { commodityName: "Big Onion", marketName: "Narahenpita" },
  sessionId: "singlish-price",
});
await run("exact-price", {
  message: "What is today's tomato price in Dambulla?",
  language: "en",
  sessionId: "singlish-exact",
});
await run("sinhala", {
  message: "වැලිමඩ මේ කාලේ වවන්න හොඳ මොනවාද?",
  language: "si",
  screen: card,
  sessionId: "singlish-si",
});

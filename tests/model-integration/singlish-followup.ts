import { handleFarmerQuery } from "../../src/graphs/farmer/runtime.js";

const card = { commodityName: "Carrot", marketName: "Keppetipola" };

async function run(label: string, message: string, sessionId: string, language: "en" | "si" = "en") {
  const output = await handleFarmerQuery({ message, language, screen: card, sessionId });
  const content = "content" in output.response ? output.response.content : "";
  console.log(JSON.stringify({
    label,
    language: output.language,
    tools: output.toolTrace,
    usage: output.usage,
    answer: String(content).slice(0, 500),
  }));
}

const only = process.argv[2];
if (!only || only === "welimada") await run("welimada", "Man welimada me kale hadanda Hoda monada", "follow-1");
if (!only || only === "carrot") await run("carrot", "carrot hodada?", "follow-1");
if (!only || only === "sinhala") await run("sinhala", "වැලිමඩ මේ කාලේ වවන්න හොඳ මොනවාද?", "follow-si", "si");

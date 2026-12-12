import { handleFarmerQuery } from "../../src/graphs/farmer/runtime.js";

const output = await handleFarmerQuery({
  message: "Welimada-ல இப்போ என்ன பயிரிடலாம்?",
  language: "en",
  screen: { commodityName: "Carrot", marketName: "Keppetipola" },
  sessionId: "tamil-mix",
});
const content = "content" in output.response ? output.response.content : "";
console.log(JSON.stringify({
  language: output.language,
  tools: output.toolTrace,
  usage: output.usage,
  answer: String(content).slice(0, 500),
}));

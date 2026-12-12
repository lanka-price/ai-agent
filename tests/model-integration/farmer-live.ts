/**
 * Real tool-calling probe. Not part of npm test.
 * Run: npx tsx tests/model-integration/farmer-live.ts
 * Prints tool traces only. Does not print secrets.
 */
import { DeepSeekModelProvider } from "../../src/models/providers/deepseek.js";
import { GeminiModelProvider } from "../../src/models/providers/gemini.js";
import { LangChainStructuredModelProvider } from "../../src/models/providers/base.js";
import { LangChainToolChat } from "../../src/graphs/farmer/chat.js";
import { runFarmerAgent } from "../../src/graphs/farmer/graph.js";
import { productionTools } from "../../src/graphs/farmer/production-tools.js";
import { DEFAULT_BUDGETS } from "../../src/graphs/farmer/types.js";

async function ask(label: string, provider: LangChainStructuredModelProvider, message: string) {
  const chat = new LangChainToolChat(provider.toolCallingModel(), provider.toolBudget());
  const started = Date.now();
  const output = await runFarmerAgent(
    { message, language: "en", screen: { commodityName: "Tomato", marketName: "Dambulla" } },
    { chat, tools: productionTools, budgets: { ...DEFAULT_BUDGETS, maxIterations: 5, maxToolCalls: 6, maxWebSearches: 1, maxFetchedSources: 1 } }
  );
  const content = output.response.type === "answer" || output.response.type === "price"
    ? ("content" in output.response ? output.response.content : "formattedSummary" in output.response ? output.response.formattedSummary : output.response.type)
    : output.response.type;
  console.log(JSON.stringify({
    label,
    provider: provider.providerName,
    model: provider.fastModelName,
    ms: Date.now() - started,
    intent: output.intent,
    tools: output.toolTrace,
    sawToolResultsBeforeDecide: output.decideToolCounts,
    tokens: output.usage,
    turns: output.turns,
    responseType: output.response.type,
    content: String(content).slice(0, 2000),
    limitations: output.response.type === "answer" || output.response.type === "price" ? output.response.limitations : undefined,
  }, null, 2));
}

async function main() {
  const question = "I live in Badulla. What vegetables should I grow?";
  try {
    await ask("configured-gemini", new GeminiModelProvider(), question);
  } catch (error) {
    console.log(JSON.stringify({ label: "configured-gemini", error: error instanceof Error ? error.message.slice(0, 300) : String(error) }));
  }
  try {
    await ask("explicit-deepseek-probe", new DeepSeekModelProvider(), question);
  } catch (error) {
    console.log(JSON.stringify({ label: "explicit-deepseek-probe", error: error instanceof Error ? error.message.slice(0, 300) : String(error) }));
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

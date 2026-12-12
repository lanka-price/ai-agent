import { z } from "zod";
import { logger } from "../../observability/logger.js";
import { createModelProvider } from "../../models/runtime-provider.js";
import { LangChainStructuredModelProvider } from "../../models/providers/base.js";
import { StructuredOutputFailureError } from "../../models/structured-output.js";
import { LangChainToolChat } from "./chat.js";
import { runFarmerAgent } from "./graph.js";
import { productionTools } from "./production-tools.js";
import { CAPABILITY_GROUPS, type CapabilityGroup, type FarmerInput, type FarmerOutput, type ToolCallingChat } from "./types.js";

let cachedChat: ToolCallingChat | undefined;

function chatForRequest(): ToolCallingChat {
  if (cachedChat) return cachedChat;
  const provider = createModelProvider();
  if (provider instanceof LangChainStructuredModelProvider) {
    cachedChat = new LangChainToolChat(provider.toolCallingModel(), provider.toolBudget());
    return cachedChat;
  }
  cachedChat = {
    async decide() {
      throw new StructuredOutputFailureError("No tool-calling model is configured in this process.", "MODEL_UNAVAILABLE");
    },
  };
  return cachedChat;
}

const selectSpec = {
  name: "select_groups",
  group: "RESEARCH" as const,
  description: "Choose the tool groups needed to answer. Do not answer the farmer and do not choose a final sequence.",
  schema: z.object({ groups: z.array(z.enum(["MARKET", "WEATHER", "CROP", "RESEARCH", "LEARNING"])).min(1).max(5) }),
};

export async function handleFarmerQuery(input: FarmerInput): Promise<FarmerOutput> {
  const chat = chatForRequest();
  const filter = process.env.FARMER_CAPABILITY_FILTER === "on";
  const output = await runFarmerAgent(input, {
    chat,
    tools: productionTools,
    selectCapabilities: filter
      ? async (message) => {
          const decision = await chat.decide({
            messages: [
              { role: "system", content: "Call select_groups. Do not answer the farmer." },
              { role: "user", content: message },
            ],
            tools: [selectSpec],
          });
          const chosen = decision.toolCalls.find((call) => call.name === "select_groups")?.args.groups;
          if (!Array.isArray(chosen)) return [...CAPABILITY_GROUPS];
          return chosen.filter((group): group is CapabilityGroup => CAPABILITY_GROUPS.includes(group as CapabilityGroup));
        }
      : undefined,
  });
  logger.info({ requestId: output.requestId, intent: output.intent, tools: output.toolTrace, tokens: output.usage, semantic: output.semantic }, "Farmer agent finished");
  return output;
}

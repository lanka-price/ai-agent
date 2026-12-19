import { describe, expect, it } from "vitest";
import { LangChainToolChat, repairToolCallArgs } from "../../src/graphs/farmer/chat.js";
import { ProviderCallBudget } from "../../src/models/provider-budget.js";

/** A model whose answer tool call comes back with the extra closing brace seen live from DeepSeek. */
function chatReturning(response: Record<string, unknown>) {
  const bound = { invoke: async () => response };
  const model = { bindTools: () => bound };
  return new LangChainToolChat(model as never, new ProviderCallBudget("fake", "fake", 10));
}

describe("a tool call the client could not parse", () => {
  const complete = '{"summary":"Curling leaves.","sections":[],"metrics":[],"images":[],"limitations":["Not confirmed."],"followUp":"Tell me the stage."}';

  it("is repaired when it is a complete object followed by stray closing brackets", () => {
    expect(repairToolCallArgs(complete)).toEqual({ summary: "Curling leaves.", sections: [], metrics: [], images: [], limitations: ["Not confirmed."], followUp: "Tell me the stage." });
    expect(repairToolCallArgs(`${complete}}`)).toMatchObject({ summary: "Curling leaves.", followUp: "Tell me the stage." });
    expect(repairToolCallArgs(`${complete}}]`)).toMatchObject({ summary: "Curling leaves." });
  });

  it("is left alone when it is cut off, is not an object, or is not text", () => {
    expect(repairToolCallArgs('{"summary":"Cut off before the end","sections":[')).toBeUndefined();
    expect(repairToolCallArgs('["a","list"]')).toBeUndefined();
    expect(repairToolCallArgs('"just text"')).toBeUndefined();
    expect(repairToolCallArgs({ already: "parsed" })).toBeUndefined();
    expect(repairToolCallArgs(undefined)).toBeUndefined();
  });

  it("reaches the agent as a call with the repaired arguments instead of an empty reply", async () => {
    const chat = chatReturning({
      content: "",
      invalid_tool_calls: [{ id: "call_1", name: "present_answer", args: `${complete}}`, error: "Extra data" }],
    });

    const decision = await chat.decide({ messages: [{ role: "user", content: "My tomato leaves are curling." }], tools: [{ name: "present_answer", group: "RESEARCH", description: "", schema: {} as never }] });

    expect(decision.toolCalls).toEqual([{ id: "call_1", name: "present_answer", args: expect.objectContaining({ summary: "Curling leaves." }) }]);
    expect(decision.text).toBe("");
  });

  it("goes on with no arguments, marked incomplete, when it cannot be repaired, so the model is asked again", async () => {
    const chat = chatReturning({
      content: "",
      invalid_tool_calls: [{ id: "call_1", name: "present_answer", args: '{"summary":"Cut off",', error: "Unexpected end" }],
    });

    const decision = await chat.decide({ messages: [{ role: "user", content: "My tomato leaves are curling." }], tools: [{ name: "present_answer", group: "RESEARCH", description: "", schema: {} as never }] });

    expect(decision.toolCalls).toEqual([{ id: "incomplete_0_present_answer", name: "present_answer", args: {} }]);
  });
});

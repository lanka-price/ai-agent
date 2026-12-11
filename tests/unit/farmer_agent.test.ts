import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { schemaCharacters, toolCatalog, toolsFor } from "../../src/graphs/farmer/catalog.js";
import { compareRepresentations } from "../../src/graphs/farmer/evidence-ir.js";
import { runFarmerAgent } from "../../src/graphs/farmer/graph.js";
import { isExplicitCurrentPrice } from "../../src/graphs/farmer/references.js";
import type { FarmerTools, ModelDecision, ToolCallingChat, ToolEnvelope } from "../../src/graphs/farmer/types.js";

const tomatoPrice = {
  productId: "21",
  productName: "Tomato",
  marketId: "1",
  marketName: "Dambulla",
  date: "2026-12-10",
  observedDate: "2026-12-10",
  modalPrice: 615,
  minPrice: 600,
  maxPrice: 630,
  unit: "Rs/kg",
  sourceOrganization: "HARTI",
  freshnessStatus: "CURRENT_VERIFIED",
  priceType: "wholesale",
  priceRowId: "row_tomato",
};

function ok(tool: string, data: Record<string, unknown>, evidenceRefs?: string[]): ToolEnvelope {
  return { status: "OK", data, evidenceRefs, meta: { tool, latencyMs: 1 } };
}

function chatOf(decide: ToolCallingChat["decide"]): ToolCallingChat {
  return { decide };
}

function toolsOf(handler: FarmerTools["call"]): FarmerTools {
  return { call: handler };
}

describe("farmer agent", () => {
  it("answers an explicit price from the database and does not call a model", async () => {
    let modelCalled = false;
    const output = await runFarmerAgent(
      { message: "What is today's chilli price in Dambulla?", language: "en" },
      {
        chat: chatOf(async () => {
          modelCalled = true;
          return { text: "", toolCalls: [] };
        }),
        tools: toolsOf(async (name, args) => {
          expect(name).toBe("get_current_price");
          expect(args.commodity).toBe("Green Chilli");
          expect(args.market).toBe("Dambulla");
          return ok(name, { ...tomatoPrice, productName: "Green Chilli", modalPrice: 412 });
        }),
      }
    );
    expect(modelCalled).toBe(false);
    expect(output.intent).toBe("PRICE_LOOKUP");
    expect(output.response.type).toBe("price");
    if (output.response.type === "price") expect(output.response.modalPrice).toBe(412);
    expect(output.toolTrace).toEqual(["get_current_price"]);
    expect(output.decideToolCounts).toEqual([]);
  });

  it("uses the open card for 'this price' and ignores it for a Badulla planting question", async () => {
    expect(isExplicitCurrentPrice("What is this price?", { commodityName: "Tomato" })).toBe(true);
    expect(isExplicitCurrentPrice("What vegetables grow well in Badulla?", { commodityName: "Tomato" })).toBe(false);

    const price = await runFarmerAgent(
      { message: "What is this price?", language: "en", screen: { commodityName: "Tomato", marketName: "Dambulla" } },
      {
        chat: chatOf(async () => { throw new Error("model should not run"); }),
        tools: toolsOf(async (name, args) => {
          expect(args).toMatchObject({ commodity: "Tomato", market: "Dambulla" });
          return ok(name, tomatoPrice);
        }),
      }
    );
    expect(price.response.type).toBe("price");

    const planting = await runFarmerAgent(
      { message: "What vegetables grow well in Badulla?", language: "en", screen: { commodityName: "Tomato", marketName: "Dambulla" } },
      {
        chat: chatOf(async ({ messages }) => {
          const user = messages.find((message) => message.role === "user");
          const tools = messages.filter((message) => message.role === "tool");
          expect(user && user.role === "user" && user.content.includes("screenContextApplies: false")).toBe(true);
          if (tools.length === 0) return { text: "", toolCalls: [{ id: "w", name: "get_weather_data", args: { location: "Badulla" } }] };
          const last = JSON.parse(tools[tools.length - 1].content) as ToolEnvelope;
          if (last.meta.tool === "get_weather_data" && last.status === "UNAVAILABLE") {
            return { text: "", toolCalls: [{ id: "d", name: "discover_sources", args: { query: "Badulla upcountry vegetable cultivation", freshnessMatters: false } }] };
          }
          return { text: `Weather is unavailable. A source to read is ${((last.data as { candidates: Array<{ title: string }> }).candidates[0].title)}. This is not a market price.`, toolCalls: [] };
        }),
        tools: toolsOf(async (name) => {
          if (name === "get_weather_data") return { status: "UNAVAILABLE", warnings: ["No verified weather provider is configured."], nextActions: ["discover_sources"], meta: { tool: name, latencyMs: 1 } };
          if (name === "discover_sources") return ok(name, { candidates: [{ title: "Department of Agriculture upcountry crop guide", url: "https://doa.gov.lk/guide" }] });
          throw new Error(`unexpected ${name}`);
        }),
      }
    );
    expect(planting.toolTrace).toEqual(["get_weather_data", "discover_sources"]);
    expect(planting.toolTrace).not.toContain("get_current_price");
    expect(planting.response.type).toBe("answer");
    if (planting.response.type === "answer") {
      expect(planting.response.content).toContain("Department of Agriculture");
      expect(planting.response.content).not.toContain("This is a planting question, not a market price");
      expect(planting.response.content).not.toContain("Chilli Leaf Curl");
      expect(planting.response.content).not.toContain("615");
    }
  });

  it("chooses the next tool only after seeing the previous result", async () => {
    async function run(rag: "NO_DATA" | "OK") {
      return runFarmerAgent(
        { message: "Why has tomato become expensive?", language: "en", screen: { commodityName: "Beans", marketName: "Pettah" } },
        {
          chat: chatOf(async ({ messages }): Promise<ModelDecision> => {
            const tools = messages.filter((message) => message.role === "tool");
            if (tools.length === 0) return { text: "", toolCalls: [{ id: "h", name: "get_price_history", args: { commodity: "Tomato", market: "Dambulla" } }] };
            const last = JSON.parse(tools[tools.length - 1].content) as ToolEnvelope;
            if (last.meta.tool === "get_price_history" && (last.data as { direction?: string }).direction === "up") {
              return { text: "", toolCalls: [{ id: "s", name: "get_market_statistics", args: { commodity: "Tomato", market: "Dambulla" } }] };
            }
            if (last.meta.tool === "get_market_statistics") {
              return { text: "", toolCalls: [{ id: "r", name: "search_rag", args: { query: "tomato price increase causes" } }] };
            }
            if (last.meta.tool === "search_rag" && last.status === "NO_DATA") {
              return { text: "", toolCalls: [{ id: "d", name: "discover_sources", args: { query: "tomato wholesale price rise Sri Lanka", freshnessMatters: true } }] };
            }
            if (last.status === "OK" && last.meta.tool === "search_rag") {
              return { text: "The recorded tomato price rose. A bulletin on file describes a supply shortfall.", toolCalls: [] };
            }
            return { text: "The recorded tomato price rose. No bulletin on file explained it, so a web source was found.", toolCalls: [] };
          }),
          tools: toolsOf(async (name) => {
            if (name === "get_price_history") return ok(name, { direction: "up", changePercent: 40, latest: { date: "2026-12-10", modalPrice: 615 }, earliest: { date: "2026-11-10", modalPrice: 440 } });
            if (name === "get_market_statistics") return ok(name, { historicalPercentile: 92, modalPrice: 615, unusual: true });
            if (name === "search_rag") {
              return rag === "NO_DATA"
                ? { status: "NO_DATA", warnings: ["Nothing in the ingested bulletins matched."], nextActions: ["discover_sources"], meta: { tool: name, latencyMs: 1 } }
                : ok(name, { blocks: [{ text: "Arrivals at Dambulla were lower in the latest bulletin." }] });
            }
            if (name === "discover_sources") return ok(name, { candidates: [{ title: "HARTI weekly food bulletin", url: "https://www.harti.gov.lk/bulletin" }] });
            throw new Error(name);
          }),
        }
      );
    }

    const missed = await run("NO_DATA");
    expect(missed.decideToolCounts).toEqual([0, 1, 2, 3, 4]);
    expect(missed.toolTrace).toEqual(["get_price_history", "get_market_statistics", "search_rag", "discover_sources"]);
    expect(missed.toolTrace[0]).not.toBe("discover_sources");

    const hit = await run("OK");
    expect(hit.toolTrace).toEqual(["get_price_history", "get_market_statistics", "search_rag"]);
    expect(hit.toolTrace).not.toContain("discover_sources");
    expect(hit.decideToolCounts).toEqual([0, 1, 2, 3]);
  });

  it("lets the model hand a crop symptom to the crop workflow", async () => {
    const output = await runFarmerAgent(
      { message: "My chilli leaves are curling and there are tiny insects underneath.", language: "en", screen: { commodityName: "Tomato", marketName: "Dambulla" } },
      {
        chat: chatOf(async ({ messages }) => {
          const tools = messages.filter((message) => message.role === "tool");
          if (tools.length === 0) {
            return { text: "", toolCalls: [{ id: "c", name: "investigate_crop_problem", args: { crop: "Green Chilli", problem: "leaves curling, tiny insects underneath" } }] };
          }
          return { text: "should not be reached", toolCalls: [] };
        }),
        tools: toolsOf(async (name) => ({
          status: "NEEDS_USER",
          data: { sessionId: "crop_1", questionId: "q1", questionText: "Are the insects white and powdery?", turnIndex: 1, purpose: "Separate whitefly from mites." },
          meta: { tool: name, latencyMs: 1 },
        })),
      }
    );
    expect(output.toolTrace).toEqual(["investigate_crop_problem"]);
    expect(output.response.type).toBe("question");
    if (output.response.type === "question") expect(output.response.questionText).toBe("Are the insects white and powdery?");
  });

  it("removes invented prices and doses, and keeps the official price", async () => {
    const output = await runFarmerAgent(
      { message: "Is this price high?", language: "en", screen: { commodityName: "Tomato", marketName: "Dambulla" } },
      {
        chat: chatOf(async ({ messages }) => {
          const tools = messages.filter((message) => message.role === "tool");
          if (tools.length === 0) return { text: "", toolCalls: [{ id: "p", name: "get_current_price", args: { commodity: "Tomato", market: "Dambulla" } }] };
          return { text: "Tomato is Rs 999999. Spray 2 ml/L every 4 days. Rainfall was 40 mm.", toolCalls: [] };
        }),
        tools: toolsOf(async (name) => ok(name, tomatoPrice, ["price:row_tomato"])),
      }
    );
    expect(output.response.type).toBe("answer");
    if (output.response.type === "answer") {
      expect(output.response.content).toContain("615");
      expect(output.response.content).not.toContain("999999");
      expect(output.response.content).not.toContain("2 ml/L");
      expect(output.response.content).not.toContain("40 mm");
      expect(output.response.limitations.length).toBeGreaterThan(0);
    }
  });

  it("stops when the tool budget is used up", async () => {
    const output = await runFarmerAgent(
      { message: "Tell me about the weather in Badulla and what to plant.", language: "en" },
      {
        chat: chatOf(async () => ({ text: "", toolCalls: [{ id: `w${Math.random()}`, name: "get_weather_data", args: { location: "Badulla" } }] })),
        tools: toolsOf(async (name) => ({ status: "UNAVAILABLE", warnings: ["No weather provider."], meta: { tool: name, latencyMs: 1 } })),
        budgets: { maxIterations: 6, maxToolCalls: 2, maxWebSearches: 1, maxFetchedSources: 1, maxEvidenceBlocks: 2, maxRuntimeMs: 5_000 },
      }
    );
    expect(output.toolTrace).toHaveLength(2);
    expect(output.response.type).toBe("answer");
    if (output.response.type === "answer") expect(output.response.limitations.join(" ")).toMatch(/step limit|පියවර|படி/);
  });

  it("hides tools outside the groups a selector returns", async () => {
    const output = await runFarmerAgent(
      { message: "What is happening with tomato?", language: "en" },
      {
        chat: chatOf(async ({ messages }) => {
          const tools = messages.filter((message) => message.role === "tool");
          if (tools.length === 0) return { text: "", toolCalls: [{ id: "w", name: "get_weather_data", args: { location: "Dambulla" } }] };
          const last = JSON.parse(tools[0].content) as ToolEnvelope;
          expect(last.status).toBe("ERROR");
          return { text: "The weather tool was not in the groups selected for this question.", toolCalls: [] };
        }),
        tools: toolsOf(async () => { throw new Error("blocked tools must not execute"); }),
        selectCapabilities: async () => ["MARKET"],
      }
    );
    expect(output.toolTrace).toEqual(["get_weather_data"]);
    if (output.response.type === "answer") expect(output.response.content).toContain("not in the groups");
  });

  it("keeps selected evidence smaller than the raw page and drops navigation", () => {
    const filler = Array.from({ length: 40 }, (_, index) => `<li>Menu item ${index} prices login subscribe newsletter cookie policy</li>`).join("");
    const html = `<html><head><script>var tracker = "${"x".repeat(2000)}";</script><style>${"body{color:red}".repeat(40)}</style></head><body><nav><ul>${filler}</ul></nav><header>Home Prices Login Subscribe</header><h1>Carrot cultivation</h1><p>Carrot spacing in the upcountry is 30 cm between rows and the Department of Agriculture recommends well drained beds for carrot.</p><table><tr><th>Crop</th><th>Spacing</th></tr><tr><td>Carrot</td><td>30 cm</td></tr></table><aside>${"Advertisement offer click here. ".repeat(80)}</aside><footer>Copyright privacy policy ${"footer link ".repeat(80)}</footer></body></html>`;
    const compared = compareRepresentations(html, "carrot spacing", 3);
    const blob = JSON.stringify(compared.selected);
    expect(blob).toContain("30 cm");
    expect(blob).not.toContain("Login");
    expect(compared.selectedTokens).toBeLessThan(compared.rawTokens);
    const longPage = `<html><body><h1>Crop notes</h1>${Array.from({ length: 30 }, (_, index) => `<h2>Section ${index}</h2><p>Unrelated note ${index} about transport, storage, meetings, and office administration for the department weekly circular.</p>`).join("")}<h2>Carrot</h2><p>Carrot spacing in the upcountry is 30 cm between rows and the Department of Agriculture recommends well drained beds for carrot.</p></body></html>`;
    const longCompared = compareRepresentations(longPage, "carrot spacing", 2);
    expect(JSON.stringify(longCompared.selected)).toContain("30 cm");
    expect(longCompared.selectedTokens).toBeLessThan(longCompared.cleanTextTokens);
    expect(schemaCharacters(toolsFor(["MARKET", "RESEARCH"]))).toBeLessThan(schemaCharacters(toolCatalog));
    console.log(JSON.stringify({
      shortPage: { rawTokens: compared.rawTokens, cleanTextTokens: compared.cleanTextTokens, markdownTokens: compared.markdownTokens, selectedTokens: compared.selectedTokens },
      longPage: { rawTokens: longCompared.rawTokens, cleanTextTokens: longCompared.cleanTextTokens, markdownTokens: longCompared.markdownTokens, selectedTokens: longCompared.selectedTokens },
      allToolSchemaChars: schemaCharacters(toolCatalog),
      marketResearchSchemaChars: schemaCharacters(toolsFor(["MARKET", "RESEARCH"])),
    }));
  });

  it("does not wire the canned cultivation or chilli lesson into the farmer graph", () => {
    const graph = readFileSync(fileURLToPath(new URL("../../src/graphs/farmer/graph.ts", import.meta.url)), "utf8");
    const tools = readFileSync(fileURLToPath(new URL("../../src/graphs/farmer/production-tools.ts", import.meta.url)), "utf8");
    expect(graph.includes("cultivationGuidance")).toBe(false);
    expect(graph.includes("LessonGraphRunner")).toBe(false);
    expect(tools.includes("Chilli Leaf Curl")).toBe(false);
  });
});

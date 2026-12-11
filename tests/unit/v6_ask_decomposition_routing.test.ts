import { describe, it, expect } from "vitest";
import { rootGraph } from "../../src/graphs/root/index.js";
import { SemanticTaskPlanner } from "../../src/graphs/root/planner.js";
import { UserAskDecomposer, SecondaryIntentRecovery, SemanticCoverageChecker } from "../../src/graphs/root/asks.js";
import { AgriToolRegistry } from "../../src/tools/registry.js";
import { UserContext } from "../../src/schemas/planning.js";

describe("Slice V6: Structured UserAsk Decomposition, Coverage & Tool Registry", () => {
  describe("Demonstration A: Simple fast path", () => {
    it("routes simple query directly without DAG overhead using single DB tool", async () => {
      const query = "Dambulla tomato price today";
      const state = await rootGraph.execute(query, { language: "en" });

      expect(state.intent).toBe("PRICE_LOOKUP");
      expect(state.taskDag).toBeUndefined(); // Bypasses DAG planner completely
      expect(state.response?.type).toBe("price");
      expect(state.toolResults.length).toBe(1);
      expect(state.toolResults[0].toolName).toBe("get_current_price");
    });
  });

  describe("Demonstration B: Current + historical dual ask", () => {
    it("decomposes into fact_lookup and trend, recovering secondary intent", async () => {
      const query = "What's today's tomato price and how does it compare with last September?";
      const analysis = SemanticTaskPlanner.analyzeMultiIntent(query, {
        crops: ["tomato"],
        markets: ["dambulla_dec"],
        locations: ["Dambulla"],
      });

      expect(analysis.asks.length).toBeGreaterThanOrEqual(2);
      const askTypes = analysis.asks.map((a) => a.type);
      expect(askTypes).toContain("fact_lookup");
      expect(askTypes).toContain("trend");

      expect(analysis.primaryIntent).toBe("PRICE_LOOKUP");
      expect(analysis.secondaryIntents).toContain("PRICE_TREND");

      const dag = SemanticTaskPlanner.createTaskDag(analysis, query);
      expect(dag.tasks.some((t) => t.type === "price_lookup")).toBe(true);
      expect(dag.tasks.some((t) => t.type === "price_trend")).toBe(true);
    });
  });

  describe("Demonstration C: Triple intent", () => {
    it("decomposes 'Why are chilli prices high, what is tomorrow's weather, and will it affect my chilli crop?' into all 3 intents", async () => {
      const query = "Why are chilli prices high, what is tomorrow's weather, and will it affect my chilli crop?";
      const analysis = SemanticTaskPlanner.analyzeMultiIntent(query, {
        crops: ["chilli_green"],
        markets: ["dambulla_dec"],
        locations: ["Dambulla"],
      });

      expect(analysis.asks.length).toBeGreaterThanOrEqual(3);
      expect(analysis.primaryIntent).toBe("PRICE_EXPLANATION");
      expect(analysis.secondaryIntents).toContain("WEATHER_AGRICULTURE");
      expect(analysis.secondaryIntents).toContain("CROP_INVESTIGATION");

      const dag = SemanticTaskPlanner.createTaskDag(analysis, query);
      const taskTypes = dag.tasks.map((t) => t.type);
      expect(taskTypes).toContain("price_lookup");
      expect(taskTypes).toContain("weather_lookup");
      expect(taskTypes).toContain("weather_crop_impact");
      expect(taskTypes).toContain("research_causes");
    });
  });

  describe("Demonstration D: Sinhala compound query", () => {
    it("correctly identifies current price, historical comparison, and causal explanation in Sinhala", async () => {
      const query = "දඹුල්ලේ අද තක්කාලි මිල කීයද, ගිය අවුරුද්දට වඩා වැඩිද, වැඩි නම් ඇයි?";
      const analysis = SemanticTaskPlanner.analyzeMultiIntent(query, {
        crops: ["tomato"],
        markets: ["dambulla_dec"],
        locations: ["Dambulla"],
      });

      expect(analysis.asks.length).toBeGreaterThanOrEqual(3);
      expect(analysis.primaryIntent).toBe("PRICE_LOOKUP");
      expect(analysis.secondaryIntents).toContain("PRICE_TREND");
      expect(analysis.secondaryIntents).toContain("PRICE_EXPLANATION");

      const dag = SemanticTaskPlanner.createTaskDag(analysis, query);
      expect(dag.tasks.some((t) => t.type === "price_lookup")).toBe(true);
      expect(dag.tasks.some((t) => t.type === "price_trend")).toBe(true);
      expect(dag.tasks.some((t) => t.type === "research_causes")).toBe(true);
    });
  });

  describe("Demonstration E: Tamil compound query", () => {
    it("correctly decomposes Tamil multi-intent query and assigns task DAG", async () => {
      const query = "தம்புள்ளையில் தக்காளி விலை என்ன, கடந்த மாதத்தை விட அதிகமா, ஏன்?";
      const analysis = SemanticTaskPlanner.analyzeMultiIntent(query, {
        crops: ["tomato"],
        markets: ["dambulla_dec"],
        locations: ["Dambulla"],
      });

      expect(analysis.asks.length).toBeGreaterThanOrEqual(2);
      expect(analysis.secondaryIntents).toContain("PRICE_TREND");
      expect(analysis.secondaryIntents).toContain("PRICE_EXPLANATION");
    });
  });

  describe("Demonstration F: Contextual follow-up", () => {
    it("inherits tomato product from user context when user asks 'What about Pettah and why is it different?'", async () => {
      const userContext: UserContext = {
        selectedProduct: "tomato",
        selectedMarket: "dambulla_dec",
      };

      const query = "What about Pettah and why is it different?";
      const analysis = SemanticTaskPlanner.analyzeMultiIntent(
        query,
        { crops: [], markets: ["pettah_wh"], locations: [] },
        userContext
      );

      // Verify product inheritance
      expect(analysis.entities.crops).toContain("tomato");
      expect(analysis.entities.markets).toContain("pettah_wh");
      expect(analysis.secondaryIntents).toContain("PRICE_EXPLANATION");

      const dag = SemanticTaskPlanner.createTaskDag(analysis, query, userContext);
      expect(dag.tasks.some((t) => t.type === "price_comparison" || t.type === "price_lookup")).toBe(true);
      expect(dag.tasks.some((t) => t.type === "research_causes")).toBe(true);
    });
  });

  describe("Demonstration G: Internal data insufficient fallback", () => {
    it("handles archive research fallback when multi-year data is sparse", async () => {
      const query = "Search historical archives for 5-year pumpkin wholesale price distribution in Dambulla";
      const analysis = SemanticTaskPlanner.analyzeMultiIntent(query, {
        crops: ["pumpkin"],
        markets: ["dambulla_dec"],
        locations: ["Dambulla"],
      });

      expect(analysis.primaryIntent).toBe("PRICE_TREND");
      expect(analysis.secondaryIntents).toContain("DEEP_RESEARCH");

      const dag = SemanticTaskPlanner.createTaskDag(analysis, query);
      expect(dag.tasks.some((t) => t.graph === "research")).toBe(true);
    });
  });

  describe("Demonstration H: Tool Selection Validator", () => {
    it("rejects get_current_price for 5-year historical price_trend task and provides suggested tool", () => {
      const validation = AgriToolRegistry.validateToolSelection("price_trend", "get_current_price");
      expect(validation.valid).toBe(false);
      expect(validation.suggestedTool).toBe("get_price_history");
    });

    it("rejects a coverage tool for causal research and falls back to persistent RAG", () => {
      const validation = AgriToolRegistry.validateToolSelection("research_causes", "get_data_coverage");
      expect(validation.valid).toBe(false);
      expect(validation.suggestedTool).toBe("research_db_and_rag");
    });

    it("rejects weather_tool for price explanation and provides research tool suggestion", () => {
      const validation = AgriToolRegistry.validateToolSelection("research_causes", "get_current_price");
      expect(validation.valid).toBe(false);
      expect(validation.suggestedTool).toBe("research_db_and_rag");
    });

    it("accepts valid tool selection matching domain and contracts", () => {
      const validation = AgriToolRegistry.validateToolSelection("price_lookup", "get_current_price");
      expect(validation.valid).toBe(true);
    });
  });

  it("always gives an explicit why-price question a research task", () => {
    const query = "Why was the Dambulla tomato price unusual in August 2026?";
    const analysis = SemanticTaskPlanner.analyzeMultiIntent(query, {
      crops: ["tomato"], markets: ["dambulla_dec"], locations: ["Dambulla"],
    });
    const dag = SemanticTaskPlanner.createTaskDag(analysis, query);
    expect(dag.tasks.some((task) => task.graph === "research")).toBe(true);
  });

  describe("Tool Result Caching & Deduplication", () => {
    it("reuses identical price lookup within DAG execution without re-fetching", async () => {
      const query = "Compare Dambulla and Pettah tomato prices and tell me why Pettah is higher";
      const state = await rootGraph.execute(query, { language: "en" });

      expect(state.taskDag).toBeDefined();
      // Ensure no duplicate identical tool executions with same args
      const toolKeys = state.toolResults.map((r) => `${r.toolName}:${JSON.stringify(r.input)}`);
      const uniqueKeys = new Set(toolKeys);
      expect(toolKeys.length).toBe(uniqueKeys.size);
    });
  });
});

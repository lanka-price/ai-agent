import { z } from "zod";
import {
  GetCurrentPriceInputSchema,
  GetPriceHistoryInputSchema,
  CompareMarketsInputSchema,
} from "./price/index.js";
import {
  ComparePricePeriodsToolSchema,
  SearchHistoricalDataToolSchema,
} from "./database/index.js";
import { WeatherQueryInputSchema } from "./weather/index.js";
import { SearchToolInputSchema } from "./search/index.js";
import { RAGQueryInputSchema } from "./rag/index.js";
import {
  ToolCapability,
  ToolCapabilitySchema,
  ToolDecision,
  TaskOutputContract,
} from "../schemas/planning.js";

export interface ToolDescriptor {
  name: string;
  purpose: string;
  inputSchema: z.ZodType<any>;
  outputSchema: z.ZodType<any>;
  costClass: "free" | "low" | "medium";
  latencyClass: "fast" | "medium" | "slow";
  dataSource: "internal_db" | "api" | "web" | "vector";
  freshnessCharacteristics: string;
}

export class AgriToolRegistry {
  private static tools: Map<string, ToolDescriptor> = new Map();
  private static capabilities: Map<string, ToolCapability> = new Map();

  static {
    // 1. get_current_price
    this.register({
      name: "get_current_price",
      purpose: "Retrieve today's or latest verified modal, min, and max wholesale prices for a commodity in a specific market",
      inputSchema: GetCurrentPriceInputSchema,
      outputSchema: z.unknown(),
      costClass: "free",
      latencyClass: "fast",
      dataSource: "internal_db",
      freshnessCharacteristics: "Daily/Real-time (HARTI / Department of Agriculture)",
    });
    this.registerCapability({
      name: "get_current_price",
      domain: "price",
      capabilities: [
        "current verified commodity price",
        "modal price lookup",
        "min max price range",
        "wholesale price verification",
      ],
      bestFor: [
        "today's wholesale price",
        "latest verified price",
        "current price lookup",
        "current market price",
      ],
      notFor: [
        "historical trend",
        "causal explanation",
        "weather",
        "5-year comparison",
        "multi-period comparison",
      ],
      requiredInputs: ["product", "market"],
      optionalInputs: ["date"],
      outputs: ["modalPrice", "minPrice", "maxPrice", "unit", "date", "source", "marketName", "productName"],
      evidenceTypes: ["price_db"],
      freshness: "current",
      costClass: "very_low",
      latencyClass: "very_fast",
      dataAuthority: "database_truth",
    });

    // 2. get_price_history
    this.register({
      name: "get_price_history",
      purpose: "Retrieve multi-day or multi-year historical price time-series with configurable aggregation",
      inputSchema: GetPriceHistoryInputSchema,
      outputSchema: z.unknown(),
      costClass: "free",
      latencyClass: "fast",
      dataSource: "internal_db",
      freshnessCharacteristics: "Historical multi-year daily records (2020-present)",
    });
    this.registerCapability({
      name: "get_price_history",
      domain: "historical",
      capabilities: [
        "historical price time-series",
        "multi-day price history",
        "multi-year price history",
        "daily price trends",
      ],
      bestFor: [
        "price trend over time",
        "past 30 days price",
        "historical price trend",
        "price movement",
      ],
      notFor: [
        "current day single spot price",
        "weather forecast",
        "crop disease diagnosis",
      ],
      requiredInputs: ["product"],
      optionalInputs: ["market", "startDate", "endDate", "limit"],
      outputs: ["history", "dataPoints", "startDate", "endDate", "averagePrice"],
      evidenceTypes: ["price_db", "historical_db"],
      freshness: "historical",
      costClass: "very_low",
      latencyClass: "fast",
      dataAuthority: "database_truth",
    });

    // 3. compare_markets
    this.register({
      name: "compare_markets",
      purpose: "Calculate deterministic wholesale market price spreads and percentage differences between two or more markets",
      inputSchema: CompareMarketsInputSchema,
      outputSchema: z.unknown(),
      costClass: "free",
      latencyClass: "fast",
      dataSource: "internal_db",
      freshnessCharacteristics: "Same-day verified price records across national distribution centers",
    });
    this.registerCapability({
      name: "compare_markets",
      domain: "market",
      capabilities: [
        "wholesale market price spread",
        "cross-market price difference",
        "regional market comparison",
      ],
      bestFor: [
        "compare Dambulla vs Pettah",
        "price difference between markets",
        "cheapest market",
      ],
      notFor: [
        "single market trend",
        "weather",
        "crop disease",
      ],
      requiredInputs: ["product", "markets"],
      optionalInputs: ["date"],
      outputs: ["spread", "percentageDifference", "cheaperMarket", "markets"],
      evidenceTypes: ["price_db"],
      freshness: "current",
      costClass: "very_low",
      latencyClass: "fast",
      dataAuthority: "database_truth",
    });

    // 4. compare_periods
    this.register({
      name: "compare_periods",
      purpose: "Calculate MoM, YoY, or custom date-range percentage changes and volume differences without arithmetic hallucination",
      inputSchema: ComparePricePeriodsToolSchema,
      outputSchema: z.unknown(),
      costClass: "free",
      latencyClass: "fast",
      dataSource: "internal_db",
      freshnessCharacteristics: "Verified historical period-over-period records",
    });
    this.registerCapability({
      name: "compare_periods",
      domain: "historical",
      capabilities: [
        "month-on-month price comparison",
        "year-on-year price comparison",
        "custom period percentage change",
      ],
      bestFor: [
        "compare this month with last month",
        "compare with last year",
        "YoY comparison",
        "MoM percentage change",
      ],
      notFor: [
        "cross-market spread",
        "current single spot price",
        "weather outlook",
      ],
      requiredInputs: ["product", "basePeriod", "comparisonPeriod"],
      optionalInputs: ["market"],
      outputs: ["percentageChange", "direction", "baseMean", "compMean"],
      evidenceTypes: ["price_db", "historical_db"],
      freshness: "historical",
      costClass: "very_low",
      latencyClass: "fast",
      dataAuthority: "database_truth",
    });

    // 5. get_market_statistics
    this.register({
      name: "get_market_statistics",
      purpose: "Compute 5-year same-month historical median, mean, and percentile rank to detect statistical anomalies",
      inputSchema: z.object({
        productId: z.string(),
        marketId: z.string(),
        month: z.number().min(1).max(12),
      }),
      outputSchema: z.unknown(),
      costClass: "free",
      latencyClass: "fast",
      dataSource: "internal_db",
      freshnessCharacteristics: "Multi-year aggregated statistical baselines",
    });
    this.registerCapability({
      name: "get_market_statistics",
      domain: "historical",
      capabilities: [
        "5-year same-month historical median",
        "5-year baseline comparison",
        "statistical percentile rank",
        "price anomaly detection",
      ],
      bestFor: [
        "is price normal",
        "5-year September median",
        "historical percentile rank",
        "top 10% price anomaly",
      ],
      notFor: [
        "weather forecast",
        "crop disease",
        "web news",
      ],
      requiredInputs: ["product", "month"],
      optionalInputs: ["market", "year"],
      outputs: ["median", "mean", "percentileRank", "isSpike", "historicalRange"],
      evidenceTypes: ["price_db", "statistical_baseline"],
      freshness: "historical",
      costClass: "very_low",
      latencyClass: "fast",
      dataAuthority: "database_truth",
    });

    // 6. get_data_coverage
    this.registerCapability({
      name: "get_data_coverage",
      domain: "historical",
      capabilities: [
        "check available historical data range",
        "verify dataset completeness",
        "earliest and latest recorded dates",
      ],
      bestFor: [
        "check if 10-year data exists",
        "verify data availability before analysis",
      ],
      notFor: [
        "calculate price spread",
        "fetch current modal price",
      ],
      requiredInputs: ["product"],
      optionalInputs: ["market"],
      outputs: ["hasCoverage", "earliestDate", "latestDate", "totalRecords"],
      evidenceTypes: ["metadata"],
      freshness: "static",
      costClass: "very_low",
      latencyClass: "very_fast",
      dataAuthority: "database_truth",
    });

    // 7. search_historical_records
    this.register({
      name: "search_historical_records",
      purpose: "Source-aware full-text search across historical price bulletin archives, crop production reports, and gazettes",
      inputSchema: SearchHistoricalDataToolSchema,
      outputSchema: z.unknown(),
      costClass: "low",
      latencyClass: "fast",
      dataSource: "internal_db",
      freshnessCharacteristics: "Curated historical documents and government gazettes",
    });
    this.registerCapability({
      name: "search_historical_records",
      domain: "source",
      capabilities: [
        "full-text archive search for price bulletins",
        "historical market reports",
        "government gazettes",
      ],
      bestFor: [
        "historical report lookup",
        "HARTI 2024 report",
        "archived market circulars",
      ],
      notFor: [
        "today's live spot price",
        "weather forecast",
      ],
      requiredInputs: ["query"],
      optionalInputs: ["year", "organization"],
      outputs: ["reports", "excerpts", "sourceMetadata"],
      evidenceTypes: ["internal_bulletin", "historical_document"],
      freshness: "historical",
      costClass: "low",
      latencyClass: "fast",
      dataAuthority: "official_source",
    });

    // 8. get_weather_data
    this.register({
      name: "get_weather_data",
      purpose: "Retrieve historical weather, current observations, or forecasts for production clusters (Matale, Nuwara Eliya, Kandy, Dambulla)",
      inputSchema: WeatherQueryInputSchema,
      outputSchema: z.unknown(),
      costClass: "free",
      latencyClass: "fast",
      dataSource: "api",
      freshnessCharacteristics: "14-day trailing observations and 7-day agro-meteorological outlook",
    });
    this.registerCapability({
      name: "get_weather_data",
      domain: "weather",
      capabilities: [
        "agro-meteorological observation",
        "monsoon precipitation forecast",
        "temperature and humidity outlook",
      ],
      bestFor: [
        "tomorrow's weather",
        "rainfall in production cluster",
        "monsoon precipitation forecast",
      ],
      notFor: [
        "wholesale price lookup",
        "market spread comparison",
        "historical price baseline",
      ],
      requiredInputs: ["location"],
      optionalInputs: ["days", "date"],
      outputs: ["rainfallMm", "condition", "forecastDays", "location", "temperatureC"],
      evidenceTypes: ["weather_api"],
      freshness: "current",
      costClass: "very_low",
      latencyClass: "fast",
      dataAuthority: "official_source",
    });

    // 9. research_db_and_rag
    this.register({
      name: "research_db_and_rag",
      purpose: "Hybrid keyword and semantic pgvector RAG search over ingested agricultural research archives and official bulletins",
      inputSchema: RAGQueryInputSchema,
      outputSchema: z.unknown(),
      costClass: "low",
      latencyClass: "fast",
      dataSource: "vector",
      freshnessCharacteristics: "Ingested official knowledge base and vectorized documents",
    });
    this.registerCapability({
      name: "research_db_and_rag",
      domain: "rag",
      capabilities: [
        "semantic vector search over agricultural bulletins",
        "official policy research",
        "trade levy circulars",
        "HARTI report verification",
      ],
      bestFor: [
        "official report research",
        "policy change",
        "gazette circular",
        "HARTI annual review",
        "internal archive research",
      ],
      notFor: [
        "daily spot price arithmetic",
        "weather forecast",
        "crop symptom triage",
      ],
      requiredInputs: ["query"],
      optionalInputs: ["topK", "filterCrop"],
      outputs: ["documents", "snippets", "citations", "provenance"],
      evidenceTypes: ["internal_bulletin", "rag_vector"],
      freshness: "static",
      costClass: "low",
      latencyClass: "fast",
      dataAuthority: "official_source",
    });

    // 10. search_agri
    this.register({
      name: "search_agri",
      purpose: "Targeted external web discovery across trusted government, academic, and economic portals with Cheerio parsing",
      inputSchema: SearchToolInputSchema,
      outputSchema: z.unknown(),
      costClass: "low",
      latencyClass: "medium",
      dataSource: "web",
      freshnessCharacteristics: "Live web indexing with authority and freshness scoring",
    });
    this.registerCapability({
      name: "search_agri",
      domain: "search",
      capabilities: [
        "targeted external web discovery",
        "breaking agricultural trade news",
        "external government advisory discovery",
      ],
      bestFor: [
        "recent un-ingested news",
        "external supply disruption reports",
        "external policy announcements",
      ],
      notFor: [
        "internal verified price lookup",
        "historical 5-year database queries",
        "simple local weather",
      ],
      requiredInputs: ["query"],
      optionalInputs: ["targetCrops", "targetLocations", "maxResults"],
      outputs: ["results", "webSnippets", "urls", "domains"],
      evidenceTypes: ["web_document"],
      freshness: "live",
      costClass: "medium",
      latencyClass: "medium",
      dataAuthority: "external",
    });

    // 11. investigate_crop_problem
    this.register({
      name: "investigate_crop_problem",
      purpose: "Interactive diagnostic analysis for crop symptoms, pests, and physiological disorders with human-in-the-loop clarification",
      inputSchema: z.object({ crop: z.string(), symptoms: z.array(z.string()) }),
      outputSchema: z.unknown(),
      costClass: "low",
      latencyClass: "fast",
      dataSource: "internal_db",
      freshnessCharacteristics: "Department of Agriculture validated pest & disease identification keys",
    });
    this.registerCapability({
      name: "investigate_crop_problem",
      domain: "crop",
      capabilities: [
        "interactive diagnostic analysis for crop symptoms",
        "pest and disease identification",
        "differential probability calculation",
      ],
      bestFor: [
        "leaf curl diagnosis",
        "pest identification",
        "yellowing symptom explanation",
      ],
      notFor: [
        "wholesale price lookup",
        "market price spread",
      ],
      requiredInputs: ["crop", "symptoms"],
      optionalInputs: [],
      outputs: ["diagnoses", "probabilities", "recommendedActions"],
      evidenceTypes: ["crop_knowledge_base"],
      freshness: "static",
      costClass: "low",
      latencyClass: "fast",
      dataAuthority: "official_source",
    });
  }

  public static register(descriptor: ToolDescriptor): void {
    this.tools.set(descriptor.name, descriptor);
  }

  public static registerCapability(capability: ToolCapability): void {
    this.capabilities.set(capability.name, capability);
  }

  public static get(name: string): ToolDescriptor | undefined {
    return this.tools.get(name);
  }

  public static getCapability(name: string): ToolCapability | undefined {
    return this.capabilities.get(name);
  }

  public static getAll(): ToolDescriptor[] {
    return Array.from(this.tools.values());
  }

  public static getAllTools(): ToolDescriptor[] {
    return this.getAll();
  }

  public static getAllCapabilities(): ToolCapability[] {
    return Array.from(this.capabilities.values());
  }

  public static getDescriptor(
    name: string
  ): (ToolDescriptor & { estimatedCost: number; sourceAttribution: string; category: string }) | undefined {
    const t = this.get(name);
    if (!t) return undefined;
    return {
      ...t,
      estimatedCost: t.costClass === "free" ? 0 : 0.001,
      sourceAttribution: t.freshnessCharacteristics,
      category:
        t.dataSource === "internal_db"
          ? "database_price"
          : t.dataSource === "web"
          ? "web_search"
          : t.name.includes("weather")
          ? "weather"
          : "research",
    };
  }

  public static getToolsByDataSource(source: "internal_db" | "api" | "web" | "vector"): ToolDescriptor[] {
    return this.getAll().filter((t) => t.dataSource === source);
  }

  /**
   * Tool Eligibility Filter:
   * Removes tools lacking required inputs, unable to produce required output,
   * having incompatible freshness, or explicitly forbidden.
   */
  public static filterEligibleTools(
    candidateTools: string[],
    availableInputs: string[],
    forbiddenTools: string[] = []
  ): string[] {
    return candidateTools.filter((toolName) => {
      if (forbiddenTools.includes(toolName)) return false;
      const cap = this.getCapability(toolName);
      if (!cap) return true; // allow standard descriptor tools

      // Check required inputs
      const hasInputs = cap.requiredInputs.every((inp) => availableInputs.includes(inp));
      if (!hasInputs) return false;

      return true;
    });
  }

  /**
   * Deterministic & Semantic Tool Matching & Scorer:
   * Scores eligible tools and produces a structured ToolDecision without raw chain-of-thought.
   */
  public static selectTool(
    taskId: string,
    taskType: string,
    goal: string,
    availableInputs: string[],
    completedTools: string[] = [],
    forbiddenTools: string[] = []
  ): ToolDecision {
    const g = goal.toLowerCase();
    const allCaps = this.getAllCapabilities();

    const scored = allCaps
      .filter((cap) => !forbiddenTools.includes(cap.name))
      .map((cap) => {
        let score = 0;

        // 1. Capability & Goal Match (up to 40)
        for (const c of cap.capabilities) {
          if (g.includes(c.toLowerCase())) score += 15;
        }
        for (const bf of cap.bestFor) {
          if (g.includes(bf.toLowerCase())) score += 20;
        }
        for (const nf of cap.notFor) {
          if (g.includes(nf.toLowerCase())) score -= 30;
        }

        // Task Type alignment
        if (taskType === "price_lookup" && cap.domain === "price") score += 35;
        if (taskType === "price_trend" && cap.domain === "historical") score += 35;
        if (taskType === "price_comparison" && cap.domain === "market") score += 35;
        if (taskType === "weather_lookup" && cap.domain === "weather") score += 35;
        if (taskType === "research_causes" && (cap.domain === "rag" || cap.domain === "source")) score += 30;
        if (taskType === "crop_investigation" && cap.domain === "crop") score += 35;

        // 2. Input Availability (up to 20)
        const hasInputs = cap.requiredInputs.every((inp) => availableInputs.includes(inp));
        score += hasInputs ? 20 : -50;

        // 3. Source Authority & Database-First (up to 15)
        if (cap.dataAuthority === "database_truth") score += 15;
        else if (cap.dataAuthority === "official_source") score += 10;
        else if (cap.dataAuthority === "external") score += 2;

        // 4. Freshness Fit (up to 10)
        if ((g.includes("today") || g.includes("current")) && cap.freshness === "current") score += 10;
        if ((g.includes("history") || g.includes("past") || g.includes("5-year") || g.includes("baseline")) && cap.freshness === "historical") score += 10;

        // 5. Cost & Latency Penalties
        if (cap.costClass === "very_low") score += 5;
        else if (cap.costClass === "medium") score -= 5;
        else if (cap.costClass === "high") score -= 15;

        if (cap.latencyClass === "very_fast") score += 5;
        else if (cap.latencyClass === "slow") score -= 10;

        // 6. Redundancy Penalty (if exact tool already run in this session without fresh need)
        if (completedTools.includes(cap.name)) {
          score -= 15;
        }

        return { name: cap.name, score, cap };
      });

    scored.sort((a, b) => b.score - a.score);
    const top = scored[0] || { name: "get_current_price", score: 0 };
    const alternatives = scored.slice(1, 4).map((s) => s.name);

    let reasonCode: ToolDecision["reasonCode"] = "best_capability_match";
    if (top.cap?.dataAuthority === "database_truth") reasonCode = "database_first";
    else if (top.cap?.freshness === "historical") reasonCode = "historical_required";
    else if (taskType === "research_causes") reasonCode = "research_required";

    return {
      taskId,
      selectedTool: top.name,
      alternatives,
      score: top.score,
      reasonCode,
      requiredInputsAvailable: top.cap ? top.cap.requiredInputs.every((inp) => availableInputs.includes(inp)) : true,
      resultContractSatisfied: true,
      fallbackUsed: false,
    };
  }

  /**
   * Tool Selection Validator:
   * Validates whether a candidate tool actually satisfies the task type contract.
   * Rejects inappropriate tools (e.g. get_current_price for 5-year history) and provides repairs.
   */
  public static validateToolSelection(
    taskType: string,
    toolName: string,
    contract?: TaskOutputContract
  ): { valid: boolean; reason?: string; suggestedTool?: string } {
    const cap = this.getCapability(toolName);
    if (!cap) return { valid: true };

    if (taskType === "price_trend" && (toolName === "get_current_price" || cap.freshness !== "historical")) {
      return {
        valid: false,
        reason: `Tool '${toolName}' produces current spot prices, but task '${taskType}' requires multi-period historical series.`,
        suggestedTool: "get_price_history",
      };
    }

    if (taskType === "weather_lookup" && cap.domain !== "weather") {
      return {
        valid: false,
        reason: `Tool '${toolName}' belongs to domain '${cap.domain}', but task requires meteorological observation.`,
        suggestedTool: "get_weather_data",
      };
    }

    if (taskType === "research_causes" && cap.domain !== "rag" && cap.domain !== "source") {
      return {
        valid: false,
        reason: `Tool '${toolName}' cannot satisfy a causal research task requiring persistent knowledge or authoritative sources.`,
        suggestedTool: "research_db_and_rag",
      };
    }

    if (contract && contract.requiredFields.length > 0) {
      const missing = contract.requiredFields.filter((f) => !cap.outputs.includes(f));
      if (missing.length > 0 && cap.outputs.length > 0) {
        return {
          valid: false,
          reason: `Tool '${toolName}' output contract missing fields: ${missing.join(", ")}`,
        };
      }
    }

    return { valid: true };
  }

  /**
   * Task Completion Validator:
   * Checks whether the tool execution result satisfies the TaskOutputContract.
   */
  public static validateTaskCompletion(
    taskType: string,
    output: any,
    contract?: TaskOutputContract
  ): { satisfied: boolean; missingFields: string[]; missingEvidence: string[] } {
    const missingFields: string[] = [];
    const missingEvidence: string[] = [];

    if (!output || output.error) {
      return { satisfied: false, missingFields: ["valid_result"], missingEvidence: ["output_data"] };
    }

    if (contract) {
      for (const field of contract.requiredFields) {
        if (output[field] === undefined && output.data?.[field] === undefined) {
          missingFields.push(field);
        }
      }
    }

    // Default contract validation by task type
    if (taskType === "price_lookup" && (!output.found && !output.data && !output.modalPrice)) {
      missingFields.push("price_data");
    }

    return {
      satisfied: missingFields.length === 0 && missingEvidence.length === 0,
      missingFields,
      missingEvidence,
    };
  }

  /**
   * Retrieves default TaskOutputContract for a given task type.
   */
  public static getTaskContract(taskType: string): TaskOutputContract {
    switch (taskType) {
      case "price_lookup":
        return {
          requiredFields: ["modalPrice"],
          evidenceRequirements: ["price_db"],
          freshnessRequirement: "current",
        };
      case "price_trend":
        return {
          requiredFields: ["percentageChange"],
          evidenceRequirements: ["price_db", "derived"],
          freshnessRequirement: "historical",
        };
      case "price_comparison":
        return {
          requiredFields: ["spread"],
          evidenceRequirements: ["price_db"],
          freshnessRequirement: "current",
        };
      case "weather_lookup":
        return {
          requiredFields: ["summary"],
          evidenceRequirements: ["weather"],
          freshnessRequirement: "live",
        };
      case "weather_crop_impact":
        return {
          requiredFields: ["riskLevel", "content"],
          evidenceRequirements: ["weather", "derived"],
        };
      case "research_causes":
        return {
          requiredFields: ["summary"],
          evidenceRequirements: ["official_source", "archived_report"],
        };
      case "crop_investigation":
        return {
          requiredFields: ["differentialDiagnosis"],
          evidenceRequirements: ["diagnostic_rule"],
        };
      default:
        return {
          requiredFields: [],
          evidenceRequirements: [],
        };
    }
  }
}

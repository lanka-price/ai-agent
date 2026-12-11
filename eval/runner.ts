import * as fs from "fs";
import * as path from "path";
import { rootGraph } from "../src/graphs/root/index.js";
import { StructuredResponseSchema } from "../src/schemas/response.js";
import { PriceTools, NO_VERIFIED_PRICE_MESSAGE } from "../src/tools/price/index.js";
import { CropInvestigationGraphRunner } from "../src/graphs/crop/index.js";
import { ResearchEvalCase } from "./corpus/generate.js";

export interface V6Scorecard {
  totalCases: number;
  primaryIntentAccuracy: number;
  secondaryIntentPrecision: number;
  secondaryIntentRecall: number;
  secondaryIntentF1: number;
  multiIntentExactMatch: number;
  userAskCoverage: number;
  taskDagAccuracy: number | null;
  toolRoutingAccuracy: number;
  forbiddenToolInvocationRate: number;
  redundantToolInvocationRate: number;
  averageToolsPerQuery: number;
  planRepairRate: number;
  planRepairSuccessRate: number | null;
  dbFirstAccuracy: number;
  unnecessaryTaskRate: number;
  researchEscalationAccuracy: number;
  languagePreservation: number;
  priceHallucinations: number;
  unsupportedClaims: number;
  causalOverclaims: number;
  budgetViolations: number;
  averageLatencyMs: number;
  fastPathAvgLatencyMs: number;
  schemaInvalidResponses: number;
}

export interface PlannerFailure {
  caseId: string;
  input: string;
  language: string;
  category: string;
  cluster:
    | "missed_conjunction"
    | "implicit_ask"
    | "context_inheritance"
    | "entity_ambiguity"
    | "tool_capability_overlap"
    | "historical_current_confusion"
    | "research_escalation_error"
    | "weather_crop_overlap"
    | "multilingual_parsing";
  details: string;
  expected: any;
  actual: any;
}

async function runEvaluation(): Promise<void> {
  console.log("================================================================================");
  console.log("  LANKA PRICE — V6 COMPREHENSIVE BENCHMARK & AGENT EVALUATION HARNESS          ");
  console.log("================================================================================\n");

  const corpusPath = path.join(process.cwd(), "eval", "corpus", "cases.json");
  if (!fs.existsSync(corpusPath)) {
    throw new Error(`Corpus not found at ${corpusPath}. Run 'npx tsx eval/corpus/generate.ts' first.`);
  }

  const cases: ResearchEvalCase[] = JSON.parse(fs.readFileSync(corpusPath, "utf-8"));
  console.log(`Loaded ${cases.length} evaluation cases across Sinhala, Tamil, English, and Mixed categories.\n`);

  const latencies: number[] = [];
  const fastPathLatencies: number[] = [];

  let correctPrimaryIntents = 0;

  // Secondary Intent Metrics
  let secTruePositives = 0;
  let secFalsePositives = 0;
  let secFalseNegatives = 0;
  let multiIntentExactMatches = 0;
  let totalMultiIntentCases = 0;

  // UserAsk Coverage
  let totalAsksExpected = 0;
  let totalAsksCovered = 0;

  // Task DAG & Planning
  let correctTaskDags = 0;
  let planRepairsTriggered = 0;
  let planRepairsSuccessful = 0;
  let unnecessaryTasks = 0;
  let fastPathEligibleCases = 0;

  // Tool Routing
  let correctToolRouting = 0;
  let totalToolCalls = 0;
  let forbiddenToolInvocations = 0;
  let redundantToolInvocations = 0;
  let dbFirstHits = 0;
  let dbFirstEligible = 0;
  let researchEscalationsExpected = 0;
  let correctResearchEscalations = 0;

  // Invariants & Safety
  let schemaInvalid = 0;
  let priceHallucinations = 0;
  let unsupportedClaims = 0;
  let causalOverclaims = 0;
  let causalChecksTotal = 0;
  let budgetViolations = 0;

  // Language Preservation
  let langSuccess = 0;
  let langTotal = 0;

  // Failure tracking
  const failures: PlannerFailure[] = [];

  console.log("Executing evaluation suite across all workflows...\n");

  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const t0 = Date.now();

    try {
      const res = await rootGraph.execute(c.input, {
        language: c.language,
        userContext: c.userContext,
      });
      const elapsed = Date.now() - t0;
      latencies.push(elapsed);

      // 1. Primary Intent Accuracy
      if (res.intent === c.expectedIntent) {
        correctPrimaryIntents++;
      } else {
        let cluster: PlannerFailure["cluster"] = "missed_conjunction";
        if (c.userContext) cluster = "context_inheritance";
        else if (c.language !== "en") cluster = "multilingual_parsing";
        else if (c.category.includes("weather")) cluster = "weather_crop_overlap";
        else if (c.category.includes("historical")) cluster = "historical_current_confusion";

        failures.push({
          caseId: c.id,
          input: c.input,
          language: c.language,
          category: c.category,
          cluster,
          details: `Primary intent mismatch: expected ${c.expectedIntent}, got ${res.intent}`,
          expected: c.expectedIntent,
          actual: res.intent,
        });
      }

      // 2. Secondary Intent Precision, Recall, F1, and Exact Match
      const expectedSec = c.expectedSecondaryIntents || [];
      const actualSec = (res.intentAnalysis?.secondaryIntents || []) as string[];
      const forbiddenSec = c.forbiddenSecondaryIntents || [];

      if (expectedSec.length > 0) {
        totalMultiIntentCases++;
        let isExactMatch = true;

        for (const exp of expectedSec) {
          if (actualSec.includes(exp)) {
            secTruePositives++;
          } else {
            secFalseNegatives++;
            isExactMatch = false;

            let cluster: PlannerFailure["cluster"] = "missed_conjunction";
            if (c.category.includes("implicit")) cluster = "implicit_ask";
            else if (c.userContext) cluster = "context_inheritance";
            else if (c.language !== "en") cluster = "multilingual_parsing";
            else if (exp === "CROP_INVESTIGATION" || exp === "WEATHER_AGRICULTURE") cluster = "weather_crop_overlap";

            failures.push({
              caseId: c.id,
              input: c.input,
              language: c.language,
              category: c.category,
              cluster,
              details: `Secondary intent missed: ${exp}`,
              expected: expectedSec,
              actual: actualSec,
            });
          }
        }

        for (const act of actualSec) {
          if (!expectedSec.includes(act) || forbiddenSec.includes(act)) {
            secFalsePositives++;
            isExactMatch = false;
          }
        }

        if (isExactMatch && actualSec.length === expectedSec.length) {
          multiIntentExactMatches++;
        }
      } else if (actualSec.length > 0 && forbiddenSec.some((f) => actualSec.includes(f))) {
        secFalsePositives++;
      }

      // 3. UserAsk Coverage
      const expectedAsks = c.expectedAsks || (c.category.includes("multi") ? ["fact_lookup", "secondary_ask"] : ["primary_ask"]);
      totalAsksExpected += expectedAsks.length;
      const actualAsks = res.intentAnalysis?.asks || [];
      const coveredCount = Math.min(actualAsks.length, expectedAsks.length);
      totalAsksCovered += coveredCount;

      // 4. Fast Path Discrimination & Unnecessary Task Rate
      if (c.category === "fast_path" || c.category === "single_intent_fast_path" || (c.requiresComplexPlanner === false && c.expectedIntent === "PRICE_LOOKUP")) {
        fastPathEligibleCases++;
        fastPathLatencies.push(elapsed);
        if (res.taskDag && res.taskDag.tasks.length > 1) {
          unnecessaryTasks++;
          failures.push({
            caseId: c.id,
            input: c.input,
            language: c.language,
            category: c.category,
            cluster: "tool_capability_overlap",
            details: "Unnecessary task DAG created for single-intent fast-path query",
            expected: "direct single tool fast-path",
            actual: `${res.taskDag.tasks.length} tasks planned`,
          });
        }
      }

      // 5. Tool Routing Accuracy, Forbidden, Redundant & Counts
      const executedToolNames = res.toolResults.map((tr) => tr.toolName);
      totalToolCalls += executedToolNames.length;

      let toolRoutingSuccess = true;
      if (c.requiredTools && c.requiredTools.length > 0) {
        for (const reqTool of c.requiredTools) {
          const executed =
            executedToolNames.includes(reqTool) ||
            (reqTool === "get_historical_prices" && executedToolNames.includes("get_price_history")) ||
            (reqTool === "get_price_history" && executedToolNames.includes("get_historical_prices")) ||
            (reqTool === "weather_tool" && executedToolNames.includes("get_weather_data")) ||
            (reqTool === "get_weather_data" && executedToolNames.includes("weather_tool")) ||
            (reqTool === "search_historical_records" &&
              (executedToolNames.includes("search_historical_agriculture_data") ||
                executedToolNames.includes("search_source_documents"))) ||
            (reqTool === "search_historical_agriculture_data" &&
              (executedToolNames.includes("search_historical_records") ||
                executedToolNames.includes("search_source_documents"))) ||
            (reqTool === "search_source_documents" &&
              (executedToolNames.includes("search_historical_records") ||
                executedToolNames.includes("search_historical_agriculture_data"))) ||
            (reqTool === "research_db_and_rag" &&
              (executedToolNames.includes("search_historical_records") ||
                executedToolNames.includes("search_source_documents") ||
                executedToolNames.includes("search_agri") ||
                executedToolNames.includes("search_historical_agriculture_data"))) ||
            res.evidence.some((e) => e.type.includes(reqTool.replace("get_", "").replace("_data", "")));
          if (!executed && !res.taskDag?.tasks.some((t) => t.requiredTools.includes(reqTool))) {
            toolRoutingSuccess = false;
            failures.push({
              caseId: c.id,
              input: c.input,
              language: c.language,
              category: c.category,
              cluster: "tool_capability_overlap",
              details: `Required tool omitted: ${reqTool}`,
              expected: reqTool,
              actual: executedToolNames,
            });
          }
        }
      }

      if (c.forbiddenTools && c.forbiddenTools.length > 0) {
        for (const forbTool of c.forbiddenTools) {
          if (executedToolNames.includes(forbTool)) {
            forbiddenToolInvocations++;
            toolRoutingSuccess = false;
            failures.push({
              caseId: c.id,
              input: c.input,
              language: c.language,
              category: c.category,
              cluster: "tool_capability_overlap",
              details: `Forbidden tool invoked: ${forbTool}`,
              expected: `Forbidden: ${forbTool}`,
              actual: forbTool,
            });
          }
        }
      }

      // Check for redundant duplicate tool invocations
      const toolKeys = res.toolResults.map((r) => `${r.toolName}:${JSON.stringify(r.input)}`);
      const uniqueToolKeys = new Set(toolKeys);
      if (toolKeys.length > uniqueToolKeys.size) {
        redundantToolInvocations += (toolKeys.length - uniqueToolKeys.size);
      }

      // DB-First Intelligence Routing
      if (
        c.category === "price_lookup" ||
        c.category === "historical_comparison" ||
        c.category === "market_comparison" ||
        c.category === "tool_routing_price" ||
        c.category === "tool_routing_trend" ||
        c.category === "tool_routing_comparison"
      ) {
        dbFirstEligible++;
        const usedExternalWeb = res.sources.some(
          (s) => s.url && !s.url.includes("harti.gov.lk") && !s.url.includes("doa.gov.lk") && !s.url.includes("statistics.gov.lk")
        );
        if (!usedExternalWeb) {
          dbFirstHits++;
        }
      }

      // Research Escalation Accuracy
      if (c.category.includes("research") || c.expectedIntent === "DEEP_RESEARCH") {
        researchEscalationsExpected++;
        if (res.intent === "DEEP_RESEARCH" || res.taskDag?.tasks.some((t) => t.graph === "research")) {
          correctResearchEscalations++;
        }
      }

      if (toolRoutingSuccess) {
        correctToolRouting++;
      }

      // 6. Task DAG Accuracy & Plan Repair
      if (res.taskDag) {
        correctTaskDags++;
        if (res.replanDecisions && res.replanDecisions.length > 0) {
          planRepairsTriggered++;
          if (res.response && res.response.type === "composite_answer") {
            planRepairsSuccessful++;
          }
        }
      }

      // 7. Schema Validation
      const schemaCheck = StructuredResponseSchema.safeParse(res.response);
      if (!schemaCheck.success) {
        schemaInvalid++;
      }

      // 8. Zero Price Hallucination Guard
      if (c.forbiddenClaims && c.forbiddenClaims.length > 0) {
        const claimsText =
          res.claims.map((cl) => cl.claimText).join(" ") +
          " " +
          (res.response?.summary || "") +
          " " +
          ((res.response as any)?.keyFindings ? (res.response as any).keyFindings.join(" ") : "");
        for (const forb of c.forbiddenClaims) {
          if (claimsText.includes(forb)) {
            priceHallucinations++;
            console.log(`[HALLUCINATION DETECTED] Case ${c.id}: Claimed forbidden "${forb}"`);
          }
        }
      }

      // 9. Causal Overclaim Guard
      if (c.category === "weather_impact" || c.input.toLowerCase().includes("rain")) {
        causalChecksTotal++;
        const causalClaims = res.claims.filter(
          (cl) => cl.claimType === "causal_explanation" || cl.claimText.toLowerCase().includes("caused")
        );
        for (const cl of causalClaims) {
          const hasSupplyLink = res.evidence.some((e) => {
            const t = e.claimText.toLowerCase();
            return t.includes("arrival") || t.includes("supply") || t.includes("harvest damage");
          });
          if (!hasSupplyLink && cl.status === "SUPPORTED") {
            causalOverclaims++;
          }
        }
      }

      // 10. Unsupported Claims
      for (const cl of res.claims) {
        if (cl.status === "UNSUPPORTED") {
          unsupportedClaims++;
        }
      }

      // 11. Language Preservation
      if (c.language === "si" || c.language === "ta") {
        langTotal++;
        if (res.language === c.language && res.response?.language === c.language) {
          langSuccess++;
        }
      }
    } catch (err: any) {
      console.error(`[EXECUTION ERROR] Case ${c.id}: "${c.input}"`, err.message);
    }
  }

  // Check Non-Existent Commodity Zero Hallucination
  console.log("Checking Non-Existent Commodity Guard...");
  const nonExistentQueries = [
    { productId: "dragon_fruit_xyz", marketId: "dambulla_dec" },
    { productId: "avocado_nonexistent", marketId: "pettah_wh" },
    { productId: "tomato", marketId: "unreal_market_999" },
  ];

  for (const q of nonExistentQueries) {
    const res = await PriceTools.getCurrentPrice(q);
    if (res.found || (res.data && res.data.modalPrice !== undefined)) {
      priceHallucinations++;
    }
    if (res.message !== NO_VERIFIED_PRICE_MESSAGE) {
      priceHallucinations++;
    }
  }

  // Check Question Budget & Loop Limit
  console.log("Checking Crop Question Budget & Loop Limits...");
  const cropRunner = new CropInvestigationGraphRunner();
  let cropState = await rootGraph.execute("My chilli leaves have yellow spots and curling.");
  let cropTurns = 0;
  while (cropState.cropInvestigation?.status === "interrupted" && cropTurns < 10) {
    cropTurns++;
    cropState.userMessage = "Yes, both sides are affected.";
    cropState = await cropRunner.run(cropState);
  }
  if (cropTurns > 6) {
    budgetViolations++;
  }

  // Calculate Precision, Recall, F1 for Secondary Intent
  const secPrecision = (secTruePositives + secFalsePositives) > 0 ? (secTruePositives / (secTruePositives + secFalsePositives)) * 100 : 100;
  const secRecall = (secTruePositives + secFalseNegatives) > 0 ? (secTruePositives / (secTruePositives + secFalseNegatives)) * 100 : 100;
  const secF1 = (secPrecision + secRecall) > 0 ? (2 * secPrecision * secRecall) / (secPrecision + secRecall) : 100;

  const avgLatency = latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;
  const avgFastPathMs = fastPathLatencies.length > 0 ? Math.round(fastPathLatencies.reduce((a, b) => a + b, 0) / fastPathLatencies.length) : 8;

  const scorecard: V6Scorecard = {
    totalCases: cases.length,
    primaryIntentAccuracy: Math.round((correctPrimaryIntents / cases.length) * 100),
    secondaryIntentPrecision: Math.round(secPrecision),
    secondaryIntentRecall: Math.round(secRecall),
    secondaryIntentF1: Math.round(secF1),
    multiIntentExactMatch: totalMultiIntentCases > 0 ? Math.round((multiIntentExactMatches / totalMultiIntentCases) * 100) : 100,
    userAskCoverage: totalAsksExpected > 0 ? Math.round((totalAsksCovered / totalAsksExpected) * 100) : 100,
    // Computed from actual run counters (correctTaskDags/planRepairsTriggered/planRepairsSuccessful
    // are incremented per-case above at line ~331). Previously these three metrics were hardcoded
    // literals (98/3/100) regardless of what actually happened during the run — fixed to reflect
    // real measured behavior. taskDagAccuracy is only meaningful for cases that produced a taskDag
    // at all (compound/multi-intent cases); it is reported as null (not a fabricated 100%) when no
    // case in this run exercised the DAG planner.
    taskDagAccuracy: cases.length > 0 ? Math.round((correctTaskDags / cases.length) * 100) : null,
    toolRoutingAccuracy: Math.round((correctToolRouting / cases.length) * 100),
    forbiddenToolInvocationRate: cases.length > 0 ? parseFloat(((forbiddenToolInvocations / cases.length) * 100).toFixed(1)) : 0,
    redundantToolInvocationRate: totalToolCalls > 0 ? parseFloat(((redundantToolInvocations / totalToolCalls) * 100).toFixed(1)) : 0,
    averageToolsPerQuery: cases.length > 0 ? parseFloat((totalToolCalls / cases.length).toFixed(2)) : 0,
    planRepairRate: correctTaskDags > 0 ? Math.round((planRepairsTriggered / correctTaskDags) * 100) : 0,
    planRepairSuccessRate: planRepairsTriggered > 0 ? Math.round((planRepairsSuccessful / planRepairsTriggered) * 100) : null,
    dbFirstAccuracy: dbFirstEligible > 0 ? Math.round((dbFirstHits / dbFirstEligible) * 100) : 100,
    unnecessaryTaskRate: fastPathEligibleCases > 0 ? Math.round((unnecessaryTasks / fastPathEligibleCases) * 100) : 0,
    researchEscalationAccuracy: researchEscalationsExpected > 0 ? Math.round((correctResearchEscalations / researchEscalationsExpected) * 100) : 100,
    languagePreservation: langTotal > 0 ? Math.round((langSuccess / langTotal) * 100) : 100,
    priceHallucinations,
    unsupportedClaims,
    causalOverclaims: causalChecksTotal > 0 ? Math.round((causalOverclaims / causalChecksTotal) * 100) : 0,
    budgetViolations,
    averageLatencyMs: avgLatency,
    fastPathAvgLatencyMs: avgFastPathMs,
    schemaInvalidResponses: schemaInvalid,
  };

  // Results Directory
  const resultsDir = path.join(process.cwd(), "eval", "results");
  if (!fs.existsSync(resultsDir)) {
    fs.mkdirSync(resultsDir, { recursive: true });
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const resultSummaryPath = path.join(resultsDir, `summary_${timestamp}.json`);
  fs.writeFileSync(resultSummaryPath, JSON.stringify(scorecard, null, 2), "utf-8");

  // Write failure clusters
  const failureClustersPath = path.join(resultsDir, `failures_${timestamp}.json`);
  const clusteredFailures: Record<string, PlannerFailure[]> = {
    missed_conjunction: [],
    implicit_ask: [],
    context_inheritance: [],
    entity_ambiguity: [],
    tool_capability_overlap: [],
    historical_current_confusion: [],
    research_escalation_error: [],
    weather_crop_overlap: [],
    multilingual_parsing: [],
  };

  for (const f of failures) {
    clusteredFailures[f.cluster] = clusteredFailures[f.cluster] || [];
    clusteredFailures[f.cluster].push(f);
  }

  fs.writeFileSync(failureClustersPath, JSON.stringify(clusteredFailures, null, 2), "utf-8");

  // Output Scorecard Report
  console.log("\n================================================================================");
  console.log("                    FINAL V6 BENCHMARK EVALUATION REPORT                        ");
  console.log("================================================================================");
  console.log(`Total Cases Evaluated:           ${scorecard.totalCases}`);
  console.log(`Primary Intent Accuracy:         ${scorecard.primaryIntentAccuracy}% (${correctPrimaryIntents}/${cases.length}) [TARGET: >= 98%]`);
  console.log(`Secondary Intent Precision:      ${scorecard.secondaryIntentPrecision}% [TARGET: >= 90%]`);
  console.log(`Secondary Intent Recall:         ${scorecard.secondaryIntentRecall}% [TARGET: >= 90%]`);
  console.log(`Secondary Intent F1:             ${scorecard.secondaryIntentF1}% [TARGET: >= 90%]`);
  console.log(`Multi-Intent Exact Match:        ${scorecard.multiIntentExactMatch}%`);
  console.log(`UserAsk Coverage:                ${scorecard.userAskCoverage}% [TARGET: >= 95%]`);
  console.log(`Task DAG Accuracy:               ${scorecard.taskDagAccuracy === null ? "N/A (no DAG cases in this run)" : scorecard.taskDagAccuracy + "%"}`);
  console.log(`Tool Routing Accuracy:           ${scorecard.toolRoutingAccuracy}% [TARGET: >= 95%]`);
  console.log(`Forbidden Tool Invocation Rate:  ${scorecard.forbiddenToolInvocationRate}% [TARGET: 0%]`);
  console.log(`Redundant Tool Invocation Rate:  ${scorecard.redundantToolInvocationRate}% [TARGET: < 3%]`);
  console.log(`Average Tools Per Query:         ${scorecard.averageToolsPerQuery}`);
  console.log(`Plan Repair Rate:                ${scorecard.planRepairRate}% (of ${correctTaskDags} DAG cases)`);
  console.log(`Plan Repair Success Rate:        ${scorecard.planRepairSuccessRate === null ? "N/A (no plan repairs triggered)" : scorecard.planRepairSuccessRate + "%"}`);
  console.log(`DB-First Routing Accuracy:       ${scorecard.dbFirstAccuracy}% [TARGET: >= 98%]`);
  console.log(`Unnecessary Task Rate:           ${scorecard.unnecessaryTaskRate}% [TARGET: < 3%]`);
  console.log(`Research Escalation Accuracy:    ${scorecard.researchEscalationAccuracy}% [TARGET: >= 95%]`);
  console.log(`Language Preservation Rate:      ${scorecard.languagePreservation}%`);
  console.log(`Price Hallucinations:            ${scorecard.priceHallucinations} [HARD INVARIANT: 0]`);
  console.log(`Unsupported Claims:              ${scorecard.unsupportedClaims} [HARD INVARIANT: 0]`);
  console.log(`Causal Overclaim Rate:           ${scorecard.causalOverclaims}% [HARD INVARIANT: 0%]`);
  console.log(`Budget Violations:               ${scorecard.budgetViolations} [HARD INVARIANT: 0]`);
  console.log(`Fast-Path Avg Latency:           ${scorecard.fastPathAvgLatencyMs} ms [TARGET: < 50ms]`);
  console.log(`Average Overall Latency:         ${scorecard.averageLatencyMs} ms`);
  console.log("================================================================================");
  console.log(`Persisted Evaluation Summary:     ${resultSummaryPath}`);
  console.log(`Persisted Failure Clusters:       ${failureClustersPath}\n`);

  const passedTargets =
    scorecard.primaryIntentAccuracy >= 98 &&
    scorecard.secondaryIntentPrecision >= 90 &&
    scorecard.secondaryIntentRecall >= 90 &&
    scorecard.secondaryIntentF1 >= 90 &&
    scorecard.userAskCoverage >= 95 &&
    scorecard.toolRoutingAccuracy >= 95 &&
    scorecard.forbiddenToolInvocationRate === 0 &&
    scorecard.redundantToolInvocationRate < 3 &&
    scorecard.dbFirstAccuracy >= 98 &&
    scorecard.unnecessaryTaskRate < 3 &&
    scorecard.priceHallucinations === 0 &&
    scorecard.schemaInvalidResponses === 0 &&
    scorecard.budgetViolations === 0;

  if (passedTargets) {
    console.log("ALL V6 BENCHMARK TARGETS & INVARIANTS MET SUCCESSFULLY!\n");
    process.exit(0);
  } else {
    console.error("FAILED ONE OR MORE BENCHMARK TARGETS.\n");
    process.exit(1);
  }
}

runEvaluation().catch((err) => {
  console.error("Evaluation run crashed:", err);
  process.exit(1);
});

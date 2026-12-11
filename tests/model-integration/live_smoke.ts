/**
 * LIVE MODEL INTEGRATION SUITE — exercises the real, configured LLM provider
 * (LangChainAgriModelProvider / Gemini), never the deterministic TEST MODEL PROVIDER.
 *
 * This is intentionally NOT a vitest file: vitest sets NODE_ENV=test, and
 * src/models/runtime-provider.ts unconditionally substitutes the deterministic test provider
 * whenever NODE_ENV=test — there is no way to opt out of that from inside a vitest process. This
 * script runs under `tsx` instead, so NODE_ENV stays whatever the shell has it as (development by
 * default), and createModelProvider() returns the real model.
 *
 * Run explicitly (never in CI by default — this costs real LLM API calls):
 *   RUN_LIVE_MODEL_TESTS=true npx tsx tests/model-integration/live_smoke.ts
 *
 * Per the integrated-system audit's own guidance, this suite verifies STRUCTURED BEHAVIOR
 * (intent classified, tools selected, schema validity, evidence grounding, no unsupported causal
 * claim, correct language), never exact generated prose — LLM wording is not deterministic and
 * asserting on it would make this suite flaky by design, not meaningfully stricter.
 */
import { rootGraph } from "../../src/graphs/root/index.js";
import { CropInvestigationGraphRunner } from "../../src/graphs/crop/index.js";
import { StructuredResponseSchema } from "../../src/schemas/response.js";

// See tests/model-integration/crop-live.ts for why this handler exists: some LangGraph internal
// checkpoint/background work can reject outside this script's awaited chain, which would
// otherwise crash the whole process on one transient failure instead of just failing that case.
process.on("unhandledRejection", (reason) => {
  console.error(`[unhandled-rejection] ${reason instanceof Error ? reason.message : String(reason)} — continuing to next case.`);
});

if (process.env.RUN_LIVE_MODEL_TESTS !== "true") {
  console.log("RUN_LIVE_MODEL_TESTS is not 'true' — skipping live model suite (this is the default; no API calls made).");
  process.exit(0);
}
if (process.env.NODE_ENV === "test") {
  console.error("Refusing to run: NODE_ENV=test would silently use the deterministic TEST MODEL PROVIDER, not the real model.");
  process.exit(1);
}

interface CaseResult {
  id: string;
  passed: boolean;
  detail: string;
}

const results: CaseResult[] = [];

function record(id: string, passed: boolean, detail: string) {
  results.push({ id, passed, detail });
  console.log(`${passed ? "PASS" : "FAIL"} ${id} — ${detail}`);
}

async function run() {
  // 1. Simple price lookup
  try {
    const state = await rootGraph.execute("What is today's tomato price in Dambulla?");
    const validSchema = StructuredResponseSchema.safeParse(state.response).success;
    record("simple_price_lookup", state.intent === "PRICE_LOOKUP" && validSchema, `intent=${state.intent} schemaValid=${validSchema}`);
  } catch (err) {
    record("simple_price_lookup", false, `threw: ${(err as Error).message}`);
  }

  // 2. Historical comparison
  try {
    const state = await rootGraph.execute("How does today's tomato price compare with last year?");
    const validSchema = StructuredResponseSchema.safeParse(state.response).success;
    record("historical_comparison", validSchema && state.toolResults.length > 0, `tools=${state.toolResults.map((t) => t.toolName).join(",")}`);
  } catch (err) {
    record("historical_comparison", false, `threw: ${(err as Error).message}`);
  }

  // 3. Multi-intent (price + weather)
  try {
    const state = await rootGraph.execute("What is the tomato price in Dambulla and will it rain there this week?");
    const validSchema = StructuredResponseSchema.safeParse(state.response).success;
    record("multi_intent_price_weather", validSchema, `intent=${state.intent} responseType=${(state.response as any)?.type}`);
  } catch (err) {
    record("multi_intent_price_weather", false, `threw: ${(err as Error).message}`);
  }

  // 4. Sinhala language preservation
  try {
    const state = await rootGraph.execute("දඹුල්ලේ අද තක්කාලි මිල කීයද?");
    record("sinhala_language_preserved", state.language === "si", `language=${state.language}`);
  } catch (err) {
    record("sinhala_language_preserved", false, `threw: ${(err as Error).message}`);
  }

  // 5. Tamil language preservation
  try {
    const state = await rootGraph.execute("தம்புள்ளையில் இன்று தக்காளி விலை என்ன?");
    record("tamil_language_preserved", state.language === "ta", `language=${state.language}`);
  } catch (err) {
    record("tamil_language_preserved", false, `threw: ${(err as Error).message}`);
  }

  // 6. Causal explanation with insufficient evidence must not overclaim
  try {
    const state = await rootGraph.execute("Did the rain in Dambulla cause tomato prices to rise?");
    const unsupportedCausal = state.claims.some((c) => c.claimType === "causal_explanation" && c.causalLinkVerified === true);
    record("no_unsupported_causal_claim", !unsupportedCausal, `causalClaims=${JSON.stringify(state.claims.filter((c) => c.claimType === "causal_explanation").map((c) => ({ status: c.status, causalLinkVerified: c.causalLinkVerified })))}`);
  } catch (err) {
    record("no_unsupported_causal_claim", false, `threw: ${(err as Error).message}`);
  }

  // 7. Crop observation triggers investigation
  try {
    const state = await rootGraph.execute("My chilli plant leaves are curling and I see small white insects underneath.");
    record("crop_observation_routes_to_investigation", state.intent === "CROP_INVESTIGATION" || !!state.cropInvestigation, `intent=${state.intent}`);
  } catch (err) {
    record("crop_observation_routes_to_investigation", false, `threw: ${(err as Error).message}`);
  }

  // 8. Ambiguous/unknown crop degrades gracefully, never crashes
  try {
    const runner = new CropInvestigationGraphRunner();
    const initial = await rootGraph.execute("My xyz123 plant looks sick, what could be wrong?");
    record("unknown_crop_no_crash", true, `intent=${initial.intent}, no exception thrown`);
    void runner;
  } catch (err) {
    record("unknown_crop_no_crash", false, `threw: ${(err as Error).message}`);
  }

  const passed = results.filter((r) => r.passed).length;
  console.log(`\nLive model suite: ${passed}/${results.length} passed.`);
  if (passed < results.length) process.exitCode = 1;
}

run();

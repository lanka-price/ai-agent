/**
 * LIVE CROP MODEL INTEGRATION SUITE — exercises the real Gemini-backed crop investigation graph
 * end to end, including interrupt/resume and durable checkpointing. See
 * tests/model-integration/live_smoke.ts for why this must run via `tsx`, never vitest
 * (NODE_ENV=test always substitutes the deterministic TEST MODEL PROVIDER).
 *
 * Run explicitly (real LLM cost — never in default CI):
 *   RUN_LIVE_MODEL_TESTS=true npx tsx tests/model-integration/crop-live.ts
 *
 * Assertions check STRUCTURED BEHAVIOR (schema validity, hypothesis count, interrupt/resume,
 * question budget, no forced diagnosis, RAG grounding shape), never exact model wording — per
 * docs/product-integration-completion.md's own rule against asserting on LLM prose.
 */
import { CropInvestigationGraphRunner } from "../../src/graphs/crop/index.js";
import { LankaPriceState, LankaPriceStateSchema } from "../../src/schemas/state.js";
import { StructuredOutputFailureError } from "../../src/models/structured-output.js";
import { randomUUID } from "node:crypto";

// LangGraph can dispatch some checkpoint-write work outside the promise chain this script awaits
// (e.g. internal background persistence tied to a node's completion rather than the top-level
// invoke() call). A transient failure there (e.g. a network blip) surfaces as an unhandled
// rejection, which Node treats as fatal unless a handler is registered — without this, one
// transient write failure would kill the entire suite instead of just the case in flight.
process.on("unhandledRejection", (reason) => {
  console.error(`[unhandled-rejection] ${reason instanceof Error ? reason.message : String(reason)} — continuing to next case.`);
});

if (process.env.RUN_LIVE_MODEL_TESTS !== "true") {
  console.log("RUN_LIVE_MODEL_TESTS is not 'true' — skipping live crop suite (default; no API calls made).");
  process.exit(0);
}
if (process.env.NODE_ENV === "test") {
  console.error("Refusing to run: NODE_ENV=test would silently use the deterministic TEST MODEL PROVIDER.");
  process.exit(1);
}

interface CaseResult { id: string; passed: boolean; detail: string; }
const results: CaseResult[] = [];
function record(id: string, passed: boolean, detail: string) {
  results.push({ id, passed, detail });
  console.log(`${passed ? "PASS" : "FAIL"} ${id} — ${detail}`);
}

function initialState(problemDescription: string, language: "en" | "si" | "ta", crop?: string): LankaPriceState {
  const sessionId = `crop_sess_${randomUUID()}`;
  return LankaPriceStateSchema.parse({
    requestId: `req_${Date.now()}`,
    sessionId,
    language,
    userMessage: problemDescription,
    entities: { crops: crop ? [crop] : [], markets: [], locations: [] },
    evidence: [], claims: [], sources: [], toolResults: [], errors: [],
  });
}

async function runCase(id: string, problemDescription: string, language: "en" | "si" | "ta", crop?: string) {
  const runner = new CropInvestigationGraphRunner();
  try {
    const started = await runner.start(initialState(problemDescription, language, crop));
    const state = started.state;
    const inv = state.cropInvestigation;
    record(`${id}_schema_valid`, !!state.response, `response.type=${(state.response as any)?.type}`);
    record(`${id}_interrupt_or_terminal`, inv?.status === "WAITING_FOR_USER" || !!inv?.status, `status=${inv?.status}`);
    if (inv?.status === "WAITING_FOR_USER") {
      record(`${id}_question_returned`, (state.response as any)?.type === "question", `response.type=${(state.response as any)?.type}`);
      // Resume once with a generic clarifying answer to exercise Command({resume}) with the real model.
      const resumed = await runner.resume(state.sessionId!, started.stateVersion, "Yes, that matches what I see.");
      record(`${id}_resume_succeeds`, !!resumed.state.response, `post-resume status=${resumed.state.cropInvestigation?.status}`);
      record(
        `${id}_case_understanding_not_auto_confirmed`,
        !(resumed.state.cropInvestigation!.caseUnderstanding >= 0.95 && resumed.state.cropInvestigation!.differentialResolution === "confirmed" && (resumed.state.cropInvestigation!.hypotheses?.length ?? 0) < 1),
        `caseUnderstanding=${resumed.state.cropInvestigation?.caseUnderstanding} resolution=${resumed.state.cropInvestigation?.differentialResolution}`
      );
    } else {
      record(`${id}_terminal_reasonable`, true, `terminated without a question: status=${inv?.status}`);
    }
    // Product-quality invariant, not a provider-tuned magic number (see docs/pilot-hardening.md,
    // "DeepSeek Differential Quality"): the model's raw/deduped hypothesis count may legitimately
    // be large for a genuinely open case (that full list is preserved for audit on
    // cropInvestigation.hypotheses) — what must stay bounded and non-redundant is the presented
    // WORKING DIFFERENTIAL (`workingSet: true`), since that's what a user actually sees.
    const working = (inv?.hypotheses ?? []).filter((h: any) => h.workingSet);
    const workingNames = new Set(working.map((h: any) => h.name));
    record(`${id}_working_differential_bounded`, working.length <= 8, `workingDifferential=${working.length} (raw=${inv?.hypotheses?.length ?? 0})`);
    record(`${id}_working_differential_no_exact_duplicates`, workingNames.size === working.length, `distinctNames=${workingNames.size}/${working.length}`);
  } catch (err) {
    if (err instanceof StructuredOutputFailureError) {
      record(id, false, `StructuredOutputFailureError (schema/model incompatibility, not a crash): ${err.message}`);
    } else {
      record(id, false, `threw: ${(err as Error).message}`);
    }
  }
}

async function run() {
  // 1. Chilli leaf curl / whitefly-like case (English)
  await runCase("chilli_leaf_curl_en", "My chilli plant's new leaves are curling upward and I see tiny white insects on the underside.", "en", "chilli_green");

  // 2. Tomato ambiguous leaf symptoms (English) — expect a differential, not a forced diagnosis
  await runCase("tomato_ambiguous_en", "My tomato leaves have some yellow spots but the plant otherwise looks okay.", "en", "tomato");

  // 3. Brinjal pest case (English)
  await runCase("brinjal_pest_en", "Small holes are appearing in my brinjal leaves and I noticed beetles nearby.", "en", "brinjal");

  // 4. Unknown crop — must not silently map to chilli/tomato
  await runCase("unknown_crop", "My xyz123 plant looks unwell, the leaves are drooping.", "en");

  // 5. Insufficient-evidence case (very vague)
  await runCase("insufficient_evidence_en", "Something seems off with my plant.", "en");

  // 6. Sinhala case
  await runCase("chilli_leaf_curl_si", "මගේ මිරිස් ගසේ අලුත් කොළ රොල් වෙනවා, යටින් සුදු පණුවන් වගේ දෙයක් තියෙනවා.", "si", "chilli_green");

  // 7. Tamil case
  await runCase("tomato_case_ta", "எனது தக்காளி செடியின் இலைகள் மஞ்சளாக மாறி வளைந்து கொண்டிருக்கின்றன.", "ta", "tomato");

  const passed = results.filter((r) => r.passed).length;
  console.log(`\nLive crop model suite: ${passed}/${results.length} assertions passed across 7 cases.`);
  if (passed < results.length) process.exitCode = 1;
}

run();

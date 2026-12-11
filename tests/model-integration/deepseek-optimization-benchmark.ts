/**
 * A/B benchmark for the deferred evaluateCaseUnderstanding-skip optimization (see
 * docs/pilot-hardening.md, "Crop Optimization Benchmark"). Runs ONE pass of the same case script;
 * invoke it twice as separate processes (CROP_SKIP_UNCHANGED_ASSESSMENT=false then =true — config
 * is read once at module load, so this cannot be toggled mid-process) and diff the two logs.
 *
 * Run:
 *   MODEL_PROVIDER=deepseek CROP_SKIP_UNCHANGED_ASSESSMENT=false npx tsx tests/model-integration/deepseek-optimization-benchmark.ts
 *   MODEL_PROVIDER=deepseek CROP_SKIP_UNCHANGED_ASSESSMENT=true  npx tsx tests/model-integration/deepseek-optimization-benchmark.ts
 */
import { CropInvestigationGraphRunner } from "../../src/graphs/crop/index.js";
import { LankaPriceState, LankaPriceStateSchema } from "../../src/schemas/state.js";
import { config } from "../../src/config/index.js";
import { randomUUID } from "node:crypto";

process.on("unhandledRejection", (reason) => {
  console.error(`[unhandled-rejection] ${reason instanceof Error ? reason.message : String(reason)} — continuing.`);
});

const answers = [
  "The leaves have curling yellow edges and tiny white insects underneath.",
  "Yes, that's right.", // deliberately uninformative — should add nothing new
  "It's been about a week, mostly on the lower leaves.",
];

async function main() {
  console.log(`CROP_SKIP_UNCHANGED_ASSESSMENT=${config.cropSkipUnchangedAssessment}`);
  const runner = new CropInvestigationGraphRunner();
  const sessionId = `crop_sess_${randomUUID()}`;
  const initial: LankaPriceState = LankaPriceStateSchema.parse({
    requestId: `req_${Date.now()}`, sessionId, language: "en",
    userMessage: "My tomato plants have curling yellow leaves and tiny white insects underneath.",
    entities: { crops: ["tomato"], markets: [], locations: [] },
    evidence: [], claims: [], sources: [], toolResults: [], errors: [],
  });
  let current = await runner.start(initial);
  const trajectory = [current.state.cropInvestigation?.caseUnderstanding ?? 0];
  const hypothesesCounts = [current.state.cropInvestigation?.hypotheses?.length ?? 0];
  const workingSetCounts = [current.state.cropInvestigation?.hypotheses?.filter((h: any) => h.workingSet).length ?? 0];
  for (const answer of answers) {
    if (current.state.cropInvestigation?.status !== "WAITING_FOR_USER") break;
    current = await runner.resume(sessionId, current.stateVersion, answer);
    trajectory.push(current.state.cropInvestigation?.caseUnderstanding ?? 0);
    hypothesesCounts.push(current.state.cropInvestigation?.hypotheses?.length ?? 0);
    workingSetCounts.push(current.state.cropInvestigation?.hypotheses?.filter((h: any) => h.workingSet).length ?? 0);
  }
  console.log("caseUnderstanding trajectory:", trajectory);
  console.log("raw hypothesis counts per turn:", hypothesesCounts);
  console.log("working differential counts per turn:", workingSetCounts);
  console.log("finalStatus:", current.state.cropInvestigation?.status);
  console.log("finalResolution:", current.state.cropInvestigation?.differentialResolution);
}

main().catch((e) => {
  console.error("FATAL:", e?.message ?? e);
  process.exit(1);
});

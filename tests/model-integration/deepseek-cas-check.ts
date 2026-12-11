/**
 * Fires two concurrent resume() calls against the SAME stateVersion for one crop session, with
 * the real DeepSeek model on both. Optimistic-concurrency (CAS on stateVersion) must accept
 * exactly one and reject the other — proving the persistence-layer guarantee holds under real
 * model latency variance, not just in the deterministic-provider test suite.
 */
import { CropInvestigationGraphRunner } from "../../src/graphs/crop/index.js";
import { LankaPriceState, LankaPriceStateSchema } from "../../src/schemas/state.js";
import { randomUUID } from "node:crypto";

process.on("unhandledRejection", (reason) => {
  console.error(`[unhandled-rejection] ${reason instanceof Error ? reason.message : String(reason)} — continuing.`);
});

async function main() {
  const runner = new CropInvestigationGraphRunner();
  const sessionId = `crop_sess_${randomUUID()}`;
  const initial: LankaPriceState = LankaPriceStateSchema.parse({
    requestId: `req_${Date.now()}`,
    sessionId,
    language: "en",
    userMessage: "My chilli plants have wilting stems and the base looks dark and soft.",
    entities: { crops: ["chilli"], markets: [], locations: [] },
    evidence: [], claims: [], sources: [], toolResults: [], errors: [],
  });

  const started = await runner.start(initial);
  console.log(`Started session ${sessionId} at stateVersion=${started.stateVersion}, status=${started.state.cropInvestigation?.status}`);

  if (started.state.cropInvestigation?.status !== "WAITING_FOR_USER") {
    console.error("FAIL: expected WAITING_FOR_USER after start, cannot test double-resume.");
    process.exit(1);
  }

  const [r1, r2] = await Promise.allSettled([
    runner.resume(sessionId, started.stateVersion, "The wet rot is spreading up the stem from the soil line."),
    runner.resume(sessionId, started.stateVersion, "I noticed white cottony growth near the base of the stem."),
  ]);

  console.log("Resume A:", r1.status, r1.status === "fulfilled" ? `stateVersion=${r1.value.stateVersion}` : (r1 as PromiseRejectedResult).reason?.message);
  console.log("Resume B:", r2.status, r2.status === "fulfilled" ? `stateVersion=${r2.value.stateVersion}` : (r2 as PromiseRejectedResult).reason?.message);

  const fulfilledCount = [r1, r2].filter((r) => r.status === "fulfilled").length;
  const rejectedCount = [r1, r2].filter((r) => r.status === "rejected").length;

  console.log(`\nfulfilled=${fulfilledCount} rejected=${rejectedCount}`);
  if (fulfilledCount === 1 && rejectedCount === 1) {
    console.log("RESULT: CAS_ENFORCED_LIVE — exactly one concurrent resume was accepted, the other rejected, under real DeepSeek calls.");
  } else if (fulfilledCount === 2) {
    console.error("RESULT: CAS_VIOLATION — both concurrent resumes against the same stateVersion were accepted. This is a real concurrency bug, not a model artifact.");
    process.exit(1);
  } else {
    console.error("RESULT: UNEXPECTED — neither resume succeeded; inspect errors above.");
    process.exit(1);
  }
}

main().catch((e) => {
  console.error("FATAL:", e?.message ?? e);
  process.exit(1);
});

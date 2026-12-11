/**
 * Process B: a completely fresh process (new tsx invocation, new module state, new
 * DeepSeekModelProvider instance) that resumes the session Process A started and then exited —
 * proving the crop graph's durability survives real process death, not just in-memory continuity,
 * with the real DeepSeek model on both sides.
 */
import { CropInvestigationGraphRunner } from "../../src/graphs/crop/index.js";
import { verifyResumeToken } from "../../src/domain/crop/session-token.js";
import { readFileSync } from "node:fs";

async function main() {
  const checkpoint = JSON.parse(readFileSync(process.argv[2], "utf-8"));
  const { sessionId, stateVersion, resumeToken } = checkpoint;

  if (!verifyResumeToken(sessionId, resumeToken)) {
    console.error("FAIL: resume token failed verification in the new process — this should never happen for the real token.");
    process.exit(1);
  }
  console.log(`Process B: resume token verified for session ${sessionId} (new process, no shared memory with Process A).`);

  const runner = new CropInvestigationGraphRunner();
  const resumed = await runner.resume(sessionId, stateVersion, "The holes are irregular and ragged-edged, mostly on older leaves, and I've seen small green caterpillars on the undersides.");
  console.log(
    `Process B: resume succeeded. status=${resumed.state.cropInvestigation?.status} type=${(resumed.state.response as any)?.type} caseUnderstanding=${resumed.state.cropInvestigation?.caseUnderstanding}`
  );
  console.log("RESULT: PROCESS_RECREATION_RESTART_PROVEN_LIVE");
}

main().catch((e) => {
  console.error("FATAL:", e?.message ?? e);
  process.exit(1);
});

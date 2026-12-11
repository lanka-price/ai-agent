/**
 * Process A: starts a crop investigation with real DeepSeek, reaches WAITING_FOR_USER, writes
 * sessionId + resumeToken + stateVersion to a file, then exits — simulating a server process that
 * terminates after checkpointing (no in-memory handoff to Process B is possible).
 */
import { CropInvestigationGraphRunner } from "../../src/graphs/crop/index.js";
import { LankaPriceState, LankaPriceStateSchema } from "../../src/schemas/state.js";
import { issueResumeToken } from "../../src/domain/crop/session-token.js";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

async function main() {
  const runner = new CropInvestigationGraphRunner();
  const sessionId = `crop_sess_${randomUUID()}`;
  const initial: LankaPriceState = LankaPriceStateSchema.parse({
    requestId: `req_${Date.now()}`,
    sessionId,
    language: "en",
    userMessage: "My brinjal plants have holes in the leaves and some fruit are rotting on the vine.",
    entities: { crops: ["brinjal"], markets: [], locations: [] },
    evidence: [], claims: [], sources: [], toolResults: [], errors: [],
  });

  const started = await runner.start(initial);
  const resumeToken = issueResumeToken(sessionId);
  writeFileSync(
    process.argv[2],
    JSON.stringify({ sessionId, stateVersion: started.stateVersion, resumeToken, status: started.state.cropInvestigation?.status }, null, 2)
  );
  console.log(`Process A: started session ${sessionId}, status=${started.state.cropInvestigation?.status}, checkpoint written. Exiting.`);
}

main().catch((e) => {
  console.error("FATAL:", e?.message ?? e);
  process.exit(1);
});

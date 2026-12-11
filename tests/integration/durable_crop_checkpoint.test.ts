import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { CropInvestigationGraphRunner, StaleSessionVersionError } from "../../src/graphs/crop/index.js";
import { LankaPriceStateSchema } from "../../src/schemas/state.js";

const enabled = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY);

function state(message: string) {
  return LankaPriceStateSchema.parse({ requestId: randomUUID(), sessionId: `crop_sess_${randomUUID()}`,
    userMessage: message, language: "en", entities: { crops: [], markets: [], locations: ["Dambulla"] },
    evidence: [], claims: [], sources: [], toolResults: [], errors: [] });
}

describe.runIf(enabled)("real durable crop checkpoint", () => {
  it("resumes after recreating the graph runtime", async () => {
    const firstRuntime = new CropInvestigationGraphRunner();
    const started = await firstRuntime.start(state("My tomato leaves have dark spots after rain."));
    expect(started.state.cropInvestigation?.status).toBe("WAITING_FOR_USER");
    const secondRuntime = new CropInvestigationGraphRunner();
    const resumed = await secondRuntime.resume(started.state.sessionId!, started.stateVersion, "The symptoms are in scattered patches.");
    expect(resumed.stateVersion).toBe(started.stateVersion + 1);
    expect(resumed.state.cropInvestigation?.threadId).toBe(started.state.cropInvestigation?.threadId);
  }, 30_000);

  it("accepts exactly one of two concurrent responses for one version", async () => {
    const started = await new CropInvestigationGraphRunner().start(state("My cabbage older leaves are yellow."));
    const a = new CropInvestigationGraphRunner().resume(started.state.sessionId!, started.stateVersion, "Only a few plants are affected.");
    const b = new CropInvestigationGraphRunner().resume(started.state.sessionId!, started.stateVersion, "The whole field is affected.");
    const results = await Promise.allSettled([a, b]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(failure?.reason).toBeInstanceOf(StaleSessionVersionError);
  }, 30_000);
});

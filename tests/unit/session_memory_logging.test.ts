import { describe, it, expect, vi, beforeEach } from "vitest";

// The suite runs with persistence off; here the repository below is mocked, so nothing reaches a database.
vi.hoisted(() => { process.env.PERSISTENT_SESSION_MEMORY_ENABLED = "true"; });

// The production incident: the repository throws a plain PostgREST error object, and the warn
// log rendered it as "[object Object]" — useless in production logs. The log must carry the
// serialized error instead.

const calls: Array<{ details: Record<string, unknown>; message: string }> = [];

vi.mock("../../src/observability/logger.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/observability/logger.js")>();
  return {
    ...original,
    createGraphLogger: () => ({
      warn: (details: Record<string, unknown>, message: string) => calls.push({ details, message }),
      info: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }),
  };
});

const readAgentSessionMemory = vi.fn(async () => undefined);
const writeAgentSessionMemory = vi.fn(async () => undefined);

vi.mock("../../src/infrastructure/checkpoints/agent-session-memory-repository.js", () => ({
  readAgentSessionMemory: (...args: unknown[]) => readAgentSessionMemory(...args),
  writeAgentSessionMemory: (...args: unknown[]) => writeAgentSessionMemory(...args),
  deleteAgentSessionMemory: vi.fn(async () => undefined),
  deleteStaleAgentSessionMemory: vi.fn(async () => 0),
}));

vi.mock("../../src/infrastructure/database/supabase/client.js", () => ({
  getSupabaseServerClient: vi.fn(() => ({
    from: () => ({
      select: () => ({ limit: () => Promise.resolve({ error: null, data: [], count: 0 }) }),
    }),
  })),
}));

import { persistSessionMemory, hydrateSessionMemory } from "../../src/graphs/farmer/session-memory.js";
import { rememberFocus, recallFocus } from "../../src/graphs/farmer/conversation.js";

describe("session-memory error logging", () => {
  beforeEach(() => {
    calls.length = 0;
    readAgentSessionMemory.mockReset();
    readAgentSessionMemory.mockResolvedValue(undefined);
    writeAgentSessionMemory.mockReset();
    writeAgentSessionMemory.mockResolvedValue(undefined);
  });

  it("serializes a plain-object repository error instead of logging '[object Object]'", async () => {
    // A live focus makes persistence attempt the write; the probe succeeds with the client mock above.
    const sessionId = "sess_log_probe";
    rememberFocus(sessionId, { commodity: "Tomato" });
    writeAgentSessionMemory.mockRejectedValue({ code: "PGRST205", message: "Could not find the table 'public.agent_session_memory' in the schema cache" });

    await persistSessionMemory(sessionId);

    const warn = calls.find((call) => call.message.includes("persistence failed"));
    expect(warn).toBeDefined();
    expect(warn!.details.error).not.toBe("[object Object]");
    expect(String(warn!.details.error)).toContain("PGRST205");
  });

  it("hydrates a session this process has never seen (recallFocus returning {} must not skip it)", async () => {
    // The regression: recallFocus returns {} for unknown sessions and {} is truthy, so the old
    // gate skipped hydration for every session and a deploy silently wiped cross-restart memory.
    readAgentSessionMemory.mockResolvedValue({
      sessionId: "sess_fresh",
      focus: { commodity: "Tomato" },
      focusExpiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      researchCase: null,
      researchCaseExpiresAt: null,
    });

    await hydrateSessionMemory("sess_fresh");

    expect(readAgentSessionMemory).toHaveBeenCalledWith("sess_fresh");
    expect(recallFocus("sess_fresh")).toMatchObject({ commodity: "Tomato" });
  });

  it("still skips hydration when this process already holds live memory for the session", async () => {
    rememberFocus("sess_live", { commodity: "Beans" });

    await hydrateSessionMemory("sess_live");

    expect(readAgentSessionMemory).not.toHaveBeenCalled();
  });

  it("serializes a plain-object hydration error the same way", async () => {
    readAgentSessionMemory.mockRejectedValue({ code: "PGRST301", message: "JWT expired" });

    await hydrateSessionMemory("sess_log_probe_2");

    const warn = calls.find((call) => call.message.includes("hydration failed"));
    expect(warn).toBeDefined();
    expect(warn!.details.error).not.toBe("[object Object]");
    expect(String(warn!.details.error)).toContain("PGRST301");
  });
});

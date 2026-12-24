import { describe, it, expect, beforeEach, vi } from "vitest";

// Mocked for the handleFarmerQuery test at the bottom: the deterministic price path must not
// construct a model provider, and the price tool returns a recorded HARTI row. Hoisted by vitest
// above the imports below; only runtime.js (imported dynamically by that test) reads them.
vi.mock("../../src/models/runtime-provider.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/models/runtime-provider.js")>(),
  createModelProvider: vi.fn(() => { throw new Error("provider unavailable"); }),
}));
vi.mock("../../src/graphs/farmer/production-tools.js", () => ({
  productionTools: {
    call: async () => ({
      status: "OK",
      data: {
        productId: "21", productName: "Tomato", marketId: "1", marketName: "Dambulla",
        date: "2026-12-11", modalPrice: 615, minPrice: 580, maxPrice: 650, unit: "Rs/kg",
        sourceOrganization: "HARTI", freshnessStatus: "LAST_KNOWN",
      },
      meta: { tool: "get_current_price", latencyMs: 0 },
    }),
  },
}));

import {
  captureSessionMemory,
  cleanupExpiredSessionMemory,
  hydrateSessionMemory,
  parsePersistedCase,
  parsePersistedFocus,
  persistSessionMemory,
  resetSessionMemoryForTests,
} from "../../src/graphs/farmer/session-memory.js";
import {
  clearConversationForTests,
  recallFocus,
  rememberFocus,
  restoreFocus,
  snapshotFocus,
} from "../../src/graphs/farmer/conversation.js";
import {
  answersPendingQuestion,
  clearCasesForTests,
  noteFarmer,
  noteFindings,
  noteQuestion,
  openCase,
  recallCase,
  restoreCase,
  snapshotCase,
} from "../../src/graphs/farmer/research-case.js";

/**
 * Durable farmer conversation memory (docs/sql/72_agent_session_memory.sql).
 *
 * Two layers are tested:
 * 1. The in-memory snapshot/restore round-trip — the exact mechanism a restart-recovery uses,
 *    verified without any database.
 * 2. The degradation policy, mirroring tests/unit/distributed_store_fallback.test.ts: this test
 *    environment has no agent_session_memory table (nor a reachable Supabase), so hydrate/
 *    persist/cleanup run against a genuinely missing store and must fall back to the identical
 *    in-memory-only behavior without ever throwing.
 */

const PRICE_OBSERVATION = {
  productId: "21", productName: "Tomato", marketId: "1", marketName: "Dambulla",
  date: "2026-12-11", modalPrice: 615, minPrice: 580, maxPrice: 650, unit: "Rs/kg",
  sourceOrganization: "HARTI", freshnessStatus: "LAST_KNOWN",
};

const UNDERSTANDING = {
  userLanguage: "si", task: "crop_problem", commodity: "", market: "", location: "Welimada",
  crop: "tomato", temporalKind: "current", informationNeeds: ["tomato leaf problem Welimada"],
  outputLanguage: "si", cardRelevant: false, clearEnough: true,
} as const;

beforeEach(() => {
  clearConversationForTests();
  clearCasesForTests();
  resetSessionMemoryForTests();
});

describe("conversation focus snapshot/restore round-trip (the restart mechanism)", () => {
  it("restores a focus with its original absolute expiry, not a refreshed TTL", () => {
    const sessionId = "sess_roundtrip_focus";
    rememberFocus(sessionId, { commodity: "Tomato", market: "Dambulla DEC", observation: PRICE_OBSERVATION });
    const snapshot = snapshotFocus(sessionId);
    expect(snapshot).toBeDefined();
    expect(snapshot!.focus.commodity).toBe("Tomato");
    expect(snapshot!.focus.observation).toEqual(PRICE_OBSERVATION);

    // A process restart: memory wiped, then rehydrated from the stored payload.
    clearConversationForTests();
    expect(recallFocus(sessionId)).toEqual({});
    restoreFocus(sessionId, snapshot!.focus, snapshot!.expiresAt);
    expect(recallFocus(sessionId)).toMatchObject({ commodity: "Tomato", market: "Dambulla DEC" });
  });

  it("does not restore an already-expired focus", () => {
    restoreFocus("sess_expired_focus", { commodity: "Tomato" }, Date.now() - 1_000);
    expect(recallFocus("sess_expired_focus")).toEqual({});
  });

  it("snapshots nothing once the focus has expired", () => {
    const sessionId = "sess_expired_snapshot";
    rememberFocus(sessionId, { commodity: "Chilli" });
    expect(snapshotFocus(sessionId)).toBeDefined();
    // Advance past the 30-minute TTL: the entry is gone from memory and nothing is snapshotable.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 31 * 60_000);
      expect(recallFocus(sessionId)).toEqual({});
      expect(snapshotFocus(sessionId)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("research case snapshot/restore round-trip (the restart mechanism)", () => {
  it("restores turns, the pending question with its tap options, and findings", () => {
    const sessionId = "sess_roundtrip_case";
    const opened = openCase(sessionId, "si", UNDERSTANDING);
    expect(opened).toBeDefined();
    noteFarmer(opened!, "මගේ තක්කාලි කොළ කහ වෙනවා");
    noteQuestion(opened!, "පැළෑටියේ වයස කීයද?", ["සති 2", "සති 4", "මාස 1"]);
    noteFindings(opened!, [{ tool: "search_rag", args: { query: "tomato yellow leaf" }, content: "{}" }]);

    const snapshot = snapshotCase(sessionId);
    expect(snapshot).toBeDefined();
    expect(snapshot!.pending?.options).toEqual(["සති 2", "සති 4", "මාස 1"]);

    // Restart: the case is gone until restored from the stored payload.
    clearCasesForTests();
    expect(recallCase(sessionId)).toBeUndefined();
    restoreCase(sessionId, snapshot!);
    const restored = recallCase(sessionId);
    expect(restored).toBeDefined();
    expect(restored!.language).toBe("si");
    expect(restored!.turns.some((turn) => turn.who === "farmer")).toBe(true);
    expect(restored!.pending?.question).toBe("පැළෑටියේ වයස කීයද?");
    expect(restored!.findings).toHaveLength(1);

    // A tapped option still answers the restored pending question.
    expect(answersPendingQuestion(restored, "සති 4")).toBe(true);
  });

  it("does not restore an already-expired case", () => {
    const sessionId = "sess_expired_case";
    openCase(sessionId, "en");
    const snapshot = snapshotCase(sessionId);
    expect(snapshot).toBeDefined();
    // A restart empties memory; the stored payload has since expired and must not come back.
    clearCasesForTests();
    restoreCase(sessionId, { ...snapshot!, expires: Date.now() - 1 });
    expect(recallCase(sessionId)).toBeUndefined();
  });

  it("restores a case whose payload carries its own absolute expiry", () => {
    const sessionId = "sess_case_expiry";
    const opened = openCase(sessionId, "ta");
    noteFarmer(opened!, "என் தக்காளி இலைகள் மஞ்சளாகின்றன");
    const snapshot = snapshotCase(sessionId);
    clearCasesForTests();
    restoreCase(sessionId, snapshot!);
    // keepCase refreshed the expiry at open time; the restored copy must keep the same moment.
    expect(recallCase(sessionId)!.expires).toBe(snapshot!.expires);
  });
});

describe("persisted payload validation (a corrupt row is dropped, never half-restored)", () => {
  it("parses a valid focus payload", () => {
    const focus = parsePersistedFocus({ commodity: "Tomato", market: "Dambulla DEC", task: "price_lookup", observation: PRICE_OBSERVATION });
    expect(focus).toMatchObject({ commodity: "Tomato", market: "Dambulla DEC", task: "price_lookup" });
  });

  it("drops a focus whose observation is not a renderable price record", () => {
    expect(parsePersistedFocus({ commodity: "Tomato", observation: { modalPrice: "many rupees" } })).toBeUndefined();
    expect(parsePersistedFocus({ commodity: "Tomato", observation: { ...PRICE_OBSERVATION, date: 42 } })).toBeUndefined();
  });

  it("drops an empty or non-object focus payload", () => {
    expect(parsePersistedFocus({})).toBeUndefined();
    expect(parsePersistedFocus(null)).toBeUndefined();
    expect(parsePersistedFocus("Tomato")).toBeUndefined();
  });

  it("parses a valid research case payload", () => {
    const opened = openCase("sess_parse_case", "si", UNDERSTANDING);
    noteFarmer(opened!, "ප්‍රශ්නය");
    const parsed = parsePersistedCase(JSON.parse(JSON.stringify(snapshotCase("sess_parse_case"))));
    expect(parsed).toBeDefined();
    expect(parsed!.understanding?.crop).toBe("tomato");
    expect(parsed!.turns).toHaveLength(1);
  });

  it("drops a research case with a wrong language, bad turns, or a bad understanding", () => {
    openCase("sess_parse_bad", "en");
    const snapshot = JSON.parse(JSON.stringify(snapshotCase("sess_parse_bad")));
    expect(parsePersistedCase({ ...snapshot, language: "singlish" })).toBeUndefined();
    expect(parsePersistedCase({ ...snapshot, turns: [{ who: "neighbour", text: "hi" }] })).toBeUndefined();
    expect(parsePersistedCase({ ...snapshot, understanding: { ...UNDERSTANDING, task: "not_a_task" } })).toBeUndefined();
    expect(parsePersistedCase("not an object")).toBeUndefined();
  });
});

describe("captureSessionMemory", () => {
  it("captures both payloads with their expiries, or neither when nothing is live", () => {
    const sessionId = "sess_capture";
    expect(captureSessionMemory(sessionId)).toEqual({ focus: null, focusExpiresAt: null, researchCase: null });

    rememberFocus(sessionId, { commodity: "Tomato" });
    const opened = openCase(sessionId, "en");
    noteFarmer(opened!, "problem");
    const captured = captureSessionMemory(sessionId);
    expect(captured.focus).toMatchObject({ commodity: "Tomato" });
    expect(captured.focusExpiresAt).toBeGreaterThan(Date.now());
    expect(captured.researchCase).toBeDefined();
    expect(captured.researchCase!.expires).toBeGreaterThan(Date.now());
  });
});

describe("degradation policy (real table absence, not mocked)", () => {
  it("hydrate and persist never throw and leave in-memory behavior unchanged", async () => {
    const sessionId = `sess_absent_${Date.now()}`;
    await expect(hydrateSessionMemory(sessionId)).resolves.toBeUndefined();
    await expect(persistSessionMemory(sessionId)).resolves.toBeUndefined();

    // The conversation still works exactly as before this feature existed.
    rememberFocus(sessionId, { commodity: "Tomato", market: "Dambulla DEC" });
    expect(recallFocus(sessionId)).toMatchObject({ commodity: "Tomato" });
  });

  it("hydrate is a no-op without a sessionId and persistence follows suit", async () => {
    await expect(hydrateSessionMemory(undefined)).resolves.toBeUndefined();
    await expect(persistSessionMemory(undefined)).resolves.toBeUndefined();
  });

  it("cleanup returns zero deleted rows without throwing when the table is missing", async () => {
    const result = await cleanupExpiredSessionMemory();
    expect(result.deleted).toBe(0);
  });
});

describe("a farmer turn through handleFarmerQuery while the store is unreachable", () => {
  it("still answers with the recorded price (hydration/persistence are best-effort)", async () => {
    const { handleFarmerQuery } = await import("../../src/graphs/farmer/runtime.js");
    const result = await handleFarmerQuery({
      message: "What is today's tomato price in Dambulla?",
      sessionId: `sess_turn_${Date.now()}`,
    });
    expect(result.response).toMatchObject({ type: "price", modalPrice: 615, date: "2026-12-11" });
  });
});

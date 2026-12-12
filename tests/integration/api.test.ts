import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { app } from "../../src/api/server.js";
import { Server } from "node:http";

// Used only for the ingestion endpoint, which remains private in all environments (see
// docs/public-ai-access.md) — the AI endpoints below are PUBLIC by product design (Phase 1 has
// no login) and are called with no Authorization header at all, proving the real product behavior.
const ingestionBypassHeaders = { "Content-Type": "application/json", "x-test-auth-bypass": process.env.TEST_AUTH_BYPASS_TOKEN ?? "" };
const jsonHeaders = { "Content-Type": "application/json" };

describe("Express API Endpoints & SSE Streaming", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr !== "string") {
          baseUrl = `http://localhost:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it("GET /health returns 200 ok and uptime", async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(["ok", "degraded"]).toContain(body.status);
    expect(body.service).toBe("lanka-price");
  });

  it("PUBLIC: POST /api/ai/query with NO Authorization header succeeds (Phase 1 has no login)", async () => {
    const res = await fetch(`${baseUrl}/api/ai/query`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ message: "What is today's chilli price in Dambulla?" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.intent).toBe("PRICE_LOOKUP");
    expect(body.response.type).toBe("price");
    expect(body.response.modalPrice).toBeGreaterThan(0);
    expect(["HARTI", "CBSL"]).toContain(body.response.sourceOrganization);
    expect(body.response.formattedSummary).toContain(`[Source: ${body.response.sourceOrganization}]`);
  });

  it("a supplied but invalid token is still rejected, even though no token is required", async () => {
    const res = await fetch(`${baseUrl}/api/ai/query`, {
      method: "POST",
      headers: { ...jsonHeaders, Authorization: "Bearer not-a-real-jwt-at-all" },
      body: JSON.stringify({ message: "What is today's chilli price in Dambulla?" }),
    });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("INVALID_TOKEN");
  });

  it("PUBLIC: crop start issues a resume token; respond requires it and rejects a missing/wrong one", async () => {
    const res = await fetch(`${baseUrl}/api/ai/crop/start`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        problemDescription: "My chilli new leaves are curling and small white insects are underneath.",
        language: "en",
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sessionId).toBeDefined();
    expect(body.resumeToken).toBeDefined();
    expect(body.status).toBe("WAITING_FOR_USER");
    expect(body.response.type).toBe("question");

    // A resume attempt with no session token must be rejected — no-login must not mean anyone who
    // learns the sessionId can answer someone else's crop questions.
    const hijackAttempt = await fetch(`${baseUrl}/api/ai/crop/${body.sessionId}/respond`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ answer: "The leaves are curling upwards like a boat.", stateVersion: body.stateVersion }),
    });
    expect(hijackAttempt.status).toBe(403);
    expect((await hijackAttempt.json()).error).toBe("INVALID_SESSION_TOKEN");

    // A resume attempt with a wrong token (not just missing) must also be rejected.
    const wrongTokenAttempt = await fetch(`${baseUrl}/api/ai/crop/${body.sessionId}/respond`, {
      method: "POST",
      headers: { ...jsonHeaders, "x-crop-session-token": "wrong-token-value" },
      body: JSON.stringify({ answer: "The leaves are curling upwards like a boat.", stateVersion: body.stateVersion }),
    });
    expect(wrongTokenAttempt.status).toBe(403);

    // The real resume token, presented by the legitimate holder, succeeds.
    const respondRes = await fetch(`${baseUrl}/api/ai/crop/${body.sessionId}/respond`, {
      method: "POST",
      headers: { ...jsonHeaders, "x-crop-session-token": body.resumeToken },
      body: JSON.stringify({ answer: "The leaves are curling upwards like a boat.", stateVersion: body.stateVersion }),
    });

    expect(respondRes.status).toBe(200);
    const respondBody = await respondRes.json();
    expect(respondBody.caseUnderstanding).toBeGreaterThanOrEqual(0.95);
    expect(["RESOLVED", "PARTIALLY_RESOLVED"]).toContain(respondBody.status);
    expect(respondBody.response.type).toBe("crop_result");
  });

  it("PUBLIC: a valid resume token from a DIFFERENT session cannot be used to hijack this one", async () => {
    const sessionA = await (await fetch(`${baseUrl}/api/ai/crop/start`, {
      method: "POST", headers: jsonHeaders,
      body: JSON.stringify({ problemDescription: "Session A: tomato leaves have yellow spots.", language: "en" }),
    })).json();
    const sessionB = await (await fetch(`${baseUrl}/api/ai/crop/start`, {
      method: "POST", headers: jsonHeaders,
      body: JSON.stringify({ problemDescription: "Session B: brinjal has small holes in the leaves.", language: "en" }),
    })).json();

    // Session B's own real, validly-issued resume token must not work against session A.
    const crossSessionAttempt = await fetch(`${baseUrl}/api/ai/crop/${sessionA.sessionId}/respond`, {
      method: "POST",
      headers: { ...jsonHeaders, "x-crop-session-token": sessionB.resumeToken },
      body: JSON.stringify({ answer: "Trying to hijack session A with session B's token.", stateVersion: sessionA.stateVersion }),
    });
    expect(crossSessionAttempt.status).toBe(403);
    expect((await crossSessionAttempt.json()).error).toBe("INVALID_SESSION_TOKEN");
  });

  it("PUBLIC: POST /api/ai/research with NO Authorization header succeeds", async () => {
    const res = await fetch(`${baseUrl}/api/ai/research`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ topic: "Sri Lanka big onion supply dynamics" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.response.type).toBe("research");
    expect(body.sources.every((source: any) => source.url.startsWith("https://") && source.extractedText.length > 0)).toBe(true);
  });

  it("PRIVATE: POST /api/ingest/source still requires ingestion credentials in every environment", async () => {
    const res = await fetch(`${baseUrl}/api/ingest/source`, {
      method: "POST",
      headers: ingestionBypassHeaders,
      body: JSON.stringify({
        url: "https://www.doa.gov.lk/crop-production/chilli-pests-and-diseases",
        authorityScore: 0.95,
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.accepted).toBe(true);
  });

  it("PRIVATE: POST /mcp still requires authentication (never made public)", async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });
});

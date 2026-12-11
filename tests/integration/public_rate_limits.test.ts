import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { app } from "../../src/api/server.js";
import { Server } from "node:http";
import { config } from "../../src/config/index.js";
import { randomUUID } from "node:crypto";

/**
 * Per-feature public rate limits (see docs/public-ai-access.md). Uses the deterministic model
 * provider (NODE_ENV=test) so these tests are fast, free, and independent of Gemini quota — rate
 * limiting itself is orthogonal to which model backs the graph, since InMemoryRateLimiter counts
 * requests before the model is ever called.
 */
describe("Per-feature public rate limits", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr !== "string") baseUrl = `http://localhost:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("enforces PUBLIC_AI_REQUESTS_PER_MINUTE on /api/ai/query independently of the general limiter", async () => {
    const limit = config.publicAiRequestsPerMinute;
    let lastStatus = 200;
    for (let i = 0; i < limit + 1; i++) {
      const res = await fetch(`${baseUrl}/api/ai/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "What is today's chilli price in Dambulla?" }),
      });
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });

  it("enforces PUBLIC_RESEARCH_REQUESTS_PER_HOUR on /api/ai/research, separate from the AI-query limiter", async () => {
    const limit = config.publicResearchRequestsPerHour;
    let lastStatus = 200;
    for (let i = 0; i < limit + 1; i++) {
      const res = await fetch(`${baseUrl}/api/ai/research`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: `Sri Lanka onion supply dynamics ${i}` }),
      });
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });

  it("enforces PUBLIC_CROP_SESSIONS_PER_HOUR on crop/start, but does NOT count crop/respond as a new session", async () => {
    const limit = config.publicCropSessionsPerHour;
    const sessions: { sessionId: string; resumeToken: string; stateVersion: number }[] = [];

    let lastStartStatus = 200;
    for (let i = 0; i < limit; i++) {
      const res = await fetch(`${baseUrl}/api/ai/crop/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ problemDescription: `My chilli leaves show symptom variant ${randomUUID()}.`, language: "en" }),
      });
      lastStartStatus = res.status;
      if (res.status === 200) {
        const body = await res.json();
        sessions.push({ sessionId: body.sessionId, resumeToken: body.resumeToken, stateVersion: body.stateVersion });
      }
    }
    expect(lastStartStatus).toBe(200);
    expect(sessions).toHaveLength(limit);

    // One more crop/start beyond the configured limit must be rate-limited.
    const overLimitStart = await fetch(`${baseUrl}/api/ai/crop/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ problemDescription: "One session too many.", language: "en" }),
    });
    expect(overLimitStart.status).toBe(429);

    // Responding to an ALREADY-STARTED session must not be blocked by the crop-session limiter —
    // it is not a new session, and the limiter must not conflate "resume" with "start".
    const first = sessions[0];
    const respondRes = await fetch(`${baseUrl}/api/ai/crop/${first.sessionId}/respond`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-crop-session-token": first.resumeToken },
      body: JSON.stringify({ answer: "Yes, that matches.", stateVersion: first.stateVersion }),
    });
    expect(respondRes.status).not.toBe(429);
  });
});

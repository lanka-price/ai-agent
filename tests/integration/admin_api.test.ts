import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server } from "node:http";
import { app } from "../../src/api/server.js";

const TOKEN = "admin-test-token-value-24";

describe("Admin API", () => {
  let server: Server;
  let baseUrl: string;
  const previous = process.env.ADMIN_TOKEN;

  beforeAll(async () => {
    process.env.ADMIN_TOKEN = TOKEN;
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr !== "string") baseUrl = `http://localhost:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (previous === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = previous;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  it("rejects a missing or wrong token", async () => {
    const missing = await fetch(`${baseUrl}/admin/api/overview`);
    expect(missing.status).toBe(401);
    const wrong = await fetch(`${baseUrl}/admin/api/overview`, { headers: { "X-Admin-Token": "nope-nope-nope-nope-nope" } });
    expect(wrong.status).toBe(401);
  });

  it("serves the overview and refuses an unconfirmed stop", async () => {
    const overview = await fetch(`${baseUrl}/admin/api/overview`, { headers: { "X-Admin-Token": TOKEN } });
    expect(overview.status).toBe(200);
    const body = await overview.json() as { jobs: unknown[]; sources: unknown[]; quota: { cap: number } };
    expect(body.jobs).toHaveLength(4);
    expect(body.sources.length).toBeGreaterThan(5);
    expect(body.quota.cap).toBeGreaterThan(0);

    const stop = await fetch(`${baseUrl}/admin/api/service/stop`, {
      method: "POST",
      headers: { "X-Admin-Token": TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    expect(stop.status).toBe(400);
  });
});

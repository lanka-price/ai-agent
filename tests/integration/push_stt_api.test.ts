import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server } from "node:http";
import { app } from "../../src/api/server.js";

describe("Push and STT API", () => {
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
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  it("rejects a non-Expo push token and empty audio", async () => {
    const push = await fetch(`${baseUrl}/api/ai/push/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "raw-fcm-token-value", platform: "android" }),
    });
    expect(push.status).toBe(400);

    const stt = await fetch(`${baseUrl}/api/ai/stt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audioBase64: "aaaa", mimeType: "audio/mp4", language: "si" }),
    });
    expect(stt.status).toBe(400);
  });
});

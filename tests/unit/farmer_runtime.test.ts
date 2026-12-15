import { describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { handleFarmerQuery } from "../../src/graphs/farmer/runtime.js";
import { createModelProvider, ModelProviderUnavailableError } from "../../src/models/runtime-provider.js";
import { StructuredOutputFailureError } from "../../src/models/structured-output.js";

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

describe("farmer runtime during a provider outage", () => {
  it("returns a recorded price without constructing the model provider", async () => {
    const result = await handleFarmerQuery({ message: "What is today's tomato price in Dambulla?" });

    expect(createModelProvider).not.toHaveBeenCalled();
    expect(result.response).toMatchObject({ type: "price", modalPrice: 615, date: "2026-12-11" });
    expect(result.execution.nodes).toEqual(["prepare_request", "deterministic_execute", "compose_response"]);
  });

  it("propagates model unavailability for a question requiring a model", async () => {
    vi.mocked(createModelProvider).mockImplementationOnce(() => {
      throw new ModelProviderUnavailableError("Provider unavailable");
    });

    await expect(handleFarmerQuery({ message: "What should I grow in Welimada?" }))
      .rejects.toThrow(ModelProviderUnavailableError);
    expect(createModelProvider).toHaveBeenCalledTimes(1);
  });

  it("returns a 503 with a typed error through the public Ask endpoint", async () => {
    vi.mocked(createModelProvider).mockImplementationOnce(() => {
      throw new StructuredOutputFailureError("Provider connection error", "MODEL_UNAVAILABLE");
    });
    const { app } = await import("../../src/api/server.js");
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected an HTTP listener");
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ai/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "What should I grow in Welimada?" }),
        signal: AbortSignal.timeout(5_000),
      });

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "MODEL_UNAVAILABLE", requestId: expect.any(String) });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});

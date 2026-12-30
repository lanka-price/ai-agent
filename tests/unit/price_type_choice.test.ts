import { afterEach, expect, it, vi } from "vitest";
import { productionTools } from "../../src/graphs/farmer/production-tools.js";
import { explicitPriceTarget } from "../../src/graphs/farmer/references.js";
import type { ToolContext } from "../../src/graphs/farmer/types.js";
import { agricultureDataService } from "../../src/services/data_intelligence.js";

afterEach(() => vi.restoreAllMocks());

const row = (priceType: string, modalPrice: number) => ({
  productName: "Tomato", marketName: "Dambulla", sourceOrganization: "CBSL", unit: "Rs/kg",
  observedDate: "2026-12-29", priceType, modalPrice, priceRowId: priceType,
});

function stubPrices(rows: ReturnType<typeof row>[]) {
  vi.spyOn(agricultureDataService, "getCurrentPrice").mockImplementation(async (params) => {
    const observations = rows.filter((item) => !params.priceType || item.priceType === params.priceType);
    return { found: true, observations, data: observations.length === 1 ? observations[0] : undefined } as never;
  });
  // Retail has the longer history, which used to decide the answer.
  vi.spyOn(agricultureDataService, "getHistoricalPrices").mockImplementation(async (params) =>
    ({ coverage: { recordCount: params.priceType === "retail" ? 900 : 100 } }) as never);
}

const ask = async (args: Record<string, unknown>) =>
  (await productionTools.call("get_current_price", { commodity: "Tomato", market: "Dambulla", ...args }, {} as ToolContext)).data;

it("answers with the wholesale price unless retail is asked for", async () => {
  stubPrices([row("retail", 235), row("wholesale", 205)]);
  expect(await ask({})).toMatchObject({ priceType: "wholesale", modalPrice: 205 });
  expect(await ask({ priceType: "retail" })).toMatchObject({ priceType: "retail", modalPrice: 235 });
});

it("falls back to the only kind a market publishes", async () => {
  stubPrices([row("retail", 235)]);
  expect(await ask({})).toMatchObject({ priceType: "retail", modalPrice: 235 });
});

it("reads retail from the farmer's own words", () => {
  expect(explicitPriceTarget("What is the retail price of tomato in Dambulla?")).toMatchObject({ priceType: "retail" });
  expect(explicitPriceTarget("What is the wholesale price of tomato in Dambulla?")).not.toHaveProperty("priceType");
});

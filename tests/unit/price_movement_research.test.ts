import { expect, it, vi } from "vitest";
import { runFarmerAgent } from "../../src/graphs/farmer/graph.js";
import { isPriceReasonQuestion, readPriceMovement, type PriceMovement } from "../../src/graphs/farmer/price-movement.js";
import { priceDriverEvidence, researchPriceDrivers } from "../../src/graphs/farmer/price-drivers.js";
import { DEFAULT_BUDGETS } from "../../src/graphs/farmer/types.js";
import type { CurrentPriceData, CurrentPriceResult, HistoricalPricesResult } from "../../src/services/data_intelligence.js";

const movement: PriceMovement = {
  productId: "7", productName: "Capsicum", marketId: "1", marketName: "Dambulla", date: "2026-12-11",
  observedDate: "2026-12-11", modalPrice: 925, minPrice: 850, maxPrice: 1000, priceType: "wholesale",
  unit: "Rs/kg", sourceOrganization: "HARTI", freshnessStatus: "LAST_KNOWN", priceRowId: "anchor",
  previous: { date: "2026-12-10", modalPrice: 950 }, weekEarlier: { date: "2026-12-04", modalPrice: 775 },
};
const bulletin = "https://www.harti.gov.lk/weekly-price.php";
const sentence = "Capsicum wholesale prices at Dambulla rose due to lower arrivals.";
const excerpt = { id: "candidate", url: bulletin, source: "HARTI", date: "2026-12-11", text: sentence };

it("routes why questions in English, Sinhala, Tamil and Singlish, preserving price comparisons", () => {
  expect(isPriceReasonQuestion("Why is this price high?", true)).toBe(true);
  expect(isPriceReasonQuestion("මේ මිල වැඩි ඇයි?", true)).toBe(true);
  expect(isPriceReasonQuestion("இந்த விலை ஏன் அதிகம்?", true)).toBe(true);
  expect(isPriceReasonQuestion("Ai me mila wadi?", true)).toBe(true);
  expect(isPriceReasonQuestion("Why are my capsicum leaves curling?", true)).toBe(false);
  expect(isPriceReasonQuestion("Compared with last year", true)).toBe(false);
});

it("re-fetches the exact card date and compares only the same source, unit, and market", async () => {
  const quote = movement as CurrentPriceData;
  const getCurrentPrice = vi.fn()
    .mockResolvedValueOnce({ found: true, status: "LAST_KNOWN", data: quote } satisfies CurrentPriceResult)
    .mockResolvedValueOnce({ found: true, status: "AMBIGUOUS_DIMENSIONS", observations: [
      quote, { ...quote, marketId: "2", marketName: "Kandy", modalPrice: 805 },
    ] } satisfies CurrentPriceResult);
  const prior = { ...quote, modalPrice: 950, date: "2026-12-10" };
  const getHistoricalPrices = vi.fn().mockResolvedValue({
    series: [{ ...prior, date: "2026-12-12" }, { ...prior, sourceOrganization: "CBSL", modalPrice: 300 }, prior,
      { ...prior, date: "2026-12-04", modalPrice: 775 }],
  } as HistoricalPricesResult);
  const result = await readPriceMovement({ commodity: "Capsicum", market: "Dambulla", date: "2026-12-11", unit: "Rs/kg" },
    { getCurrentPrice, getHistoricalPrices });
  expect(getCurrentPrice).toHaveBeenNthCalledWith(1, expect.objectContaining({ date: new Date("2026-12-11"), sourceOrganization: "HARTI" }));
  expect(result.data).toMatchObject({ previous: movement.previous, weekEarlier: movement.weekEarlier, peers: [{ marketName: "Kandy", modalPrice: 805 }] });
});

it("requires dated evidence that names the crop and market and states a cause", () => {
  const cases = [
    excerpt,
    { ...excerpt, id: "stale", date: "2026-11-11" },
    { ...excerpt, id: "different-day", date: "2026-12-10" },
    { ...excerpt, id: "weekly", weekly: true },
    { ...excerpt, id: "other-crop", text: sentence.replace("Capsicum", "Tomato") },
    { ...excerpt, id: "other-market", text: sentence.replace("Dambulla", "Kandy") },
    { ...excerpt, id: "weak", text: sentence.replace("rose due to", "might rise due to") },
    { ...excerpt, id: "retail", text: sentence.replace("wholesale", "retail") },
    { ...excerpt, id: "coincided", text: "Capsicum prices rose at Dambulla. Arrivals were lower." },
  ];
  expect(priceDriverEvidence(cases, "Capsicum", "Dambulla", "2026-12-04", "2026-12-14", "2026-12-11")).toEqual([
    expect.objectContaining({ text: sentence, url: bulletin }),
  ]);
});

it.each([true, false])("backs the explanation with research even when a cause is unavailable (%s)", async (supported) => {
  const decide = vi.fn();
  const call = vi.fn(async (name: string) => name === "get_price_movement"
    ? { status: "OK" as const, data: movement, evidenceRefs: ["price:anchor"], meta: { tool: name, latencyMs: 1 } }
    : { status: supported ? "OK" as const : "NO_DATA" as const, data: { blocks: supported ? [excerpt] : [] },
        meta: { tool: name, latencyMs: 1 } });
  const result = await runFarmerAgent({
    message: "Why is this price high?",
    screen: { commodityName: "Capsicum", marketName: "Dambulla", unit: "Rs/kg", observedDate: "2026-12-11" },
  }, { chat: { decide }, tools: { call } });
  expect(decide).not.toHaveBeenCalled();
  expect(result.intent).toBe("PRICE_EXPLANATION");
  expect(result.toolTrace).toEqual(["get_price_movement", "research_price_drivers"]);
  expect(result.response).toMatchObject({
    type: "answer", content: expect.stringMatching(/Rs\. 25\/kg below.*950\/kg[\s\S]*Rs\. 150\/kg above.*775\/kg/),
  });
  if (result.response.type !== "answer") throw new Error("Expected an answer");
  expect(result.response.content).toContain(supported ? sentence : "could not verify a cause");
});


it("reads the large HARTI daily archive and skips an erroneous weekly archive range", async () => {
  const daily = "Vegetable Prices (2026.12.11).pdf";
  const fetch = vi.fn(async (url: string, options?: { maxSizeInBytes?: number }) => ({
    statusCode: 200, statusTag: "ok" as const, isExtractable: true, contentType: "text/html",
    url, finalUrl: url, durationMs: 1,
    html: url.includes("weekly-price.php")
      ? '<tr><td>2026-05-08</td><td>2029-05-14</td><td><a href="/incorrect-week.pdf">Weekly PDF</a></td></tr>'
      : url.includes("daily-price.php") ? (options?.maxSizeInBytes ?? 0) >= 2_840_000
        ? `<a href="/${daily}">Daily report</a>` : undefined
        : "<p>The daily bulletin records the wholesale prices for this market.</p>",
  }));
  const result = await researchPriceDrivers({ ...movement, sourceDocumentId: daily }, {
    prior: [], budgets: DEFAULT_BUDGETS, language: "en", webSearches: 0, fetches: 0,
  }, { fetcher: { fetch }, rag: { search: async () => [] }, search: { search: async () => [] } });
  const urls = fetch.mock.calls.map(([url]) => decodeURIComponent(url));
  expect(urls.some((url) => url.endsWith(daily))).toBe(true);
  expect(urls.some((url) => url.includes("incorrect-week"))).toBe(false);
  expect(result.data).toMatchObject({ sourceDocumentUrl: expect.stringContaining("2026.12.11") });
});

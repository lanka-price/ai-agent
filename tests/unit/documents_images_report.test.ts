import { describe, expect, it } from "vitest";
import { imagesFromHtml } from "../../src/graphs/farmer/evidence-ir.js";
import { reportFromRecords } from "../../src/graphs/farmer/report.js";
import type { ToolExecutionRecord } from "../../src/graphs/farmer/types.js";

describe("documents, images, and reports", () => {
  it("keeps captioned images and drops icons", () => {
    const html = `<html><body><img src="/logo.png" alt="logo"><img src="/photos/leaf-curl.jpg" alt="Chilli leaf curl on a field sample"></body></html>`;
    const images = imagesFromHtml(html, "https://doa.gov.lk/guide");
    expect(images).toEqual([
      { url: "https://doa.gov.lk/photos/leaf-curl.jpg", caption: "Chilli leaf curl on a field sample", source: "https://doa.gov.lk/guide" },
    ]);
  });

  it("builds a report from tool records without model markup", () => {
    const records: ToolExecutionRecord[] = [
      {
        id: "1",
        name: "resolve_location",
        args: {},
        envelope: { status: "OK", data: { name: "Badulla", district: "Badulla", province: "Uva" }, meta: { tool: "resolve_location", latencyMs: 1 } },
      },
      {
        id: "2",
        name: "search_rag",
        args: {},
        envelope: {
          status: "OK",
          data: { blocks: [{ id: "ev1", text: "Tomato is not suitable for the up-country wet zone.", source: "Department of Agriculture", url: "https://doa.gov.lk/tomato" }] },
          meta: { tool: "search_rag", latencyMs: 1 },
        },
      },
    ];
    const report = reportFromRecords(records, ["No zone mapping."]);
    expect(report.map((block) => block.type)).toEqual(["evidence", "warning"]);
    expect(JSON.stringify(report)).not.toContain("Badulla is in Badulla District");
    expect(JSON.stringify(report)).not.toContain("up-country wet zone. Badulla");
    expect(report[0]).toMatchObject({ type: "evidence", url: "https://doa.gov.lk/tomato" });
  });

  it("shows current, median, and percentile metrics for unusualness", () => {
    const report = reportFromRecords([
      {
        id: "1",
        name: "get_market_statistics",
        args: {},
        envelope: {
          status: "OK",
          data: {
            commodity: "Big Onion",
            market: "Narahenpita",
            unit: "Rs./kg",
            modalPrice: 400,
            sameMonthMedian: 240,
            historicalPercentile: 90,
          },
          meta: { tool: "get_market_statistics", latencyMs: 1 },
        },
      },
    ], []);
    expect(report.filter((block) => block.type === "metric")).toEqual([
      { type: "metric", label: "Current", value: "Rs. 400/kg" },
      { type: "metric", label: "Historical median", value: "Rs. 240/kg" },
      { type: "metric", label: "Percentile", value: "90th" },
    ]);
  });
});

import { describe, expect, it } from "vitest";
import { getSupabaseServerClient } from "../../src/infrastructure/database/supabase/client.js";
import { agriRAGTool } from "../../src/tools/rag/index.js";

describe("Persistent Supabase hybrid RAG", () => {
  it("retrieves a persisted official chunk after process/module startup", async () => {
    const results = await agriRAGTool.retrieve({
      query: "recommended optimum soil pH temperature tomato cultivation",
      commodities: ["Tomato"], sourceOrganizations: ["Sri Lanka Department of Agriculture"],
      language: "en", topK: 3,
    });
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].documentId).toMatch(/^doc_/);
    expect(results[0].chunkId).toMatch(/^chk_/);
    expect(results[0].text).toContain("Soil pH should be in between 5.5-7.5");
    expect(results[0].url).toBe("https://doa.gov.lk/hordi-crop-tomato");
  }, 30_000);

  it("enforces metadata filters and records idempotent unchanged ingestion", async () => {
    const filtered = await agriRAGTool.retrieve({
      query: "tomato soil pH", commodities: ["Tomato"],
      sourceOrganizations: ["Organization That Does Not Exist"], topK: 3,
    });
    expect(filtered).toEqual([]);
    const { count, error } = await getSupabaseServerClient().from("ingestion_runs")
      .select("run_id", { count: "exact", head: true }).eq("status", "SKIPPED_UNCHANGED");
    expect(error).toBeNull();
    expect(count).toBeGreaterThanOrEqual(1);
  }, 30_000);
});

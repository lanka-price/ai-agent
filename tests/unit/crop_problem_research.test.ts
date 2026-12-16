import { describe, expect, it, vi } from "vitest";
import { documentedCropFieldCheck, researchCropProblem } from "../../src/graphs/farmer/crop-research.js";
import { runFarmerAgent } from "../../src/graphs/farmer/graph.js";
import { DEFAULT_BUDGETS } from "../../src/graphs/farmer/types.js";
import type { FarmerUnderstanding } from "../../src/graphs/farmer/understanding.js";

const budget = { prior: [], language: "en" as const, budgets: DEFAULT_BUDGETS, webSearches: 0, fetches: 0 };
const tomatoUrl = "https://doa.gov.lk/hordi-crop-tomato/";
const tomato = {
  task: "crop_problem", userLanguage: "en", outputLanguage: "en", crop: "Tomato", commodity: "", market: "",
  location: "", temporalKind: "current", informationNeeds: ["Tomato curled leaves and whiteflies"],
  cardRelevant: false, clearEnough: true,
} satisfies FarmerUnderstanding;

describe("crop problem evidence", () => {
  it("reads the official crop guide and leaves unrelated or chemical passages out", async () => {
    const fetch = vi.fn(async (url: string) => ({
      url, finalUrl: url, statusCode: 200, contentType: "text/html", isExtractable: true, statusTag: "ok" as const, durationMs: 1,
      html: `<main><h1>Tomato</h1>
        <p>Yellow leaves and circular lesions may appear on affected tomato plants.</p>
        <div class="elementor-toggle-item">
          <a class="elementor-toggle-title">Tomato yellow leaf curl</a>
          <div class="elementor-tab-content"><p>Transmitted by whiteflies.</p>
            <ul><li>Upward curling of leaves</li><li>Yellow leaf margins</li></ul>
            <ul><li>Remove old crop debris</li><li>Apply insecticide 10 ml per litre.</li></ul>
          </div>
        </div>
      </main>`,
    }));
    const search = vi.fn(async () => []);
    const result = await researchCropProblem("Tomato", "Tomato leaves curl, turn yellow and have whiteflies", budget, {
      fetcher: { fetch }, rag: { search: async () => [] }, search: { search },
    });
    expect(fetch).toHaveBeenCalledWith(tomatoUrl, expect.objectContaining({ maxRetries: 0 }));
    expect(result.status).toBe("OK");
    expect(result.evidenceRefs).toHaveLength(1);
    expect(JSON.stringify(result)).toContain("Remove old crop debris");
    expect(JSON.stringify(result)).not.toContain("circular lesions");
    expect(JSON.stringify(result)).not.toContain("insecticide");
    expect(search).not.toHaveBeenCalled();
  });

  it("fetches crop evidence before asking the model for practical next steps", async () => {
    const takeOrder: string[] = [];
    const result = await runFarmerAgent({ message: "My tomato leaves are curling", understanding: tomato }, {
      chat: { decide: async ({ tools, messages }) => {
        takeOrder.push("model");
        expect(tools).toEqual([]);
        expect(JSON.stringify(messages)).toContain("under the leaves");
        return { text: "Check under the leaves for whiteflies. Note whether the youngest leaves are affected.", toolCalls: [] };
      } },
      tools: { call: async (name, args) => {
        takeOrder.push(name);
        expect(args.crop).toBe("Tomato");
        return { status: "OK", data: { blocks: [{ id: "tomato-guide", source: "Department of Agriculture", url: tomatoUrl, text: "Check under the leaves for whiteflies. Note whether the youngest leaves are affected." }] }, evidenceRefs: ["tomato-guide"], meta: { tool: name, latencyMs: 1 } };
      } },
    });
    expect(takeOrder).toEqual(["investigate_crop_problem", "model"]);
    expect(result.response).toMatchObject({ type: "answer", content: expect.stringContaining("under the leaves"), report: expect.arrayContaining([expect.objectContaining({ url: tomatoUrl })]) });
  });

  it("ends with field checks when research has no match", async () => {
    const decide = vi.fn();
    const result = await runFarmerAgent({ message: "My tomato leaves are curling", understanding: tomato }, {
      chat: { decide },
      tools: { call: async (name) => ({ status: "NO_DATA", meta: { tool: name, latencyMs: 1 } }) },
    });
    expect(decide).not.toHaveBeenCalled();
    expect(result.response).toMatchObject({ type: "answer", content: expect.stringContaining("underside of an affected leaf") });
  });

  it("uses the verified chilli guide for a localized check when both symptoms match", () => {
    const content = documentedCropFieldCheck("si", "miris kola curl, white insects", {
      status: "OK",
      data: { blocks: [{ url: "https://doa.gov.lk/field-crops-chilli-si/", text: "මිරිස් කොළ කොඩවීම පැළ මැක්කන්, කුඩිත්තන් හා මයිටාවන් නිසා ද සුදු මැස්සන් බෝ කරන වෛරසය නිසා ද සිදු වේ." }] },
      meta: { tool: "investigate_crop_problem", latencyMs: 1 },
    });
    expect(content).toContain("සුදු මැස්සන්");
    expect(content).toContain("අලුත් කොළ යට පැත්ත බලන්න");
  });
});

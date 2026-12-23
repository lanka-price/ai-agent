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

  it("expands Supabase hybrid retrieval with crop-specific multilingual symptom aliases", async () => {
    const fetch = vi.fn(async (url: string) => ({
      url, finalUrl: url, statusCode: 404, contentType: "text/html", isExtractable: false, statusTag: "http_error" as const, durationMs: 1,
    }));
    const ragSearch = vi.fn(async ({ query }: { query: string }) => query.includes("whitefly")
      ? [{
          evidenceId: "rag-whitefly", text: "Tomato leaf curl can be associated with whitefly activity.",
          title: "Tomato field note", sourceOrganization: "Department of Agriculture", url: tomatoUrl,
        }]
      : []);
    const result = await researchCropProblem("Tomato", "Tomato leaves curl and whiteflies", budget, {
      fetcher: { fetch },
      rag: { search: ragSearch },
      search: { search: vi.fn(async () => []) },
    });

    expect(ragSearch).toHaveBeenCalledTimes(3);
    expect(ragSearch.mock.calls.map(([input]) => input.query)).toContain("tomato whitefly whiteflies සුදු මැස්සා வெள்ளை ஈ");
    expect(result.status).toBe("OK");
    expect(result.evidenceRefs).toContain("rag-whitefly");
  });

  it("surfaces retrieval outages instead of reporting them as an ordinary no-match", async () => {
    const result = await researchCropProblem("Tomato", "Tomato leaves curl and whiteflies", budget, {
      fetcher: { fetch: async (url: string) => ({
        url, finalUrl: url, statusCode: 503, contentType: "text/html", isExtractable: false, statusTag: "http_error" as const, durationMs: 1,
      }) },
      rag: { search: async () => { throw new Error("vector RPC unavailable"); } },
      search: { search: async () => { throw new Error("web search unavailable"); } },
    });

    expect(result.status).toBe("UNAVAILABLE");
    expect(result.warnings?.some((warning) => warning.includes("Supabase knowledge search failed"))).toBe(true);
    expect(result.warnings?.some((warning) => warning.includes("Official web search failed"))).toBe(true);
  });

  it("lets the model research the crop problem, then present what the evidence supports", async () => {
    const takeOrder: string[] = [];
    const result = await runFarmerAgent({ message: "My tomato leaves are curling", understanding: tomato }, {
      chat: { decide: async ({ tools, messages }) => {
        takeOrder.push("model");
        expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["investigate_crop_problem", "read_crop_guide", "present_answer"]));
        if (!messages.some((message) => message.role === "tool")) {
          return { text: "", toolCalls: [{ id: "c", name: "investigate_crop_problem", args: { crop: "Tomato", problem: "tomato leaves are curling" } }] };
        }
        expect(JSON.stringify(messages)).toContain("under the leaves");
        return { text: "", toolCalls: [{ id: "p", name: "present_answer", args: {
          summary: "Check under the leaves for whiteflies.",
          sections: [{ title: "What to check", lines: ["Note whether the youngest leaves are affected."] }],
          metrics: [{ label: "Crop", value: "Tomato" }], images: [],
          limitations: ["A symptom match alone cannot confirm the cause."],
        } }] };
      } },
      tools: { call: async (name, args) => {
        takeOrder.push(name);
        expect(args.crop).toBe("Tomato");
        return { status: "OK", data: { blocks: [{ id: "tomato-guide", source: "Department of Agriculture", url: tomatoUrl, text: "Check under the leaves for whiteflies. Note whether the youngest leaves are affected." }] }, evidenceRefs: ["tomato-guide"], meta: { tool: name, latencyMs: 1 } };
      } },
    });
    expect(takeOrder).toEqual(["model", "investigate_crop_problem", "model"]);
    expect(result.execution.stopReason).toBe("answer_presented");
    expect(result.response).toMatchObject({
      type: "answer",
      content: expect.stringContaining("Check under the leaves for whiteflies"),
      limitations: expect.arrayContaining(["A symptom match alone cannot confirm the cause."]),
      report: expect.arrayContaining([expect.objectContaining({ type: "evidence", url: tomatoUrl }), { type: "metric", label: "Crop", value: "Tomato" }]),
    });
  });

  it("tells the farmer what to check when the research finds nothing", async () => {
    const result = await runFarmerAgent({ message: "My tomato leaves are curling", understanding: tomato }, {
      chat: { decide: async ({ messages }) => (messages.some((message) => message.role === "tool")
        ? { text: "", toolCalls: [{ id: "p", name: "present_answer", args: {
            summary: "I could not confirm the cause from the available sources.",
            sections: [{ title: "What to check", lines: ["Check the underside of an affected leaf and compare it with a healthy plant."] }],
            metrics: [], images: [], limitations: ["Nothing in the official sources matched this description."],
          } }] }
        : { text: "", toolCalls: [{ id: "c", name: "investigate_crop_problem", args: { crop: "Tomato", problem: "tomato leaves are curling" } }] }) },
      tools: { call: async (name) => ({ status: "NO_DATA", meta: { tool: name, latencyMs: 1 } }) },
    });
    expect(result.toolTrace).toEqual(["investigate_crop_problem"]);
    expect(result.response).toMatchObject({
      type: "answer",
      content: expect.stringContaining("underside of an affected leaf"),
      limitations: expect.arrayContaining(["Nothing in the official sources matched this description."]),
    });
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

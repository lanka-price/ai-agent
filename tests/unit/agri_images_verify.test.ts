import { describe, expect, it } from "vitest";
import { groundPresentation } from "../../src/graphs/farmer/verify.js";
import { compactToolContent } from "../../src/graphs/farmer/evidence-scope.js";
import { FARMER_SYSTEM_PROMPT } from "../../src/graphs/farmer/prompt.js";
import { presentedReport, type CheckedAnswer } from "../../src/graphs/farmer/presentation.js";
import { reportFromRecords } from "../../src/graphs/farmer/report.js";
import type { ToolExecutionRecord } from "../../src/graphs/farmer/types.js";

const IMAGE = (n: number) => `https://x.supabase.co/storage/v1/object/public/agri-images/slgap/banana-guide/${n}.png`;

function corpusRecord(blocks: Array<Record<string, unknown>>): ToolExecutionRecord {
  return { id: "r1", name: "search_rag", args: { query: "banana aphid" }, envelope: { status: "OK", data: { blocks }, meta: { tool: "search_rag", latencyMs: 1 } } };
}

const aphidBlock = {
  id: "agri:50", title: "Banana farmer guide", source: "DOA SL-GAP", url: "https://slgap.doa.gov.lk/pdf/BananaFarmersGuide-SINHALA.pdf",
  text: "Remove and burn diseased plants. Control aphids that spread bunchy top.", relevanceType: "direct", image_urls: [IMAGE(11), IMAGE(12)],
};

describe("images from tool results survive the sentence checks", () => {
  it("keeps a tool image when every line of text is removed, and drops an image no tool returned", async () => {
    const answer: CheckedAnswer = {
      summary: ["Spray Zyxcide at 5 ml per l on the banana plants."],
      sections: [{ title: "Control", kind: "steps", lines: ["Apply 5 ml per l of Zyxcide every week."] }],
      metrics: [],
      images: [{ url: IMAGE(11), caption: "Bunchy top" }, { url: "https://elsewhere.example/aphid.png", caption: "Aphid" }],
      limitations: [],
    };
    const grounded = await groundPresentation(answer, [corpusRecord([aphidBlock])], "en");
    expect(grounded.answer.summary).toEqual([]);
    expect(grounded.answer.sections).toEqual([]);
    expect(grounded.answer.images).toEqual([{ url: IMAGE(11), caption: "Bunchy top" }]);
  });

  it("shows the pictures a corpus block carries, at most three, without repeats or background blocks", () => {
    const records = [corpusRecord([
      aphidBlock,
      { ...aphidBlock, id: "agri:51", text: "Use only recommended pesticides on banana.", image_urls: [IMAGE(11), IMAGE(13), IMAGE(14)] },
      { ...aphidBlock, id: "agri:52", text: "History of banana in Sri Lanka.", relevanceType: "background", image_urls: [IMAGE(20)] },
    ])];
    const images = reportFromRecords(records, []).filter((block) => block.type === "image");
    expect(images.map((block) => "url" in block && block.url)).toEqual([IMAGE(11), IMAGE(12), IMAGE(13)]);
  });

  it("lets the model see a corpus block's picture addresses so it can present them", () => {
    const record = corpusRecord([{ ...aphidBlock, image_urls: [IMAGE(1), IMAGE(2), IMAGE(3), IMAGE(4)] }]);
    const seen = JSON.parse(compactToolContent("search_rag", record.envelope)) as { data: { blocks: Array<{ image_urls?: string[] }> } };
    expect(seen.data.blocks[0].image_urls).toEqual([IMAGE(1), IMAGE(2), IMAGE(3)]);
  });

  it("only says no official guide was found when neither the guide nor the corpus had anything", () => {
    expect(FARMER_SYSTEM_PROMPT).toContain("Say that no official guide or source was found only when read_crop_guide gave no entry for this crop and problem AND search_rag returned no blocks");
  });

  it("does not show the same picture twice when the model also chose it", () => {
    const answer: CheckedAnswer = { summary: ["Remove diseased plants."], sections: [], metrics: [], images: [{ url: IMAGE(11), caption: "Bunchy top" }], limitations: [] };
    const images = presentedReport(answer, [corpusRecord([aphidBlock])], []).filter((block) => block.type === "image");
    expect(images.map((block) => "url" in block && block.url)).toEqual([IMAGE(11), IMAGE(12)]);
  });
});

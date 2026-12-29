import { describe, expect, it } from "vitest";
import { groundPresentation, groundResearchText, pestsIn } from "../../src/graphs/farmer/verify.js";
import { compactToolContent, foldOldToolMessages } from "../../src/graphs/farmer/evidence-scope.js";
import { FARMER_SYSTEM_PROMPT } from "../../src/graphs/farmer/prompt.js";
import { PresentAnswerSchema, answerText, checkedAnswer, presentedReport, videoUrlsIn, type CheckedAnswer } from "../../src/graphs/farmer/presentation.js";
import { reportFromRecords } from "../../src/graphs/farmer/report.js";
import type { ToolExecutionRecord } from "../../src/graphs/farmer/types.js";
import { AnswerResponseSchema } from "../../src/schemas/response.js";

const IMAGE = (n: number) => `https://x.supabase.co/storage/v1/object/public/agri-images/slgap/banana-guide/${n}.png`;
const VIDEO = "https://www.youtube.com/watch?v=banana";
const THUMBNAIL = "https://i.ytimg.com/vi/banana/hqdefault.jpg";

function corpusRecord(blocks: Array<Record<string, unknown>>): ToolExecutionRecord {
  return { id: "r1", name: "search_rag", args: { query: "banana aphid" }, envelope: { status: "OK", data: { blocks }, meta: { tool: "search_rag", latencyMs: 1 } } };
}

const aphidBlock = {
  id: "agri:50", title: "Banana farmer guide", source: "DOA SL-GAP", url: "https://slgap.doa.gov.lk/pdf/BananaFarmersGuide-SINHALA.pdf",
  text: "Remove and burn diseased plants. Control aphids that spread bunchy top.", relevanceType: "direct", image_urls: [IMAGE(11), IMAGE(12)],
};

describe("denials of media rendered in the answer", () => {
  const videoBlock = { id: "agri:80", doc_type: "video_transcript", video_url: VIDEO, video_title: "Banana pruning", thumbnail_url: THUMBNAIL };
  const fallbackRecords = [corpusRecord([aphidBlock, videoBlock])];
  const answer: CheckedAnswer = { summary: [], sections: [], metrics: [], images: [], limitations: [] };
  const cases = [
    { language: "en", videos: ["Video not found.", "I couldn’t find the video.", "No video available.", "No source was found."],
      images: ["No pictures available.", "I couldn't find any images."], keep: "Look beneath the leaves." },
    { language: "si", videos: ["වීඩියෝවක් හමු නොවීය.", "සිංහල වීඩියෝවක් මගේ මූලාශ්‍ර අතර නැත.", "වීඩියෝ මූලාශ්‍රයක් සොයාගත නොහැකි විය."],
      images: ["පින්තූර හමු නොවීය.", "ඡායාරූපයක් නොමැත."], keep: "කොළ යට බලන්න." },
    { language: "ta", videos: ["காணொளி கிடைக்கவில்லை.", "வீடியோவைக் கண்டுபிடிக்க முடியவில்லை."],
      images: ["படங்கள் கிடைக்கவில்லை.", "புகைப்படத்தைக் கண்டுபிடிக்க முடியவில்லை."], keep: "இலைகளின் அடிப்பகுதியைப் பாருங்கள்." },
  ] as const;

  it.each(cases)("removes video and image denials in $language when retrieved cards are displayed", async ({ language, videos, images, keep }) => {
    const checked = await groundPresentation({
      ...answer,
      summary: [`${videos[0]} ${keep}`],
      sections: [{ title: "Details", kind: "points", lines: [`${keep} ${images[0]}`, ...videos.slice(1)] }],
      limitations: [...images.slice(1), `${videos[0]} ${keep}`],
    }, fallbackRecords, language);
    expect(checked.answer.summary).toEqual([keep]);
    expect(checked.answer.sections).toEqual([{ title: "Details", kind: "points", lines: [keep] }]);
    expect(checked.answer.limitations).toEqual([keep]);
    expect(presentedReport(checked.answer, fallbackRecords, [])).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "video", url: VIDEO }),
      expect.objectContaining({ type: "image", url: IMAGE(11) }),
    ]));
  });

  it("uses verified cards of the matching kind and leaves other limitations intact", async () => {
    const checked = await groundPresentation({
      ...answer, summary: ["Video not found. No pictures available."],
      videos: [{ url: "https://www.youtube.com/watch?v=unverified", title: "Unknown" }],
      limitations: ["The picture does not show the pest.", "No official pesticide guide is available."],
    }, [corpusRecord([aphidBlock])], "en");
    expect(checked.answer.videos).toEqual([]);
    expect(checked.answer.summary).toEqual(["Video not found."]);
    expect(checked.answer.limitations).toEqual(["The picture does not show the pest.", "No official pesticide guide is available."]);
  });

  it("removes the chilli lookup denial and link refusal while retaining advice under a removed heading", async () => {
    const checked = await groundPresentation({
      ...answer,
      summary: ["මිරිස් කොළ කොඩවීම සහ වගා ක්‍රම ගැන සිංහල වීඩියෝ මූලාශ්‍රයක් මගේ මූලාශ්‍රවල සොයාගත නොහැකි විය. එබැවින් වීඩියෝවක නමක් හෝ සබැඳියක් මට දිය නොහැක."],
      sections: [{ title: "වීඩියෝවක් හමු නොවීය", kind: "points", lines: ["කොළ යට බලන්න. එබැවින් වීඩියෝවේ නම හෝ සබැඳිය නිවැරදිව දිය නොහැක."] }],
      limitations: ["No source confirms exactly when the plants were infected."],
    }, fallbackRecords, "si");
    expect(answerText(checked.answer)).toBe("• කොළ යට බලන්න.");
    expect(checked.answer.limitations).toEqual(["No source confirms exactly when the plants were infected."]);
  });

  it("preserves video provenance for the model after a later tool call folds the transcript", () => {
    const record = corpusRecord([aphidBlock, { ...aphidBlock, id: "agri:51" }, videoBlock]);
    const content = compactToolContent(record.name, record.envelope);
    const [folded] = foldOldToolMessages([
      { role: "tool", name: record.name, toolCallId: "earlier", content },
      { role: "assistant", content: "", toolCalls: [{ id: "later", name: "discover_images", args: {} }] },
    ]);
    expect(JSON.parse(folded.content)).toMatchObject({
      facts: [{ id: "agri:50" }, { id: "agri:51" }],
      data: { videos: [{ id: "agri:80", video_url: VIDEO, video_title: "Banana pruning", thumbnail_url: THUMBNAIL }] },
    });
  });

  it("removes image denials from plain-text research when its report includes images", async () => {
    const checked = await groundResearchText(
      "Look beneath the leaves. No pictures available.\n\n- No video available.\n- Check new shoots.",
      fallbackRecords, "en",
    );
    expect(checked.text).toContain("Look beneath the leaves.");
    expect(checked.text).toContain("Check new shoots.");
    expect(checked.text).toContain("No video available.");
    expect(checked.text).not.toContain("No pictures");
  });
});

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

  describe("videos in presented answers", () => {
    const baseAnswer = {
      summary: "The linked video shows pruning.",
      sections: [{ title: "Video", lines: ["The video demonstrates the pruning steps."] }],
      metrics: [],
      images: [],
      limitations: [],
    };

    it("allows up to two bounded video records", () => {
      const first = { url: VIDEO, title: "Pruning banana", thumbnail_url: THUMBNAIL, duration: 95 };
      const parsed = PresentAnswerSchema.parse({ ...baseAnswer, videos: [first, { url: "https://example.test/second", title: "Second" }] });
      expect(parsed.videos).toEqual([first, { url: "https://example.test/second", title: "Second" }]);
      expect(PresentAnswerSchema.safeParse({ ...baseAnswer, videos: [first, first, first] }).success).toBe(false);
      expect(PresentAnswerSchema.safeParse({ ...baseAnswer, videos: [{ url: VIDEO, title: "" }] }).success).toBe(false);
    });

    describe("pest-name provenance across answer languages", () => {
      const cases = [
        { language: "en" as const, pest: "aphids", line: "Aphids may affect the crop." },
        { language: "si" as const, pest: "කුඩිත්තන්", line: "කුඩිත්තන් විය හැක." },
        { language: "ta" as const, pest: "அசுவினி", line: "அசுவினி இருக்க வாய்ப்பு உண்டு." },
      ];

      it.each(cases)("$language permits farmer-mentioned, retrieved-record, and photo-record pest names", async ({ language, pest, line }) => {
        const answer: CheckedAnswer = { summary: [], sections: [{ title: "Possible pest", lines: [line] }], metrics: [], images: [], limitations: [] };
        const farmerNamed = await groundPresentation(answer, [], language, { mentionedPests: pestsIn(pest) });
        expect(farmerNamed.answer.sections[0]?.lines).toEqual([line]);

        const recordNamed = await groundPresentation(answer, [corpusRecord([{ ...aphidBlock, text: pest }])], language);
        expect(recordNamed.answer.sections[0]?.lines).toEqual([line]);

        const photoRecord: ToolExecutionRecord = {
          id: "photo:analysis",
          name: "analyze_photo",
          args: {},
          envelope: { status: "OK", data: { findings: [{ name: pest, category: "pest", visible_evidence: "leaf damage" }] }, meta: { tool: "analyze_photo", latencyMs: 1 } },
        };
        const photoNamed = await groundPresentation(answer, [photoRecord], language);
        expect(photoNamed.answer.sections[0]?.lines).toEqual([line]);
      });
    });

    it("keeps only videos and thumbnails returned by tools without withholding their text", async () => {
      const record = corpusRecord([{
        ...aphidBlock,
        video_url: VIDEO,
        video_title: "Banana pruning",
        thumbnail_url: THUMBNAIL,
        video_duration_seconds: 95,
      }]);
      const parsed = PresentAnswerSchema.parse({
        ...baseAnswer,
        videos: [
          { url: VIDEO, title: "Banana pruning", thumbnail_url: THUMBNAIL, duration: 95 },
          { url: "https://attacker.example/video", title: "Unsupported link", thumbnail_url: "https://attacker.example/poster.jpg" },
        ],
      });
      expect([...videoUrlsIn(record.envelope.data)]).toEqual([VIDEO, THUMBNAIL]);
      expect(JSON.parse(compactToolContent("search_rag", record.envelope)).data.blocks[0]).toMatchObject({
        video_url: VIDEO, video_title: "Banana pruning", thumbnail_url: THUMBNAIL,
      });
      expect(checkedAnswer(parsed, [record]).videos).toEqual([parsed.videos[0]]);

      const grounded = await groundPresentation({
        ...checkedAnswer(parsed, []),
        summary: [baseAnswer.summary],
        sections: [{ title: "Video", lines: [baseAnswer.sections[0].lines[0]] }],
        videos: [{ ...parsed.videos[0], title: "Model-invented title", duration: 999 }],
      }, [record], "en");
      expect(grounded.answer.sections[0].lines).toEqual(["The video demonstrates the pruning steps."]);
      expect(grounded.answer.videos).toEqual([parsed.videos[0]]);
      const response = AnswerResponseSchema.parse({
        type: "answer", language: "en", content: "Pruning guidance",
        report: presentedReport(grounded.answer, [record], grounded.limitations),
      });
      expect(response.report).toContainEqual(expect.objectContaining({
        type: "video", url: VIDEO, title: "Banana pruning", thumbnail_url: THUMBNAIL,
      }));
      expect(presentedReport({ ...grounded.answer, videos: [] }, [record], [])).toContainEqual(
        expect.objectContaining({ type: "video", url: VIDEO, title: "Banana pruning", thumbnail_url: THUMBNAIL }),
      );
    });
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

  it("removes 'no official guide was found' when an official corpus block was retrieved, and keeps 'the guide gives no specific treatment'", async () => {
    const noGuide = "කෙසෙල් ගස්වල කුඩිත්තන් සඳහා මෙහි ඇති නිල මාර්ගෝපදේශයක් හමු නොවුණි.";
    const noTreatment = "කෙසෙල්වල කුඩිත්තන් සඳහා මෙහි ඇති නිල මාර්ගෝපදේශයේ කෙසෙල් කුඩිත්තන්ට වෙනම ප්‍රතිකාරයක් හෝ ඖෂධ නාමයක් දී නැත.";
    const answer: CheckedAnswer = {
      summary: [`${noGuide} ${noTreatment}`],
      sections: [{ title: "පාලනය", kind: "points", lines: ["රෝගී ගස් ඉවත් කරන්න.", "No official guide was found for banana aphids."] }],
      metrics: [], images: [], limitations: ["මේ ගැන නිල සටහනක් මගේ මූලාශ්‍රවල නැත."],
    };
    const asked = { mentionedPests: pestsIn("කෙසෙල් කුඩිත්තන් පාලනය කරන්නේ කොහොමද?") };
    const withCorpus = await groundPresentation(answer, [corpusRecord([aphidBlock])], "si", asked);
    expect(withCorpus.answer.summary.join(" ")).not.toContain("හමු නොවුණි");
    expect(withCorpus.answer.summary.join(" ")).toContain(noTreatment);
    expect(withCorpus.answer.sections[0].lines).toEqual(["රෝගී ගස් ඉවත් කරන්න."]);
    expect(withCorpus.answer.limitations).toEqual([]);

    const nothing: ToolExecutionRecord = { id: "r2", name: "search_rag", args: {}, envelope: { status: "NO_DATA", meta: { tool: "search_rag", latencyMs: 1 } } };
    const withoutCorpus = await groundPresentation(answer, [nothing], "si", asked);
    expect(withoutCorpus.answer.summary.join(" ")).toContain("හමු නොවුණි");
    expect(withoutCorpus.answer.sections[0].lines).toHaveLength(2);
  });

  it("removes a sentence naming a pest or creature no record named, such as leeches where the guide says ants", async () => {
    const antBlock = { ...aphidBlock, id: "agri:70", text: "කුඩිත්තන් සිටින තැන්වල කූඹින් බොහෝ විට දැකිය හැක. Control aphids that spread bunchy top." };
    const leeches = "කුඩිත්තන් බොහෝ විට බඹරුන් හා කූඩැල්ලන් එන තැන්වල ඉන්නවා.";
    const ants = "කුඩිත්තන් බොහෝ විට කූඹින් එන තැන්වල ඉන්නවා.";
    const snails = "ගොළුබෙල්ලන් ද අතින් එකතු කර ඉවත් කරන්න.";
    const answer: CheckedAnswer = {
      summary: [`${ants} ${leeches}`],
      sections: [{
        title: "හඳුනා ගැනීම", kind: "points",
        lines: [leeches, ants, "Aphids are often tended by ants.", "Aphids are often tended by leeches.", "அசுவினிகளுடன் எறும்புகள் காணப்படும்.", "அசுவினிகளுடன் அட்டைப்பூச்சிகள் காணப்படும்.", snails],
      }],
      metrics: [], images: [], limitations: [],
    };
    const grounded = await groundPresentation(answer, [corpusRecord([antBlock])], "si");
    expect(grounded.answer.summary).toEqual([ants]);
    expect(grounded.answer.sections[0].lines).toEqual([ants, "Aphids are often tended by ants.", "அசுவினிகளுடன் எறும்புகள் காணப்படும்."]);
    expect(grounded.limitations).toContain("ලැබුණු වාර්තාවල නැති පළිබෝධකයෙකු හෝ සතෙකු නම් කළ වාක්‍යයක් ඉවත් කළා.");

    const askedAboutSnails = await groundPresentation(answer, [corpusRecord([antBlock])], "si", { mentionedPests: pestsIn("ගොළුබෙල්ලන් ගැනත් කියන්න") });
    expect(askedAboutSnails.answer.sections[0].lines).toContain(snails);
  });

  it("does not show the same picture twice when the model also chose it", () => {
    const answer: CheckedAnswer = { summary: ["Remove diseased plants."], sections: [], metrics: [], images: [{ url: IMAGE(11), caption: "Bunchy top" }], limitations: [] };
    const images = presentedReport(answer, [corpusRecord([aphidBlock])], []).filter((block) => block.type === "image");
    expect(images.map((block) => "url" in block && block.url)).toEqual([IMAGE(11), IMAGE(12)]);
  });

  it("still renders a retrieved video when interpret set cardRelevant false", () => {
    const chilliVideo = "https://www.youtube.com/watch?v=chilli";
    const thumbnail = "https://i.ytimg.com/vi/chilli/hqdefault.jpg";
    const record = corpusRecord([{
      id: "agri:2230", title: "How to Grow Chilli in Pot", source: "YouTube", url: chilliVideo,
      text: "මිරිස් වගාව ගැන සිංහල වීඩියෝව.", relevanceType: "direct",
      video_url: chilliVideo, video_title: "මිරිස් වගාව", thumbnail_url: thumbnail,
      image_urls: ["https://cdn/agri-images/chilli/1.png"],
    }]);
    const answer: CheckedAnswer = {
      summary: ["මිරිස් වගාව ගැන සිංහල වීඩියෝවක් තියෙනවා."],
      sections: [], metrics: [], images: [], videos: [], limitations: [],
    };
    const report = presentedReport(answer, [record], [], { task: "learning", cardRelevant: false });
    expect(report).toContainEqual(expect.objectContaining({
      type: "video", url: chilliVideo, title: "මිරිස් වගාව", thumbnail_url: thumbnail,
    }));
    expect(report).toContainEqual(expect.objectContaining({ type: "image", url: "https://cdn/agri-images/chilli/1.png" }));
  });

  it("leaves videos empty when search results have no video chunks", () => {
    const answer: CheckedAnswer = {
      summary: ["මිරිස් වගාව ගැන සිංහල වීඩියෝවක් තියෙනවද?"],
      sections: [], metrics: [], images: [], videos: [], limitations: [],
    };
    const report = presentedReport(answer, [corpusRecord([aphidBlock])], [], { task: "learning", cardRelevant: false });
    expect(report.filter((block) => block.type === "video")).toEqual([]);
  });
});

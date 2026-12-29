import { describe, expect, it, beforeEach, vi } from "vitest";
import { cropByName, GUIDE_CROPS, guideCrop, guideResult, matchingSections, readCropGuide, resetGuideCacheForTests, type CropGuide } from "../../src/graphs/farmer/official-guides.js";
import { handleFarmerQuery } from "../../src/graphs/farmer/runtime.js";
import { runFarmerAgent } from "../../src/graphs/farmer/graph.js";
import {
  answersPendingQuestion, clearCasesForTests, MAX_CASE_QUESTIONS, noteFarmer, noteQuestion, openCase, recallCase,
} from "../../src/graphs/farmer/research-case.js";
import { answerText, checkedAnswer, imageUrlsIn, removedStatementsNote } from "../../src/graphs/farmer/presentation.js";
import { groundResearchText, unwrittenAnswer } from "../../src/graphs/farmer/verify.js";
import { reportFromRecords } from "../../src/graphs/farmer/report.js";
import { clearConversationForTests } from "../../src/graphs/farmer/conversation.js";
import { LangChainStructuredModelProvider } from "../../src/models/providers/base.js";
import { ProviderCallBudget } from "../../src/models/provider-budget.js";
import { createModelProvider } from "../../src/models/runtime-provider.js";
import type { FarmerUnderstanding } from "../../src/graphs/farmer/understanding.js";
import type { FarmerTools, ModelDecision, ToolCallingChat, ToolEnvelope } from "../../src/graphs/farmer/types.js";

vi.mock("../../src/models/runtime-provider.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/models/runtime-provider.js")>(),
  createModelProvider: vi.fn(),
}));

const siPage = "https://doa.gov.lk/sinhala-hordi-crop-tomato/";
const enPage = "https://doa.gov.lk/hordi-crop-tomato/";
const photo = "https://doa.gov.lk/wp-content/uploads/2021/06/Tomato-Yellow-Leaf-Curl-Virus-TYLCV.png";
const cropPhoto = "https://doa.gov.lk/wp-content/uploads/2020/05/tomato.png";

const siGuideHtml = `<html><body><main>
  <h1>තක්කාලි</h1><img src="${cropPhoto}">
  <h2>අස්වැන්න නෙළීම</h2>
  <p>ගෙඩිය ලා රෝස පාටට හැරෙන විට අස්වනු නෙළන්න.</p>
  <div class="elementor-toggle-item">
    <div class="elementor-toggle-title">කොළ කහ වී රැලි වීමේ වෛරසය</div>
    <div class="elementor-tab-content">
      <p>කොළ ඉහළට රැලි වී දාර කහ වේ.</p>
      <p>සුදු මැස්සන් මගින් බෝ වේ.</p>
      <img src="${photo}">
    </div>
  </div>
  <div class="elementor-toggle-item">
    <div class="elementor-toggle-title">මුල් දිලීර පළිබෝධය</div>
    <div class="elementor-tab-content"><p>පැළ මැලවී වැටේ.</p><ul><li>වගාව ආරම්භ කිරීමට පෙර බීජ නිසා ප්‍රතිකාර කරන්න.</li></ul></div>
  </div>
</main></body></html>`;

const enGuideHtml = `<html><body><main><h1>Tomato</h1>
  <div class="elementor-toggle-item"><div class="elementor-toggle-title">Damping off</div>
  <div class="elementor-tab-content"><p>Seedlings collapse at soil level.</p></div></div>
</main></body></html>`;

function pagesFor(pages: Record<string, string>) {
  const requested: string[] = [];
  const fetch = vi.fn(async (url: string) => {
    requested.push(url);
    const html = pages[url];
    return html === undefined
      ? { url, finalUrl: url, statusCode: 404, contentType: "text/html", isExtractable: false, statusTag: "error" as const, durationMs: 1 }
      : { url, finalUrl: url, statusCode: 200, contentType: "text/html", isExtractable: true, statusTag: "ok" as const, durationMs: 1, html };
  });
  return { fetch, requested };
}

function ok(tool: string, data: Record<string, unknown>, evidenceRefs?: string[]): ToolEnvelope {
  return { status: "OK", data, evidenceRefs, meta: { tool, latencyMs: 1 } };
}

function chatOf(decide: ToolCallingChat["decide"]): ToolCallingChat {
  return { decide };
}

function toolsOf(handler: FarmerTools["call"]): FarmerTools {
  return { call: handler };
}

const field: FarmerUnderstanding = {
  task: "research", userLanguage: "en", outputLanguage: "en", commodity: "", market: "", location: "",
  crop: "", temporalKind: "current", informationNeeds: ["what to do for a flooded field"], cardRelevant: false, clearEnough: true,
};

const asked = { question: "Which crop is in the flooded field?", options: ["Tomato", "Chilli", "Brinjal", "Paddy"], missing: "crop" };

/** Reads the guide's list, then one entry, then presents an answer that uses the entry's photo and invents a second one. */
function researcher(onPrompt?: (prompt: string, tools: string[]) => void): ToolCallingChat {
  return chatOf(async (decision): Promise<ModelDecision> => {
    const user = decision.messages.find((message) => message.role === "user");
    const steps = decision.messages.filter((message) => message.role === "tool").length;
    if (steps === 0) {
      onPrompt?.(user?.content ?? "", decision.tools.map((tool) => tool.name));
      return { text: "", toolCalls: [{ id: "list", name: "read_crop_guide", args: { crop: "tomato" } }] };
    }
    if (steps === 1) return { text: "", toolCalls: [{ id: "entry", name: "read_crop_guide", args: { crop: "tomato", section: 0 } }] };
    return { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
      summary: "කොළ ඉහළට රැලි වී දාර කහ වීම කොළ කහ වී රැලි වීමේ වෛරසය නිසා විය හැක.",
      sections: [{ title: "දැන් කළ යුත්තේ", lines: ["බලපෑ පැළ අසල නිරෝගී පැළයක් සමඟ සසඳන්න.", "පැළ කිහිපයකට බලපානවාද බව බලන්න."] }],
      metrics: [{ label: "බෝගය", value: "තක්කාලි" }],
      images: [
        { url: photo, caption: "කොළ ඉහළට රැලි වීම" },
        { url: "https://images.example.test/invented.png", caption: "this picture never came from a tool" },
      ],
      limitations: ["රෝගය තහවුරු කර නැත."],
      followUp: " ,බෝගය කුමන අවධියේද? ",
    } }] };
  });
}

function guideTools(calls: string[]): FarmerTools {
  return toolsOf(async (name, args) => {
    calls.push(`${name} ${JSON.stringify(args)}`);
    const about = { cropKey: "tomato", language: "si", source: "Department of Agriculture, Sri Lanka", url: siPage };
    if (args.section === undefined) {
      return ok(name, { ...about, sections: [{ index: 0, title: "කොළ කහ වී රැලි වීමේ වෛරසය", brief: "කොළ ඉහළට රැලි වී දාර කහ වේ.", photos: 1 }] });
    }
    return ok(name, { ...about, section: { index: 0, title: "කොළ කහ වී රැලි වීමේ වෛරසය", lines: ["කොළ ඉහළට රැලි වී දාර කහ වේ.", "සුදු මැස්සන් මගින් බෝ වේ."], images: [photo] } }, ["guide:tomato:0"]);
  });
}

beforeEach(() => {
  clearCasesForTests();
  clearConversationForTests();
  resetGuideCacheForTests();
  vi.mocked(createModelProvider).mockReset();
});

describe("official crop guide", () => {
  it("lists only crops that have an official page, with a page in the farmer's language", () => {
    expect(GUIDE_CROPS.map((crop) => crop.key)).toEqual(expect.arrayContaining(["tomato", "chilli", "potato", "maize"]));
    expect(guideCrop("paddy")).toBeUndefined();
    expect(guideCrop("tomato")?.guides).toEqual({ en: "hordi-crop-tomato/", si: "sinhala-hordi-crop-tomato/", ta: "tamil-hordi-crop-tomato/" });
  });

  it("reads the page in the farmer's language: entries, their photos, the harvest section and the crop photo", async () => {
    const { fetch, requested } = pagesFor({ [siPage]: siGuideHtml });
    const guide = await readCropGuide(guideCrop("tomato")!, "si", { fetch });

    expect(requested).toEqual([siPage]);
    expect(guide).toMatchObject({ cropKey: "tomato", language: "si", url: siPage });
    expect(guide?.sections.map((section) => section.title)).toEqual(["කොළ කහ වී රැලි වීමේ වෛරසය", "මුල් දිලීර පළිබෝධය"]);
    expect(guide?.sections[0].lines).toEqual(["කොළ ඉහළට රැලි වී දාර කහ වේ.", "සුදු මැස්සන් මගින් බෝ වේ."]);
    expect(guide?.sections[0].images).toEqual([photo]);
    expect(guide?.harvest.lines).toEqual(["ගෙඩිය ලා රෝස පාටට හැරෙන විට අස්වනු නෙළන්න."]);
    expect(guide?.photos).toEqual([cropPhoto]);
  });

  it("falls back to the English page when the page in the farmer's language is missing", async () => {
    const { fetch, requested } = pagesFor({ [enPage]: enGuideHtml });
    const guide = await readCropGuide(guideCrop("tomato")!, "ta", { fetch });
    expect(requested).toEqual(["https://doa.gov.lk/tamil-hordi-crop-tomato/", enPage]);
    expect(guide).toMatchObject({ language: "en", url: enPage });
    expect(guide?.sections[0].title).toBe("Damping off");
  });

  it("reads a guide that has no English page in the language it exists in", async () => {
    const chilliPage = "https://doa.gov.lk/field-crops-chilli-si/";
    const { fetch, requested } = pagesFor({ [chilliPage]: siGuideHtml });
    const guide = await readCropGuide(guideCrop("chilli")!, "en", { fetch });
    expect(requested).toEqual([chilliPage]);
    expect(guide).toMatchObject({ language: "si", url: chilliPage });
  });

  it("keeps a page for a quarter of an hour so a conversation does not fetch it again for each entry", async () => {
    const { fetch } = pagesFor({ [siPage]: siGuideHtml });
    await readCropGuide(guideCrop("tomato")!, "si", { fetch });
    await readCropGuide(guideCrop("tomato")!, "si", { fetch });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("gives the model the list first, then one entry in full, then the harvest section", async () => {
    const { fetch } = pagesFor({ [siPage]: siGuideHtml });
    const guide = await readCropGuide(guideCrop("tomato")!, "si", { fetch });

    const list = guideResult(guide, { crop: "tomato" }, "si");
    expect(list.status).toBe("OK");
    expect(list.data?.sections).toEqual([
      { index: 0, title: "කොළ කහ වී රැලි වීමේ වෛරසය", brief: "කොළ ඉහළට රැලි වී දාර කහ වේ.", photos: 1 },
      { index: 1, title: "මුල් දිලීර පළිබෝධය", brief: "පැළ මැලවී වැටේ.", photos: 0 },
    ]);
    expect(list.data?.harvestSection).toBe(true);
    expect(list.evidenceRefs).toBeUndefined();

    const entry = guideResult(guide, { crop: "tomato", section: 0 }, "si");
    expect(entry).toMatchObject({ status: "OK", evidenceRefs: ["guide:tomato:0"] });
    expect(entry.data?.section).toMatchObject({ images: [photo] });

    const harvest = guideResult(guide, { crop: "tomato", section: "harvest" }, "si");
    expect(harvest).toMatchObject({ status: "OK", evidenceRefs: ["guide:tomato:harvest"] });
    expect(harvest.data?.harvest).toEqual({ lines: ["ගෙඩිය ලා රෝස පාටට හැරෙන විට අස්වනු නෙළන්න."] });

    expect(guideResult(guide, { crop: "tomato", section: 9 }, "si")).toMatchObject({ status: "NO_DATA" });
    expect(guideResult(undefined, { crop: "paddy" }, "si")).toMatchObject({ status: "NO_DATA" });
    expect(guideResult(undefined, { crop: "chilli" }, "en")).toMatchObject({ status: "NO_DATA", warnings: ["Department of Agriculture, Sri Lanka has no readable guide page for Chilli."] });
  });
});

describe("research agent", () => {
  it("asks the farmer in its own words before researching, with its own tap options", async () => {
    const output = await runFarmerAgent(
      { message: "My field is flooded, what should I do?", language: "en", sessionId: "case-1", understanding: field },
      {
        chat: chatOf(async () => ({ text: "", toolCalls: [{ id: "ask", name: "ask_farmer", args: asked }] })),
        tools: toolsOf(async () => { throw new Error("nothing is researched before the farmer answers"); }),
      },
    );

    expect(output.response).toEqual({
      type: "clarification", language: "en", entityType: "situation",
      query: "My field is flooded, what should I do?", message: "Which crop is in the flooded field?",
      options: [
        { id: "option_1", label: "Tomato" }, { id: "option_2", label: "Chilli" },
        { id: "option_3", label: "Brinjal" }, { id: "option_4", label: "Paddy" },
      ],
      actions: [],
    });
    expect(output.execution.stopReason).toBe("asked_farmer");
    expect(output.toolTrace).toEqual([]);
    expect(recallCase("case-1")).toMatchObject({
      language: "en", questions: 1,
      pending: { question: "Which crop is in the flooded field?", options: asked.options },
      turns: [
        { who: "farmer", text: "My field is flooded, what should I do?" },
        { who: "assistant", text: "Which crop is in the flooded field?" },
      ],
    });
  });

  it("goes straight to research when the model does not need to ask", async () => {
    const calls: string[] = [];
    const output = await runFarmerAgent(
      { message: "My tomato field is flooded", language: "si", sessionId: "case-direct" },
      { chat: researcher(), tools: guideTools(calls) },
    );
    expect(output.response.type).toBe("answer");
    expect(calls).toEqual(["read_crop_guide {\"crop\":\"tomato\"}", "read_crop_guide {\"crop\":\"tomato\",\"section\":0}"]);
    expect(recallCase("case-direct")?.pending).toBeUndefined();
  });

  it("continues the case from the farmer's answer and presents what the official guide says, with its photo", async () => {
    const prompts: Array<{ prompt: string; tools: string[] }> = [];
    const first = await runFarmerAgent(
      { message: "My field is flooded, what should I do?", language: "en", sessionId: "case-2", understanding: field },
      { chat: chatOf(async () => ({ text: "", toolCalls: [{ id: "ask", name: "ask_farmer", args: asked }] })), tools: guideTools([]) },
    );
    expect(first.response.type).toBe("clarification");

    const calls: string[] = [];
    // The app sends the tapped option's label as the next message with the same session.
    const second = await runFarmerAgent(
      { message: "Tomato", language: "en", sessionId: "case-2", understanding: field },
      { chat: researcher((prompt, tools) => prompts.push({ prompt, tools })), tools: guideTools(calls) },
    );

    expect(prompts).toHaveLength(1);
    expect(prompts[0].prompt).toContain("Farmer: My field is flooded, what should I do?");
    expect(prompts[0].prompt).toContain("Assistant: Which crop is in the flooded field?");
    expect(prompts[0].prompt).toContain("Options offered: Tomato | Chilli | Brinjal | Paddy");
    expect(prompts[0].prompt).toContain("answers your last question");
    expect(prompts[0].tools).toEqual(expect.arrayContaining(["read_crop_guide", "investigate_crop_problem", "discover_images", "get_weather_data", "ask_farmer", "present_answer"]));
    expect(prompts[0].tools).not.toContain("get_current_price");

    expect(second.execution.stopReason).toBe("answer_presented");
    expect(second.toolTrace).toEqual(["read_crop_guide", "read_crop_guide"]);
    expect(second.intent).toBe("CROP_INVESTIGATION");
    if (second.response.type === "answer") {
      expect(second.response.content).toBe([
        "කොළ ඉහළට රැලි වී දාර කහ වීම කොළ කහ වී රැලි වීමේ වෛරසය නිසා විය හැක.",
        "",
        "දැන් කළ යුත්තේ",
        "• බලපෑ පැළ අසල නිරෝගී පැළයක් සමඟ සසඳන්න.",
        "• පැළ කිහිපයකට බලපානවාද බව බලන්න.",
        "",
        // The follow-up is the model's own, with its stray leading punctuation removed.
        "බෝගය කුමන අවධියේද?",
      ].join("\n"));
      expect(second.response.report).toEqual(expect.arrayContaining([
        { type: "metric", label: "බෝගය", value: "තක්කාලි" },
        { type: "image", url: photo, caption: "කොළ ඉහළට රැලි වීම", source: "Department of Agriculture, Sri Lanka" },
        expect.objectContaining({ type: "evidence", id: "guide:tomato:0", summary: "කොළ ඉහළට රැලි වී දාර කහ වේ. සුදු මැස්සන් මගින් බෝ වේ.", url: siPage }),
        { type: "warning", text: "රෝගය තහවුරු කර නැත." },
      ]));
      expect(JSON.stringify(second.response)).not.toContain("images.example.test");
      expect(second.response.evidence).toEqual(expect.arrayContaining([{ id: "guide:tomato:0", source: "read_crop_guide", note: "OK" }]));
    }
    const worked = recallCase("case-2")!;
    expect(worked.pending).toBeUndefined();
    expect(worked.turns.map((turn) => turn.who)).toEqual(["farmer", "assistant", "farmer", "assistant"]);
    expect(worked.turns[2]).toEqual({ who: "farmer", text: "Tomato" });
    expect(worked.turns[3].text).toContain("දැන් කළ යුත්තේ");
  });

  it("carries the research of an earlier turn forward instead of reading the same entry again", async () => {
    const calls: string[] = [];
    const tools = guideTools(calls);
    await runFarmerAgent(
      { message: "My tomato leaves are curling", language: "si", sessionId: "case-carry", understanding: field },
      { chat: researcher(), tools },
    );
    const afterFirst = calls.length;
    expect(afterFirst).toBe(2);

    let sawEarlier = false;
    const second = await runFarmerAgent(
      { message: "Flowering stage", language: "si", sessionId: "case-carry", understanding: field },
      {
        chat: chatOf(async ({ messages }) => {
          const earlier = messages.filter((message) => message.role === "tool" && message.toolCallId.startsWith("earlier:"));
          const replayed = messages.filter((message) => message.role === "assistant").flatMap((message) => message.toolCalls).filter((call) => call.id.startsWith("earlier:"));
          const answeredAgain = messages.some((message) => message.role === "tool" && message.toolCallId === "again");
          if (earlier.length && replayed.length && !answeredAgain) {
            sawEarlier = true;
            expect(replayed.map((call) => `${call.name} ${JSON.stringify(call.args)}`)).toEqual(calls);
            expect(earlier.map((message) => message.content).join("\n")).toContain("කොළ කහ වී රැලි වීමේ වෛරසය");
            // The same entry is asked for again: it is answered from the earlier result, not fetched.
            return { text: "", toolCalls: [{ id: "again", name: "read_crop_guide", args: { crop: "tomato", section: 0 } }] };
          }
          return { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
            summary: "මල් පිපෙන අවධියේදී වෛරස් රෝගය බලපායි.",
            sections: [], metrics: [], limitations: [],
            images: [{ url: photo, caption: "කොළ ඉහළට රැලි වීම" }],
          } }] };
        }),
        tools,
      },
    );
    expect(sawEarlier).toBe(true);
    expect(calls).toHaveLength(afterFirst);
    expect(second.toolTrace).toEqual([]);
    expect(second.execution.stopReason).toBe("answer_presented");
    if (second.response.type === "answer") {
      expect(second.response.report).toEqual(expect.arrayContaining([{ type: "image", url: photo, caption: "කොළ ඉහළට රැලි වීම", source: "Department of Agriculture, Sri Lanka" }]));
    }
  });

  it("makes a weather follow-up call get_weather_data again instead of reusing the earlier reading", async () => {
    const calls: string[] = [];
    const tools = toolsOf(async (name) => {
      calls.push(name);
      return ok(name, {
        location: "Welimada", source: "OpenWeatherMap", observedAt: "2026-12-28T10:00:00Z", condition: "Rain", temperatureC: 22,
      }, ["weather:Welimada"]);
    });
    await runFarmerAgent(
      { message: "What is the weather in Welimada?", language: "en", sessionId: "case-weather-stale" },
      {
        chat: chatOf(async ({ messages }) => messages.some((message) => message.role === "tool" && message.name === "get_weather_data")
          ? { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
              summary: "Welimada is raining.", sections: [], metrics: [], images: [], limitations: [],
            } }] }
          : { text: "", toolCalls: [{ id: "weather", name: "get_weather_data", args: { location: "Welimada" } }] }),
        tools,
      },
    );

    let instruction = "";
    let sawEarlierWeather = false;
    const second = await runFarmerAgent(
      { message: "weather eka balala kiyanna", language: "en", sessionId: "case-weather-stale" },
      {
        chat: chatOf(async ({ messages }) => {
          instruction = messages.filter((message) => message.role === "user").map((message) => message.content).join("\n");
          sawEarlierWeather = messages.some((message) => message.role === "tool" && message.name === "get_weather_data" && message.toolCallId.startsWith("earlier:"));
          const fetched = messages.some((message) => message.role === "tool" && message.name === "get_weather_data" && !message.toolCallId.startsWith("earlier:"));
          if (!fetched && messages.some((message) => message.role === "user" && message.content.includes("Call get_weather_data") && message.content.includes("now"))) {
            return { text: "", toolCalls: [{ id: "weather-again", name: "get_weather_data", args: { location: "Welimada" } }] };
          }
          if (!fetched) return { text: "Welimada was raining earlier.", toolCalls: [] };
          return { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
            summary: "Welimada is raining now.", sections: [], metrics: [], images: [], limitations: [],
          } }] };
        }),
        tools,
      },
    );
    expect(instruction).toContain("Call get_weather_data");
    expect(sawEarlierWeather).toBe(false);
    expect(calls.filter((name) => name === "get_weather_data")).toHaveLength(2);
    expect(second.toolTrace).toContain("get_weather_data");
  });

  it("stops offering questions after the case limit and answers with what it has", async () => {
    const worked = openCase("case-limit", "en", field)!;
    for (let index = 0; index < MAX_CASE_QUESTIONS; index += 1) noteQuestion(worked, `Question ${index + 1}?`, ["Yes", "No"]);
    const prompts: Array<{ prompt: string; tools: string[] }> = [];
    const calls: string[] = [];
    const output = await runFarmerAgent(
      { message: "Wilting", language: "en", sessionId: "case-limit", understanding: field },
      { chat: researcher((prompt, tools) => prompts.push({ prompt, tools })), tools: guideTools(calls) },
    );
    expect(prompts[0].tools).toContain("present_answer");
    expect(prompts[0].tools).not.toContain("ask_farmer");
    expect(output.response.type).toBe("answer");
    expect(recallCase("case-limit")?.questions).toBe(MAX_CASE_QUESTIONS);
  });

  it("does not offer to ask when the app sent no session to carry the answer back", async () => {
    const toolsSeen: string[][] = [];
    const output = await runFarmerAgent(
      { message: "My field is flooded, what should I do?", language: "en", understanding: field },
      { chat: researcher((_prompt, tools) => toolsSeen.push(tools)), tools: guideTools([]) },
    );
    expect(toolsSeen[0]).not.toContain("ask_farmer");
    expect(toolsSeen[0]).toContain("present_answer");
    expect(output.response.type).toBe("answer");
  });

  it("removes what no source supports and keeps the rest of the answer", async () => {
    const lines = ["Spray Daconil 2 g per litre when the disease appears.", "Remove the infected leaves."];
    const output = await runFarmerAgent(
      { message: "Tomato leaves have brown spots", language: "en", sessionId: "case-check" },
      {
        chat: chatOf(async (decision) => {
          if (!decision.messages.some((message) => message.role === "tool")) {
            return { text: "", toolCalls: [{ id: "entry", name: "read_crop_guide", args: { crop: "tomato", section: 3 } }] };
          }
          return { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
            summary: [
              "The guide recommends spraying Ridomil for this disease.",
              "Your plants are definitely infected with late blight.",
              "Brown spots on tomato leaves can have several causes.",
              "Drain the field within two days.",
            ].join(" "),
            sections: [
              { title: "Treatment", lines: ["Spray Ridomil 2 g per litre.", "Spray Daconil 2 g per litre.", "Apply 5 ml/L of Confidor."] },
              { title: "Now", lines: ["Harvest the tomato fruits that are undamaged.", "Rainfall was 40 mm yesterday."] },
            ],
            metrics: [{ label: "Crop", value: "Tomato" }],
            images: [],
            limitations: ["The cause is not confirmed by a test."],
          } }] };
        }),
        tools: toolsOf(async (name) => ok(name, {
          cropKey: "tomato", language: "en", url: enPage,
          section: { index: 3, title: "Early blight", lines, images: [] },
        }, ["guide:tomato:3"])),
      },
    );

    expect(output.response.type).toBe("answer");
    if (output.response.type === "answer") {
      const content = output.response.content;
      expect(content).toContain("Brown spots on tomato leaves can have several causes.");
      expect(content).toContain("Drain the field within two days.");
      expect(content).toContain("Spray Daconil 2 g per litre.");
      expect(content).toContain("Harvest the tomato fruits that are undamaged.");
      expect(content).toContain("Treatment");
      // Not kept: a recommendation the guide does not make, a diagnosis stated as certain, a product and a
      // dose no source gave, and a rainfall figure no weather record returned.
      expect(content).not.toContain("Ridomil");
      expect(content).not.toContain("definitely infected");
      expect(content).not.toContain("Confidor");
      expect(content).not.toContain("40 mm");
      // The model's own caveat comes first, then the spray safety note, then one line for everything removed.
      expect(output.response.limitations[0]).toBe("The cause is not confirmed by a test.");
      expect(output.response.limitations).toEqual(expect.arrayContaining([expect.stringContaining("Read the label")]));
      const removed = output.response.limitations.filter((line) => /left out/.test(line));
      expect(removed).toEqual([expect.stringMatching(/^4 statements were left out because no source supported them\.$/)]);
      expect(output.response.limitations[output.response.limitations.length - 1]).toBe(removed[0]);
    }
  });

  it("still presents an answer from what was found when the research budget runs out", async () => {
    const output = await runFarmerAgent(
      { message: "My tomato leaves are curling", language: "en", sessionId: "case-budget", understanding: field },
      {
        chat: chatOf(async ({ tools, messages }) => {
          // The last step offers present_answer alone.
          if (tools.length === 1 && tools[0].name === "present_answer") {
            expect(messages[messages.length - 1].content).toContain("Call present_answer now");
            return { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
              summary: "Leaf curl can have several causes.",
              sections: [{ title: "What to check", lines: ["Look under the young leaves."] }],
              metrics: [], images: [], limitations: [],
            } }] };
          }
          const reads = messages.filter((message) => message.role === "tool").length;
          return { text: "", toolCalls: [{ id: `read${reads}`, name: "read_crop_guide", args: { crop: "tomato", section: reads } }] };
        }),
        tools: toolsOf(async (name) => ok(name, { section: { index: 0, title: "Leaf curl", lines: ["Leaves curl upward."], images: [] } })),
        budgets: { maxIterations: 6, maxToolCalls: 2, maxWebSearches: 1, maxFetchedSources: 1, maxEvidenceBlocks: 2, maxRuntimeMs: 5_000 },
      },
    );
    expect(output.execution.stopReason).toBe("budget_exhausted");
    expect(output.toolTrace).toEqual(["read_crop_guide", "read_crop_guide"]);
    if (output.response.type === "answer") {
      expect(output.response.content).toContain("Look under the young leaves.");
      expect(output.response.limitations.join(" ")).toMatch(/step limit/);
    }
  });

  it("stops a tool that keeps being called and points the model at what it already has", async () => {
    let ran = 0;
    const output = await runFarmerAgent(
      { message: "What is wrong with my tomato plants?", language: "en", sessionId: "case-cap", understanding: field },
      {
        chat: chatOf(async ({ messages }) => {
          const results = messages.filter((message) => message.role === "tool");
          const last = results.length ? (JSON.parse(results[results.length - 1].content) as { status?: string }) : undefined;
          if (last?.status === "ERROR") return { text: "The searches gave nothing useful.", toolCalls: [] };
          return { text: "", toolCalls: [{ id: `search${results.length}`, name: "search_rag", args: { query: `tomato problem ${results.length}` } }] };
        }),
        tools: toolsOf(async (name) => {
          ran += 1;
          return { status: "NO_DATA", meta: { tool: name, latencyMs: 1 } };
        }),
      },
    );
    // The third call is refused and only recorded; the tool itself ran twice.
    expect(ran).toBe(2);
    expect(output.toolTrace).toEqual(["search_rag", "search_rag", "search_rag"]);
    if (output.response.type === "answer") expect(output.response.content).toContain("nothing useful");
  });

  it("keeps advice the model wrote as plain text after research, and still removes a claim no record states", async () => {
    const output = await runFarmerAgent(
      { message: "My tomato field is flooded in Badulla", language: "en", sessionId: "case-text" },
      {
        chat: chatOf(async ({ messages }) => (messages.some((message) => message.role === "tool")
          ? { text: "Badulla is in the up-country wet zone. Drain the field within two days. Harvest the tomato fruits that are undamaged.", toolCalls: [] }
          : { text: "", toolCalls: [{ id: "loc", name: "resolve_location", args: { query: "Badulla" } }] })),
        tools: toolsOf(async (name) => ok(name, {
          name: "Badulla", district: "Badulla", province: "Uva",
          note: "This locates the place. It does not assign an agro-ecological zone or a crop.",
        }, ["geo:badulla"])),
      },
    );
    expect(output.execution.stopReason).toBe("model_answer_ready");
    if (output.response.type === "answer") {
      expect(output.response.content).toContain("Drain the field within two days.");
      expect(output.response.content).toContain("Harvest the tomato fruits that are undamaged.");
      expect(output.response.content).not.toContain("wet zone");
      expect(output.response.limitations.join(" ")).toMatch(/single record/);
    }
  });

  it("drops a sentence whole when its cause is not in a record, instead of leaving fragments", async () => {
    const output = await runFarmerAgent(
      { message: "My tomato plants are wilting", language: "en", sessionId: "case-fragment" },
      {
        chat: chatOf(async ({ messages }) => (messages.some((message) => message.role === "tool")
          ? { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
              summary: "Check the stem base. Wilting after flooding is caused by bacterial wilt because flooded soil spreads the bacteria.",
              sections: [], metrics: [], images: [], limitations: [],
            } }] }
          : { text: "", toolCalls: [{ id: "entry", name: "read_crop_guide", args: { crop: "tomato", section: 2 } }] })),
        tools: toolsOf(async (name) => ok(name, { section: { index: 2, title: "Bacterial wilt", lines: ["Wilting of the plant during optimum water levels."], images: [] } })),
      },
    );
    if (output.response.type === "answer") {
      expect(output.response.content).toBe("Check the stem base.");
      expect(output.response.limitations).toEqual(["One statement was left out because no source supported it."]);
    }
  });

  it("does not show a government data-framework page as a source for farming advice", () => {
    const records = [
      { id: "pdf", name: "inspect_document", args: {}, envelope: ok("inspect_document", {
        title: "SL-GAIF", url: "https://agrimin.gov.lk/wp-content/uploads/2026/01/SL-GAIF_V1.3.pdf",
        pages: [{ pageNumber: 30, text: "SRI LANKA GOVERNMENT AGRICULTURE INTEROPERABILITY FRAMEWORK 4. Socio Economic and Planting data" }],
      }) },
      { id: "cells", name: "search_rag", args: {}, envelope: ok("search_rag", {
        blocks: [{ id: "cells", source: "Department of Agriculture", text: "Document: HORDI Crop Tomato. Section: Table 1 Row: 3 Column 1: 1st Top dressing at 4 weeks" }],
      }) },
      { id: "guide", name: "inspect_source", args: {}, envelope: ok("inspect_source", {
        url: "https://doa.gov.lk/hordi-crop-tomato/",
        blocks: [{ id: "b1", source: "Department of Agriculture", url: "https://doa.gov.lk/hordi-crop-tomato/", text: "Wilting of the plant during optimum water levels." }],
      }) },
    ];
    const blocks = reportFromRecords(records as never, []);
    expect(blocks.filter((block) => block.type === "evidence")).toEqual([
      { type: "evidence", id: "b1", summary: "Wilting of the plant during optimum water levels.", source: "Department of Agriculture", url: "https://doa.gov.lk/hordi-crop-tomato/" },
    ]);
  });

  it("keeps advice that says to wait for a confirmation, in each language", async () => {
    const lines = [
      "Spray the fungicide only once the disease is confirmed. Follow the label.",
      "රෝගය තහවුරු වූ පසු පමණක් දිලීරනාශකය ඉසින්න. ලේබලයේ උපදෙස් පිළිපදින්න.",
      "நோய் உறுதிப்படுத்தப்பட்ட பிறகே பூஞ்சாணத்தைத் தெளிக்கவும்.",
    ];
    const output = await runFarmerAgent(
      { message: "Tomato leaves have dark spots", language: "en", sessionId: "case-wait" },
      {
        chat: chatOf(async ({ messages }) => (messages.some((message) => message.role === "tool")
          ? { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
              summary: "Dark spots can have several causes.",
              sections: [{ title: "Before you spray", lines }], metrics: [], images: [],
              limitations: ["The disease is not confirmed."],
            } }] }
          : { text: "", toolCalls: [{ id: "entry", name: "read_crop_guide", args: { crop: "tomato", section: 4 } }] })),
        tools: toolsOf(async (name) => ok(name, { section: { index: 4, title: "Septoria leaf spot", lines: ["Spray a fungicide at the first sign of the disease."], images: [] } })),
      },
    );
    if (output.response.type === "answer") {
      for (const line of lines) expect(output.response.content).toContain(line);
      expect(output.response.limitations).not.toEqual(expect.arrayContaining([expect.stringContaining("stated a diagnosis as certain")]));
    }
  });

  it("removes a crop the model adds, but keeps advice that says what not to grow", async () => {
    const output = await runFarmerAgent(
      { message: "My chilli plants are wilting", language: "en", sessionId: "case-avoid" },
      {
        chat: chatOf(async ({ messages }) => (messages.some((message) => message.role === "tool")
          ? { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
              summary: "Wilting can have several causes.",
              sections: [{ title: "Crop rotation", lines: [
                "Do not grow chilli next to cucumber-family crops or tomato, brinjal and other solanaceous crops.",
                "Grow beans after the flood.",
              ] }],
              metrics: [], images: [], limitations: [],
            } }] }
          : { text: "", toolCalls: [{ id: "entry", name: "read_crop_guide", args: { crop: "chilli", section: 12 } }] })),
        tools: toolsOf(async (name) => ok(name, { section: { index: 12, title: "වෛරස් රෝග", lines: ["වෛරස් රෝග"], images: [] } })),
      },
    );
    if (output.response.type === "answer") {
      expect(output.response.content).toContain("Do not grow chilli next to cucumber-family crops or tomato, brinjal and other solanaceous crops.");
      expect(output.response.content).not.toContain("Grow beans");
      expect(output.response.limitations).toEqual([expect.stringContaining("left out because no source supported")]);
    }
  });

  it("keeps advice about a crop the farmer named when a weather record exists", async () => {
    const output = await runFarmerAgent(
      { message: "My tomato field is flooded in Anuradhapura", language: "en", sessionId: "case-named" },
      {
        chat: chatOf(async (decision) => decision.messages.some((message) => message.role === "tool")
          ? { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
              summary: "Your tomato field is standing in water.",
              sections: [{ title: "What to do now", lines: ["Drain the field.", "Harvest the tomato fruits that are undamaged."] }],
              metrics: [], images: [], limitations: [],
            } }] }
          : { text: "", toolCalls: [{ id: "weather", name: "get_weather_data", args: { location: "Anuradhapura" } }] }),
        tools: toolsOf(async (name) => ok(name, { location: "Anuradhapura", source: "OpenWeatherMap", observedAt: "2026-12-19T10:30:00Z", condition: "Rain", temperatureC: 27, rainfallMm: 12 }, ["weather:Anuradhapura"])),
      },
    );
    if (output.response.type === "answer") {
      expect(output.response.content).toContain("Harvest the tomato fruits that are undamaged.");
      expect(output.response.content).toContain("Your tomato field is standing in water.");
    }
  });

  it("shows only pictures that a tool result carried, from any tool", () => {
    const data = [
      { section: { images: [photo] } },
      { images: [{ url: cropPhoto, caption: "Tomato" }] },
      { blocks: [{ text: "See https://doa.gov.lk/wp-content/uploads/not-a-photo.pdf" }] },
      { photos: ["http://insecure.example.test/photo.png"] },
    ];
    expect([...imageUrlsIn(data)]).toEqual([photo, cropPhoto]);
    const records = data.slice(0, 2).map((entry, index) => ({ id: `r${index}`, name: "tool", args: {}, envelope: ok("tool", entry) }));
    const checked = checkedAnswer({
      summary: "Flooded tomato can recover.",
      sections: [], metrics: [{ label: "Crop", value: "Tomato" }, { label: "Crop", value: "Tomato" }, { label: "", value: "x" }],
      images: [{ url: photo, caption: "Curl" }, { url: "https://doa.gov.lk/wp-content/uploads/made-up.png", caption: "" }],
      limitations: [], followUp: "  Which stage is it at?  ",
    }, records as never);
    expect(checked.images).toEqual([{ url: photo, caption: "Curl" }]);
    expect(checked.metrics).toEqual([{ label: "Crop", value: "Tomato" }]);
    expect(checked.followUp).toBe("Which stage is it at?");
  });

  it("treats a tapped option or a short reply as the answer, and a price question or a long message as a new turn", () => {
    expect(answersPendingQuestion(undefined, "Tomato")).toBe(false);
    const worked = openCase("case-reply", "en")!;
    noteFarmer(worked, "My field is flooded");
    expect(answersPendingQuestion(worked, "Tomato")).toBe(false);
    noteQuestion(worked, asked.question, asked.options);
    expect(answersPendingQuestion(worked, "Tomato")).toBe(true);
    expect(answersPendingQuestion(worked, "  brinjal ")).toBe(true);
    expect(answersPendingQuestion(worked, "Tomato, flowering stage, half the field")).toBe(true);
    expect(answersPendingQuestion(worked, "Tomato price?")).toBe(false);
    expect(answersPendingQuestion(worked, "Actually I want to know what the chilli price in Dambulla is today")).toBe(false);
    // Short, but a new question rather than an answer.
    expect(answersPendingQuestion(worked, "Which vegetables grow well in Nuwaraeliya?")).toBe(false);
    expect(answersPendingQuestion(worked, "is that price high")).toBe(false);
    expect(answersPendingQuestion(worked, "මොන බෝගද හොඳ?")).toBe(false);
    expect(answersPendingQuestion(worked, "எந்தப் பயிர் நல்லது?")).toBe(false);
    expect(answersPendingQuestion(worked, "Tomato, second week after the flood")).toBe(true);
    expect(answersPendingQuestion(worked, "Half of the field is affected")).toBe(true);
  });

  it("starts a new case when the farmer moves to another problem", async () => {
    const worked = openCase("case-new", "en", field)!;
    noteFarmer(worked, "My tomato leaves are curling");
    noteQuestion(worked, "What do you see on the leaves?", ["Curling", "Spots"]);
    const prompts: string[] = [];
    await runFarmerAgent(
      { message: "What is the official recommendation for planting cabbage in the up-country during the next season?", language: "en", sessionId: "case-new", understanding: field },
      { chat: researcher((prompt) => prompts.push(prompt)), tools: guideTools([]) },
    );
    expect(prompts[0]).not.toContain("My tomato leaves are curling");
    expect(recallCase("case-new")?.turns.map((turn) => turn.text)).toEqual([
      "What is the official recommendation for planting cabbage in the up-country during the next season?",
      expect.stringContaining("දැන් කළ යුත්තේ"),
    ]);
  });
});

/** A provider whose interpretation step is spied on, so a test can tell whether it ran. */
class ResearchOnlyProvider extends LangChainStructuredModelProvider {
  readonly fastModelName = "fake";
  readonly strongModelName = "fake";
  readonly capabilities = { structuredOutput: true, vision: false, toolCalling: true, streaming: true };
  readonly providerName = "fake";
  protected readonly fast = { withStructuredOutput: () => ({ invoke: async () => ({}) }) };
  protected readonly strong = { withStructuredOutput: () => ({ invoke: async () => ({}) }) };
  protected readonly budget = new ProviderCallBudget("fake", "fake", 10_000);
  readonly present = {
    summary: "Tomato can recover when the water drains within a few days.",
    sections: [{ title: "What to do now", lines: ["Drain the field."] }], metrics: [], images: [], limitations: [],
  };
  toolCallingModel() {
    return {
      invoke: async () => ({}),
      bindTools: () => ({ invoke: async () => ({ content: "", tool_calls: [{ name: "present_answer", args: this.present }] }) }),
    };
  }
}

describe("Ask runtime with an open case", () => {
  it("does not re-interpret a tapped option: the reply continues the case straight into research", async () => {
    const provider = new ResearchOnlyProvider();
    vi.mocked(createModelProvider).mockReturnValue(provider);
    const interpret = vi.spyOn(provider, "completeStructured");
    const worked = openCase("runtime-case", "en", field)!;
    noteFarmer(worked, "My field is flooded, what should I do?");
    noteQuestion(worked, asked.question, asked.options);

    const result = await handleFarmerQuery({ message: "Brinjal", language: "en", sessionId: "runtime-case" });

    expect(interpret).not.toHaveBeenCalled();
    expect(result.response.type).toBe("answer");
    if (result.response.type === "answer") expect(result.response.content).toContain("Drain the field.");
    expect(result.language).toBe("en");
  });

  it("still interprets a message that starts a new question in the same session", async () => {
    const provider = new ResearchOnlyProvider();
    vi.mocked(createModelProvider).mockReturnValue(provider);
    const interpret = vi.spyOn(provider, "completeStructured").mockResolvedValue({
      userLanguage: "en", task: "cultivation_recommendation", commodity: "", market: "", location: "Nuwaraeliya", crop: "",
      temporalKind: "current", informationNeeds: ["vegetables to grow in Nuwaraeliya"], outputLanguage: "en", cardRelevant: false, clearEnough: true,
    });
    const worked = openCase("runtime-new", "en", field)!;
    noteQuestion(worked, asked.question, asked.options);

    await handleFarmerQuery({ message: "Which vegetables grow well in Nuwaraeliya in December?", language: "en", sessionId: "runtime-new" });

    expect(interpret).toHaveBeenCalledTimes(1);
  });
});

describe("photo check in the research agent", () => {
  const observation = {
    findings: [
      { category: "fungal_disease", name: "Stem lesion with dark discoloration", confidence: 0.55, visible_evidence: ["Dark brown elongated lesion on the main stem"] },
      { category: "unclear", name: "Unclear", confidence: 0.2, visible_evidence: [] },
    ],
    imageQualityNote: "Somewhat blurry close-up.",
    crop: "Tomato",
  };
  const problem: FarmerUnderstanding = {
    task: "crop_problem", userLanguage: "en", outputLanguage: "en", commodity: "", market: "", location: "",
    crop: "Tomato", temporalKind: "current", informationNeeds: ["tomato stem lesion"], cardRelevant: false, clearEnough: true,
  };
  const guide: CropGuide = {
    cropKey: "tomato", language: "en", url: enPage, harvest: { lines: [] }, photos: [],
    sections: [
      { index: 0, title: "Damping off", lines: ["Seedlings collapse at soil level. The stem rots at soil level."], images: [] },
      { index: 1, title: "Bacterial wilt", lines: ["Dark streaks inside the stem."], images: [] },
      { index: 2, title: "Early blight", lines: ["Spots on the leaves."], images: [] },
    ],
  };

  it("finds the crop of a photo from a name in any language, and the guide entry that matches what was seen", () => {
    expect(cropByName("Tomato")).toBe(guideCrop("tomato"));
    expect(cropByName("chillies")).toBe(guideCrop("chilli"));
    expect(cropByName("Potato (local)")).toBe(guideCrop("potato"));
    expect(cropByName("තක්කාලි")).toBe(guideCrop("tomato"));
    expect(cropByName("தக்காளி")).toBe(guideCrop("tomato"));
    expect(cropByName("Tomatillo")).toBeUndefined();
    expect(cropByName("Beans")).toBeUndefined();
    // "stem", "leaf" and "plant" are in every entry and do not count; the words that tell the problem do.
    expect(matchingSections(guide, ["Dark brown lesion on the main stem"]).map((section) => section.index)).toEqual([1]);
    // An ending does not hide a match: "wilting" finds "wilt". Something the guide never mentions finds nothing.
    expect(matchingSections(guide, ["Wilting of the plant in the field"]).map((section) => section.index)).toEqual([1]);
    expect(matchingSections(guide, ["Caterpillars chew the fruits"])).toEqual([]);
    const siGuide: CropGuide = { ...guide, language: "si", url: siPage, sections: [
      { index: 0, title: "මුල් දිලීර පළිබෝධය", lines: ["පැළ මැලවී වැටේ."], images: [] },
      { index: 1, title: "කොළ කහ වී රැලි වීමේ වෛරසය", lines: ["කොළ ඉහළට රැලි වී දාර කහ වේ."], images: [] },
    ] };
    expect(matchingSections(siGuide, ["කොළ කහ වී රැලි වීම"]).map((section) => section.index)).toEqual([1]);
  });

  it("gives the model what the photo check saw, lets the answer restate it, and numbers the steps", async () => {
    const prompts: string[] = [];
    const output = await runFarmerAgent(
      { message: "What is wrong with my plant?", language: "en", sessionId: "case-photo", understanding: problem, photo: observation },
      {
        chat: chatOf(async ({ messages }) => {
          const user = messages.find((message) => message.role === "user");
          if (!messages.some((message) => message.role === "tool")) {
            prompts.push(user?.content ?? "");
            return { text: "", toolCalls: [{ id: "entry", name: "read_crop_guide", args: { crop: "tomato", section: 0 } }] };
          }
          return { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
            summary: "Your photo shows a dark brown elongated lesion on the main stem. Early blight is one possible cause.",
            sections: [{ title: "What to do now", kind: "steps", lines: ["Remove the affected leaves.", "• Keep the field drained."] }],
            metrics: [{ label: "Likely cause", value: "x".repeat(90) }], images: [], limitations: ["The cause is not confirmed by a test."],
          } }] };
        }),
        tools: guideTools([]),
      },
    );

    expect(prompts[0]).toContain("not a diagnosis");
    expect(prompts[0]).toContain("- Stem lesion with dark discoloration (fungal_disease, how sure the check is: 55%): Dark brown elongated lesion on the main stem");
    expect(prompts[0]).toContain("- Unclear (unclear)");
    expect(prompts[0]).toContain("Photo quality: Somewhat blurry close-up.");
    expect(output.intent).toBe("CROP_INVESTIGATION");
    if (output.response.type === "answer") {
      // A restatement of what the photo check saw is supported by the photo record and stays.
      expect(output.response.content).toContain("Your photo shows a dark brown elongated lesion on the main stem.");
      expect(output.response.content).toContain("1. Remove the affected leaves.\n2. Keep the field drained.");
      // No record names early blight, so the model's guess at the disease is left out.
      expect(output.response.content).not.toContain("Early blight");
      expect(output.response.limitations).toEqual(["The cause is not confirmed by a test.", "One statement was left out because no source supported it."]);
      // A tile stays short enough for a phone.
      // A tile the model wrote too long for a phone is cut, and the answer is still used.
      expect(output.response.report?.[0]).toMatchObject({ type: "metric", value: expect.stringMatching(/^x{47}…$/) });
    }
    // The photo stays with the case, so the next turn still knows what was seen.
    expect(recallCase("case-photo")?.findings.map((finding) => finding.tool)).toContain("analyze_photo");
    let carried: string[] = [];
    await runFarmerAgent(
      { message: "Tomato", language: "en", sessionId: "case-photo", understanding: problem },
      {
        chat: chatOf(async ({ messages }) => {
          carried = messages.filter((message) => message.role === "tool" && message.name === "analyze_photo").map((message) => message.content as string);
          return { text: "", toolCalls: [{ id: "present", name: "present_answer", args: { summary: "Check the stem.", sections: [], metrics: [], images: [], limitations: [] } }] };
        }),
        tools: guideTools([]),
      },
    );
    expect(carried).toHaveLength(1);
    expect(carried[0]).toContain("Stem lesion with dark discoloration");
  });

  it("numbers a steps section and leaves points as bullets", () => {
    const text = answerText({
      summary: ["Do these in order."],
      sections: [
        { title: "What to do now", kind: "steps", lines: ["1. Drain the field.", "Remove affected leaves.", "2 ml per litre is a dose, not a step number."] },
        { title: "Treatment", kind: "points", lines: ["• Keep rows open.", "Spray only after a test."] },
      ],
      metrics: [], images: [], limitations: [],
    });
    expect(text).toBe([
      "Do these in order.",
      "", "What to do now",
      "1. Drain the field.", "2. Remove affected leaves.", "3. 2 ml per litre is a dose, not a step number.",
      "", "Treatment",
      "• Keep rows open.", "• Spray only after a test.",
    ].join("\n"));
  });

  it("says in one line, in each language, that statements were left out", () => {
    expect(removedStatementsNote(1, "en")).toBe("One statement was left out because no source supported it.");
    expect(removedStatementsNote(3, "si")).toBe("මූලාශ්‍රයකින් තහවුරු නොවූ ප්‍රකාශ 3ක් ඉතුරු කළා.");
    expect(removedStatementsNote(2, "ta")).toBe("ஆதாரம் இல்லாத 2 கூற்றுகள் நீக்கப்பட்டன.");
  });

  it("reads a photo turn as a crop problem, takes the crop from the photo when the words name none, and tells the interpretation what was seen", async () => {
    const provider = new ResearchOnlyProvider();
    vi.mocked(createModelProvider).mockReturnValue(provider);
    const interpret = vi.spyOn(provider, "completeStructured").mockResolvedValue({
      userLanguage: "en", task: "crop_problem", commodity: "", market: "", location: "", crop: "",
      temporalKind: "current", informationNeeds: ["what is wrong with the plant in the photo"], outputLanguage: "en", cardRelevant: false, clearEnough: false,
    });

    const result = await handleFarmerQuery({ message: "What is wrong with my plant?", language: "en", sessionId: "runtime-photo", photo: observation });

    expect(interpret).toHaveBeenCalledTimes(1);
    expect(interpret.mock.calls[0][2]).toMatchObject({ photoFindings: ["Stem lesion with dark discoloration", "Unclear"] });
    expect(result.response.type).toBe("answer");
    expect(recallCase("runtime-photo")?.understanding?.crop).toBe("Tomato");
  });

  it("treats a photo as a crop problem when the interpretation cannot be read", async () => {
    const provider = new ResearchOnlyProvider();
    vi.mocked(createModelProvider).mockReturnValue(provider);
    vi.spyOn(provider, "completeStructured").mockRejectedValue(new Error("interpretation unavailable"));

    const result = await handleFarmerQuery({ message: "What is wrong with my plant?", language: "en", sessionId: "runtime-photo-fallback", photo: observation });

    expect(result.response.type).toBe("answer");
    expect(recallCase("runtime-photo-fallback")?.understanding).toMatchObject({ task: "crop_problem", crop: "Tomato" });
  });
});

describe("an answer the model writes as plain text", () => {
  const entry = {
    id: "entry", name: "read_crop_guide", args: { crop: "tomato", section: 0 },
    envelope: ok("read_crop_guide", { section: { index: 0, title: "TYLCV", lines: ["Upward curling of leaves.", "Spread by whiteflies."], images: [] } }, ["guide:tomato:0"]),
  };
  const problem = {
    task: "crop_problem" as const, userLanguage: "en" as const, outputLanguage: "en" as const, commodity: "", market: "", location: "",
    crop: "Tomato", temporalKind: "current" as const, informationNeeds: ["tomato leaf curl"], cardRelevant: false, clearEnough: true,
  };

  it("is checked line by line and kept in the order it was written: paragraphs against the records, list lines as advice", async () => {
    const grounded = await groundResearchText([
      "Your tomato leaves are curling. According to the guide, the plant will die within a week.",
      "",
      "What to do now",
      "1. Pull out badly affected plants.",
      "• Spray Ridomil 2 g per litre.",
      "- Keep the field free of weeds.",
      "",
      "If you tell me the growth stage, I can narrow it down.",
    ].join("\n"), [entry], "en", { mentionedCrops: ["tomato"] });

    expect(grounded.text).toBe([
      "Your tomato leaves are curling.",
      "",
      "What to do now",
      "1. Pull out badly affected plants.",
      "• Keep the field free of weeds.",
      "",
      "If you tell me the growth stage, I can narrow it down.",
    ].join("\n"));
    expect(grounded.limitations).toEqual(expect.arrayContaining([
      expect.stringContaining("single record"),
      expect.stringContaining("chemical dose"),
    ]));
  });

  it("says that official notes exist when everything was removed next to them", () => {
    expect(unwrittenAnswer("en", [entry])).toMatch(/I found official notes on this/);
    expect(unwrittenAnswer("en", [])).toBe("There is no verified record here for that part of the question.");
    expect(unwrittenAnswer("si", [entry])).toMatch(/නිල සටහන්/);
    expect(unwrittenAnswer("ta", [entry])).toMatch(/அதிகாரப்பூர்வ/);
  });

  it("is asked for once more through present_answer, so it arrives with headings, steps and pictures", async () => {
    const written = "Your tomato leaves are curling because of a virus. Pull out the badly affected plants and keep the field free of weeds. ".repeat(3);
    const prompts: string[] = [];
    const output = await runFarmerAgent(
      { message: "My tomato leaves are curling. What should I do?", language: "en", sessionId: "case-written", understanding: problem },
      {
        chat: chatOf(async ({ messages, tools }) => {
          if (!messages.some((message) => message.role === "tool")) {
            return { text: "", toolCalls: [{ id: "entry", name: "read_crop_guide", args: { crop: "tomato", section: 0 } }] };
          }
          if (tools.length === 1 && tools[0].name === "present_answer") {
            prompts.push(messages.at(-1)?.content as string);
            return { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
              summary: "Your tomato leaves are curling.",
              sections: [{ title: "What to do now", kind: "steps", lines: ["Pull out badly affected plants.", "Keep the field free of weeds."] }],
              metrics: [{ label: "Crop", value: "Tomato" }], images: [{ url: photo, caption: "Upward curling." }], limitations: [],
            } }] };
          }
          return { text: written, toolCalls: [] };
        }),
        tools: toolsOf(async (name) => ok(name, { cropKey: "tomato", language: "en", source: "Department of Agriculture, Sri Lanka", url: enPage,
          section: { index: 0, title: "TYLCV", lines: ["Upward curling of leaves.", "Spread by whiteflies."], images: [photo] } }, ["guide:tomato:0"])),
      },
    );

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Put the answer you just wrote into present_answer");
    expect(output.execution.stopReason).toBe("answer_presented");
    if (output.response.type === "answer") {
      expect(output.response.content).toContain("What to do now\n1. Pull out badly affected plants.\n2. Keep the field free of weeds.");
      expect(output.response.report).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: "image", url: photo }),
        expect.objectContaining({ type: "metric", label: "Crop", value: "Tomato" }),
      ]));
    }
  });

  it("is used as checked text when the model will not use the tool", async () => {
    const written = "Your tomato leaves are curling. According to the guide, the plant will die within a week. Keep the field free of weeds. ".repeat(3);
    const output = await runFarmerAgent(
      { message: "My tomato leaves are curling. What should I do?", language: "en", sessionId: "case-written-twice", understanding: problem },
      {
        chat: chatOf(async ({ messages }) => (messages.some((message) => message.role === "tool") ? { text: written, toolCalls: [] } : { text: "", toolCalls: [{ id: "entry", name: "read_crop_guide", args: { crop: "tomato", section: 0 } }] })),
        tools: toolsOf(async (name) => ok(name, { section: { index: 0, title: "TYLCV", lines: ["Upward curling of leaves."], images: [] } })),
      },
    );

    expect(output.execution.stopReason).toBe("model_answer_ready");
    if (output.response.type === "answer") {
      expect(output.response.content).toContain("Your tomato leaves are curling. Keep the field free of weeds.");
      // Every copy of the unsupported sentence goes, not only the first one the checks examined.
      expect(output.response.content).not.toContain("die within a week");
      expect(output.response.content).not.toContain("no verified record");
    }
  });

  it("is asked for again when a reply arrives with neither text nor a tool call", async () => {
    const nudges: string[] = [];
    const output = await runFarmerAgent(
      { message: "My tomato leaves are curling. What should I do?", language: "en", sessionId: "case-empty", understanding: problem },
      {
        chat: chatOf(async ({ messages }) => {
          if (!messages.some((message) => message.role === "tool")) {
            return { text: "", toolCalls: [{ id: "entry", name: "read_crop_guide", args: { crop: "tomato", section: 0 } }] };
          }
          if (messages.at(-1)?.role === "user") {
            nudges.push(messages.at(-1)?.content as string);
            return { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
              summary: "Your tomato leaves are curling.", sections: [{ title: "What to do now", lines: ["Keep the field free of weeds."] }], metrics: [], images: [], limitations: [],
            } }] };
          }
          return { text: "", toolCalls: [] };
        }),
        tools: toolsOf(async (name) => ok(name, { section: { index: 0, title: "TYLCV", lines: ["Upward curling of leaves."], images: [] } })),
      },
    );

    expect(nudges).toHaveLength(1);
    expect(nudges[0]).toContain("arrived empty");
    expect(output.execution.stopReason).toBe("answer_presented");
    if (output.response.type === "answer") expect(output.response.content).toContain("• Keep the field free of weeds.");
  });

  it("tells the model to send a shorter answer when its call arrived cut off", async () => {
    const replies: string[] = [];
    const output = await runFarmerAgent(
      { message: "My tomato leaves are curling. What should I do?", language: "en", sessionId: "case-cut", understanding: problem },
      {
        chat: chatOf(async ({ messages }) => {
          if (!messages.some((message) => message.role === "tool")) {
            return { text: "", toolCalls: [{ id: "cut", name: "read_crop_guide", args: { crop: "tomato", section: 0 } }] };
          }
          const last = messages.at(-1);
          if (last?.role === "tool" && last.name === "present_answer") {
            replies.push(last.content);
            return { text: "", toolCalls: [{ id: "present", name: "present_answer", args: {
              summary: "Your tomato leaves are curling.", sections: [{ title: "What to do now", lines: ["Keep the field free of weeds."] }], metrics: [], images: [], limitations: [],
            } }] };
          }
          return { text: "", toolCalls: [{ id: "incomplete_0_present_answer", name: "present_answer", args: {} }] };
        }),
        tools: toolsOf(async (name) => ok(name, { section: { index: 0, title: "TYLCV", lines: ["Upward curling of leaves."], images: [] } })),
      },
    );

    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain("too long to send in one piece");
    expect(output.execution.stopReason).toBe("answer_presented");
  });

  it("leaves a short message alone: it may be a question for the farmer", async () => {
    const calls: string[] = [];
    const output = await runFarmerAgent(
      { message: "My leaves are curling. What should I do?", language: "en", sessionId: "case-short", understanding: { ...problem, crop: "", clearEnough: false } },
      {
        chat: chatOf(async ({ messages }) => {
          if (!messages.some((message) => message.role === "tool")) {
            return { text: "", toolCalls: [{ id: "list", name: "read_crop_guide", args: { crop: "tomato" } }] };
          }
          calls.push("text");
          return { text: "Which crop is it, and how many plants are affected?", toolCalls: [] };
        }),
        tools: toolsOf(async (name) => ok(name, { sections: [] })),
      },
    );

    expect(calls).toHaveLength(1);
    expect(output.response.type).toBe("answer");
  });
});

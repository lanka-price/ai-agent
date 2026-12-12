import { describe, expect, it } from "vitest";
import { reviewSentence } from "../../src/graphs/farmer/entailment.js";
import { compactToolContent, unitsFromRecord, unitsFromRecords } from "../../src/graphs/farmer/evidence-scope.js";
import { runFarmerAgent } from "../../src/graphs/farmer/graph.js";
import { groundAnswer } from "../../src/graphs/farmer/verify.js";
import type { FarmerTools, ToolCallingChat, ToolEnvelope, ToolExecutionRecord } from "../../src/graphs/farmer/types.js";

function record(name: string, data: Record<string, unknown>, id = name): ToolExecutionRecord {
  return { id, name, args: {}, envelope: { status: "OK", data, evidenceRefs: [id], meta: { tool: name, latencyMs: 1 } } };
}

function chatOf(decide: ToolCallingChat["decide"]): ToolCallingChat {
  return { decide };
}

function toolsOf(handler: FarmerTools["call"]): FarmerTools {
  return { call: handler };
}

const location = record("resolve_location", {
  name: "Badulla",
  district: "Badulla",
  province: "Uva",
  source: "Survey Department of Sri Lanka administrative districts.",
});

const tomatoZone = record("get_crop_guidance", {
  blocks: [{
    id: "ev_tomato",
    source: "Department of Agriculture",
    text: "Tomato can be grown in almost all agro-climatic zones of Sri Lanka except the up-country wet zone.",
  }],
});

const carrotCool = record("search_rag", {
  blocks: [{ id: "ev_carrot", source: "Department of Agriculture", text: "Carrot is listed for cool conditions." }],
});

describe("claim provenance", () => {
  it("does not let a location record and a crop-zone sentence classify the place", () => {
    const units = unitsFromRecords([location, tomatoZone]);
    expect(units.find((unit) => unit.tool === "resolve_location")?.dimensions).toEqual(["location_identity", "administrative_boundary"]);
    expect(units.find((unit) => unit.tool === "resolve_location")?.authorityDomains).toEqual(["geography"]);
    expect(units.some((unit) => unit.dimensions.includes("agro_ecological_zone"))).toBe(false);

    const fused = reviewSentence("Badulla is in the up-country wet zone.", units, 0);
    expect(fused?.supportStatus).toBe("UNSUPPORTED");
    expect(fused?.evidenceIds).toEqual([]);

    const stated = reviewSentence("The tomato source says tomato is unsuitable in the up-country wet zone.", units, 1);
    expect(stated).toBeUndefined();

    const hedged = reviewSentence("I do not have evidence that Badulla is in the up-country wet zone.", units, 2);
    expect(hedged?.kind).toBe("POSSIBLE_INTERPRETATION");
    expect(hedged?.supportStatus).toBe("SUPPORTED");
  });

  it("accepts a zone only when one deterministic result states it", () => {
    const derived = record("resolve_agro_ecological_context", {
      name: "Badulla",
      zoneRelation: "Badulla coordinates are within zone WU3.",
      source: "Authoritative zone polygons",
    }, "zone_wu3");
    const review = reviewSentence("Badulla is within zone WU3.", unitsFromRecords([derived]), 0);
    expect(review?.supportStatus).toBe("SUPPORTED");
    expect(review?.kind).toBe("SUPPORTED_INFERENCE");
    expect(review?.evidenceIds).toEqual(["zone_wu3"]);
  });

  it("does not turn a price move and rainfall into a cause", () => {
    const units = unitsFromRecords([
      record("get_price_history", { direction: "up", modalPrice: 615 }),
      record("get_weather_data", { location: "Dambulla", condition: "rain", precipitationMm: 40 }),
    ]);
    const caused = reviewSentence("Rainfall caused the price increase.", units, 0);
    expect(caused?.supportStatus).toBe("UNSUPPORTED");
    const possible = reviewSentence("Rainfall is a possible contributor to the price.", units, 1);
    expect(possible?.supportStatus).toBe("UNSUPPORTED");

    const linked = record("search_rag", {
      blocks: [{ id: "ev_cause", source: "HARTI", text: "The bulletin says prices rose because of rainfall interrupting arrivals." }],
    });
    const allowed = reviewSentence("Rainfall caused the price increase.", unitsFromRecords([linked]), 2);
    expect(allowed?.supportStatus).toBe("SUPPORTED");
  });

  it("does not diagnose a virus from separate symptom notes", () => {
    const units = unitsFromRecords([
      record("search_rag", { blocks: [{ id: "ev_curl", text: "The leaves are curling.", source: "Department of Agriculture" }] }),
      record("search_rag", { blocks: [{ id: "ev_fly", text: "Whiteflies were seen under the leaf.", source: "Department of Agriculture" }] }, "flies"),
    ]);
    expect(reviewSentence("The crop has leaf curl virus.", units, 0)?.supportStatus).toBe("UNSUPPORTED");
    const confirmed = record("inspect_source", {
      blocks: [{ id: "ev_lab", source: "Department of Agriculture", text: "The lab confirmed leaf curl virus on this chilli sample." }],
    });
    expect(reviewSentence("The crop has leaf curl virus.", unitsFromRecords([confirmed]), 1)?.supportStatus).toBe("SUPPORTED");
  });

  it("does not turn a disease-specific recommendation into a bare instruction", () => {
    const units = unitsFromRecords([
      record("inspect_source", {
        blocks: [{ id: "ev_treat", source: "Department of Agriculture", text: "The recommended treatment for chilli leaf curl virus is imidacloprid." }],
      }),
    ]);
    expect(reviewSentence("Use imidacloprid.", units, 0)?.supportStatus).toBe("UNSUPPORTED");
    expect(reviewSentence("Use imidacloprid on chilli for leaf curl virus.", units, 1)?.supportStatus).toBe("SUPPORTED");
    expect(reviewSentence("If this is chilli leaf curl virus, the source recommends imidacloprid.", units, 2)?.kind).toBe("POSSIBLE_INTERPRETATION");
  });

  it("does not give Badulla the carrot note's climate or a market record's authority over zones", () => {
    const units = unitsFromRecords([
      location,
      carrotCool,
      record("get_current_price", { productName: "Tomato", marketName: "Dambulla", modalPrice: 615, authorityScore: 0.99 }),
    ]);
    expect(reviewSentence("Badulla has a cool climate.", units, 0)?.supportStatus).toBe("UNSUPPORTED");
    expect(reviewSentence("Badulla is in the up-country wet zone.", units, 1)?.supportStatus).toBe("UNSUPPORTED");
    expect(units.find((unit) => unit.tool === "get_current_price")?.authorityDomains).toEqual(["market_prices"]);
  });

  it("strips the fused Badulla zone sentence and keeps the source statement and the gap", async () => {
    const output = await runFarmerAgent(
      { message: "I live in Badulla. What vegetables should I grow?", language: "en", screen: { commodityName: "Tomato", marketName: "Dambulla" } },
      {
        chat: chatOf(async ({ messages }) => {
          const tools = messages.filter((message) => message.role === "tool");
          if (tools.length === 0) return { text: "", toolCalls: [{ id: "loc", name: "resolve_location", args: { query: "Badulla" } }] };
          const last = JSON.parse(tools[tools.length - 1].content) as ToolEnvelope;
          if (last.meta.tool === "resolve_location") {
            expect((last.data as { scope?: string[] }).scope).toEqual(["location_identity", "administrative_boundary"]);
            return { text: "", toolCalls: [{ id: "g", name: "get_crop_guidance", args: { query: "Badulla vegetables" } }] };
          }
          return {
            text: "Badulla is in the up-country wet zone. The tomato source says tomato is unsuitable in the up-country wet zone. I do not have evidence that your field is in that zone.",
            toolCalls: [],
          };
        }),
        tools: toolsOf(async (name) => {
          if (name === "resolve_location") return location.envelope;
          if (name === "get_crop_guidance") return tomatoZone.envelope;
          throw new Error(name);
        }),
      }
    );
    expect(output.response.type).toBe("answer");
    if (output.response.type !== "answer") return;
    expect(output.response.content).not.toMatch(/(^|\.\s+)Badulla is in the up-country wet zone/i);
    expect(output.response.content.toLowerCase()).toContain("unsuitable");
    expect(output.response.content.toLowerCase()).toContain("do not have evidence");
    expect(output.response.limitations.join(" ")).toMatch(/single record/);
    expect(output.response.content).not.toContain("615");
  });

  it("sends the model a shorter scoped block than the stored page text", async () => {
    const text = `Tomato is unsuitable in the up-country wet zone. ${"padding ".repeat(400)}`;
    const envelope: ToolEnvelope = {
      status: "OK",
      data: { blocks: [{ id: "ev_long", source: "Department of Agriculture", text }] },
      meta: { tool: "get_crop_guidance", latencyMs: 1 },
    };
    const full = JSON.stringify(envelope);
    const compact = compactToolContent("get_crop_guidance", envelope);
    expect(compact.length).toBeLessThan(full.length);
    expect(compact).toContain("crop_suitability");
    expect(compact).toContain("cultivation");
    const parsed = JSON.parse(compact) as { data: { blocks: Array<{ text: string }> } };
    expect(parsed.data.blocks[0].text.length).toBeLessThanOrEqual(420);
    const grounded = await groundAnswer("Badulla is in Uva Province.", [location], "en");
    expect(grounded.text).toContain("Uva");
  });

  it("keeps an administrative sentence that one location record states", async () => {
    const unit = unitsFromRecord(location)[0];
    expect(unit.text).toContain("Uva");
    expect(unit.dimensions).not.toContain("agro_ecological_zone");
    const grounded = await groundAnswer("Badulla is in Badulla District, Uva Province.", [location], "en");
    expect(grounded.text).toContain("Uva Province");
  });
});

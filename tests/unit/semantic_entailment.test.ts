import { afterEach, describe, expect, it } from "vitest";
import type { AtomicClaim } from "../../src/claims/atomic.js";
import {
  clearSemanticCacheForTests,
  resetSemanticUsage,
  semanticUsage,
  setSemanticClassifierForTests,
  verifySemanticClaim,
} from "../../src/claims/semantic.js";
import type { EvidenceUnit } from "../../src/graphs/farmer/evidence-scope.js";
import { groundAnswer } from "../../src/graphs/farmer/verify.js";
import type { ToolExecutionRecord } from "../../src/graphs/farmer/types.js";

const zone = "Tomato is unsuitable for the up-country wet zone.";

function claim(text: string): AtomicClaim {
  return { id: "c1", text, type: "OBSERVED_FACT", entities: [], evidenceIds: [], sentenceIndex: 0 };
}

function unit(text: string, id = "ev1"): EvidenceUnit {
  return {
    id,
    tool: "search_rag",
    text,
    entities: [],
    dimensions: ["crop_suitability"],
    geographicScope: [],
    authorityDomains: ["cultivation"],
  };
}

function record(id: string, text: string): ToolExecutionRecord {
  return {
    id,
    name: "search_rag",
    args: {},
    envelope: {
      status: "OK",
      data: { blocks: [{ id, text, source: "Department of Agriculture" }] },
      meta: { tool: "search_rag", latencyMs: 1 },
    },
  };
}

afterEach(() => {
  setSemanticClassifierForTests(undefined);
  clearSemanticCacheForTests();
  resetSemanticUsage();
});

describe("same-record semantic entailment", () => {
  it("accepts one paraphrase of one record and rejects the opposite polarity", async () => {
    setSemanticClassifierForTests(async (item, evidence) => {
      if (Array.isArray(evidence)) throw new Error("array");
      const same = evidence.text.includes("up-country wet zone") && /highland/.test(item.text) && /not suitable|unsuitable|නැත|இல்லை/.test(item.text);
      return { verdict: same ? "ENTAILED" : "NOT_ENTAILED", qualifiersPreserved: true };
    });
    const kept = await groundAnswer("Tomato is not suitable in the wet highland zone.", [record("ev1", zone)], "en");
    expect(kept.text.toLowerCase()).toContain("highland");
    const reversed = await groundAnswer("Tomato is suitable in the wet highland zone.", [record("ev1", zone)], "en");
    expect(reversed.text.toLowerCase()).not.toContain("highland");
  });

  it("rejects a treatment that drops the crop or the disease", async () => {
    const source = "Product X may be used for tomato blight.";
    const broad = await groundAnswer("Use Product X on crops.", [record("ev1", source)], "en");
    expect(broad.text.toLowerCase()).not.toContain("product x");
    const dropped = await groundAnswer("Use Product X.", [record("ev1", "Product X may be used for tomato blight if the leaves stay wet.")], "en");
    expect(dropped.text.toLowerCase()).not.toContain("product x");
  });

  it("does not turn co-occurrence into a cause or move a zone onto a town", async () => {
    const cause = await groundAnswer("Rainfall caused the tomato price to rise.", [record("ev1", "Rainfall increased. The tomato price increased.")], "en");
    expect(cause.text.toLowerCase()).not.toContain("caused");
    const moved = await groundAnswer("Tomato is unsuitable in Badulla.", [record("ev1", zone)], "en");
    expect(moved.text.toLowerCase()).not.toContain("badulla");
  });

  it("never sends two records into the semantic check", async () => {
    const seen: string[] = [];
    setSemanticClassifierForTests(async (_item, evidence) => {
      expect(Array.isArray(evidence)).toBe(false);
      seen.push(evidence.text);
      const fused = evidence.text.includes("Uva Province") && evidence.text.includes("unsuitable");
      return { verdict: fused ? "ENTAILED" : "NOT_ENTAILED", qualifiersPreserved: true };
    });
    const grounded = await groundAnswer("Badulla is in the up-country wet zone.", [
      record("loc", "Badulla is in Badulla District, Uva Province."),
      record("zone", zone),
    ], "en");
    expect(grounded.text).not.toMatch(/Badulla is in the up-country wet zone/i);
    expect(seen).toEqual([]);
    await expect(verifySemanticClaim(claim("Tomato is unsuitable in Badulla."), [unit(zone), unit("Badulla is in Uva Province.", "ev2")] as unknown as EvidenceUnit)).rejects.toThrow("SEMANTIC_VERIFIER_ONE_RECORD");
  });

  it("caches an identical claim and record pair", async () => {
    let calls = 0;
    setSemanticClassifierForTests(async () => {
      calls += 1;
      return { verdict: "ENTAILED", qualifiersPreserved: true };
    });
    const item = claim("Tomato is not suitable in the wet highland zone.");
    const evidence = unit(zone);
    await verifySemanticClaim(item, evidence);
    const again = await verifySemanticClaim(item, evidence);
    expect(calls).toBe(1);
    expect(again.cached).toBe(true);
    expect(semanticUsage().cacheHits).toBe(1);
  });

  it("keeps a Sinhala and a Tamil paraphrase of the same record", async () => {
    setSemanticClassifierForTests(async (item, evidence) => {
      const sinhala = evidence.text.includes("නුසුදුසු") && item.text.includes("නැත");
      const tamil = evidence.text.includes("பொருத்தமற்ற") && item.text.includes("இல்லை");
      return { verdict: sinhala || tamil ? "ENTAILED" : "NOT_ENTAILED", qualifiersPreserved: true };
    });
    const sinhala = await groundAnswer("තක්කාලි තෙත් උස්බිම් කලාපයේ සුදුසු නැත.", [record("si", "තක්කාලි උඩරට තෙත් කලාපයට නුසුදුසුය.")], "si");
    expect(sinhala.text).toContain("නැත");
    const tamil = await groundAnswer("தக்காளி ஈர மலை மண்டலத்தில் பொருத்தம் இல்லை.", [record("ta", "தக்காளி மேட்டு ஈர மண்டலத்துக்கு பொருத்தமற்றது.")], "ta");
    expect(tamil.text).toContain("இல்லை");
  });
});

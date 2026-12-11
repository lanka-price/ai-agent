import { describe, expect, it } from "vitest";
import { calculateRetrievalMetrics } from "../../src/evaluation/retrieval-metrics.js";

describe("retrieval evaluation metrics", () => {
  it("computes ranking, source, filter, and cross-source metrics", () => {
    const metrics = calculateRetrievalMetrics([{ expected: {
      id: "tomato-dambulla", expectedDocumentIds: ["doc_harti_tomato"], expectedSourceOrganizations: ["HARTI"], forbiddenDocumentIds: ["doc_rice"],
    }, results: [
      { documentId: "doc_rice", sourceOrganization: "Other", metadataFilterMatched: false },
      { documentId: "doc_harti_tomato", sourceOrganization: "HARTI", metadataFilterMatched: true },
    ] }]);
    expect(metrics.recallAt3).toBe(1);
    expect(metrics.precisionAt3).toBe(0.5);
    expect(metrics.mrr).toBe(0.5);
    expect(metrics.sourceHitRate).toBe(1);
    expect(metrics.metadataFilterAccuracy).toBe(0.5);
    expect(metrics.crossSourceConfusionRate).toBe(0.5);
  });
});

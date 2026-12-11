export interface RetrievalEvalCase {
  id: string;
  expectedDocumentIds: string[];
  expectedSourceOrganizations?: string[];
  forbiddenDocumentIds?: string[];
}

export interface RankedRetrieval {
  documentId: string;
  sourceOrganization?: string;
  metadataFilterMatched?: boolean;
}

export interface RetrievalMetrics {
  recallAt3: number;
  recallAt5: number;
  precisionAt3: number;
  mrr: number;
  sourceHitRate: number;
  metadataFilterAccuracy: number;
  crossSourceConfusionRate: number;
}

export function calculateRetrievalMetrics(cases: Array<{ expected: RetrievalEvalCase; results: RankedRetrieval[] }>): RetrievalMetrics {
  if (!cases.length) return { recallAt3: 0, recallAt5: 0, precisionAt3: 0, mrr: 0, sourceHitRate: 0, metadataFilterAccuracy: 0, crossSourceConfusionRate: 0 };
  const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const recall = (expected: string[], results: RankedRetrieval[], k: number) => {
    if (!expected.length) return 1;
    return new Set(results.slice(0, k).map((item) => item.documentId).filter((id) => expected.includes(id))).size / new Set(expected).size;
  };
  return {
    recallAt3: average(cases.map(({ expected, results }) => recall(expected.expectedDocumentIds, results, 3))),
    recallAt5: average(cases.map(({ expected, results }) => recall(expected.expectedDocumentIds, results, 5))),
    precisionAt3: average(cases.map(({ expected, results }) => results.slice(0, 3).filter((item) => expected.expectedDocumentIds.includes(item.documentId)).length / Math.min(3, Math.max(results.length, 1)))),
    mrr: average(cases.map(({ expected, results }) => { const rank = results.findIndex((item) => expected.expectedDocumentIds.includes(item.documentId)); return rank < 0 ? 0 : 1 / (rank + 1); })),
    sourceHitRate: average(cases.map(({ expected, results }) => expected.expectedSourceOrganizations?.length
      ? Number(results.some((item) => item.sourceOrganization && expected.expectedSourceOrganizations!.includes(item.sourceOrganization))) : 1)),
    metadataFilterAccuracy: average(cases.map(({ results }) => results.length ? results.filter((item) => item.metadataFilterMatched !== false).length / results.length : 0)),
    crossSourceConfusionRate: average(cases.map(({ expected, results }) => results.length
      ? results.filter((item) => expected.forbiddenDocumentIds?.includes(item.documentId)).length / results.length : 0)),
  };
}

import { createHash } from "node:crypto";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { EvidenceStore } from "../../evidence/store.js";
import { Evidence, EvidenceSchema, SourceDocument, SourceDocumentSchema } from "../../schemas/evidence.js";
import { MissingEvidence, ResearchObjective, ResearchTraceItem, SearchStrategy } from "../../schemas/research.js";
import { AuthorityRegistry, SearchDeduplicator } from "../../search/discovery/provider.js";
import { FetchEngine } from "../../search/fetch/engine.js";
import { HtmlCleaner } from "../../search/html/cleaner.js";
import { HtmlParserEngine } from "../../search/html/index.js";
import { RankedDocument } from "../../search/ranking/ranker.js";
import { searchAgriTool } from "../../tools/search/index.js";
import { agriRAGTool, type RAGEvidenceResult } from "../../tools/rag/index.js";
import { EvidenceEvaluator, SourceFollower } from "./evidence.js";
import { ResearchPlanner } from "./planner.js";

interface ResearchBudgets { maxIterations: number; maxQueries: number; maxSources: number; maxFollowLinks: number }

const DiscoveryAnnotation = Annotation.Root({
  query: Annotation<string>(), objective: Annotation<ResearchObjective>(), language: Annotation<"en" | "si" | "ta">(),
  crops: Annotation<string[]>(), locations: Annotation<string[]>(), missingEvidence: Annotation<MissingEvidence[]>(),
  strategy: Annotation<SearchStrategy>(), evidence: Annotation<Evidence[]>(), sources: Annotation<SourceDocument[]>(),
  rankedHits: Annotation<RankedDocument[]>(), pendingHits: Annotation<RankedDocument[]>(), followUrls: Annotation<string[]>(),
  iteration: Annotation<number>(), totalQueries: Annotation<number>(), followedLinks: Annotation<number>(),
  newEvidenceCount: Annotation<number>(), coverage: Annotation<number>(), stopReason: Annotation<string | undefined>(),
  trace: Annotation<ResearchTraceItem[]>(), budgets: Annotation<ResearchBudgets>(),
  next: Annotation<"discover_sources" | "follow_links" | "refine_query" | "synthesize">(),
});

function sourceId(url: string): string {
  return `src_${createHash("sha256").update(SearchDeduplicator.canonicalizeUrl(url)).digest("hex").slice(0, 24)}`;
}

function toSource(hit: RankedDocument): SourceDocument {
  const cleanText = HtmlCleaner.sanitizePromptDirectives(hit.parsedDoc.mainContent);
  const registry = AuthorityRegistry.getDomainInfo(new URL(hit.url).hostname);
  return SourceDocumentSchema.parse({
    id: sourceId(hit.url), url: hit.url,
    canonicalUrl: SearchDeduplicator.canonicalizeUrl(hit.parsedDoc.metadata.canonicalUrl || hit.url),
    title: hit.title, organization: hit.parsedDoc.metadata.organization || registry?.name || new URL(hit.url).hostname,
    publishedAt: hit.parsedDoc.metadata.publishedAt, retrievedAt: new Date(),
    language: hit.parsedDoc.metadata.language || "en", extractedText: cleanText,
    sourceType: registry?.category || "unknown", authorityScore: hit.features.authorityScore,
    freshnessStatus: hit.features.freshnessScore > 0.7 ? "fresh" : "aging",
  });
}

function sourceType(value: string | undefined): SourceDocument["sourceType"] {
  switch (value) {
    case "government":
    case "market_board":
    case "university":
    case "research_org":
    case "news":
      return value;
    default:
      return "unknown";
  }
}

function boundedScore(value: unknown, fallback: number): number {
  const score = typeof value === "number" ? value : Number(value);
  return Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : fallback;
}

function ragSource(result: RAGEvidenceResult): SourceDocument {
  const metadataLanguage = result.metadata.language;
  const extractedText = HtmlCleaner.sanitizePromptDirectives(result.text);
  const language = metadataLanguage === "si" || metadataLanguage === "ta" || metadataLanguage === "en"
    ? metadataLanguage
    : "en";
  return SourceDocumentSchema.parse({
    id: result.documentId,
    url: result.url,
    canonicalUrl: result.url,
    title: result.title || "Agricultural knowledge-base document",
    organization: result.sourceOrganization,
    publishedAt: result.publishedAt,
    retrievedAt: result.retrievedAt,
    language,
    extractedText,
    sourceType: sourceType(result.sourceType),
    authorityScore: boundedScore(result.metadata.authorityScore, 0.5),
    freshnessStatus: "unknown",
    pageNumbers: typeof result.metadata.pageNumber === "number" &&
      Number.isInteger(result.metadata.pageNumber) && result.metadata.pageNumber > 0
      ? [result.metadata.pageNumber]
      : undefined,
    storageObjectPath: typeof result.metadata.storageObjectPath === "string" ? result.metadata.storageObjectPath : undefined,
  });
}

export class ResearchDiscoveryLangGraph {
  private readonly planner = new ResearchPlanner();
  private readonly fetcher = new FetchEngine();
  private readonly parser = new HtmlParserEngine();
  private readonly graph = this.build();

  private build() {
    return new StateGraph(DiscoveryAnnotation)
      .addNode("plan_research", async (state) => ({
        strategy: state.strategy ?? this.planner.generateStrategy(state.objective, state.missingEvidence, state.language),
        trace: [...state.trace, { iteration: state.iteration, action: "PLAN_RESEARCH", description: "Generated targeted searches from unresolved evidence gaps.", timestamp: new Date() }],
      }))
      .addNode("discover_sources", async (state) => {
        const queries = this.planner.generateQueries(state.query, state.objective, state.strategy,
          state.missingEvidence, state.iteration, { crops: state.crops, locations: state.locations }, state.language)
          .slice(0, Math.max(0, state.budgets.maxQueries - state.totalQueries));
        const retrievalWarnings: string[] = [];
        const externalSearchWarnings: string[] = [];
        const batches = await Promise.all(queries.map(async (query) => {
          const [hits, knowledgeBase] = await Promise.all([
            searchAgriTool.execute({ query: query.queryText, maxResults: 4, targetCrops: state.crops, targetLocations: state.locations })
              .catch(() => {
                externalSearchWarnings.push("External web discovery failed.");
                return [];
              }),
            agriRAGTool.retrieve({
              query: query.queryText,
              commodities: state.crops.length ? state.crops : undefined,
              language: state.language,
              topK: 3,
            }).catch((error) => {
              const detail = error instanceof Error ? error.message : String(error);
              retrievalWarnings.push(`Supabase hybrid retrieval failed: ${detail.slice(0, 180)}`);
              return [];
            }),
          ]);
          return { hits, knowledgeBase };
        }));
        const hits = batches.flatMap((batch) => batch.hits);
        const knowledgeBaseHits = [...new Map(batches.flatMap((batch) => batch.knowledgeBase)
          .map((result) => [result.evidenceId, result])).values()]
          .slice(0, Math.max(0, state.budgets.maxSources - state.sources.length));
        const sources = [...state.sources];
        const evidence = [...state.evidence];
        for (const hit of knowledgeBaseHits) {
          const source = ragSource(hit);
          const existingSource = sources.find((item) => item.id === source.id);
          if (!existingSource) sources.push(source);
          else if (source.pageNumbers?.length) {
            existingSource.pageNumbers = [...new Set([...(existingSource.pageNumbers ?? []), ...source.pageNumbers])].sort((a, b) => a - b);
          }
          if (!evidence.some((item) => item.id === hit.evidenceId)) {
            evidence.push(EvidenceSchema.parse({
              id: hit.evidenceId,
              type: "rag",
              claimText: HtmlCleaner.sanitizePromptDirectives(hit.text),
              sourceId: hit.chunkId,
              sourceUrl: hit.url,
              sourceTitle: hit.title,
              relevance: boundedScore(hit.relevance, 0.5),
              authority: boundedScore(hit.metadata.authorityScore, 0.5),
              freshness: 0.5,
              publishedAt: hit.publishedAt,
              retrievedAt: hit.retrievedAt,
              metadata: {
                ...hit.metadata,
                documentId: hit.documentId,
                chunkId: hit.chunkId,
                sourceOrganization: hit.sourceOrganization,
              },
            }));
          }
        }
        const known = new Set(state.rankedHits.map((hit) => SearchDeduplicator.canonicalizeUrl(hit.url)));
        const pendingHits = SearchDeduplicator.deduplicateHits(hits).filter((hit) => !known.has(SearchDeduplicator.canonicalizeUrl(hit.url)))
          .slice(0, Math.max(0, state.budgets.maxSources - sources.length));
        return {
          pendingHits, sources, evidence, totalQueries: state.totalQueries + queries.length,
          trace: [...state.trace, {
            iteration: state.iteration,
            action: state.iteration === 1 ? "DISCOVER_SOURCES" : "REFINE_QUERY",
            description: `Executed ${queries.length} targeted web and knowledge-base searches; retrieved ${knowledgeBaseHits.length} corpus passages and ${pendingHits.length} new web sources.`,
            details: {
              queries: queries.map((query) => query.queryText),
              knowledgeBasePassages: knowledgeBaseHits.length,
              retrievalWarnings,
              externalSearchWarnings,
            },
            timestamp: new Date(),
          }],
        };
      })
      .addNode("extract_evidence", async (state) => {
        const sources = [...state.sources];
        const evidence = [...state.evidence];
        const followUrls: string[] = [];
        for (const hit of state.pendingHits) {
          const source = toSource(hit);
          if (!sources.some((item) => SearchDeduplicator.canonicalizeUrl(item.url) === SearchDeduplicator.canonicalizeUrl(source.url))) {
            sources.push(source);
            evidence.push(EvidenceStore.fromWebSource(source, source.extractedText.slice(0, 2_000)));
          }
          if (hit.features.authorityScore >= 0.9) {
            followUrls.push(...SourceFollower.findFollowableLinks(hit.parsedDoc, state.missingEvidence.map((item) => item.concept), 2));
          }
        }
        return {
          sources, evidence, rankedHits: [...state.rankedHits, ...state.pendingHits],
          newEvidenceCount: state.pendingHits.length,
          followUrls: [...new Set(followUrls)].slice(0, Math.max(0, state.budgets.maxFollowLinks - state.followedLinks)),
        };
      })
      .addNode("follow_links", async (state) => {
        const sources = [...state.sources];
        const evidence = [...state.evidence];
        const fetchWarnings: string[] = [];
        let followed = 0;
        for (const url of state.followUrls) {
          try {
            const fetched = await this.fetcher.fetch(url, { timeoutMs: 8_000, maxRetries: 1 });
            if (!fetched.isExtractable || !fetched.html || fetched.statusCode !== 200) {
              fetchWarnings.push("A bounded official-source follow-up could not be extracted.");
              continue;
            }
            const parsedDoc = this.parser.parse(fetched.html, fetched.finalUrl);
            const registry = AuthorityRegistry.getDomainInfo(new URL(fetched.finalUrl).hostname);
            const hit: RankedDocument = {
              url: fetched.finalUrl, title: parsedDoc.metadata.title, snippet: parsedDoc.mainContent.slice(0, 200),
              totalScore: registry?.baseAuthority ?? 0.5, parsedDoc,
              features: { textRelevance: 0, titleMatch: 0, cropMatch: 0, locationMatch: 0,
                freshnessScore: parsedDoc.metadata.publishedAt ? 0.8 : 0.5, authorityScore: registry?.baseAuthority ?? 0.5 },
            };
            const source = toSource(hit);
            if (!sources.some((item) => SearchDeduplicator.canonicalizeUrl(item.url) === SearchDeduplicator.canonicalizeUrl(source.url))) {
              sources.push(source);
              evidence.push(EvidenceStore.fromWebSource(source, source.extractedText.slice(0, 2_000)));
              followed++;
            }
          } catch {
            fetchWarnings.push("A bounded official-source follow-up fetch failed.");
          }
        }
        return { sources, evidence, followedLinks: state.followedLinks + followed, followUrls: [],
          newEvidenceCount: state.newEvidenceCount + followed,
          trace: [...state.trace, {
            iteration: state.iteration,
            action: "FOLLOW_LINKS",
            description: `Fetched and extracted ${followed} bounded follow-up links.`,
            details: { fetchWarnings },
            timestamp: new Date(),
          }] };
      })
      .addNode("evaluate_evidence", async (state) => {
        const result = EvidenceEvaluator.updateMissingEvidenceStatus(state.missingEvidence, state.evidence);
        return { missingEvidence: result.updatedMissing, coverage: result.coverageRatio };
      })
      .addNode("decision", async (state) => {
        let next: typeof DiscoveryAnnotation.State["next"] = "refine_query";
        let stopReason = state.stopReason;
        if (state.coverage >= 0.85 || state.missingEvidence.every((item) => item.status === "resolved")) {
          next = "synthesize"; stopReason = "All critical missing evidence resolved.";
        } else if (state.followUrls.length && state.followedLinks < state.budgets.maxFollowLinks) next = "follow_links";
        else if (state.newEvidenceCount === 0) { next = "synthesize"; stopReason = "No additional reliable sources found across search iterations."; }
        else if (state.iteration >= state.budgets.maxIterations || state.totalQueries >= state.budgets.maxQueries || state.rankedHits.length >= state.budgets.maxSources) {
          next = "synthesize"; stopReason = "Research budget exhausted.";
        }
        return { next, stopReason };
      })
      .addNode("refine_query", async (state) => ({ iteration: state.iteration + 1, pendingHits: [], newEvidenceCount: 0 }))
      .addNode("synthesize", async (state) => ({ stopReason: state.stopReason ?? "Research completed.",
        trace: [...state.trace, { iteration: state.iteration, action: "SYNTHESIZE", description: state.stopReason ?? "Research completed.", timestamp: new Date() }] }))
      .addEdge(START, "plan_research")
      .addEdge("plan_research", "discover_sources")
      .addEdge("discover_sources", "extract_evidence")
      .addEdge("extract_evidence", "evaluate_evidence")
      .addEdge("follow_links", "evaluate_evidence")
      .addEdge("evaluate_evidence", "decision")
      .addConditionalEdges("decision", (state) => state.next, {
        discover_sources: "discover_sources", follow_links: "follow_links", refine_query: "refine_query", synthesize: "synthesize",
      })
      .addEdge("refine_query", "plan_research")
      .addEdge("synthesize", END)
      .compile();
  }

  public async run(input: {
    query: string; objective: ResearchObjective; language: "en" | "si" | "ta"; crops: string[]; locations: string[];
    missingEvidence: MissingEvidence[]; evidence: Evidence[]; sources: SourceDocument[]; budgets: ResearchBudgets;
  }) {
    return this.graph.invoke({ ...input, iteration: 1, totalQueries: 0, followedLinks: 0, rankedHits: [], pendingHits: [],
      followUrls: [], newEvidenceCount: 1, coverage: 0, trace: [], next: "discover_sources" });
  }
}

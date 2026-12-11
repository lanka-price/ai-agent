import { createHash } from "node:crypto";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { EvidenceStore } from "../../evidence/store.js";
import { Evidence, SourceDocument, SourceDocumentSchema } from "../../schemas/evidence.js";
import { MissingEvidence, ResearchObjective, ResearchTraceItem, SearchStrategy } from "../../schemas/research.js";
import { AuthorityRegistry, SearchDeduplicator } from "../../search/discovery/provider.js";
import { FetchEngine } from "../../search/fetch/engine.js";
import { HtmlCleaner } from "../../search/html/cleaner.js";
import { HtmlParserEngine } from "../../search/html/index.js";
import { RankedDocument } from "../../search/ranking/ranker.js";
import { searchAgriTool } from "../../tools/search/index.js";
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
        const hits: RankedDocument[] = [];
        for (const query of queries) {
          hits.push(...await searchAgriTool.execute({ query: query.queryText, maxResults: 4, targetCrops: state.crops, targetLocations: state.locations }));
        }
        const known = new Set(state.rankedHits.map((hit) => SearchDeduplicator.canonicalizeUrl(hit.url)));
        const pendingHits = SearchDeduplicator.deduplicateHits(hits).filter((hit) => !known.has(SearchDeduplicator.canonicalizeUrl(hit.url)))
          .slice(0, Math.max(0, state.budgets.maxSources - state.rankedHits.length));
        return {
          pendingHits, totalQueries: state.totalQueries + queries.length,
          trace: [...state.trace, { iteration: state.iteration, action: state.iteration === 1 ? "DISCOVER_SOURCES" : "REFINE_QUERY",
            description: `Executed ${queries.length} targeted searches and fetched ${pendingHits.length} new sources.`,
            details: { queries: queries.map((query) => query.queryText) }, timestamp: new Date() }],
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
        let followed = 0;
        for (const url of state.followUrls) {
          const fetched = await this.fetcher.fetch(url, { timeoutMs: 8_000, maxRetries: 1 });
          if (!fetched.isExtractable || !fetched.html || fetched.statusCode !== 200) continue;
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
        }
        return { sources, evidence, followedLinks: state.followedLinks + followed, followUrls: [],
          newEvidenceCount: state.newEvidenceCount + followed,
          trace: [...state.trace, { iteration: state.iteration, action: "FOLLOW_LINKS", description: `Fetched and extracted ${followed} bounded follow-up links.`, timestamp: new Date() }] };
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

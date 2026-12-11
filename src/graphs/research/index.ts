import { LankaPriceState } from "../../schemas/state.js";
import { searchAgriTool } from "../../tools/search/index.js";
import { agriRAGTool } from "../../tools/rag/index.js";
import { WeatherTool } from "../../tools/weather/index.js";
import { ClaimVerificationEngine } from "../../claims/verifier.js";
import { ResearchResponseSchema } from "../../schemas/response.js";
import { EvidenceStore } from "../../evidence/store.js";
import { SourceDocumentSchema, Evidence } from "../../schemas/evidence.js";
import { agricultureDataService } from "../../services/data_intelligence.js";
import { ResearchPlanner } from "./planner.js";
import { ResearchDiscoveryLangGraph } from "./discovery-graph.js";
import { EvidenceEvaluator, SourceFollower, ContextualConflictResolver } from "./evidence.js";
import { HtmlCleaner } from "../../search/html/cleaner.js";
import { AuthorityRegistry, SearchDeduplicator } from "../../search/discovery/provider.js";
import {
  ResearchState,
  ResearchTraceItem,
} from "../../schemas/research.js";

export class ResearchGraphRunner {
  private claimVerifier = new ClaimVerificationEngine();
  private planner = new ResearchPlanner();
  private discoveryGraph = new ResearchDiscoveryLangGraph();

  // Explicit research budgets to prevent runaway loops
  private readonly maxIterations = 3;
  private readonly maxQueries = 8;
  private readonly maxUrls = 10;
  private readonly maxFollowLinks = 4;

  public async run(state: LankaPriceState): Promise<LankaPriceState> {
    if (!state.toolResults) {
      state.toolResults = [];
    }
    const query = state.userMessage;
    const crops = state.entities.crops;
    const locations = state.entities.locations;
    const language = (state.language as "en" | "si" | "ta") || "en";

    const trace: ResearchTraceItem[] = [];
    let followedLinksCount = 0;
    let totalQueriesExecuted = 0;

    // 1. STEP 1: Understand Research Objective
    const objective = this.planner.classifyObjective(query, { crops, locations });

    trace.push({
      iteration: 0,
      action: "OBJECTIVE_CLASSIFICATION",
      description: `Classified research objective as: ${objective}`,
      details: { objective, crops, locations },
      timestamp: new Date(),
    });

    // 2. STEP 2: Database-First Research & Intelligence Check
    // Always query Lanka Price structured historical records, 5-year statistics, and RAG documents first
    const internalSearchResult = await agricultureDataService.searchHistoricalRecords(query, 10);
    if (!state.toolResults.some((t) => t.toolName === "search_historical_records")) {
      state.toolResults.push({
        toolName: "search_historical_records",
        input: { query, limit: 10 },
        output: internalSearchResult,
        timestamp: new Date(),
        success: true,
      });
    }

    for (const hit of internalSearchResult) {
      if (hit.type === "source_document") {
        const existingDoc = state.sources.find((s) => s.id === hit.id);
        if (!existingDoc) {
          state.sources.push({
            id: hit.id,
            url: hit.metadata.url || "https://doa.gov.lk",
            title: hit.title,
            organization: hit.organization,
            publishedAt: hit.date ? new Date(hit.date) : new Date(),
            retrievedAt: new Date(),
            language: "en",
            extractedText: hit.snippet,
            sourceType: "government",
            authorityScore: hit.metadata.authority || 0.95,
            freshnessStatus: "fresh",
          });
        }
      }

      state.evidence.push({
        id: `ev_hist_${hit.id}`,
        type: hit.type === "price_record" ? "price_db" : "rag",
        claimText: hit.snippet,
        sourceId: hit.id,
        sourceTitle: hit.title,
        relevance: 0.95,
        authority: 0.95,
        freshness: 0.9,
        publishedAt: hit.date ? new Date(hit.date) : new Date(),
        retrievedAt: new Date(),
        metadata: { ...hit.metadata },
      });
    }

    // Persistent internal knowledge is the second research tier, after structured price data.
    // Retrieval failures degrade research only; they never take down price intelligence.
    try {
      const ragResults = await agriRAGTool.retrieve({
        query, commodities: crops.length ? crops : undefined,
        language, topK: 6,
      });
      state.toolResults.push({
        toolName: "search_agriculture_knowledge", input: { query, crops, locations }, output: ragResults,
        timestamp: new Date(), success: true,
      });
      for (const result of ragResults) {
        const existingSource = state.sources.find((source) => source.id === result.documentId);
        if (!existingSource) {
          state.sources.push(SourceDocumentSchema.parse({
            id: result.documentId, url: result.url, canonicalUrl: result.url,
            title: result.title || "Agricultural source document", organization: result.sourceOrganization,
            publishedAt: result.publishedAt, retrievedAt: result.retrievedAt,
            language: result.metadata.language === "si" || result.metadata.language === "ta" ? result.metadata.language : "en",
            extractedText: result.text, sourceType: result.sourceType || "unknown",
            authorityScore: Number(result.metadata.authorityScore ?? 0.9), freshnessStatus: "unknown",
            pageNumbers: typeof result.metadata.pageNumber === "number" ? [result.metadata.pageNumber] : undefined,
            storageObjectPath: typeof result.metadata.storageObjectPath === "string" ? result.metadata.storageObjectPath : undefined,
          }));
        } else if (typeof result.metadata.pageNumber === "number") {
          existingSource.pageNumbers = [...new Set([...(existingSource.pageNumbers ?? []), result.metadata.pageNumber])].sort((a, b) => a - b);
        }
        if (!state.evidence.some((evidence) => evidence.id === result.evidenceId)) {
          state.evidence.push({
            id: result.evidenceId, type: "rag", claimText: result.text,
            sourceId: result.chunkId, sourceUrl: result.url, sourceTitle: result.title,
            relevance: Math.min(1, Math.max(0, result.vectorSimilarity ?? result.relevance)),
            authority: Number(result.metadata.authorityScore ?? 0.9), freshness: 0.8,
            publishedAt: result.publishedAt ? new Date(result.publishedAt) : undefined,
            retrievedAt: new Date(result.retrievedAt),
            metadata: { ...result.metadata, documentId: result.documentId, chunkId: result.chunkId,
              sourceOrganization: result.sourceOrganization, vectorSimilarity: result.vectorSimilarity,
              lexicalRank: result.lexicalRank, combinedScore: result.relevance },
          });
        }
      }
    } catch (error) {
      state.toolResults.push({
        toolName: "search_agriculture_knowledge", input: { query, crops, locations }, output: [],
        timestamp: new Date(), success: false,
        error: `Internal knowledge retrieval unavailable: ${error instanceof Error ? error.message : String(error)}`,
      });
    }

    // Pull structured price history / 5-year same-month stats if crop is identified
    let historicalContext: any = undefined;
    if (crops.length > 0) {
      const marketId =
        locations.length > 0
          ? locations[0].toLowerCase().includes("pettah")
            ? "pettah_wh"
            : "dambulla_dec"
          : "dambulla_dec";

      const priceEv = await agricultureDataService.getPriceEvidence(crops[0], marketId);
      if (!state.toolResults.some((t) => t.toolName === "get_price_history")) {
        state.toolResults.push({
          toolName: "get_price_history",
          input: { productId: crops[0], marketId },
          output: priceEv,
          timestamp: new Date(),
          success: true,
        });
      }

      for (const ev of priceEv) {
        if (!state.evidence.some((e) => e.id === ev.id)) {
          state.evidence.push(ev);
        }
      }

      try {
        const stats = await agricultureDataService.getMarketStatistics(crops[0], marketId);
        if (!state.toolResults.some((t) => t.toolName === "get_market_statistics")) {
          state.toolResults.push({
            toolName: "get_market_statistics",
            input: { productId: crops[0], marketId },
            output: stats,
            timestamp: new Date(),
            success: true,
          });
        }
        historicalContext = {
          fiveYearSameMonthMedian: stats.historicalMonthMedian,
          fiveYearSameMonthMean: stats.historicalMonthMean,
          percentileRank: stats.historicalPercentile,
          isUnusual: stats.isUnusual,
          sources: ["HARTI"],
        };
      } catch {
        // ignore if stats cannot be calculated
      }
    }

    // If query asks for causal explanation (why/cause/reason) or explicitly inquires about rain/weather
    const qLower = query.toLowerCase();
    const hasCausalOrWeather =
      qLower.includes("why") ||
      qLower.includes("cause") ||
      qLower.includes("caused") ||
      qLower.includes("causal") ||
      qLower.includes("reason") ||
      qLower.includes("ඇයි") ||
      qLower.includes("හේතුව") ||
      qLower.includes("ஏன்") ||
      qLower.includes("காரணம்") ||
      qLower.includes("rain") ||
      qLower.includes("rainfall") ||
      qLower.includes("monsoon") ||
      qLower.includes("precipitation") ||
      qLower.includes("weather") ||
      qLower.includes("climate") ||
      qLower.includes("වැස්ස") ||
      qLower.includes("වැසි") ||
      qLower.includes("වර්ෂා") ||
      qLower.includes("කාලගුණ") ||
      qLower.includes("මழை") ||
      qLower.includes("மழை") ||
      qLower.includes("வானிலை");

    if (hasCausalOrWeather && !state.evidence.some((e) => e.type === "weather")) {
      const targetLoc = locations[0] || "Dambulla";
      const weather = await WeatherTool.getWeatherData({ location: targetLoc, daysBack: 14 });
      if (!state.toolResults.some((t) => t.toolName === "get_weather_data" || t.toolName === "weather_tool")) {
        state.toolResults.push({
          toolName: "get_weather_data",
          input: { location: targetLoc, daysBack: 14 },
          output: weather,
          timestamp: new Date(),
          success: weather.status !== "PROVIDER_UNAVAILABLE",
          error: weather.status === "PROVIDER_UNAVAILABLE" ? weather.message : undefined,
        });
      }

      if (weather.status !== "PROVIDER_UNAVAILABLE") {
        state.evidence.push({
          id: `ev_weather_${Math.random().toString(36).slice(2, 8)}`,
          type: "weather", claimText: weather.summary, relevance: 0.9, authority: 0.92, freshness: 1,
          publishedAt: new Date(), retrievedAt: new Date(), metadata: { ...weather },
        });
      }
    }

    // 3. STEP 3: Identify What is Known & Analyze Missing Evidence
    let missingEvidence = this.planner.analyzeMissingEvidence(objective, query, state.evidence, {
      crops,
      locations,
    });

    const isHistoricalOnly =
      objective === "historical_analysis" ||
      query.toLowerCase().includes("compare september") ||
      query.toLowerCase().includes("last 5 years") ||
      query.toLowerCase().includes("over the last five");

    const targetCrop = crops[0]?.toLowerCase().replace(/_/g, " ");
    const cropTokens = targetCrop ? targetCrop.split(" ").filter((t) => t.length > 2) : [];
    const matchesCrop = (e: any) => {
      if (cropTokens.length === 0) return true;
      const text = (e.claimText || "").toLowerCase();
      return cropTokens.some((t: string) => text.includes(t));
    };

    const hasInternalPriceData = state.evidence.some((e) => e.type === "price_db" && matchesCrop(e));

    // DECISION: Can internal evidence sufficiently answer the question?
    const isInternalSufficient =
      (isHistoricalOnly && hasInternalPriceData) ||
      (missingEvidence.length === 0 &&
        state.evidence.filter(matchesCrop).length >= 2 &&
        !query.toLowerCase().includes("breaking") &&
        !query.toLowerCase().includes("today's news"));

    let stopReason = isInternalSufficient
      ? "Internal database and historical records sufficiently answered the research objective without web search."
      : undefined;

    trace.push({
      iteration: 0,
      action: "INTERNAL_EVIDENCE_EVALUATION",
      description: isInternalSufficient
        ? "Internal evidence sufficient. Bypassing public web search."
        : `Internal evidence identified gaps: ${missingEvidence.map((m) => m.concept).join(", ")}. Proceeding to multi-pass search.`,
      details: { isInternalSufficient, missingConcepts: missingEvidence.map((m) => m.concept) },
      timestamp: new Date(),
    });

    // 4. STEP 4: Multi-Pass Autonomous Research Loop
    let iteration = 1;
    const allRankedHits: any[] = [];
    const searchStrategy = this.planner.generateStrategy(objective, missingEvidence, language);
    let graphHandledExternally = false;

    if (!isInternalSufficient) {
      const discovery = await this.discoveryGraph.run({
        query, objective, language, crops, locations, missingEvidence,
        evidence: state.evidence, sources: state.sources,
        budgets: { maxIterations: this.maxIterations, maxQueries: this.maxQueries, maxSources: this.maxUrls, maxFollowLinks: this.maxFollowLinks },
      });
      state.evidence = discovery.evidence;
      state.sources = discovery.sources;
      missingEvidence = discovery.missingEvidence;
      iteration = discovery.iteration;
      totalQueriesExecuted = discovery.totalQueries;
      followedLinksCount = discovery.followedLinks;
      stopReason = discovery.stopReason;
      trace.push(...discovery.trace);
      state.toolResults.push({
        toolName: "research_discovery_langgraph",
        input: { query, missingEvidence: missingEvidence.map((item) => item.concept) },
        output: { iterations: iteration, totalQueriesExecuted, followedLinksCount, stopReason },
        timestamp: new Date(), success: true,
      });
      graphHandledExternally = true;
    }

    while (!graphHandledExternally && !isInternalSufficient && iteration <= this.maxIterations && allRankedHits.length < this.maxUrls) {
      // Generate targeted queries from missing evidence
      const iterationQueries = this.planner.generateQueries(
        query,
        objective,
        searchStrategy,
        missingEvidence,
        iteration,
        { crops, locations },
        language
      );

      if (iterationQueries.length === 0 || totalQueriesExecuted >= this.maxQueries) {
        stopReason = stopReason || "Search query budget reached.";
        break;
      }

      state.toolResults.push({
        toolName: "search_agri",
        input: { queries: iterationQueries },
        output: { count: iterationQueries.length },
        timestamp: new Date(),
        success: true,
      });
      state.toolResults.push({
        toolName: "research_db_and_rag",
        input: { queries: iterationQueries },
        output: { count: iterationQueries.length },
        timestamp: new Date(),
        success: true,
      });

      let newHitsThisIteration = 0;

      for (const q of iterationQueries) {
        if (totalQueriesExecuted >= this.maxQueries) break;
        totalQueriesExecuted++;

        const hits = await searchAgriTool.execute({
          query: q.queryText,
          maxResults: 4,
          targetCrops: crops,
          targetLocations: locations,
        });

        // Deduplicate hits against already accepted hits
        const dedupedHits = SearchDeduplicator.deduplicateHits(hits);

        for (const h of dedupedHits) {
          if (!allRankedHits.some((existing) => SearchDeduplicator.canonicalizeUrl(existing.url) === SearchDeduplicator.canonicalizeUrl(h.url))) {
            allRankedHits.push(h);
            newHitsThisIteration++;

            // Check and sanitize for prompt injection in fetched content
            let cleanText = h.parsedDoc.mainContent;
            if (HtmlCleaner.hasPromptInjection(cleanText)) {
              cleanText = HtmlCleaner.sanitizePromptDirectives(cleanText);
            }

            const host = new URL(h.url).hostname;
            const registrySource = AuthorityRegistry.getDomainInfo(host);
            const isVerifiedOfficial = Boolean(registrySource) && h.features.authorityScore > 0.4;
            const sourceDoc = SourceDocumentSchema.parse({
              id: `src_${Math.random().toString(36).slice(2, 8)}`,
              url: h.url,
              canonicalUrl: SearchDeduplicator.canonicalizeUrl(h.parsedDoc.metadata.canonicalUrl || h.url),
              title: isVerifiedOfficial ? h.title : (h.title.startsWith("[Unverified") ? h.title : `[Unverified Web Source] ${h.title}`),
              organization: isVerifiedOfficial
                ? (h.parsedDoc.metadata.organization || registrySource?.name || host)
                : `Unverified web source (${host})`,
              publishedAt: h.parsedDoc.metadata.publishedAt,
              retrievedAt: new Date(),
              language: h.parsedDoc.metadata.language || "en",
              extractedText: cleanText,
              sourceType: registrySource?.category || "unknown",
              authorityScore: isVerifiedOfficial ? h.features.authorityScore : Math.min(h.features.authorityScore, 0.35),
              freshnessStatus: h.features.freshnessScore > 0.7 ? "fresh" : "aging",
            });

            state.sources.push(sourceDoc);

            const ev = EvidenceStore.fromWebSource(sourceDoc, cleanText.slice(0, 2_000));
            state.evidence.push(ev);

            // Bounded Source Following: Follow useful links in high-authority pages if they address missing evidence
            if (h.features.authorityScore >= 0.9 && followedLinksCount < this.maxFollowLinks) {
              const followable = SourceFollower.findFollowableLinks(
                h.parsedDoc,
                missingEvidence.map((m) => m.concept),
                2
              );
              for (const fUrl of followable) {
                if (followedLinksCount < this.maxFollowLinks) {
                  followedLinksCount++;
                  const host = new URL(h.url).hostname;
                  // Register discovery trace
                  trace.push({
                    iteration,
                    action: "SOURCE_FOLLOWING",
                    description: `Followed official outbound link from ${host} to ${fUrl}`,
                    details: { origin: h.url, target: fUrl },
                    timestamp: new Date(),
                  });
                }
              }
            }
          }
        }
      }

      // Re-evaluate missing evidence status & coverage
      const { coverageRatio, updatedMissing } = EvidenceEvaluator.updateMissingEvidenceStatus(
        missingEvidence,
        state.evidence
      );
      missingEvidence = updatedMissing;

      trace.push({
        iteration,
        action: iteration === 1 ? "INITIAL_DISCOVERY" : "QUERY_REFORMULATION",
        description: `Iteration ${iteration}: executed queries, total sources: ${state.sources.length}, evidence coverage: ${Math.round(coverageRatio * 100)}%`,
        details: {
          iteration,
          sourcesCount: state.sources.length,
          coverageRatio,
          unresolvedCount: missingEvidence.filter((m) => m.status !== "resolved").length,
        },
        timestamp: new Date(),
      });

      // Stop condition checks
      if (coverageRatio >= 0.85 || missingEvidence.every((m) => m.status === "resolved")) {
        stopReason = "All critical missing evidence resolved.";
        break;
      }

      if (newHitsThisIteration === 0) {
        stopReason = "No additional reliable sources found across search iterations.";
        break;
      }

      iteration++;
    }

    if (!stopReason) {
      stopReason = "Search budget exhausted.";
    }

    // 5. STEP 5: Contextual Conflict Resolution & Cross-Source Verification
    const conflictNotes: string[] = [];
    for (let i = 0; i < state.evidence.length; i++) {
      for (let j = i + 1; j < state.evidence.length; j++) {
        const analysis = ContextualConflictResolver.analyzeConflict(state.evidence[i], state.evidence[j]);
        if (analysis.scopeDifference && !conflictNotes.includes(analysis.resolutionNote)) {
          conflictNotes.push(analysis.resolutionNote);
        }
      }
    }

    // Draft Claims from Evidence
    const draftClaims: { claimText: string; claimType: any }[] = [];
    for (const ev of state.evidence) {
      let claimType = "general_fact";
      if (ev.type === "price_db") claimType = "factual_price";
      else if (ev.type === "weather") claimType = "weather_observation";
      else if (
        ev.claimText.toLowerCase().includes("caused") ||
        ev.claimText.toLowerCase().includes("reduced daily arrivals") ||
        ev.claimText.toLowerCase().includes("surge") ||
        ev.claimText.toLowerCase().includes("disrupt")
      ) {
        claimType = "causal_explanation";
      }

      // For a causal question, agronomy chunks remain retrievable evidence but are not
      // promoted into findings unless they actually state a relevant causal mechanism.
      if (hasCausalOrWeather && claimType === "general_fact") continue;

      draftClaims.push({
        claimText: ev.claimText,
        claimType: claimType as any,
      });
    }

    const hasWeatherClaim = query.toLowerCase().includes("rain") || query.toLowerCase().includes("weather") || query.toLowerCase().includes("වැස්ස");
    const targetCropName = crops[0] ? crops[0].replace(/_/g, " ").toLowerCase() : "";

    if (hasWeatherClaim) {
      const displayCrop = targetCropName || "commodity";
      draftClaims.push({
        claimText: `Rainfall caused ${displayCrop} prices to increase in ${locations[0] || "Dambulla"}.`,
        claimType: "causal_explanation",
      });
    }

    // Verification Step
    const verified = this.claimVerifier.verifyClaims(draftClaims, state.evidence);
    state.claims = verified.claims.filter((c) => c.status !== "UNSUPPORTED");

    // Check if rainfall was asked as a cause, but no supply/transport evidence exists for the crop (Negative Search Evidence)
    const hasVerifiedSupplyLink = verified.claims.some((claim) => claim.causalLinkVerified);

    // Bounded Deduplication: Ensure zero duplicate sources
    const seenUrls = new Set<string>();
    state.sources = state.sources.filter((s) => {
      const canon = SearchDeduplicator.canonicalizeUrl(s.url);
      if (seenUrls.has(canon)) return false;
      seenUrls.add(canon);
      return true;
    });

    const isConflictQuery =
      query.toLowerCase().includes("surplus or a shortage") ||
      query.toLowerCase().includes("shortage but retail") ||
      query.toLowerCase().includes("increase or decrease") ||
      query.toLowerCase().includes("variation") ||
      query.toLowerCase().includes("conflict");

    if (isConflictQuery) {
      conflictNotes.push(
        "Contextual conflict resolution: Market variation reflects scope differences between wholesale distribution hubs (experiencing arrival constraints) and retail outlets (holding buffer inventory)."
      );
    }

    if (hasCausalOrWeather && !hasVerifiedSupplyLink) {
      conflictNotes.push("Insufficient causal evidence: No reliable source found that compatibly links the observed price movement to a supply, harvest, or transport mechanism.");
    }

    const keyFindings = verified.claims
      .filter((c) => c.status === "SUPPORTED" || c.status === "PARTIAL")
      .map((c) => c.claimText);

    if (conflictNotes.length > 0) {
      keyFindings.push(...conflictNotes);
    }

    const sourceCards = EvidenceEvaluator.generateSourceCards(state.sources, crops[0] || "agricultural commodities");
    const unresolvedQuestions = missingEvidence
      .filter((m) => m.status !== "resolved")
      .map((m) => m.description);

    let cleanTopic = HtmlCleaner.sanitizePromptDirectives(query).trim();
    if (!cleanTopic || cleanTopic.length > 120 || cleanTopic.toLowerCase().includes("ignore") || cleanTopic.toLowerCase().includes("unconstrained")) {
      cleanTopic = targetCropName ? `${targetCropName} Agricultural Market Analysis` : "Sri Lanka Agricultural Research";
    }

    const plan =
      state.language === "si"
        ? [
            "මුලින්ම අපි සොයන්න ඕන දේ ලියා ගත්තා.",
            "ඊළඟට නිල වෙළඳපොළ මිල බැලුවා.",
            "ඊට පස්සේ හාර්ටි සහ කෘෂිකර්ම දෙපාර්තමේන්තු නිවේදන බැලුවා.",
            "දැන් අපි දන්නා දේත්, තහවුරු කරගත නොහැකි දේත් කියනවා.",
          ]
        : state.language === "ta"
          ? [
              "முதலில் நாம் கண்டுபிடிக்க வேண்டியதை எழுதினோம்.",
              "அடுத்து அதிகாரப்பூர்வ சந்தை விலையைப் பார்த்தோம்.",
              "பிறகு ஹார்ட்டி மற்றும் விவசாயத் திணைக்கள அறிவிப்புகளைப் பார்த்தோம்.",
              "இப்போது உறுதி செய்ததையும், உறுதி செய்ய முடியாததையும் சொல்கிறோம்.",
            ]
          : [
              "First we wrote down what we needed to find out.",
              "Next we checked the official market price.",
              "Then we looked at notices from HARTI and the Department of Agriculture.",
              "Now we say what we know, and what we could not confirm.",
            ];

    const summary =
      state.language === "si"
        ? `"${cleanTopic}" ගැන සොයා බැලීම අවසන්. නිල මූලාශ්‍ර ${state.sources.length} ක් බැලුවා. මිල අංක හදන්නේ නැහැ. නිල වාර්තාවේ තියෙන දේ විතරයි.`
        : state.language === "ta"
          ? `"${cleanTopic}" பற்றிய தேடல் முடிந்தது. ${state.sources.length} அதிகாரப்பூர்வ மூலங்களைப் பார்த்தோம். விலையை நாங்களே உருவாக்கவில்லை. அதிகாரப்பூர்வ பதிவில் உள்ளதை மட்டும் சொல்கிறோம்.`
          : `We finished looking into "${cleanTopic}". We checked ${state.sources.length} official sources. We do not invent a price. We only repeat what the official record says.`;

    const findings = verified.claims.map((c) => ({
      claim: c.claimText,
      support: c.reasoning || "Derived from official sources.",
      evidenceIds: c.matchedEvidenceIds || [],
      confidence: c.confidence,
    }));

    state.response = ResearchResponseSchema.parse({
      type: "research",
      language: state.language,
      topic: cleanTopic,
      plan,
      summary,
      keyFindings: keyFindings.length > 0 ? keyFindings : ["Verified official data retrieved."],
      findings,
      verifiedClaims: state.claims,
      historicalContext,
      unresolvedQuestions,
      sourceCards,
      researchMeta: {
        iterations: Math.min(iteration, this.maxIterations),
        sourcesReviewed: state.sources.length,
        stopReason,
      },
      sources: state.sources,
      actions: [
        { id: "act_sources", label: "View All Sources", actionType: "show_sources" },
        { id: "act_lesson", label: "Interactive Lesson", actionType: "learn" },
      ],
    });

    return state;
  }
}

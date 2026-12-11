import {
  ResearchObjective,
  MissingEvidence,
  SearchStrategy,
  ResearchQuery,
} from "../../schemas/research.js";
import { Evidence } from "../../schemas/evidence.js";

export class ResearchPlanner {
  /**
   * Classifies user query into one of the 11 domain research objectives.
   */
  public classifyObjective(query: string, entities: { crops: string[]; locations: string[] }): ResearchObjective {
    const q = query.toLowerCase();

    if (
      q.includes("last 5 years") ||
      q.includes("over the last") ||
      q.includes("historical") ||
      q.includes("past 5") ||
      q.includes("5 years") ||
      q.includes("ගිය අවුරුදු") ||
      q.includes("පසුගිය") ||
      q.includes("வரலாற்று")
    ) {
      return "historical_analysis";
    }

    if (
      q.includes("leaf curl") ||
      q.includes("pest") ||
      q.includes("disease") ||
      q.includes("fungus") ||
      q.includes("වකුටු") ||
      q.includes("රෝග") ||
      q.includes("කෘමි") ||
      q.includes("நோய்")
    ) {
      return "crop_problem";
    }

    if (
      q.includes("rain") ||
      q.includes("flood") ||
      q.includes("monsoon") ||
      q.includes("drought") ||
      q.includes("weather") ||
      q.includes("වැස්ස") ||
      q.includes("ගංවතුර") ||
      q.includes("மழை")
    ) {
      return "weather_impact";
    }

    if (
      q.includes("tariff") ||
      q.includes("import") ||
      q.includes("export") ||
      q.includes("customs") ||
      q.includes("tax") ||
      q.includes("ආනයන") ||
      q.includes("බදු") ||
      q.includes("இறக்குமதி")
    ) {
      return "import_export";
    }

    if (
      q.includes("policy") ||
      q.includes("gazette") ||
      q.includes("circular") ||
      q.includes("subsidy") ||
      q.includes("ප්‍රතිපත්ති") ||
      q.includes("චක්‍රලේඛ")
    ) {
      return "policy_change";
    }

    if (
      q.includes("why") ||
      q.includes("reason") ||
      q.includes("cause") ||
      q.includes("spike") ||
      q.includes("surge") ||
      q.includes("ඇයි") ||
      q.includes("හේතුව") ||
      q.includes("ஏன்") ||
      q.includes("காரணம்")
    ) {
      return "current_market_explanation";
    }

    if (
      q.includes("arrival") ||
      q.includes("supply") ||
      q.includes("shortage") ||
      q.includes("oversupply") ||
      q.includes("සැපයුම") ||
      q.includes("හිඟය")
    ) {
      return "market_supply";
    }

    if (
      q.includes("news") ||
      q.includes("today") ||
      q.includes("recent") ||
      q.includes("breaking") ||
      q.includes("පුවත්") ||
      q.includes("செய்திகள்")
    ) {
      return "current_news";
    }

    return "current_market_explanation";
  }

  /**
   * Analyzes what evidence is known from internal sources and identifies missing evidence.
   */
  public analyzeMissingEvidence(
    objective: ResearchObjective,
    query: string,
    knownFacts: Evidence[],
    entities: { crops: string[]; locations: string[] }
  ): MissingEvidence[] {
    const missing: MissingEvidence[] = [];
    const targetCrop = entities.crops[0]?.toLowerCase().replace(/_/g, " ");
    const cropTokens = targetCrop ? targetCrop.split(" ").filter((t) => t.length > 2) : [];

    const matchesCrop = (e: Evidence) => {
      if (cropTokens.length === 0) return true;
      const text = e.claimText.toLowerCase();
      return cropTokens.some((t) => text.includes(t));
    };

    // Check if price anomaly/baseline is known for target crop
    const hasPriceEvidence = knownFacts.some((e) => e.type === "price_db" && matchesCrop(e));
    const hasWeatherEvidence = knownFacts.some((e) => e.type === "weather");
    const hasSupplyEvidence = knownFacts.some(
      (e) =>
        matchesCrop(e) &&
        (e.claimText.toLowerCase().includes("arrival") ||
          e.claimText.toLowerCase().includes("supply") ||
          e.claimText.toLowerCase().includes("shortage") ||
          e.claimText.toLowerCase().includes("crop damage"))
    );
    const hasTransportEvidence = knownFacts.some(
      (e) =>
        e.claimText.toLowerCase().includes("transport") ||
        e.claimText.toLowerCase().includes("road block") ||
        e.claimText.toLowerCase().includes("logistics")
    );

    if (objective === "historical_analysis") {
      if (!hasPriceEvidence) {
        missing.push({
          id: "miss_hist_prices",
          concept: "historical_price_series",
          description: "Multi-year historical price series and same-month percentile rank",
          priority: "critical",
          status: "missing",
          evidenceIds: [],
        });
      }
      return missing;
    }

    if (objective === "current_market_explanation" || objective === "weather_impact") {
      if (!hasPriceEvidence) {
        missing.push({
          id: "miss_price_trend",
          concept: "price_trend",
          description: "Verified wholesale price trend and percentage change",
          priority: "critical",
          status: "missing",
          evidenceIds: [],
        });
      }

      if (query.toLowerCase().includes("rain") || query.toLowerCase().includes("weather") || objective === "weather_impact") {
        if (!hasWeatherEvidence) {
          missing.push({
            id: "miss_weather_data",
            concept: "weather_data",
            description: "Rainfall and adverse weather observation records in production clusters",
            priority: "important",
            status: "missing",
            evidenceIds: [],
          });
        }

        if (!hasSupplyEvidence) {
          missing.push({
            id: "miss_supply_disruption",
            concept: "supply_disruption",
            description: "Evidence of direct harvest damage or reduced market arrivals",
            priority: "critical",
            status: "missing",
            evidenceIds: [],
          });
        }

        if (!hasTransportEvidence) {
          missing.push({
            id: "miss_transport_disruption",
            concept: "transport_disruption",
            description: "Evidence of road closures, transportation delays, or distribution bottlenecks",
            priority: "important",
            status: "missing",
            evidenceIds: [],
          });
        }
      } else {
        if (!hasSupplyEvidence) {
          missing.push({
            id: "miss_market_factors",
            concept: "market_factors",
            description: "Official bulletins or market reports explaining arrival volumes or demand shifts",
            priority: "critical",
            status: "missing",
            evidenceIds: [],
          });
        }
      }
    }

    if (objective === "crop_problem") {
      missing.push({
        id: "miss_diagnostic_discriminator",
        concept: "diagnostic_discriminator",
        description: "Agronomic advisories differentiating primary symptom causes",
        priority: "critical",
        status: "missing",
        evidenceIds: [],
      });
    }

    if (objective === "import_export") {
      missing.push({
        id: "miss_trade_policy",
        concept: "trade_policy",
        description: "Official gazettes or ministry circulars on import tariffs, quotas, or arrivals",
        priority: "critical",
        status: "missing",
        evidenceIds: [],
      });
    }

    return missing;
  }

  /**
   * Generates a targeted search strategy based on objective and missing evidence.
   */
  public generateStrategy(
    objective: ResearchObjective,
    missing: MissingEvidence[],
    language: "en" | "si" | "ta"
  ): SearchStrategy {
    let mode: SearchStrategy["mode"] = "official_first";
    const preferredDomains: string[] = ["doa.gov.lk", "harti.gov.lk"];
    const requiredSourceTypes: string[] = ["government", "market_board"];

    if (objective === "current_news") {
      mode = "news_first";
      preferredDomains.push("ft.lk", "dailymirror.lk");
      requiredSourceTypes.push("news");
    } else if (objective === "crop_problem") {
      mode = "academic_first";
      preferredDomains.push("doa.gov.lk", "agri.pdn.ac.lk", "fao.org");
      requiredSourceTypes.push("university", "research_org");
    } else if (objective === "import_export") {
      mode = "source_specific";
      preferredDomains.push("statistics.gov.lk", "customs.gov.lk", "agrimin.gov.lk");
    }

    const goals = missing.map((m) => `Resolve ${m.concept}: ${m.description}`);

    return {
      mode,
      goals,
      preferredDomains,
      requiredSourceTypes,
      stopConditions: [
        "All critical missing evidence resolved with >= 2 authoritative sources",
        "No verified link found after multi-pass search across government and news domains",
      ],
    };
  }

  /**
   * Generates 2-4 targeted search queries driven by missing evidence.
   */
  public generateQueries(
    query: string,
    objective: ResearchObjective,
    strategy: SearchStrategy,
    missing: MissingEvidence[],
    iteration: number,
    entities: { crops: string[]; locations: string[] },
    language: "en" | "si" | "ta"
  ): ResearchQuery[] {
    const queries: ResearchQuery[] = [];
    const rawCrop = entities.crops[0] || "vegetable";
    const crop = rawCrop.replace(/_/g, " ");
    const loc = entities.locations[0] || "Sri Lanka";

    if (iteration === 1) {
      // Pass 1: Targeted official / domain search
      for (const m of missing.filter((item) => item.priority === "critical")) {
        if (m.concept === "supply_disruption") {
          queries.push({
            queryText: `${loc} ${crop} arrivals supply August September 2026 Sri Lanka`,
            language: "en",
            targetConcept: m.concept,
            iteration: 1,
            expectedEvidenceType: "official_report",
            executed: false,
            resultCount: 0,
          });
          queries.push({
            queryText: `site:harti.gov.lk ${crop} wholesale arrivals 2026`,
            language: "en",
            targetConcept: m.concept,
            iteration: 1,
            expectedEvidenceType: "official_report",
            executed: false,
            resultCount: 0,
          });
        } else if (m.concept === "market_factors") {
          queries.push({
            queryText: `${crop} wholesale supply factors Sri Lanka 2026`,
            language: "en",
            targetConcept: m.concept,
            iteration: 1,
            expectedEvidenceType: "news",
            executed: false,
            resultCount: 0,
          });
          queries.push({
            queryText: `site:harti.gov.lk ${crop} wholesale bulletin arrivals`,
            language: "en",
            targetConcept: m.concept,
            iteration: 1,
            expectedEvidenceType: "official_report",
            executed: false,
            resultCount: 0,
          });
        } else if (m.concept === "diagnostic_discriminator") {
          queries.push({
            queryText: `site:doa.gov.lk ${crop} leaf curl virus thrips whitefly management`,
            language: "en",
            targetConcept: m.concept,
            iteration: 1,
            expectedEvidenceType: "academic",
            executed: false,
            resultCount: 0,
          });
        } else if (m.concept === "trade_policy") {
          queries.push({
            queryText: `Sri Lanka ${crop} import tax special commodity levy 2026`,
            language: "en",
            targetConcept: m.concept,
            iteration: 1,
            expectedEvidenceType: "official_report",
            executed: false,
            resultCount: 0,
          });
        }
      }

      // Add user query or native language query if not yet represented
      if (queries.length === 0) {
        queries.push({
          queryText: query,
          language,
          targetConcept: "general",
          iteration: 1,
          expectedEvidenceType: "official_report",
          executed: false,
          resultCount: 0,
        });
      }
    } else {
      // Pass 2+: Material Query Reformulation if results were weak or missing evidence remains
      for (const m of missing.filter((item) => item.status !== "resolved")) {
        if (m.concept === "supply_disruption" || m.concept === "transport_disruption") {
          queries.push({
            queryText: `Sri Lanka ${crop} harvest damage transport logistics disruption flood 2026`,
            language: "en",
            targetConcept: m.concept,
            iteration,
            expectedEvidenceType: "news",
            executed: false,
            resultCount: 0,
          });
          queries.push({
            queryText: `site:doa.gov.lk ${crop} production weather impact bulletin`,
            language: "en",
            targetConcept: m.concept,
            iteration,
            expectedEvidenceType: "official_report",
            executed: false,
            resultCount: 0,
          });
        } else {
          queries.push({
            queryText: `HARTI ${crop} price situation report Colombo Dambulla 2026`,
            language: "en",
            targetConcept: m.concept,
            iteration,
            expectedEvidenceType: "official_report",
            executed: false,
            resultCount: 0,
          });
        }
      }
    }

    return queries.slice(0, 4);
  }
}

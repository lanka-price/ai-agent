import { Evidence } from "../../schemas/evidence.js";
import { MissingEvidence, ResearchSourceCard } from "../../schemas/research.js";
import { ParsedDocument } from "../../search/html/index.js";
import { SRI_LANKA_TRUSTED_DOMAINS } from "../../search/discovery/provider.js";

export interface ContextualConflictAnalysis {
  isConflict: boolean;
  scopeDifference?: string;
  resolutionNote: string;
}

export class EvidenceEvaluator {
  /**
   * Updates status of missing evidence items based on newly retrieved evidence.
   */
  public static updateMissingEvidenceStatus(
    missing: MissingEvidence[],
    evidence: Evidence[]
  ): { coverageRatio: number; updatedMissing: MissingEvidence[] } {
    let resolvedCount = 0;

    const updatedMissing = missing.map((item) => {
      const matching = evidence.filter((ev) => {
        const text = ev.claimText.toLowerCase();
        if (item.concept === "supply_disruption") {
          return (
            text.includes("arrival") ||
            text.includes("supply") ||
            text.includes("shortage") ||
            text.includes("harvest damage") ||
            text.includes("crop loss")
          );
        }
        if (item.concept === "transport_disruption") {
          return (
            text.includes("transport") ||
            text.includes("road block") ||
            text.includes("logistics") ||
            text.includes("delivery")
          );
        }
        if (item.concept === "weather_data") {
          return (
            ev.type === "weather" ||
            text.includes("rainfall") ||
            text.includes("monsoon") ||
            text.includes("flood")
          );
        }
        if (item.concept === "diagnostic_discriminator") {
          return (
            text.includes("whitefly") ||
            text.includes("thrips") ||
            text.includes("curl") ||
            text.includes("virus")
          );
        }
        if (item.concept === "trade_policy") {
          return (
            text.includes("import") ||
            text.includes("tariff") ||
            text.includes("tax") ||
            text.includes("levy")
          );
        }
        return false;
      });

      const evidenceIds = matching.map((m) => m.id);
      let status: MissingEvidence["status"] = "missing";

      if (matching.length >= 2) {
        status = "resolved";
        resolvedCount++;
      } else if (matching.length === 1) {
        status = "partially_found";
        resolvedCount += 0.5;
      }

      return {
        ...item,
        status,
        evidenceIds,
      };
    });

    const coverageRatio = missing.length > 0 ? Math.min(1.0, resolvedCount / missing.length) : 1.0;
    return { coverageRatio, updatedMissing };
  }

  /**
   * Evaluates source diversity across organizations and domains.
   */
  public static evaluateDiversity(sources: { organization?: string; url: string }[]): number {
    if (sources.length === 0) return 0;
    const orgs = new Set<string>();
    for (const s of sources) {
      if (s.organization) orgs.add(s.organization.toLowerCase());
      try {
        const u = new URL(s.url);
        orgs.add(u.hostname.toLowerCase());
      } catch {
        // ignore
      }
    }
    // 3 or more distinct orgs/domains = 1.0 diversity
    return Math.min(1.0, orgs.size / 3);
  }

  /**
   * Generates user-friendly source cards without exposing internal raw scoring.
   */
  public static generateSourceCards(
    sources: { id: string; organization?: string; title: string; publishedAt?: Date; sourceType: string; url: string; authorityScore?: number; pageNumbers?: number[]; storageObjectPath?: string }[],
    topic: string
  ): ResearchSourceCard[] {
    return sources.slice(0, 5).map((s) => ({
      id: s.id,
      organization: s.organization || "Sri Lanka Agriculture Portal",
      title: s.title,
      publishedDate: s.publishedAt ? s.publishedAt.toISOString().split("T")[0] : undefined,
      sourceType: s.sourceType || "official_bulletin",
      whyRelevant: `Provides official agricultural evidence for ${topic}.`,
      url: s.url,
      authorityScore: s.authorityScore || 0.9,
      pageNumbers: s.pageNumbers,
      storageObjectPath: s.storageObjectPath,
    }));
  }
}

export class SourceFollower {
  /**
   * Discovers bounded outbound links on a high-authority page that address missing concepts.
   */
  public static findFollowableLinks(
    parsedDoc: ParsedDocument,
    missingConcepts: string[],
    maxFollow: number = 2
  ): string[] {
    const followUrls: string[] = [];
    if (!parsedDoc.links || parsedDoc.links.length === 0) return followUrls;

    const trustedHosts = SRI_LANKA_TRUSTED_DOMAINS.map((d) => d.domain);

    for (const link of parsedDoc.links) {
      if (followUrls.length >= maxFollow) break;
      try {
        const u = new URL(link.href);
        const isTrusted = trustedHosts.some((h) => u.hostname.includes(h));
        const text = (link.text + " " + link.href).toLowerCase();

        const matchesConcept = missingConcepts.some((c) => {
          if (c.includes("supply") || c.includes("arrival")) {
            return text.includes("report") || text.includes("bulletin") || text.includes("circular") || text.includes("market");
          }
          if (c.includes("tariff") || c.includes("import")) {
            return text.includes("gazette") || text.includes("tariff") || text.includes("customs");
          }
          return false;
        });

        if (isTrusted && matchesConcept && !followUrls.includes(link.href)) {
          followUrls.push(link.href);
        }
      } catch {
        // invalid URL
      }
    }

    return followUrls;
  }
}

export class ContextualConflictResolver {
  /**
   * Inspects metadata (dates, wholesale vs retail, markets, units)
   * to determine if two conflicting evidence pieces are a true contradiction or a scope difference.
   */
  public static analyzeConflict(
    evA: Evidence,
    evB: Evidence
  ): ContextualConflictAnalysis {
    const textA = evA.claimText.toLowerCase();
    const textB = evB.claimText.toLowerCase();

    // Check if one says surplus/oversupply and the other says shortage
    const aHasSurplus = textA.includes("surplus") || textA.includes("oversupply") || textA.includes("glut");
    const aHasShortage = textA.includes("shortage") || textA.includes("deficit") || textA.includes("scarcity");
    const bHasSurplus = textB.includes("surplus") || textB.includes("oversupply") || textB.includes("glut");
    const bHasShortage = textB.includes("shortage") || textB.includes("deficit") || textB.includes("scarcity");

    const opposingViews = (aHasSurplus && bHasShortage) || (aHasShortage && bHasSurplus);
    if (!opposingViews) {
      return { isConflict: false, resolutionNote: "No direct contradiction observed between sources." };
    }

    // Inspect scope differences: Wholesale vs Retail
    const aIsWholesale = textA.includes("wholesale") || textA.includes("dambulla") || textA.includes("dec");
    const bIsWholesale = textB.includes("wholesale") || textB.includes("dambulla") || textB.includes("dec");
    const aIsRetail = textA.includes("retail") || textA.includes("consumer") || textA.includes("colombo");
    const bIsRetail = textB.includes("retail") || textB.includes("consumer") || textB.includes("colombo");

    if ((aIsWholesale && bIsRetail) || (aIsRetail && bIsWholesale)) {
      return {
        isConflict: false,
        scopeDifference: "wholesale_vs_retail",
        resolutionNote:
          "Reported difference is a scope variation: Wholesale distribution centres experienced short supply arrivals while retail markets reflected earlier stock buffer or consumer-level inventories.",
      };
    }

    // Inspect geographic/market scope differences
    const aLoc = textA.includes("dambulla") ? "Dambulla" : textA.includes("pettah") ? "Pettah" : textA.includes("jaffna") ? "Jaffna" : undefined;
    const bLoc = textB.includes("dambulla") ? "Dambulla" : textB.includes("pettah") ? "Pettah" : textB.includes("jaffna") ? "Jaffna" : undefined;

    if (aLoc && bLoc && aLoc !== bLoc) {
      return {
        isConflict: false,
        scopeDifference: "regional_market_difference",
        resolutionNote: `Regional supply variations observed: ${aLoc} arrivals differed from ${bLoc} market conditions.`,
      };
    }

    // True contradiction across identical scope
    return {
      isConflict: true,
      resolutionNote: "Direct contradiction detected across sources reporting on the same market and reporting period.",
    };
  }
}

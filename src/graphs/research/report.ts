import type { Claim } from "../../schemas/claim.js";
import type { Evidence, SourceDocument } from "../../schemas/evidence.js";
import {
  ResearchReportSchema,
  type MissingEvidence,
  type ResearchObjective,
  type ResearchReport,
  type ResearchTraceItem,
} from "../../schemas/research.js";

function canonicalUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    url.hash = "";
    url.search = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return undefined;
  }
}

function hostFor(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return "Unknown publisher";
  }
}

function markdownCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function queriesFromTrace(trace: ResearchTraceItem[]): string[] {
  const queries = new Set<string>();
  for (const item of trace) {
    const raw = item.details?.queries;
    if (!Array.isArray(raw)) continue;
    for (const query of raw) {
      if (typeof query === "string" && query.trim()) queries.add(query.trim());
      else if (query && typeof query === "object" && "queryText" in query && typeof query.queryText === "string") {
        queries.add(query.queryText.trim());
      }
    }
  }
  return [...queries];
}

function markdownFor(report: Omit<ResearchReport, "markdown">): string {
  const lines = [
    `# Research report: ${report.question}`,
    "",
    `**Status:** ${report.status.replaceAll("_", " ")}  `,
    `**Objective:** ${report.objective.replaceAll("_", " ")}  `,
    `**Generated:** ${report.generatedAt.toISOString()}`,
    "",
    "## Executive summary",
    "",
    report.executiveSummary,
    "",
    "## Findings",
    "",
  ];

  if (report.findings.length === 0) lines.push("No claims could be verified against the evidence retrieved for this run.", "");
  for (const finding of report.findings) {
    const citations = finding.evidenceIds
      .map((id) => report.evidence.find((item) => item.id === id)?.citation)
      .filter((citation): citation is string => Boolean(citation));
    lines.push(
      `- **${finding.status} (${Math.round(finding.confidence * 100)}%):** ${finding.statement}${citations.length ? ` [${citations.join(", ")}]` : " *(no evidence citation attached)*"}`,
    );
  }

  lines.push("", "## Evidence reviewed", "");
  if (report.evidence.length === 0) {
    lines.push("No evidence was retrieved.", "");
  } else {
    lines.push("| Ref | Type | Excerpt | Source |", "| --- | --- | --- | --- |");
    for (const item of report.evidence) {
      const source = item.sourceCitation
        ? `[${item.sourceCitation}] ${item.sourceTitle ?? item.sourceUrl ?? "Source"}`
        : item.sourceTitle ?? item.sourceUrl ?? "Internal record";
      lines.push(`| ${item.citation} | ${item.type} | ${markdownCell(item.excerpt)} | ${markdownCell(source)} |`);
    }
    lines.push("");
  }

  lines.push("## Sources", "");
  if (report.sources.length === 0) lines.push("No external source documents were reviewed.", "");
  for (const source of report.sources) {
    const published = source.publishedAt ? `; published ${source.publishedAt.toISOString().slice(0, 10)}` : "";
    lines.push(`- [${source.citation}] ${source.title} — ${source.organization} (${source.sourceType}${published}; authority score ${source.authorityScore.toFixed(2)}): ${source.url}`);
  }

  lines.push(
    "",
    "## Coverage and method",
    "",
    `Evidence-gap coverage: ${Math.round(report.coverage.score * 100)}% (${report.coverage.resolved.length} resolved, ${report.coverage.partiallyFound.length} partial, ${report.coverage.unresolved.length} unresolved).`,
    `Checked internal structured records and the persistent knowledge corpus before external discovery: ${report.methodology.internalSourcesCheckedFirst ? "yes" : "no"}.`,
    `Persistent knowledge-base passages reviewed: ${report.methodology.knowledgeBasePassages}. External source documents reviewed: ${report.methodology.externalSourcesReviewed}.`,
    `External discovery/fetch failures: ${report.methodology.externalRetrievalFailures}.`,
    `Research iterations: ${report.methodology.iterations}. Stop reason: ${report.methodology.stopReason}`,
  );
  if (report.methodology.queries.length) {
    lines.push("", "Queries executed:", ...report.methodology.queries.map((query) => `- ${query}`));
  }
  if (report.conflicts.length) lines.push("", "## Conflicts and scope notes", "", ...report.conflicts.map((item) => `- ${item}`));
  lines.push("", "## Limitations", "", ...report.limitations.map((item) => `- ${item}`), "");
  return lines.join("\n");
}

export function buildResearchReport(input: {
  question: string;
  objective: ResearchObjective;
  claims: Claim[];
  evidence: Evidence[];
  sources: SourceDocument[];
  missingEvidence: MissingEvidence[];
  trace: ResearchTraceItem[];
  conflicts: string[];
  iterations: number;
  stopReason: string;
  knowledgeBaseFailures?: number;
  generatedAt?: Date;
}): ResearchReport {
  const sourcesById = new Map<string, SourceDocument>();
  const sourcesByUrl = new Map<string, SourceDocument>();
  for (const source of input.sources) {
    sourcesById.set(source.id, source);
    const url = canonicalUrl(source.canonicalUrl ?? source.url);
    if (url) sourcesByUrl.set(url, source);
  }

  const sourceRows = input.sources.map((source, index) => ({
    id: source.id,
    citation: `S${index + 1}`,
    title: source.title,
    organization: source.organization ?? hostFor(source.url),
    url: source.url,
    sourceType: source.sourceType,
    authorityScore: source.authorityScore,
    publishedAt: source.publishedAt,
    retrievedAt: source.retrievedAt,
    pageNumbers: source.pageNumbers,
  }));
  const sourceCitationById = new Map(sourceRows.map((source) => [source.id, source.citation]));
  const sourceCitationByUrl = new Map(
    sourceRows.map((source) => [canonicalUrl(source.url), source.citation]).filter((entry): entry is [string, string] => Boolean(entry[0])),
  );
  const evidence = input.evidence.slice(0, 100).map((item, index) => {
    const documentId = typeof item.metadata?.documentId === "string" ? item.metadata.documentId : undefined;
    const source = (item.sourceId ? sourcesById.get(item.sourceId) : undefined)
      ?? (documentId ? sourcesById.get(documentId) : undefined)
      ?? (canonicalUrl(item.sourceUrl) ? sourcesByUrl.get(canonicalUrl(item.sourceUrl)!) : undefined);
    const sourceId = source?.id ?? item.sourceId;
    const sourceUrl = item.sourceUrl ?? source?.url;
    return {
      id: item.id,
      citation: `E${index + 1}`,
      type: item.type,
      excerpt: item.claimText.slice(0, 1_200),
      sourceId,
      sourceCitation: (sourceId ? sourceCitationById.get(sourceId) : undefined)
        ?? (sourceUrl ? sourceCitationByUrl.get(canonicalUrl(sourceUrl) ?? "") : undefined),
      sourceTitle: item.sourceTitle ?? source?.title,
      sourceUrl,
      sourceType: source?.sourceType,
      publishedAt: item.publishedAt,
      retrievedAt: item.retrievedAt,
      relevance: item.relevance,
      authority: item.authority,
      freshness: item.freshness,
    };
  });
  const evidenceIds = new Set(evidence.map((item) => item.id));
  const findings = input.claims
    .filter((claim) => claim.status !== "UNSUPPORTED")
    .map((claim) => ({
      claimId: claim.id,
      statement: claim.claimText,
      status: claim.status as "SUPPORTED" | "PARTIAL" | "CONFLICTING",
      confidence: claim.confidence,
      evidenceIds: claim.matchedEvidenceIds.filter((id) => evidenceIds.has(id)),
    }));

  const resolved = input.missingEvidence.filter((item) => item.status === "resolved").map((item) => item.description);
  const partiallyFound = input.missingEvidence.filter((item) => item.status === "partially_found").map((item) => item.description);
  const unresolved = input.missingEvidence.filter((item) => item.status === "missing").map((item) => item.description);
  const coverageScore = input.missingEvidence.length
    ? (resolved.length + partiallyFound.length * 0.5) / input.missingEvidence.length
    : findings.length > 0 ? 1 : 0;
  const status: ResearchReport["status"] = findings.length === 0
    ? "insufficient_evidence"
    : unresolved.length > 0 || partiallyFound.length > 0 ||
      findings.some((finding) => finding.status !== "SUPPORTED" || finding.evidenceIds.length === 0)
      ? "partial"
      : "complete";
  const executiveSummary = findings.length
    ? findings.slice(0, 3).map((finding) => finding.statement).join(" ")
    : "No claims could be verified against the evidence retrieved for this run.";
  const limitations = [
    "Search coverage is bounded by the sources reachable during this run; absence from the report does not prove that no relevant record exists.",
  ];
  if (unresolved.length) limitations.push(`Unresolved evidence gaps: ${unresolved.join("; ")}.`);
  if (partiallyFound.length) limitations.push(`Partially supported evidence gaps: ${partiallyFound.join("; ")}.`);
  if (sourceRows.some((source) => source.sourceType === "unknown")) {
    limitations.push("Some retrieved sources have an unknown source type; review the publisher and cited excerpt before relying on them.");
  }
  const knowledgeBaseFailures = input.trace.reduce((count, item) => {
    const warnings = item.details?.retrievalWarnings;
    return count + (Array.isArray(warnings) ? warnings.length : 0);
  }, 0) + (input.knowledgeBaseFailures ?? 0);
  const externalSourcesReviewed = new Set(
    evidence.filter((item) => item.type === "web").map((item) => canonicalUrl(item.sourceUrl) ?? item.sourceUrl ?? item.id),
  ).size;
  const externalRetrievalFailures = input.trace.reduce((count, item) => {
    const details = item.details;
    if (!details) return count;
    return count + ["externalSearchWarnings", "fetchWarnings"].reduce((total, key) => {
      const warnings = details[key];
      return total + (Array.isArray(warnings) ? warnings.length : 0);
    }, 0);
  }, 0);
  if (knowledgeBaseFailures > 0) {
    limitations.push("One or more Supabase hybrid knowledge-base searches were unavailable; external discovery continued where possible.");
  }
  if (externalRetrievalFailures > 0) {
    limitations.push("One or more bounded external searches or source fetches failed; successful sources are still cited individually.");
  }
  if (input.evidence.length > evidence.length) {
    limitations.push(`The detailed evidence appendix is capped at ${evidence.length} entries; ${input.evidence.length - evidence.length} additional evidence items were not expanded.`);
  }
  if (findings.some((finding) => finding.evidenceIds.length === 0)) {
    limitations.push("At least one retained finding has no linked evidence identifier and should not be treated as independently substantiated.");
  }

  const base = {
    generatedAt: input.generatedAt ?? new Date(),
    question: input.question,
    objective: input.objective,
    status,
    executiveSummary,
    findings,
    evidence,
    sources: sourceRows,
    coverage: { score: coverageScore, resolved, partiallyFound, unresolved },
    methodology: {
      internalSourcesCheckedFirst: true,
      queries: queriesFromTrace(input.trace),
      iterations: input.iterations,
      knowledgeBasePassages: input.evidence.filter((item) => item.type === "rag").length,
      externalSourcesReviewed,
      externalRetrievalFailures,
      stopReason: input.stopReason,
    },
    conflicts: input.conflicts,
    limitations,
  };
  return ResearchReportSchema.parse({ ...base, markdown: markdownFor(base) });
}

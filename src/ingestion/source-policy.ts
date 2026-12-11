import { config } from "../config/index.js";

export type SourceTrustDecision = "TRUSTED" | "REVIEW_REQUIRED" | "REJECTED";

const REJECTED_SUFFIXES = [".test", ".invalid", ".example"];

function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^www\./, "");
}

function trustedDomains(): string[] {
  return config.trustedIngestionDomains
    .split(",")
    .map((domain) => normalizeHost(domain))
    .filter(Boolean);
}

/**
 * Classifies a candidate ingestion URL against the trusted-source policy.
 * This runs in addition to (never instead of) SSRF/network-level checks
 * (assertSafeRemoteUrl) — it governs which content is allowed into the
 * RAG corpus as authoritative, not whether a fetch is network-safe.
 *
 * TRUSTED: an explicitly configured government/institutional domain.
 * REVIEW_REQUIRED: reachable and safe to fetch, but not pre-approved —
 *   must not be silently trusted as an authoritative agriculture source.
 * REJECTED: structurally invalid or explicitly disallowed domain pattern.
 */
export function classifySourceUrl(rawUrl: string): { decision: SourceTrustDecision; host: string; reason: string } {
  let host: string;
  try {
    host = normalizeHost(new URL(rawUrl).hostname);
  } catch {
    return { decision: "REJECTED", host: "", reason: "URL_UNPARSEABLE" };
  }

  if (!host || REJECTED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return { decision: "REJECTED", host, reason: "DISALLOWED_HOST_PATTERN" };
  }

  const allowlist = trustedDomains();
  const isTrusted = allowlist.some((domain) => host === domain || host.endsWith(`.${domain}`));
  if (isTrusted) {
    return { decision: "TRUSTED", host, reason: "MATCHED_TRUSTED_DOMAIN" };
  }

  return { decision: "REVIEW_REQUIRED", host, reason: "NOT_ON_TRUSTED_DOMAIN_LIST" };
}

/**
 * Commodity catalog quality classification (read-only, additive).
 *
 * The integrated-system audit found ~14% of the commodity catalog is PDF-extraction noise (glyph
 * IDs like "(cid:216)...", footnote/caption sentences miscategorized as commodities, and
 * fragmented "N.A."-polluted names) sitting alongside real commodities in the same table. This
 * module operationalizes the audit's own diagnostic heuristics as a single reviewed classifier,
 * rather than leaving each caller to re-invent ad hoc string checks.
 *
 * This NEVER deletes or modifies catalog rows — see docs/product-integration-completion.md,
 * Phase 4 (Data Quality Guardrails): hide obvious artifacts from user-facing pickers/search while
 * preserving the original row (and its price history) untouched.
 */

export type CommodityQuality = "VERIFIED" | "NORMALIZED" | "SUSPECT" | "EXTRACTION_ARTIFACT" | "UNKNOWN";

const CID_GLYPH_PATTERN = /\(cid:\d+\)/i;
const REPEATED_NA_PATTERN = /(n\.a\.\s*){2,}/i;
const SENTENCE_LIKE_PATTERN = /\b(was|were|is|are|obtained|compared|increased|decreased|percent|%|report|circular)\b/i;

export function classifyCommodityQuality(name: string): CommodityQuality {
  const trimmed = name.trim();
  if (!trimmed) return "UNKNOWN";

  if (CID_GLYPH_PATTERN.test(trimmed)) return "EXTRACTION_ARTIFACT";
  if (REPEATED_NA_PATTERN.test(trimmed)) return "EXTRACTION_ARTIFACT";

  // A real commodity name is short and noun-like. A PDF footnote/caption is a long sentence.
  const wordCount = trimmed.split(/\s+/).length;
  if (trimmed.length > 60 || (wordCount > 8 && SENTENCE_LIKE_PATTERN.test(trimmed))) {
    return "EXTRACTION_ARTIFACT";
  }

  // Contains a unit-like fragment inside the name itself (e.g. "Apple (Imp) Rs./Each") —
  // usable, but the name needs normalization; not hidden, just flagged for catalog cleanup.
  if (/rs\.?\s*\/\s*(kg|each|egg)/i.test(trimmed)) return "SUSPECT";

  return "VERIFIED";
}

/** True for qualities that should be hidden from normal user-facing pickers/search/autocomplete. */
export function isHiddenFromPickers(quality: CommodityQuality): boolean {
  return quality === "EXTRACTION_ARTIFACT";
}

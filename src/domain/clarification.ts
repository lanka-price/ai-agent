import { ApplicationError } from "./errors.js";
import { ClarificationResponseSchema, ClarificationResponse } from "../schemas/response.js";
import { classifyCommodityQuality } from "../services/commodity-quality.js";
import { createGraphLogger } from "../observability/logger.js";

const logger = createGraphLogger({ graph: "clarification" });

const MESSAGES: Record<"en" | "si" | "ta", (kind: "commodity" | "market", query: string) => string> = {
  en: (kind, query) => `There are multiple ${kind === "commodity" ? "commodities" : "markets"} matching "${query}". Which one did you mean?`,
  si: (kind, query) =>
    `"${query}" ට ගැලපෙන ${kind === "commodity" ? "භාණ්ඩ" : "වෙළඳපොළ"} කිහිපයක් තිබේ. ඔබ අදහස් කළේ කුමක්ද?`,
  ta: (kind, query) =>
    `"${query}" உடன் பொருந்தும் பல ${kind === "commodity" ? "பொருட்கள்" : "சந்தைகள்"} உள்ளன. நீங்கள் எதைக் குறிப்பிடுகிறீர்கள்?`,
};

/**
 * Converts a real, provider-independent AMBIGUOUS_ENTITY ApplicationError (thrown deep inside
 * entity resolution — see src/infrastructure/database/supabase/entity-resolution.ts) into a
 * normal, structured terminal response instead of letting it surface as an uncaught 500. This is
 * a genuine product outcome (the user's reference really is ambiguous), never a system failure —
 * see docs/pilot-hardening.md, "Clarification Contract".
 *
 * For commodities, PDF-extraction artifacts and other low-quality catalog rows (see
 * services/commodity-quality.ts) are excluded from the suggested options — a pilot user should
 * never be asked "did you mean (cid:216)...?". If filtering would leave zero options (every
 * candidate is low-quality), the full, unfiltered candidate list is shown instead: a real
 * historical-lookup need must never be silently dead-ended.
 */
export function isAmbiguousEntityError(err: unknown): err is ApplicationError & { code: "AMBIGUOUS_ENTITY" } {
  return err instanceof ApplicationError && err.code === "AMBIGUOUS_ENTITY";
}

export function buildClarificationResponse(
  err: ApplicationError & { code: "AMBIGUOUS_ENTITY" },
  language: "en" | "si" | "ta"
): ClarificationResponse {
  const entityType: "commodity" | "market" = err.details?.kind === "market" ? "market" : "commodity";
  const query = (err.details?.query as string | undefined) ?? "";
  const rawCandidates = (err.details?.candidates as Array<{ id: number; name: string }> | undefined) ?? [];

  const candidates =
    entityType === "commodity"
      ? (() => {
          const nonArtifact = rawCandidates.filter((c) => classifyCommodityQuality(c.name) === "VERIFIED" || classifyCommodityQuality(c.name) === "NORMALIZED");
          return nonArtifact.length > 0 ? nonArtifact : rawCandidates;
        })()
      : rawCandidates;

  logger.info(
    { entityType, candidateCount: candidates.length, query },
    "Ambiguous entity resolved to a clarification response (not an error)"
  );

  return ClarificationResponseSchema.parse({
    type: "clarification",
    language,
    entityType,
    query,
    message: (MESSAGES[language] ?? MESSAGES.en)(entityType, query),
    options: candidates.map((c) => ({ id: String(c.id), label: c.name })),
    actions: [],
  });
}

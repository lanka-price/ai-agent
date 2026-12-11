import { z } from "zod";
import { Observation, ObservationExtractionResult, ObservationExtractionResultSchema, ObservationSchema } from "../../schemas/observation.js";

/**
 * MODEL-FACING DTO — not the domain schema.
 *
 * Root cause (see docs/crop-gemini-schema-diagnostic.md): the domain `ObservationSchema.value`
 * field is `z.union([z.boolean(), z.string(), z.number()])`. Google's Gemini structured-output
 * (response_schema) converter cannot represent a union of primitive JSON Schema types — it emits
 * an invalid proto and the API rejects the request outright with
 * "Proto field is not repeating, cannot start list" before any model output is produced.
 *
 * The fix is NOT to weaken the domain model (application code should still be able to reason
 * about a boolean/string/number observation value). Instead, the model is asked for a strictly
 * simpler shape — value always as a string, plus an explicit `valueType` discriminator — and this
 * module maps that back into the real domain type. If the domain schema needs a typed union
 * again, this is where that mapping is enforced, not by loosening what the rest of the app sees.
 */
export const GeminiObservationDtoSchema = z.object({
  id: z.string(),
  concept: z.string(),
  valueType: z.enum(["boolean", "string", "number"]),
  value: z.string(),
  source: z.enum(["user_text", "user_choice", "image", "tool"]),
  confidence: z.number().min(0).max(1),
  rawText: z.string().optional(),
  language: z.enum(["si", "ta", "en"]).optional(),
});

export type GeminiObservationDto = z.infer<typeof GeminiObservationDtoSchema>;

export const GeminiObservationExtractionDtoSchema = z.object({
  observations: z.array(GeminiObservationDtoSchema),
  crop: z.string().optional(),
  cropPart: z.enum(["leaf", "stem", "root", "fruit", "flower", "whole_plant", "unknown"]).optional(),
  reportedSymptoms: z.array(z.string()).default([]),
  uncertainties: z.array(z.string()).default([]),
});

export type GeminiObservationExtractionDto = z.infer<typeof GeminiObservationExtractionDtoSchema>;

/** Coerces the DTO's always-string `value` back into the real boolean/string/number per `valueType`. */
function coerceValue(dto: GeminiObservationDto): boolean | string | number {
  if (dto.valueType === "boolean") {
    const normalized = dto.value.trim().toLowerCase();
    return normalized === "true" || normalized === "yes" || normalized === "1";
  }
  if (dto.valueType === "number") {
    const parsed = Number(dto.value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return dto.value;
}

/**
 * Maps the Gemini-safe DTO into the real, unweakened domain schema, then re-validates with the
 * domain schema itself (strict post-validation — malformed output fails explicitly here, it is
 * never silently accepted).
 */
export function mapObservationExtractionDto(dto: GeminiObservationExtractionDto): ObservationExtractionResult {
  const observations: Observation[] = dto.observations.map((entry) =>
    ObservationSchema.parse({
      id: entry.id,
      concept: entry.concept,
      value: coerceValue(entry),
      source: entry.source,
      confidence: entry.confidence,
      rawText: entry.rawText,
      language: entry.language,
    })
  );
  return ObservationExtractionResultSchema.parse({
    observations,
    crop: dto.crop,
    cropPart: dto.cropPart ?? "unknown",
    reportedSymptoms: dto.reportedSymptoms,
    uncertainties: dto.uncertainties,
  });
}

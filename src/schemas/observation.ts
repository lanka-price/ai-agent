import { z } from "zod";

export const ObservationSourceSchema = z.enum([
  "user_text",
  "user_choice",
  "image",
  "tool",
]);

export type ObservationSource = z.infer<typeof ObservationSourceSchema>;

export const ObservationSchema = z.object({
  id: z.string(),
  concept: z.string(),
  value: z.union([z.boolean(), z.string(), z.number()]),
  source: ObservationSourceSchema,
  confidence: z.number().min(0).max(1),
  rawText: z.string().optional(),
  language: z.enum(["si", "ta", "en"]).optional(),
  timestamp: z.coerce.date().default(() => new Date()),
});

export type Observation = z.infer<typeof ObservationSchema>;

export const ObservationExtractionResultSchema = z.object({
  observations: z.array(ObservationSchema),
  crop: z.string().optional(),
  cropPart: z.enum(["leaf", "stem", "root", "fruit", "flower", "whole_plant", "unknown"]).default("unknown"),
  reportedSymptoms: z.array(z.string()).default([]),
  uncertainties: z.array(z.string()).default([]),
});

export type ObservationExtractionResult = z.infer<typeof ObservationExtractionResultSchema>;

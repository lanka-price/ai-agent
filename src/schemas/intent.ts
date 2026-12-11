import { z } from "zod";

export const IntentSchema = z.enum([
  "PRICE_LOOKUP",
  "PRICE_TREND",
  "PRICE_EXPLANATION",
  "MARKET_COMPARISON",
  "MARKET_RESEARCH",
  "NEWS_RESEARCH",
  "WEATHER_AGRICULTURE",
  "CROP_INVESTIGATION",
  "AGRICULTURE_LEARNING",
  "DEEP_RESEARCH",
  "GENERAL_AGRICULTURE",
]);

export type Intent = z.infer<typeof IntentSchema>;

export const IntentUnderstandingResultSchema = z.object({
  intent: IntentSchema,
  confidence: z.number().min(0).max(1),
  language: z.enum(["si", "ta", "en"]),
  entities: z.object({
    crops: z.array(z.string()).default([]),
    markets: z.array(z.string()).default([]),
    locations: z.array(z.string()).default([]),
    timeRange: z
      .object({
        start: z.string().optional(),
        end: z.string().optional(),
        granularity: z.enum(["day", "week", "month", "year"]).default("day"),
        relativeLabel: z.string().optional(),
      })
      .optional(),
  }),
  reasoning: z.string().optional(),
});

export type IntentUnderstandingResult = z.infer<typeof IntentUnderstandingResultSchema>;

import { z } from "zod";

export const LanguageSchema = z.enum(["si", "ta", "en"]);
export type Language = z.infer<typeof LanguageSchema>;

export const UnitSchema = z.enum([
  "kg",
  "g",
  "tonne",
  "100kg",
  "unit",
  "dozen",
  "bunch",
  "liter",
]);
export type Unit = z.infer<typeof UnitSchema>;

export const SourceOrganizationSchema = z.enum([
  "HARTI",
  "Department of Agriculture",
  "Ministry of Agriculture",
  "Department of Census and Statistics",
  "Department of Meteorology",
  "Other Government",
  "University",
  "FAO",
  "News",
  "Lanka Price",
  "Unknown",
]);
export type SourceOrganization = z.infer<typeof SourceOrganizationSchema>;

export const DataQualitySchema = z.enum([
  "verified",
  "normalized",
  "ambiguous",
  "conflicting",
  "incomplete",
  "outlier",
]);
export type DataQuality = z.infer<typeof DataQualitySchema>;

export const AggregationPeriodSchema = z.enum(["daily", "weekly", "monthly", "yearly", "raw"]);
export type AggregationPeriod = z.infer<typeof AggregationPeriodSchema>;

export const DifferentialResolutionSchema = z.enum(["confirmed", "partially_resolved", "unresolved"]);
export type DifferentialResolution = z.infer<typeof DifferentialResolutionSchema>;

export const TimeRangeSchema = z.object({
  start: z.union([z.string(), z.coerce.date()]).optional(),
  end: z.union([z.string(), z.coerce.date()]).optional(),
  granularity: z.enum(["day", "week", "month", "year"]).default("day"),
  relativeLabel: z.string().optional(),
});
export type TimeRange = z.infer<typeof TimeRangeSchema>;

export const FreshnessStatusSchema = z.enum(["fresh", "aging", "stale", "unknown"]);
export type FreshnessStatus = z.infer<typeof FreshnessStatusSchema>;

export const NormalizedLocationSchema = z.object({
  raw: z.string(),
  canonicalName: z.string(),
  district: z.string().optional(),
  province: z.string().optional(),
  type: z.enum(["farm", "market", "weather", "unknown"]).default("unknown"),
});
export type NormalizedLocation = z.infer<typeof NormalizedLocationSchema>;

export const AgentErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  node: z.string().optional(),
  timestamp: z.coerce.date().default(() => new Date()),
  fatal: z.boolean().default(false),
});
export type AgentError = z.infer<typeof AgentErrorSchema>;

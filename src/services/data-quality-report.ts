/**
 * Read-only data quality monitoring (Phase 4 guardrail from the integrated-system audit).
 * Computes point-in-time counts/coverage over the live commodity/market/price catalog.
 *
 * This module NEVER writes, deletes, or corrects data — it only reports. See
 * docs/product-integration-completion.md for how this is expected to be used (an operational
 * dashboard/alert input, not an automatic cleanup mechanism).
 */
import { commodityRepository, marketRepository } from "../infrastructure/database/repositories.js";
import { getSupabasePublicClient } from "../infrastructure/database/supabase/client.js";
import { classifyCommodityQuality, CommodityQuality } from "./commodity-quality.js";

export interface DataQualityReport {
  generatedAt: string;
  commodityQuality: Record<CommodityQuality, number>;
  commodityTotal: number;
  marketMetadata: {
    total: number;
    missingDistrict: number;
    missingProvince: number;
    distinctProvinces: number;
    distinctDistricts: number;
  };
  priceSourceCoverage: { sourceId: string; rowCount: number; latestDate: string | null }[];
  unitAnomalies: { commodityId: number; name: string; unit: string | null; reason: string }[];
}

export async function buildDataQualityReport(): Promise<DataQualityReport> {
  const [commodities, markets] = await Promise.all([commodityRepository.list(), marketRepository.list()]);

  const commodityQuality: Record<CommodityQuality, number> = {
    VERIFIED: 0, NORMALIZED: 0, SUSPECT: 0, EXTRACTION_ARTIFACT: 0, UNKNOWN: 0,
  };
  const unitAnomalies: DataQualityReport["unitAnomalies"] = [];
  for (const commodity of commodities) {
    const quality = classifyCommodityQuality(commodity.name);
    commodityQuality[quality] += 1;
    if (quality === "SUSPECT") {
      unitAnomalies.push({
        commodityId: commodity.id, name: commodity.name, unit: commodity.unit,
        reason: "Name embeds a unit fragment (e.g. 'Rs./Each') inconsistent with normalized unit handling.",
      });
    }
  }

  const missingDistrict = markets.filter((m) => !m.district).length;
  const missingProvince = markets.filter((m) => !m.province).length;
  const distinctProvinces = new Set(markets.map((m) => m.province).filter(Boolean)).size;
  const distinctDistricts = new Set(markets.map((m) => m.district).filter(Boolean)).size;

  const sourceCoverage: DataQualityReport["priceSourceCoverage"] = [];
  const client = getSupabasePublicClient();
  // Best-effort distinct-source discovery: PostgREST has no SELECT DISTINCT, and the price table
  // is too large to scan fully here, so this samples both ends of the date range to catch sources
  // that were onboarded at different points in the series (e.g. CBSL joining mid-series per the
  // integrated-system audit) rather than assuming a single ordering surfaces every source.
  const [{ data: earliest }, { data: latestRows }] = await Promise.all([
    client.from("price").select("source_id").order("date", { ascending: true }).limit(500),
    client.from("price").select("source_id").order("date", { ascending: false }).limit(500),
  ]);
  const distinctSources = Array.from(
    new Set([...(earliest ?? []), ...(latestRows ?? [])].map((row: any) => row.source_id))
  ).filter(Boolean) as string[];
  for (const sourceId of distinctSources) {
    const [{ count }, { data: latest }] = await Promise.all([
      client.from("price").select("*", { count: "exact", head: true }).eq("source_id", sourceId),
      client.from("price").select("date").eq("source_id", sourceId).order("date", { ascending: false }).limit(1),
    ]);
    sourceCoverage.push({ sourceId, rowCount: count ?? 0, latestDate: latest?.[0]?.date ?? null });
  }

  return {
    generatedAt: new Date().toISOString(),
    commodityQuality,
    commodityTotal: commodities.length,
    marketMetadata: { total: markets.length, missingDistrict, missingProvince, distinctProvinces, distinctDistricts },
    priceSourceCoverage: sourceCoverage,
    unitAnomalies,
  };
}

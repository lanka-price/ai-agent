export type FreshnessStatus = "CURRENT_VERIFIED" | "LAST_KNOWN" | "STALE";

export interface Commodity {
  id: number;
  name: string;
  category: string;
  unit: string | null;
}

export interface Market {
  id: number;
  name: string;
  district: string | null;
  province: string | null;
}

export interface PriceObservation {
  id: string;
  date: string;
  commodity: Commodity;
  market: Market;
  priceLow: number | null;
  priceHigh: number | null;
  priceAverage: number;
  sourceId: string;
  sourcePdf: string;
  priceType: string;
  unit: string;
}

export interface PriceDimensions {
  commodityId: number;
  marketId?: number;
  sourceId?: string;
  priceType?: string;
  unit?: string;
  date?: string;
  startDate?: string;
  endDate?: string;
}

export interface HistoryCursor {
  date: string;
  id: string;
}

export interface HistoryQuery extends PriceDimensions {
  startDate?: string;
  endDate?: string;
  limit: number;
  cursor?: HistoryCursor;
}

export interface HistoryPage {
  rows: PriceObservation[];
  nextCursor?: HistoryCursor;
}

export interface PriceCoverage {
  recordCount: number;
  earliestDate?: string;
  latestDate?: string;
}

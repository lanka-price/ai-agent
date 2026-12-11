import { HistoryPage, HistoryQuery, PriceCoverage, PriceDimensions, PriceObservation } from "../../domain/price.js";

export interface PriceRepository {
  latest(query: PriceDimensions): Promise<PriceObservation[]>;
  history(query: HistoryQuery): Promise<HistoryPage>;
  coverage(query: PriceDimensions): Promise<PriceCoverage>;
}

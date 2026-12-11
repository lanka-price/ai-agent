import { Market } from "../../domain/price.js";

export interface MarketRepository {
  list(): Promise<Market[]>;
  resolve(input: string): Promise<Market>;
  search(input: string, limit?: number): Promise<Market[]>;
}

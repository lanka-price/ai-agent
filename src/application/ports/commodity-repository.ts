import { Commodity } from "../../domain/price.js";

export interface CommodityRepository {
  list(): Promise<Commodity[]>;
  resolve(input: string): Promise<Commodity>;
  search(input: string, limit?: number): Promise<Commodity[]>;
}

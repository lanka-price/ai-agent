import { CommodityRepository } from "../../../application/ports/commodity-repository.js";
import { MarketRepository } from "../../../application/ports/market-repository.js";
import { databaseUnavailable } from "../../../domain/errors.js";
import { Commodity, Market } from "../../../domain/price.js";
import { getSupabasePublicClient } from "./client.js";
import { resolveNamedEntity, searchNamedEntities } from "./entity-resolution.js";
import { classifyCommodityQuality, isHiddenFromPickers } from "../../../services/commodity-quality.js";

const CACHE_TTL_MS = 5 * 60_000;

export class SupabaseCommodityRepository implements CommodityRepository {
  private cache?: { expiresAt: number; rows: Commodity[] };

  public async list(): Promise<Commodity[]> {
    if (this.cache && this.cache.expiresAt > Date.now()) return [...this.cache.rows];
    const { data, error } = await getSupabasePublicClient()
      .from("commodity")
      .select("id,name,category,unit")
      .order("id", { ascending: true })
      .limit(1000);
    if (error) throw databaseUnavailable(error);
    const rows = (data ?? []) as Commodity[];
    this.cache = { expiresAt: Date.now() + CACHE_TTL_MS, rows };
    return [...rows];
  }

  public async resolve(input: string): Promise<Commodity> {
    return resolveNamedEntity(input, await this.list(), "commodity");
  }

  public async search(input: string, limit = 20): Promise<Commodity[]> {
    // Never suggest a PDF-extraction artifact ("(cid:216)...", footnote sentences, etc. — see
    // services/commodity-quality.ts) in a user-facing picker/autocomplete. This only affects
    // search/discovery; direct id-based lookups (resolve/list) are untouched, so existing price
    // history for these rows remains fully queryable.
    const pool = (await this.list()).filter((c) => !isHiddenFromPickers(classifyCommodityQuality(c.name)));
    return searchNamedEntities(input, pool, limit);
  }
}

export class SupabaseMarketRepository implements MarketRepository {
  private cache?: { expiresAt: number; rows: Market[] };

  public async list(): Promise<Market[]> {
    if (this.cache && this.cache.expiresAt > Date.now()) return [...this.cache.rows];
    const { data, error } = await getSupabasePublicClient()
      .from("market")
      .select("id,name,district,province")
      .order("id", { ascending: true })
      .limit(100);
    if (error) throw databaseUnavailable(error);
    const rows = (data ?? []) as Market[];
    this.cache = { expiresAt: Date.now() + CACHE_TTL_MS, rows };
    return [...rows];
  }

  public async resolve(input: string): Promise<Market> {
    return resolveNamedEntity(input, await this.list(), "market");
  }

  public async search(input: string, limit = 20): Promise<Market[]> {
    return searchNamedEntities(input, await this.list(), limit);
  }
}

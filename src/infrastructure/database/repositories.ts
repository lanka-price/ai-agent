import { PriceRepository } from "../../application/ports/price-repository.js";
import { config } from "../../config/index.js";
import { PrismaPriceRepository } from "./prisma/price-repository.js";
import { SupabasePriceRepository } from "./supabase/price-repository.js";
import { SupabaseCommodityRepository, SupabaseMarketRepository } from "./supabase/reference-repositories.js";

export const commodityRepository = new SupabaseCommodityRepository();
export const marketRepository = new SupabaseMarketRepository();
export const priceRepository: PriceRepository =
  config.priceRepositoryDriver === "prisma" ? new PrismaPriceRepository() : new SupabasePriceRepository();

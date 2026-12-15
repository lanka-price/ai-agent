import { z } from "zod";
import { commodityRepository, marketRepository } from "../../infrastructure/database/repositories.js";
import { agricultureDataService, NO_VERIFIED_PRICE_MESSAGE } from "../../services/data_intelligence.js";

export { NO_VERIFIED_PRICE_MESSAGE };

export const GetCurrentPriceInputSchema = z.object({
  productId: z.string().describe("Commodity database ID, canonical name, legacy slug, Sinhala name, or Tamil name"),
  marketId: z.string().describe("Market database ID, canonical name, or legacy slug"),
  sourceOrganization: z.string().default("HARTI"),
  priceType: z.enum(["wholesale", "retail"]).default("wholesale"),
  unit: z.string().default("Rs/kg"),
});

export const GetPriceHistoryInputSchema = z.object({
  productId: z.string(), marketId: z.string(),
  days: z.number().int().min(1).max(3650).default(30),
  sourceOrganization: z.string().default("HARTI"),
  priceType: z.enum(["wholesale", "retail"]).default("wholesale"),
  unit: z.string().default("Rs/kg"),
});

export const CompareMarketsInputSchema = z.object({ productId: z.string(), marketIds: z.array(z.string()).min(1).max(18) });
export const CompareCommoditiesInputSchema = z.object({
  marketId: z.string(),
  productIds: z.array(z.string()).min(2).max(6),
});

export class PriceTools {
  public static async getCurrentPrice(input: { productId: string; marketId: string; sourceOrganization?: string; priceType?: "wholesale" | "retail"; unit?: string }) {
    return agricultureDataService.getCurrentPrice({
      ...input,
      sourceOrganization: input.sourceOrganization ?? "HARTI",
      priceType: input.priceType ?? "wholesale",
      unit: input.unit ?? "Rs/kg",
    });
  }

  public static async getPriceHistory(input: z.infer<typeof GetPriceHistoryInputSchema>) {
    const endDate = new Date();
    const startDate = new Date(endDate.getTime() - input.days * 86_400_000);
    const result = await agricultureDataService.getHistoricalPrices({
      productId: input.productId, marketId: input.marketId, startDate, endDate,
      sourceOrganization: input.sourceOrganization, priceType: input.priceType, unit: input.unit,
      aggregation: "raw", limit: 500,
    });
    return {
      found: result.found,
      history: result.series.map(({ date, modalPrice, minPrice, maxPrice, unit, sourceOrganization, priceType }) => ({ date, modalPrice, minPrice, maxPrice, unit, sourceOrganization, priceType })),
      nextCursor: result.nextCursor,
      message: result.found ? undefined : NO_VERIFIED_PRICE_MESSAGE,
    };
  }

  public static async compareMarkets(input: z.infer<typeof CompareMarketsInputSchema>) {
    const commodity = await commodityRepository.resolve(input.productId);
    const comparisons = [];
    for (const marketId of input.marketIds) {
      const result = await agricultureDataService.getCurrentPrice({
        productId: input.productId, marketId, sourceOrganization: "HARTI", priceType: "wholesale", unit: "Rs/kg",
      });
      if (result.data) {
        comparisons.push({
          marketId: result.data.marketId, marketName: result.data.marketName,
          modalPrice: result.data.modalPrice, minPrice: result.data.minPrice, maxPrice: result.data.maxPrice,
          unit: result.data.unit, date: result.data.date,
        });
      }
    }
    return { productId: String(commodity.id), productName: commodity.name, comparisons };
  }

  /** Latest observed prices for several crops at one market. Crops with no row are omitted. */
  public static async compareCommodities(input: z.infer<typeof CompareCommoditiesInputSchema>) {
    const market = await marketRepository.resolve(input.marketId);
    const comparisons = [];
    for (const productId of input.productIds) {
      const result = await agricultureDataService.getCurrentPrice({
        productId, marketId: input.marketId, sourceOrganization: "HARTI", priceType: "wholesale", unit: "Rs/kg",
      });
      if (result.data) {
        comparisons.push({
          productId: result.data.productId,
          productName: result.data.productName,
          modalPrice: result.data.modalPrice,
          minPrice: result.data.minPrice,
          maxPrice: result.data.maxPrice,
          unit: result.data.unit,
          date: result.data.date,
        });
      }
    }
    return { marketId: String(market.id), marketName: market.name, comparisons };
  }

  public static async searchProducts(query: string) { return commodityRepository.search(query); }
  public static async searchMarkets(query: string) { return marketRepository.search(query); }
}

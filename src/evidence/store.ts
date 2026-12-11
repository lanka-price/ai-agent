import { Evidence, EvidenceSchema, SourceDocument } from "../schemas/evidence.js";

export class EvidenceStore {
  private items: Map<string, Evidence> = new Map();

  public addEvidence(evidence: Omit<Evidence, "id" | "retrievedAt"> & { id?: string; retrievedAt?: Date }): Evidence {
    const id = evidence.id || `ev_${Math.random().toString(36).slice(2, 10)}`;
    const fullItem = EvidenceSchema.parse({
      ...evidence,
      id,
      retrievedAt: evidence.retrievedAt || new Date(),
    });
    this.items.set(id, fullItem);
    return fullItem;
  }

  public get(id: string): Evidence | undefined {
    return this.items.get(id);
  }

  public getAll(): Evidence[] {
    return Array.from(this.items.values());
  }

  public getByType(type: string): Evidence[] {
    return this.getAll().filter((e) => e.type === type);
  }

  public clear(): void {
    this.items.clear();
  }

  /**
   * Helper to build Evidence from a database PriceRecord.
   */
  public static fromPriceRecord(record: {
    productId: string;
    productName: string;
    marketId: string;
    marketName: string;
    date: Date;
    modalPrice: number;
    minPrice?: number | null;
    maxPrice?: number | null;
    unit: string;
  }): Evidence {
    const claimText = `${record.productName} in ${record.marketName} was Rs. ${record.modalPrice} per ${record.unit} on ${record.date.toISOString().split("T")[0]}.`;
    return EvidenceSchema.parse({
      id: `price_ev_${record.productId}_${record.marketId}_${record.date.toISOString().split("T")[0]}`,
      type: "price_db",
      claimText,
      relevance: 1.0,
      authority: 1.0,
      freshness: 1.0,
      publishedAt: record.date,
      retrievedAt: new Date(),
      metadata: {
        productId: record.productId,
        marketId: record.marketId,
        modalPrice: record.modalPrice,
        minPrice: record.minPrice,
        maxPrice: record.maxPrice,
        unit: record.unit,
      },
    });
  }

  /**
   * Helper to build Evidence from a Web SourceDocument.
   */
  public static fromWebSource(source: SourceDocument, snippet: string): Evidence {
    return EvidenceSchema.parse({
      id: `web_ev_${Math.random().toString(36).slice(2, 10)}`,
      type: "web",
      claimText: snippet,
      sourceId: source.id,
      sourceUrl: source.url,
      sourceTitle: source.title,
      relevance: 0.85,
      authority: source.authorityScore,
      freshness: source.freshnessStatus === "fresh" ? 1.0 : 0.6,
      publishedAt: source.publishedAt,
      retrievedAt: new Date(),
    });
  }
}

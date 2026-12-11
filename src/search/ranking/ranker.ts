import { ParsedDocument } from "../html/index.js";

export interface SearchCandidate {
  url: string;
  parsedDoc: ParsedDocument;
  authorityScore: number;
  publishedAt?: Date;
}

export interface RankedDocument {
  url: string;
  title: string;
  snippet: string;
  totalScore: number;
  features: {
    textRelevance: number;
    titleMatch: number;
    cropMatch: number;
    locationMatch: number;
    freshnessScore: number;
    authorityScore: number;
  };
  parsedDoc: ParsedDocument;
}

export class ClassicalSearchRanker {
  /**
   * Ranks candidates using deterministic multi-feature classical scoring.
   */
  public rank(
    candidates: SearchCandidate[],
    query: string,
    targetCrops: string[] = [],
    targetLocations: string[] = []
  ): RankedDocument[] {
    const queryTokens = this.tokenize(query);

    const ranked: RankedDocument[] = candidates.map((cand) => {
      const title = cand.parsedDoc.metadata.title || "";
      const content = cand.parsedDoc.mainContent || "";

      // 1. Text relevance (term frequency across main content)
      const textRelevance = this.computeTermFrequency(content, queryTokens);

      // 2. Title match (heavy weight for query terms appearing in title)
      const titleMatch = this.computeTermFrequency(title, queryTokens) * 3.0;

      // 3. Crop match
      let cropMatch = 0;
      for (const crop of targetCrops) {
        const cropLower = crop.toLowerCase();
        const cropSpaced = cropLower.replace(/_/g, " ");
        const words = cropSpaced.split(" ");
        const matchesCrop =
          title.toLowerCase().includes(cropLower) ||
          title.toLowerCase().includes(cropSpaced) ||
          words.some((w) => w.length > 3 && title.toLowerCase().includes(w));
        const contentMatches =
          content.toLowerCase().includes(cropLower) ||
          content.toLowerCase().includes(cropSpaced) ||
          words.some((w) => w.length > 3 && content.toLowerCase().includes(w));

        if (matchesCrop) {
          cropMatch += 2.0;
        } else if (contentMatches) {
          cropMatch += 1.0;
        }
      }

      // 4. Location match
      let locationMatch = 0;
      for (const loc of targetLocations) {
        if (title.toLowerCase().includes(loc.toLowerCase())) {
          locationMatch += 2.0;
        } else if (content.toLowerCase().includes(loc.toLowerCase())) {
          locationMatch += 1.0;
        }
      }

      // 5. Date freshness decay
      let freshnessScore = 0.5; // default if date missing
      const pubDate = cand.publishedAt || cand.parsedDoc.metadata.publishedAt;
      if (pubDate) {
        const daysOld = Math.max(0, (Date.now() - pubDate.getTime()) / (1000 * 60 * 60 * 24));
        freshnessScore = Math.exp(-daysOld / 365); // exponential decay with 1-year half-life
      }

      // 6. Domain authority
      const authorityScore = cand.authorityScore || 0.5;

      // Composite classical ranking formula
      const totalScore =
        textRelevance * 0.3 +
        titleMatch * 0.25 +
        cropMatch * 0.15 +
        locationMatch * 0.1 +
        freshnessScore * 0.1 +
        authorityScore * 0.1;

      // Extract a representative snippet containing highest query term density
      const snippet = this.generateSnippet(content, queryTokens);

      return {
        url: cand.url,
        title,
        snippet,
        totalScore: Math.round(totalScore * 1000) / 1000,
        features: {
          textRelevance: Math.round(textRelevance * 100) / 100,
          titleMatch: Math.round(titleMatch * 100) / 100,
          cropMatch: Math.round(cropMatch * 100) / 100,
          locationMatch: Math.round(locationMatch * 100) / 100,
          freshnessScore: Math.round(freshnessScore * 100) / 100,
          authorityScore: Math.round(authorityScore * 100) / 100,
        },
        parsedDoc: cand.parsedDoc,
      };
    });

    return ranked.sort((a, b) => b.totalScore - a.totalScore);
  }

  private tokenize(text: string): string[] {
    return text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((t) => t.length > 1);
  }

  private computeTermFrequency(text: string, tokens: string[]): number {
    if (!text || tokens.length === 0) return 0;
    const textLower = text.toLowerCase();
    let matches = 0;
    for (const token of tokens) {
      const occurrences = textLower.split(token).length - 1;
      matches += Math.min(occurrences, 5); // cap per-term impact
    }
    return matches;
  }

  private generateSnippet(content: string, tokens: string[], snippetLength: number = 200): string {
    if (!content) return "";
    const sentences = content.split(/(?<=[.?!])\s+/);

    let bestSentence = sentences[0] || "";
    let bestScore = -1;

    for (const sent of sentences) {
      let score = 0;
      const lower = sent.toLowerCase();
      for (const t of tokens) {
        if (lower.includes(t)) score++;
      }
      if (score > bestScore) {
        bestScore = score;
        bestSentence = sent;
      }
    }

    if (bestSentence.length > snippetLength) {
      return bestSentence.slice(0, snippetLength) + "...";
    }
    return bestSentence;
  }
}

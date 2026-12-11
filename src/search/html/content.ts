import * as cheerio from "cheerio";

export class MainContentExtractor {
  /**
   * Extracts clean main text content using classical DOM heuristics.
   */
  public extract($: cheerio.CheerioAPI): string {
    // 1. Check for primary semantic container elements first
    const primaryContainers = $("article, main, .article-body, .entry-content, #content, .post-content");
    if (primaryContainers.length > 0) {
      const bestContainer = this.findBestScoredNode($, primaryContainers);
      if (bestContainer) {
        const text = this.extractTextFromNode($, bestContainer);
        if (text.length > 200) {
          return text;
        }
      }
    }

    // 2. Fallback to scoring all structural block elements
    const blockCandidates = $("div, section, body");
    const bestNode = this.findBestScoredNode($, blockCandidates);
    if (bestNode) {
      return this.extractTextFromNode($, bestNode);
    }

    // 3. Last resort: aggregate paragraphs
    const paragraphs: string[] = [];
    $("p").each((_, p) => {
      const pText = $(p).text().trim();
      if (pText.length > 20) {
        paragraphs.push(pText);
      }
    });

    return paragraphs.join("\n\n");
  }

  private findBestScoredNode($: cheerio.CheerioAPI, candidates: cheerio.Cheerio<any>): cheerio.Cheerio<any> | null {
    let bestScore = -1;
    let bestNode: cheerio.Cheerio<any> | null = null;

    candidates.each((_, el) => {
      const node = $(el);
      const score = this.scoreNode($, node);
      if (score > bestScore) {
        bestScore = score;
        bestNode = node;
      }
    });

    return bestNode;
  }

  private scoreNode($: cheerio.CheerioAPI, node: cheerio.Cheerio<any>): number {
    const text = node.text().trim();
    if (!text || text.length < 50) return 0;

    let score = 0;

    // Length feature
    score += Math.min(text.length / 50, 100);

    // Paragraph count feature
    const pCount = node.find("p").length;
    score += pCount * 15;

    // Heading proximity feature
    const headingCount = node.find("h1, h2, h3, h4").length;
    score += headingCount * 10;

    // Link density penalty: ratio of anchor text length to total text length
    const linkText = node.find("a").text().trim();
    const linkDensity = linkText.length / Math.max(text.length, 1);
    if (linkDensity > 0.5) {
      score *= 0.2; // Heavily penalize link-heavy directory/navigation blocks
    } else if (linkDensity > 0.3) {
      score *= 0.6;
    }

    // Semantic tag bonus
    const tagName = (node.prop("tagName") || "").toLowerCase();
    if (tagName === "article" || tagName === "main") {
      score += 50;
    }

    return score;
  }

  private extractTextFromNode($: cheerio.CheerioAPI, node: cheerio.Cheerio<any>): string {
    const lines: string[] = [];

    node.find("h1, h2, h3, h4, h5, h6, p, li, blockquote").each((_, el) => {
      const elText = $(el).text().trim();
      if (elText.length > 0) {
        lines.push(elText);
      }
    });

    if (lines.length === 0) {
      return node.text().trim().replace(/\s+/g, " ");
    }

    return lines.join("\n\n");
  }
}

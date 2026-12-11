import { createHash } from "node:crypto";
import { ParsedDocument } from "../html/index.js";

export interface TextChunk {
  chunkIndex: number;
  content: string;
  tokenCountEstimate: number;
  metadata: Record<string, any>;
}

export class DocumentChunker {
  public chunkDocument(
    document: ParsedDocument,
    baseMetadata: Record<string, any> = {},
    targetTokens = 600,
    overlapTokens = 80
  ): TextChunk[] {
    const title = document.metadata.title;
    const prose = this.chunkText(
      `${title}\n\n${document.mainContent}`,
      targetTokens * 4,
      overlapTokens * 4,
      { ...baseMetadata, documentTitle: title, contentKind: "prose" }
    );
    const tableChunks: TextChunk[] = [];
    for (const [tableIndex, table] of document.tables.entries()) {
      const heading = table.caption || `Table ${tableIndex + 1}`;
      const headers = table.headers.length ? table.headers : [];
      for (const [rowIndex, row] of table.rows.entries()) {
        if (row.join("").replace(/[\s–—-]/gu, "").length < 3) continue;
        const values = row.map((value, index) => `${headers[index] || `Column ${index + 1}`}: ${value}`);
        const content = [`Document: ${title}`, `Section: ${heading}`, `Row: ${rowIndex + 1}`, ...values].join("\n");
        tableChunks.push({
          chunkIndex: 0,
          content,
          tokenCountEstimate: this.estimateTokens(content),
          metadata: { ...baseMetadata, documentTitle: title, sectionHeading: heading, contentKind: "table_row", tableIndex, rowIndex },
        });
      }
    }
    return [...prose, ...tableChunks].map((chunk, chunkIndex) => ({
      ...chunk, chunkIndex, metadata: { ...chunk.metadata, chunkIndex },
    }));
  }

  /**
   * Splits document text into clean semantic chunks with sentence boundary preservation.
   */
  public chunkText(
    text: string,
    targetChunkSize: number = 800,
    chunkOverlap: number = 100,
    baseMetadata: Record<string, any> = {}
  ): TextChunk[] {
    if (!text || text.trim().length === 0) return [];

    const paragraphs = text.split(/\n\n+/);
    const chunks: TextChunk[] = [];
    let currentChunk = "";
    let chunkIndex = 0;

    for (const para of paragraphs) {
      const trimmed = para.trim();
      if (!trimmed) continue;

      if ((currentChunk + "\n\n" + trimmed).length <= targetChunkSize) {
        currentChunk = currentChunk ? currentChunk + "\n\n" + trimmed : trimmed;
      } else {
        if (currentChunk) {
          chunks.push({
            chunkIndex,
            content: currentChunk,
          tokenCountEstimate: this.estimateTokens(currentChunk),
            metadata: { ...baseMetadata, chunkIndex },
          });
          chunkIndex++;

          // Carry over overlap slice from the end of currentChunk
          const overlapText = Array.from(currentChunk).slice(-chunkOverlap).join("");
          currentChunk = overlapText + "\n\n" + trimmed;
        } else {
          // If a single paragraph is larger than targetChunkSize, chunk by sentence
          const sentences = trimmed.split(/(?<=[.!?。！？\u0964])\s+/u);
          for (const sent of sentences) {
            if ((currentChunk + " " + sent).length <= targetChunkSize) {
              currentChunk = currentChunk ? currentChunk + " " + sent : sent;
            } else {
              if (currentChunk) {
                chunks.push({
                  chunkIndex,
                  content: currentChunk,
                  tokenCountEstimate: this.estimateTokens(currentChunk),
                  metadata: { ...baseMetadata, chunkIndex },
                });
                chunkIndex++;
              }
              currentChunk = sent;
            }
          }
        }
      }
    }

    if (currentChunk.trim().length > 0) {
      chunks.push({
        chunkIndex,
        content: currentChunk.trim(),
        tokenCountEstimate: this.estimateTokens(currentChunk),
        metadata: { ...baseMetadata, chunkIndex },
      });
    }

    return chunks;
  }

  /**
   * Generates SHA-256 hash of content for deduplication.
   */
  public hashContent(content: string): string {
    return createHash("sha256").update(content.trim()).digest("hex");
  }

  private estimateTokens(content: string): number {
    const codePoints = Array.from(content).length;
    const words = content.trim().split(/\s+/u).filter(Boolean).length;
    return Math.max(1, Math.ceil(Math.max(codePoints / 4, words * 1.25)));
  }
}

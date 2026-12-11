export * from "./cleaner.js";
export * from "./metadata.js";
export * from "./content.js";
export * from "./tables.js";
export * from "./links.js";

import { HtmlCleaner } from "./cleaner.js";
import { MetadataExtractor, ExtractedMetadata } from "./metadata.js";
import { MainContentExtractor } from "./content.js";
import { TableExtractor, ExtractedTable } from "./tables.js";
import { LinkExtractor, ExtractedLink } from "./links.js";

export interface ParsedDocument {
  metadata: ExtractedMetadata;
  mainContent: string;
  tables: ExtractedTable[];
  links: ExtractedLink[];
}

export class HtmlParserEngine {
  private cleaner = new HtmlCleaner();
  private metadataExtractor = new MetadataExtractor();
  private contentExtractor = new MainContentExtractor();
  private tableExtractor = new TableExtractor();
  private linkExtractor = new LinkExtractor();

  public parse(rawHtml: string, url: string): ParsedDocument {
    // 1. Extract metadata, tables, and links BEFORE destructive cleaning
    const $raw = this.cleaner.clean(rawHtml);
    const metadata = this.metadataExtractor.extract($raw, url);
    const tables = this.tableExtractor.extract($raw);
    const links = this.linkExtractor.extract($raw, url);

    // 2. Extract clean main article text
    const mainContent = this.contentExtractor.extract($raw);

    return {
      metadata,
      mainContent,
      tables,
      links,
    };
  }
}

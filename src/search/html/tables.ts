import * as cheerio from "cheerio";

export interface ExtractedTable {
  caption?: string;
  headers: string[];
  rows: string[][];
  rowCount: number;
}

export class TableExtractor {
  public extract($: cheerio.CheerioAPI): ExtractedTable[] {
    const tables: ExtractedTable[] = [];

    $("table").each((_, tableEl) => {
      const table = $(tableEl);
      const caption = table.find("caption").first().text().trim() || undefined;

      const headers: string[] = [];
      table.find("thead th, tr:first-child th").each((_, th) => {
        headers.push($(th).text().trim());
      });

      const rows: string[][] = [];
      table.find("tbody tr, tr").each((i, tr) => {
        // Skip header row if already extracted from first tr
        if (headers.length > 0 && i === 0 && $(tr).find("th").length > 0) {
          return;
        }

        const cells: string[] = [];
        $(tr)
          .find("td, th")
          .each((_, cell) => {
            cells.push($(cell).text().trim().replace(/\s+/g, " "));
          });

        if (cells.length > 0) {
          rows.push(cells);
        }
      });

      if (rows.length > 0 || headers.length > 0) {
        tables.push({
          caption,
          headers,
          rows,
          rowCount: rows.length,
        });
      }
    });

    return tables;
  }
}

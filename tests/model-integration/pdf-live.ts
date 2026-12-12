import { readFileSync } from "node:fs";
import { decideClaim } from "../../src/claims/atomic.js";
import { PdfExtractor } from "../../src/ingestion/pdf/extractor.js";
import { ocrPagesRead, resetOcrPagesRead } from "../../src/ingestion/pdf/ocr.js";

const bytes = new Uint8Array(readFileSync("/tmp/lp-pdf/bottle-gourd.pdf"));
resetOcrPagesRead();
const extracted = await new PdfExtractor().extract(bytes, "Bottle-gourd.pdf");
const page = extracted.pages[0];
const line = page?.text.split(/\n/).map((item) => item.trim()).find((item) => item.includes("ලබු") && item.length > 12 && !/\d/.test(item)) ?? "";
const unit = {
  id: "p1",
  tool: "inspect_document",
  text: page?.text ?? "",
  entities: [],
  dimensions: ["crop_suitability"] as const,
  geographicScope: [],
  authorityDomains: ["retrieved_document"],
};
const supported = decideClaim({
  id: "c1", text: line, type: "OBSERVED_FACT", entities: [], evidenceIds: [], sentenceIndex: 0,
}, [unit]);
const rejected = decideClaim({
  id: "c2", text: "ලබු සඳහා දිනකට 9000 ml යොදන්න.", type: "OBSERVED_FACT", entities: [], evidenceIds: [], sentenceIndex: 0,
}, [unit]);
console.log(JSON.stringify({
  title: extracted.title,
  pageCount: extracted.pageCount,
  ocrPages: ocrPagesRead(),
  pages: extracted.pages.map((item) => ({
    pageNumber: item.pageNumber,
    method: item.extractionMethod,
    confidence: item.ocrConfidence === undefined ? undefined : Math.round(item.ocrConfidence),
    chars: item.text.length,
  })),
  warnings: extracted.warnings,
  question: { citedPage: page?.pageNumber, line: line.slice(0, 120), exactClaim: supported.verdict, inventedDose: rejected.verdict },
}, null, 2));

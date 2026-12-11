/**
 * Read-only data quality report (see src/services/data-quality-report.ts). Prints a point-in-time
 * snapshot of catalog/coverage health. Never modifies data. Run with: npx tsx scripts/data-quality-report.ts
 */
import { buildDataQualityReport } from "../src/services/data-quality-report.js";

buildDataQualityReport()
  .then((report) => {
    console.log(JSON.stringify(report, null, 2));
  })
  .catch((err) => {
    console.error("Data quality report failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });

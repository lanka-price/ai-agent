import { readFileSync } from "node:fs";
import { confidentCrop } from "../src/ingestion/crops.js";

/** Classify exported untagged chunks: [{id, title, opening}, ...]. Prints id and crop. */
const rows = JSON.parse(readFileSync(process.argv[2] ?? "/dev/stdin", "utf8")) as Array<{ id: number; title?: string; opening?: string }>;
const counts = new Map<string, number>();
for (const row of rows) {
  const crop = confidentCrop(row.title, row.opening);
  if (!crop) continue;
  counts.set(crop, (counts.get(crop) ?? 0) + 1);
  process.stdout.write(`${row.id}\t${crop}\n`);
}
console.error(JSON.stringify({ tagged: [...counts.values()].reduce((sum, n) => sum + n, 0), byCrop: Object.fromEntries([...counts.entries()].sort()) }));

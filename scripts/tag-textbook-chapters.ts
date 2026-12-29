import { clearLessonCache } from "../src/api/lessons.js";
import { applyChapterTag, countTopicChunks, tagTextbookChunks } from "../src/ingestion/textbook-chapters.js";
import type { AgriChunkMetadata } from "../src/ingestion/types.js";
import { SupabaseAgriRepository } from "../src/repositories/supabase_agri_repository.js";

const WRITE = process.argv.includes("--write");
const SOURCES = [
  "http://www.edupub.gov.lk/Administrator/Sinhala/10/agri%2010%20S/agri%20food%2010%20S.pdf",
  "http://www.edupub.gov.lk/Administrator/Sinhala/11/agri%2011%20S/agri%2011%20S.pdf",
  "http://www.edupub.gov.lk/Administrator/Tamil/10/agri%20G-10%20T/Agri%20%26%20Food%20Tech%20-%20G-10%20(T).pdf",
  "http://www.edupub.gov.lk/Administrator/Tamil/11/Agriculture%20G-11%20T/AGRICULTURE_G%2011%20(TAMIL)_FINAL%20BOOK.pdf",
];

async function main(): Promise<void> {
  const repository = new SupabaseAgriRepository();
  const rows: Array<{ id: number; content: string; metadata: AgriChunkMetadata }> = [];
  const { getSupabaseServerClient } = await import("../src/infrastructure/database/supabase/client.js");
  const client = getSupabaseServerClient();
  for (const url of SOURCES) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await client.from("agri_documents").select("id,content,metadata").eq("source_url", url).order("id").range(from, from + 999);
      if (error) throw new Error(error.message);
      rows.push(...(data ?? []).map((row) => ({ id: Number(row.id), content: String(row.content ?? ""), metadata: row.metadata as AgriChunkMetadata })));
      if (!data || data.length < 1000) break;
    }
  }

  const bySource = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = bySource.get(row.metadata.source_url) ?? [];
    list.push(row);
    bySource.set(row.metadata.source_url, list);
  }

  const updates: Array<{ id: number; metadata: AgriChunkMetadata }> = [];
  for (const list of bySource.values()) {
    for (const row of tagTextbookChunks(list)) {
      const metadata = applyChapterTag(row.metadata, row.tag);
      if (JSON.stringify(metadata) !== JSON.stringify(row.metadata)) updates.push({ id: row.id, metadata });
    }
  }

  console.log(JSON.stringify({
    chunks: rows.length,
    updates: updates.length,
    counts: countTopicChunks(rows),
    write: WRITE,
  }, null, 2));

  if (!WRITE) return;
  for (const update of updates) await repository.updateMetadata(update.id, update.metadata);
  clearLessonCache();
  console.log(JSON.stringify({ written: updates.length }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

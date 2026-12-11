import { config } from "../../config/index.js";
import { getSupabaseServerClient } from "../database/supabase/client.js";

export interface StoredSourceObject { bucket: string; path: string; byteSize: number; }

export class SupabaseSourceStorage {
  readonly bucket = config.sourceStorageBucket;

  async storePdf(path: string, bytes: Uint8Array): Promise<StoredSourceObject> {
    if (bytes.byteLength > config.maxSourceBytes) throw new Error("SOURCE_SIZE_EXCEEDED");
    let lastError: { name?: string; message: string } | undefined;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { error } = await getSupabaseServerClient().storage.from(this.bucket).upload(path, bytes, {
        contentType: "application/pdf", upsert: false, cacheControl: "31536000",
      });
      if (!error || /duplicate|already exists|resource exists/i.test(`${error.name} ${error.message}`)) {
        return { bucket: this.bucket, path, byteSize: bytes.byteLength };
      }
      lastError = error;
      if (!/fetch failed|timeout|timed out|network|5\d\d/i.test(`${error.name} ${error.message}`) || attempt === 3) break;
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (attempt - 1)));
    }
    throw new Error(`STORAGE_WRITE_FAILED: ${lastError?.message ?? "unknown upload error"}`);
  }

  async download(path: string): Promise<Uint8Array> {
    const { data, error } = await getSupabaseServerClient().storage.from(this.bucket).download(path);
    if (error) throw new Error(`STORAGE_READ_FAILED: ${error.message}`);
    return new Uint8Array(await data.arrayBuffer());
  }

  async health(): Promise<{ status: "ok" | "unavailable"; bucket: string; detail?: string }> {
    const { data, error } = await getSupabaseServerClient().storage.getBucket(this.bucket);
    if (error) return { status: "unavailable", bucket: this.bucket, detail: error.message };
    return data.public ? { status: "unavailable", bucket: this.bucket, detail: "bucket_must_be_private" } : { status: "ok", bucket: this.bucket };
  }
}

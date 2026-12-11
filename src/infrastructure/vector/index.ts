import { VectorStore } from "../../application/ports/vector-store.js";
import { config } from "../../config/index.js";
import { SupabasePgVectorStore } from "./supabase-pgvector-store.js";

let singleton: VectorStore | undefined;

export function getVectorStore(): VectorStore {
  if (config.vectorStore === "pinecone") {
    throw new Error("VECTOR_STORE_UNAVAILABLE: Pinecone requires PINECONE_INDEX_HOST and an installed adapter; use VECTOR_STORE=supabase.");
  }
  singleton ??= new SupabasePgVectorStore();
  return singleton;
}

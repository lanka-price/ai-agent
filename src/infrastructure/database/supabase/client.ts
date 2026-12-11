import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { config } from "../../../config/index.js";
import { ApplicationError } from "../../../domain/errors.js";

let publicClient: SupabaseClient | undefined;
let serverClient: SupabaseClient | undefined;

export function getSupabasePublicClient(): SupabaseClient {
  if (publicClient) return publicClient;
  if (!config.supabaseUrl || !config.supabasePublishableKey) {
    throw new ApplicationError(
      "DATABASE_UNAVAILABLE",
      "SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are required for the Supabase price repository."
    );
  }

  publicClient = createClient(config.supabaseUrl, config.supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    db: { schema: "public" },
    global: { headers: { "X-Client-Info": "lanka-price-backend" } },
  });
  return publicClient;
}

/** Privileged server-only client. Never import this from browser code. */
export function getSupabaseServerClient(): SupabaseClient {
  if (serverClient) return serverClient;
  if (!config.supabaseUrl || !config.supabaseSecretKey) {
    throw new ApplicationError(
      "DATABASE_UNAVAILABLE",
      "SUPABASE_URL and SUPABASE_SECRET_KEY are required for persistent ingestion and RAG."
    );
  }
  serverClient = createClient(config.supabaseUrl, config.supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    db: { schema: "public" },
    global: { headers: { "X-Client-Info": "lanka-price-backend-server" } },
  });
  return serverClient;
}

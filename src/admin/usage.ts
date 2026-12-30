import { config } from "../config/index.js";
import { getSupabaseServerClient } from "../infrastructure/database/supabase/client.js";

/** Fire-and-forget daily counter. Tests skip the write so the suite cannot bill production usage. */
export function bumpUsage(provider: string, metric: string, delta = 1): void {
  if (config.nodeEnv === "test" || delta < 1) return;
  void getSupabaseServerClient()
    .rpc("bump_api_usage", { p_provider: provider, p_metric: metric, p_delta: delta })
    .then(({ error }) => {
      if (error) console.warn(`usage counter ${provider}/${metric}: ${error.message}`);
    }, () => undefined);
}

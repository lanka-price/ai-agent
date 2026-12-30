import { getSupabaseServerClient } from "../infrastructure/database/supabase/client.js";

export async function audit(actor: string, action: string, detail: Record<string, unknown>, result: string): Promise<void> {
  const { error } = await getSupabaseServerClient().from("admin_actions").insert({ actor, action, detail, result });
  if (error) throw new Error(`ADMIN_AUDIT_FAILED: ${error.message}`);
}

export async function recentActions(limit = 40): Promise<unknown[]> {
  const { data, error } = await getSupabaseServerClient()
    .from("admin_actions")
    .select("id,actor,action,detail,result,created_at")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`ADMIN_AUDIT_READ_FAILED: ${error.message}`);
  return data ?? [];
}

export async function corpusStats(): Promise<Record<string, unknown>> {
  const { data, error } = await getSupabaseServerClient().rpc("admin_corpus_stats");
  if (error) throw new Error(`ADMIN_STATS_FAILED: ${error.message}`);
  return (data ?? {}) as Record<string, unknown>;
}

export async function usageToday(): Promise<Array<{ provider: string; metric: string; count: number }>> {
  const day = new Date().toISOString().slice(0, 10);
  const { data, error } = await getSupabaseServerClient()
    .from("api_usage_daily")
    .select("provider,metric,count")
    .eq("day", day);
  if (error) throw new Error(`ADMIN_USAGE_FAILED: ${error.message}`);
  return (data ?? []).map((row) => ({ provider: String(row.provider), metric: String(row.metric), count: Number(row.count) }));
}

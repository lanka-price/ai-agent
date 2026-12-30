import { getSupabaseServerClient } from "../infrastructure/database/supabase/client.js";

export interface PushTokenRow {
  token: string;
  platform: string;
  district?: string | null;
  language?: string | null;
}

const EXPO_TOKEN = /^Expo(nent)?PushToken\[.+\]$/;

export function isExpoPushToken(token: string): boolean {
  return EXPO_TOKEN.test(token);
}

export async function registerPushToken(row: { token: string; platform: string; district?: string; language?: string }): Promise<void> {
  if (!isExpoPushToken(row.token)) throw new Error("INVALID_PUSH_TOKEN");
  const { error } = await getSupabaseServerClient().from("push_tokens").upsert({
    token: row.token,
    platform: row.platform,
    app_id: "lanka-price",
    district: row.district?.trim() || null,
    language: row.language ?? null,
    updated_at: new Date().toISOString(),
  }, { onConflict: "token" });
  if (error) throw new Error(`PUSH_REGISTER_FAILED: ${error.message}`);
}

export async function listPushTokens(district?: string): Promise<PushTokenRow[]> {
  let query = getSupabaseServerClient().from("push_tokens").select("token,platform,district,language");
  if (district) query = query.or(`district.eq.${district},district.is.null`);
  const { data, error } = await query;
  if (error) throw new Error(`PUSH_LIST_FAILED: ${error.message}`);
  return (data ?? []) as PushTokenRow[];
}

export async function sendExpoPush(tokens: string[], title: string, body: string, url?: string): Promise<{ sent: number; failed: number }> {
  const unique = [...new Set(tokens.filter(isExpoPushToken))];
  let sent = 0;
  let failed = 0;
  for (let offset = 0; offset < unique.length; offset += 100) {
    const chunk = unique.slice(offset, offset + 100).map((to) => ({
      to,
      title,
      body,
      sound: "default",
      data: url ? { url } : {},
    }));
    const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json" };
    const access = process.env.EXPO_ACCESS_TOKEN?.trim();
    if (access) headers.Authorization = `Bearer ${access}`;
    const response = await fetch("https://exp.host/--/api/v2/push/send", { method: "POST", headers, body: JSON.stringify(chunk) });
    if (!response.ok) {
      failed += chunk.length;
      continue;
    }
    const payload = await response.json() as { data?: Array<{ status?: string }> };
    for (const ticket of payload.data ?? []) {
      if (ticket.status === "ok") sent += 1;
      else failed += 1;
    }
  }
  return { sent, failed };
}

export async function recordPush(kind: string, topic: string | null, title: string, body: string, url: string | undefined, result: { sent: number; failed: number }, detail: Record<string, unknown> = {}): Promise<void> {
  const { error } = await getSupabaseServerClient().from("push_history").insert({
    kind, topic, title, body, url: url ?? null, sent: result.sent, failed: result.failed, detail,
  });
  if (error) throw new Error(`PUSH_HISTORY_FAILED: ${error.message}`);
}

export async function pushOverview(): Promise<{ tokens: number; districts: Record<string, number>; history: unknown[] }> {
  const client = getSupabaseServerClient();
  const [{ data: tokens, error: tokenError }, { data: history, error: historyError }] = await Promise.all([
    client.from("push_tokens").select("district"),
    client.from("push_history").select("id,kind,topic,title,sent,failed,created_at").order("created_at", { ascending: false }).limit(30),
  ]);
  if (tokenError) throw new Error(tokenError.message);
  if (historyError) throw new Error(historyError.message);
  const districts: Record<string, number> = {};
  for (const row of tokens ?? []) {
    const key = row.district?.trim() || "island";
    districts[key] = (districts[key] ?? 0) + 1;
  }
  return { tokens: tokens?.length ?? 0, districts, history: history ?? [] };
}

/** Off unless AUTO_PUSH_WARNINGS=true. Sends only new high or critical district warnings. */
export async function maybeAutoPushWarnings(): Promise<void> {
  if (process.env.AUTO_PUSH_WARNINGS !== "true") return;
  const since = new Date(Date.now() - 14 * 3600_000).toISOString();
  const { data, error } = await getSupabaseServerClient()
    .from("agri_documents")
    .select("content,metadata")
    .eq("metadata->>doc_type", "disaster_warning")
    .in("metadata->>severity", ["high", "critical"])
    .gte("metadata->>issued_at", since)
    .limit(20);
  if (error || !data?.length) return;
  for (const row of data) {
    const metadata = (row.metadata ?? {}) as { district?: string | null; doc_title?: string; event_key?: string };
    if (metadata.event_key?.endsWith(":sea")) continue;
    const district = metadata.district?.trim() || undefined;
    const tokens = await listPushTokens(district);
    const title = metadata.doc_title || "Weather warning";
    const body = String(row.content ?? "").replace(/\s+/g, " ").slice(0, 180);
    const result = await sendExpoPush(tokens.map((item) => item.token), title, body);
    await recordPush("auto", district ?? "island", title, body, undefined, result, { event_key: metadata.event_key });
  }
}

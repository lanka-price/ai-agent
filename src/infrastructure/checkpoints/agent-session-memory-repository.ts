import { getSupabaseServerClient } from "../database/supabase/client.js";

/**
 * Durable storage for the farmer agent's conversation memory (docs/sql/72_agent_session_memory.sql).
 *
 * One row per session holds both short-lived payloads — the conversation focus and the research
 * case — each with its own absolute expiry timestamp. The repository is dumb storage: it does not
 * know what a focus or a case means and never validates payloads (that is session-memory.ts's
 * job), it only reads and writes them.
 *
 * Access is server-side only (service-role key) behind the Express API, matching the trust model
 * of crop_investigation_sessions. Rows are removed by the agent-session-memory-cleanup Inngest
 * function once untouched for two days, and immediately by persistSessionMemory when a session has
 * nothing left to remember.
 */

const TABLE = "agent_session_memory";

export interface AgentSessionMemoryRecord {
  sessionId: string;
  focus: unknown;
  /** ISO timestamp; null when the row holds no focus. */
  focusExpiresAt: string | null;
  researchCase: unknown;
  /** ISO timestamp; null when the row holds no research case. */
  researchCaseExpiresAt: string | null;
}

export interface AgentSessionMemoryWrite {
  sessionId: string;
  focus: unknown;
  focusExpiresAt: string | null;
  researchCase: unknown;
  researchCaseExpiresAt: string | null;
}

/** Reads one session's stored payloads. Returns undefined when no row exists. Throws on database errors. */
export async function readAgentSessionMemory(sessionId: string): Promise<AgentSessionMemoryRecord | undefined> {
  const { data, error } = await getSupabaseServerClient()
    .from(TABLE)
    .select("session_id, focus, focus_expires_at, research_case, research_case_expires_at")
    .eq("session_id", sessionId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return undefined;
  return {
    sessionId: data.session_id as string,
    focus: data.focus ?? null,
    focusExpiresAt: data.focus_expires_at ?? null,
    researchCase: data.research_case ?? null,
    researchCaseExpiresAt: data.research_case_expires_at ?? null,
  };
}

/** Inserts or replaces one session's row. Throws on database errors. */
export async function writeAgentSessionMemory(record: AgentSessionMemoryWrite): Promise<void> {
  const { error } = await getSupabaseServerClient()
    .from(TABLE)
    .upsert({
      session_id: record.sessionId,
      focus: record.focus,
      focus_expires_at: record.focusExpiresAt,
      research_case: record.researchCase,
      research_case_expires_at: record.researchCaseExpiresAt,
      updated_at: new Date().toISOString(),
    }, { onConflict: "session_id" });
  if (error) throw error;
}

/** Removes one session's row (the session ended and nothing is left to remember). Throws on database errors. */
export async function deleteAgentSessionMemory(sessionId: string): Promise<void> {
  const { error } = await getSupabaseServerClient()
    .from(TABLE)
    .delete()
    .eq("session_id", sessionId);
  if (error) throw error;
}

/**
 * Deletes rows not written since `cutoff` (ISO timestamp). The longest expiry any payload can
 * carry is 60 minutes, so a row untouched for two days is certainly expired — this keeps the
 * delete filter a single indexed comparison instead of per-column expiry logic. Returns the
 * number of deleted rows. Throws on database errors.
 */
export async function deleteStaleAgentSessionMemory(cutoff: string): Promise<number> {
  const { count, error } = await getSupabaseServerClient()
    .from(TABLE)
    .delete({ count: "exact" })
    .lt("updated_at", cutoff);
  if (error) throw error;
  return count ?? 0;
}

import { config } from "../../config/index.js";
import { LankaPriceState, LankaPriceStateSchema } from "../../schemas/state.js";
import { CropCheckpointRecord, CropSessionStatus, StaleSessionVersionError } from "../../domain/crop/types.js";
import { getSupabaseServerClient } from "../database/supabase/client.js";

const mapRow = (row: any): CropCheckpointRecord => ({
  sessionId: row.session_id, threadId: row.thread_id, stateVersion: Number(row.state_version),
  graphNode: row.graph_node, status: row.status, serializedState: row.serialized_state,
  expiresAt: row.expires_at, createdAt: row.created_at, updatedAt: row.updated_at,
});

export class CropSessionRepository {
  async create(input: { sessionId: string; threadId: string; state: LankaPriceState; graphNode: string; status: CropSessionStatus }): Promise<CropCheckpointRecord> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + config.cropSessionTtlDays * 86_400_000).toISOString();
    const { data, error } = await getSupabaseServerClient().from("crop_investigation_sessions").insert({
      session_id: input.sessionId, thread_id: input.threadId, state_version: 1,
      graph_node: input.graphNode, status: input.status, serialized_state: input.state,
      expires_at: expiresAt,
    }).select("*").single();
    if (error) throw new Error(`CHECKPOINT_STORE_UNAVAILABLE: ${error.message}`);
    await this.event(input.sessionId, 1, "SESSION_STARTED", input.graphNode, { status: input.status });
    return mapRow(data);
  }

  async get(sessionId: string): Promise<CropCheckpointRecord | undefined> {
    const { data, error } = await getSupabaseServerClient().from("crop_investigation_sessions").select("*").eq("session_id", sessionId).maybeSingle();
    if (error) throw new Error(`CHECKPOINT_STORE_UNAVAILABLE: ${error.message}`);
    if (!data) return undefined;
    if (new Date(data.expires_at).getTime() <= Date.now() && !["RESOLVED", "PARTIALLY_RESOLVED", "UNRESOLVED", "EXPERT_ESCALATION"].includes(data.status)) {
      await getSupabaseServerClient().from("crop_investigation_sessions").update({ status: "EXPIRED", updated_at: new Date().toISOString() }).eq("session_id", sessionId);
      data.status = "EXPIRED";
    }
    return mapRow(data);
  }

  async claimResume(sessionId: string, expectedVersion: number): Promise<CropCheckpointRecord> {
    const { data, error } = await getSupabaseServerClient().from("crop_investigation_sessions")
      .update({ status: "RESUMING", updated_at: new Date().toISOString() })
      .eq("session_id", sessionId).eq("state_version", expectedVersion).eq("status", "WAITING_FOR_USER")
      .select("*").maybeSingle();
    if (error) throw new Error(`CHECKPOINT_STORE_UNAVAILABLE: ${error.message}`);
    if (!data) throw new StaleSessionVersionError(sessionId, expectedVersion);
    await this.event(sessionId, expectedVersion, "RESUME_CLAIMED", data.graph_node, {});
    return mapRow(data);
  }

  async completeResume(input: { sessionId: string; expectedVersion: number; state: LankaPriceState; graphNode: string; status: CropSessionStatus }): Promise<CropCheckpointRecord> {
    const { data, error } = await getSupabaseServerClient().from("crop_investigation_sessions")
      .update({ state_version: input.expectedVersion + 1, serialized_state: input.state,
        graph_node: input.graphNode, status: input.status, updated_at: new Date().toISOString() })
      .eq("session_id", input.sessionId).eq("state_version", input.expectedVersion).eq("status", "RESUMING")
      .select("*").maybeSingle();
    if (error) throw new Error(`CHECKPOINT_STORE_UNAVAILABLE: ${error.message}`);
    if (!data) throw new StaleSessionVersionError(input.sessionId, input.expectedVersion);
    await this.event(input.sessionId, input.expectedVersion + 1, input.status === "WAITING_FOR_USER" ? "QUESTION_READY" : "RESULT_READY", input.graphNode, { status: input.status });
    return mapRow(data);
  }

  async releaseResume(sessionId: string, expectedVersion: number): Promise<void> {
    const { error } = await getSupabaseServerClient().from("crop_investigation_sessions")
      .update({ status: "WAITING_FOR_USER", updated_at: new Date().toISOString() })
      .eq("session_id", sessionId).eq("state_version", expectedVersion).eq("status", "RESUMING");
    if (error) throw new Error(`CHECKPOINT_STORE_UNAVAILABLE: ${error.message}`);
  }

  state(record: CropCheckpointRecord): LankaPriceState {
    return LankaPriceStateSchema.parse(record.serializedState);
  }

  async health(): Promise<{ status: "ok" | "unavailable"; detail?: string }> {
    const { error } = await getSupabaseServerClient().from("crop_investigation_sessions").select("session_id", { head: true, count: "exact" });
    return error ? { status: "unavailable", detail: error.code } : { status: "ok" };
  }

  private async event(sessionId: string, stateVersion: number, eventType: string, graphNode: string, safePayload: Record<string, unknown>) {
    const { error } = await getSupabaseServerClient().from("crop_investigation_events").insert({
      session_id: sessionId, state_version: stateVersion, event_type: eventType, graph_node: graphNode, safe_payload: safePayload,
    });
    if (error) throw new Error(`CHECKPOINT_EVENT_WRITE_FAILED: ${error.message}`);
  }
}

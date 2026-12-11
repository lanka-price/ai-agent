import type { RunnableConfig } from "@langchain/core/runnables";
import {
  BaseCheckpointSaver, Checkpoint, CheckpointListOptions, CheckpointMetadata,
  CheckpointTuple, ChannelVersions, copyCheckpoint, getCheckpointId, PendingWrite,
  TASKS, WRITES_IDX_MAP,
} from "@langchain/langgraph-checkpoint";
import { getSupabaseServerClient } from "../database/supabase/client.js";

const encode = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const decode = (value: string): Uint8Array => Buffer.from(value, "base64");

export class SupabaseCheckpointSaver extends BaseCheckpointSaver {
  private async pendingWrites(threadId: string, ns: string, checkpointId: string) {
    const { data, error } = await getSupabaseServerClient().from("crop_graph_writes")
      .select("task_id,channel,value_type,value_payload,write_index")
      .eq("thread_id", threadId).eq("checkpoint_ns", ns).eq("checkpoint_id", checkpointId)
      .order("write_index", { ascending: true });
    if (error) throw new Error(`CHECKPOINT_READ_FAILED: ${error.message}`);
    return Promise.all((data ?? []).map(async (row) => [
      row.task_id, row.channel, await this.serde.loadsTyped(row.value_type, decode(row.value_payload)),
    ] as [string, string, unknown]));
  }

  private async toTuple(row: any): Promise<CheckpointTuple> {
    const threadId = row.thread_id as string;
    const ns = row.checkpoint_ns as string;
    const checkpoint = await this.serde.loadsTyped(row.checkpoint_type, decode(row.checkpoint_payload)) as Checkpoint;
    const pendingWrites = await this.pendingWrites(threadId, ns, row.checkpoint_id);
    const pendingSends = row.parent_checkpoint_id
      ? (await this.pendingWrites(threadId, ns, row.parent_checkpoint_id)).filter((write) => write[1] === TASKS).map((write) => write[2])
      : [];
    checkpoint.pending_sends = pendingSends as Checkpoint["pending_sends"];
    const tuple: CheckpointTuple = {
      config: { configurable: { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: row.checkpoint_id } },
      checkpoint,
      metadata: await this.serde.loadsTyped(row.metadata_type, decode(row.metadata_payload)) as CheckpointMetadata,
      pendingWrites,
    };
    if (row.parent_checkpoint_id) tuple.parentConfig = {
      configurable: { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: row.parent_checkpoint_id },
    };
    return tuple;
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) return undefined;
    const ns = (config.configurable?.checkpoint_ns as string | undefined) ?? "";
    let query = getSupabaseServerClient().from("crop_graph_checkpoints").select("*")
      .eq("thread_id", threadId).eq("checkpoint_ns", ns);
    const checkpointId = getCheckpointId(config);
    query = checkpointId ? query.eq("checkpoint_id", checkpointId) : query.order("checkpoint_id", { ascending: false }).limit(1);
    const { data, error } = await query.maybeSingle();
    if (error) throw new Error(`CHECKPOINT_READ_FAILED: ${error.message}`);
    return data ? this.toTuple(data) : undefined;
  }

  async *list(config: RunnableConfig, options?: CheckpointListOptions): AsyncGenerator<CheckpointTuple> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) return;
    const ns = (config.configurable?.checkpoint_ns as string | undefined) ?? "";
    let query = getSupabaseServerClient().from("crop_graph_checkpoints").select("*")
      .eq("thread_id", threadId).eq("checkpoint_ns", ns).order("checkpoint_id", { ascending: false });
    if (config.configurable?.checkpoint_id) query = query.eq("checkpoint_id", config.configurable.checkpoint_id);
    if (options?.before?.configurable?.checkpoint_id) query = query.lt("checkpoint_id", options.before.configurable.checkpoint_id);
    if (options?.limit !== undefined) query = query.limit(options.limit);
    const { data, error } = await query;
    if (error) throw new Error(`CHECKPOINT_LIST_FAILED: ${error.message}`);
    for (const row of data ?? []) {
      const tuple = await this.toTuple(row);
      if (!options?.filter || Object.entries(options.filter).every(([key, value]) => (tuple.metadata as any)?.[key] === value)) yield tuple;
    }
  }

  async put(config: RunnableConfig, checkpoint: Checkpoint, metadata: CheckpointMetadata, _newVersions: ChannelVersions): Promise<RunnableConfig> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) throw new Error("CHECKPOINT_WRITE_FAILED: thread_id is required");
    const ns = (config.configurable?.checkpoint_ns as string | undefined) ?? "";
    const { pending_sends: _pendingSends, ...prepared } = copyCheckpoint(checkpoint);
    const [checkpointType, checkpointBytes] = this.serde.dumpsTyped(prepared);
    const [metadataType, metadataBytes] = this.serde.dumpsTyped(metadata);
    const { error } = await getSupabaseServerClient().from("crop_graph_checkpoints").upsert({
      thread_id: threadId, checkpoint_ns: ns, checkpoint_id: checkpoint.id,
      parent_checkpoint_id: config.configurable?.checkpoint_id ?? null,
      checkpoint_type: checkpointType, checkpoint_payload: encode(checkpointBytes),
      metadata_type: metadataType, metadata_payload: encode(metadataBytes),
    }, { onConflict: "thread_id,checkpoint_ns,checkpoint_id" });
    if (error) throw new Error(`CHECKPOINT_WRITE_FAILED: ${error.message}`);
    return { configurable: { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: checkpoint.id } };
  }

  async putWrites(config: RunnableConfig, writes: PendingWrite[], taskId: string): Promise<void> {
    const threadId = config.configurable?.thread_id as string | undefined;
    const checkpointId = config.configurable?.checkpoint_id as string | undefined;
    if (!threadId || !checkpointId) throw new Error("CHECKPOINT_WRITE_FAILED: thread_id and checkpoint_id are required");
    const ns = (config.configurable?.checkpoint_ns as string | undefined) ?? "";
    const rows = writes.map(([channel, value], index) => {
      const [type, payload] = this.serde.dumpsTyped(value);
      return { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: checkpointId, task_id: taskId,
        write_index: WRITES_IDX_MAP[channel] ?? index, channel, value_type: type, value_payload: encode(payload) };
    });
    if (!rows.length) return;
    const { error } = await getSupabaseServerClient().from("crop_graph_writes").upsert(rows, {
      onConflict: "thread_id,checkpoint_ns,checkpoint_id,task_id,write_index",
    });
    if (error) throw new Error(`CHECKPOINT_WRITE_FAILED: ${error.message}`);
  }
}

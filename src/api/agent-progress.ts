import { sseManager } from "./sse.js";

export type PublicTaskStatus = "pending" | "running" | "complete" | "failed" | "skipped";

export type PublicTask = {
  id: string;
  type: string;
  goal: string;
  status: PublicTaskStatus;
};

/** Sends the agent's current task list to whoever is watching this run. No-op without a run id. */
export function publishAgentTasks(runId: string | undefined, tasks: PublicTask[]): void {
  if (!runId || tasks.length === 0) return;
  sseManager.broadcast(runId, "tasks", {
    tasks: tasks.map((task) => ({
      id: task.id,
      type: task.type,
      goal: task.goal.slice(0, 300),
      status: task.status,
    })),
  });
}

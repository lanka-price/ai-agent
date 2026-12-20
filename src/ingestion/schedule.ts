import { spawn } from "node:child_process";
import { existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type ScheduledJob = "disaster" | "weekly";

export interface ScheduledRun {
  started: boolean;
  reason?: string;
  pid?: number;
  log?: string;
}

/** Heap caps sized for the 1 GB VM, where the API process keeps running alongside. */
const HEAP_MB: Record<ScheduledJob, number> = { disaster: 384, weekly: 512 };

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Starts the ingestion CLI in a detached process so PDF parsing and OCR never share the API heap
 * and a long weekly run outlives the scheduler's HTTP request. Results land in ingestion_state.
 */
export function startIngestion(job: ScheduledJob, extraArgs: string[] = [], dir = tmpdir()): ScheduledRun {
  const lock = join(dir, `agri-ingest-${job}.pid`);
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8"));
    if (pid && alive(pid)) return { started: false, reason: "ALREADY_RUNNING", pid };
  }
  const compiled = fileURLToPath(new URL("./cli.js", import.meta.url));
  const entry = existsSync(compiled)
    ? [`--max-old-space-size=${HEAP_MB[job]}`, compiled]
    : ["--import", "tsx", fileURLToPath(new URL("./cli.ts", import.meta.url))];
  const log = join(dir, `agri-ingest-${job}.log`);
  const output = openSync(log, "a");
  const child = spawn(process.execPath, [...entry, "--source", job, ...extraArgs], {
    detached: true,
    stdio: ["ignore", output, output],
    env: process.env,
  });
  child.unref();
  if (child.pid) writeFileSync(lock, String(child.pid));
  return { started: Boolean(child.pid), pid: child.pid, log };
}

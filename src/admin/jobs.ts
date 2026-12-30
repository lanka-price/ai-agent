import { execFile, spawn } from "node:child_process";
import { existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { findSource, SOURCES } from "../ingestion/sources.js";

const exec = promisify(execFile);

export const TIMER_JOBS = [
  { id: "disaster", timer: "agri-ingest-disaster.timer", service: "agri-ingest-disaster.service", log: "agri-ingest-disaster.log", source: "disaster" },
  { id: "weekly", timer: "agri-ingest-weekly.timer", service: "agri-ingest-weekly.service", log: "agri-ingest-weekly.log", source: "weekly" },
  { id: "harti", timer: "agri-ingest-harti.timer", service: "agri-ingest-harti.service", log: "agri-ingest-harti.log", source: "harti" },
  { id: "health", timer: "agri-ingest-health.timer", service: "agri-ingest-health.service", log: "agri-ingest-health.log", source: "health" },
] as const;

export type TimerJobId = (typeof TIMER_JOBS)[number]["id"];

function systemdEnabled(): boolean {
  return process.env.ADMIN_ALLOW_SYSTEMD === "true";
}

function logDir(): string {
  return process.env.ADMIN_LOG_DIR?.trim() || (existsSync("/home/ubuntu/logs") ? "/home/ubuntu/logs" : join(homedir(), "logs"));
}

function tail(path: string, lines = 50): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean).slice(-lines);
}

async function systemctl(args: string[]): Promise<string> {
  const { stdout } = await exec("systemctl", args, { timeout: 8_000 });
  return stdout;
}

function parseShow(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const cut = line.indexOf("=");
    if (cut > 0) out[line.slice(0, cut)] = line.slice(cut + 1);
  }
  return out;
}

export async function listJobs(): Promise<unknown[]> {
  const rows = [];
  for (const job of TIMER_JOBS) {
    const row: Record<string, unknown> = { ...job, logs: tail(join(logDir(), job.log)) };
    try {
      const timer = parseShow(await systemctl(["show", job.timer, "-p", "NextElapseUSecRealtime", "-p", "LastTriggerUSec", "-p", "ActiveState"]));
      const service = parseShow(await systemctl(["show", job.service, "-p", "Result", "-p", "ExecMainStatus", "-p", "ActiveState", "-p", "ExecMainExitTimestamp"]));
      row.nextRun = timer.NextElapseUSecRealtime || null;
      row.lastRun = timer.LastTriggerUSec || service.ExecMainExitTimestamp || null;
      row.lastExit = service.ExecMainStatus || service.Result || null;
      row.timerState = timer.ActiveState || null;
      row.serviceState = service.ActiveState || null;
    } catch (error) {
      row.systemd = error instanceof Error ? error.message.slice(0, 200) : "unavailable";
    }
    rows.push(row);
  }
  return rows;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Detached CLI so PDF/OCR never share the API heap. PID is written beside the lock. */
export function spawnIngest(source: string, extra: string[] = []): { started: boolean; reason?: string; pid?: number; log: string } {
  if (source !== "weekly" && source !== "health" && !findSource(source) && source !== "all") {
    throw new Error(`Unknown source ${source}`);
  }
  const dir = process.env.ADMIN_INGEST_DIR?.trim() || tmpdir();
  const lock = join(dir, `agri-ingest-${source}.pid`);
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8"));
    if (pid && alive(pid)) return { started: false, reason: "ALREADY_RUNNING", pid, log: join(dir, `agri-ingest-${source}.log`) };
  }
  const compiled = fileURLToPath(new URL("../ingestion/cli.js", import.meta.url));
  const heap = source === "weekly" || source === "all" ? 512 : 384;
  const entry = existsSync(compiled)
    ? [`--max-old-space-size=${heap}`, compiled]
    : ["--import", "tsx", fileURLToPath(new URL("../ingestion/cli.ts", import.meta.url))];
  const args = source === "health" ? ["--health"] : ["--source", source, ...extra];
  const log = join(dir, `agri-ingest-${source}.log`);
  const output = openSync(log, "a");
  const child = spawn(process.execPath, [...entry, ...args], {
    detached: true,
    stdio: ["ignore", output, output],
    env: process.env,
  });
  child.unref();
  if (child.pid) writeFileSync(lock, String(child.pid));
  return { started: Boolean(child.pid), pid: child.pid, log };
}

export async function runTimerJob(id: TimerJobId): Promise<Record<string, unknown>> {
  const job = TIMER_JOBS.find((row) => row.id === id);
  if (!job) throw new Error("UNKNOWN_JOB");
  if (systemdEnabled()) {
    await systemctl(["start", job.service]);
    return { via: "systemd", service: job.service };
  }
  // shortcut: local/dev has no unit files, so run-now falls back to the same CLI the timer uses. Production sets ADMIN_ALLOW_SYSTEMD=true.
  return { via: "cli", ...spawnIngest(job.source) };
}

export async function controlService(action: "restart" | "stop"): Promise<Record<string, unknown>> {
  if (!systemdEnabled()) throw new Error("SYSTEMD_DISABLED");
  await systemctl([action, "lankaprice-agent"]);
  return { via: "systemd", action, unit: "lankaprice-agent" };
}

export function sourceKeys(): string[] {
  return SOURCES.map((source) => source.key);
}

import type { IngestionState } from "../repositories/supabase_agri_repository.js";

const STALE_AFTER_MS = 48 * 3600_000;

function lastError(stats: Record<string, unknown> | undefined): string {
  const errors = stats?.errors;
  if (!Array.isArray(errors) || !errors.length) return "none recorded";
  const latest = errors.at(-1);
  return String(latest).slice(0, 300);
}

export function warnForStaleSources(
  states: IngestionState[],
  log: (details: { source: string; ageHours: number; lastError: string }, message: string) => void,
  now = Date.now(),
): void {
  for (const state of states) {
    if (!state.lastSuccessAt) {
      // A source that has never succeeded is invisible to the age check. HARTI is in this state while its certificate is expired.
      if (!state.lastRunAt && lastError(state.lastStats) === "none recorded") continue;
      const lastRun = state.lastRunAt ? Date.parse(state.lastRunAt) : now;
      const ageHours = Number.isFinite(lastRun) ? Math.floor((now - lastRun) / 3600_000) : 0;
      log(
        { source: state.source, ageHours, lastError: lastError(state.lastStats) },
        "Agriculture ingestion source has never succeeded",
      );
      continue;
    }
    const lastSuccess = Date.parse(state.lastSuccessAt);
    if (!Number.isFinite(lastSuccess)) continue;
    const ageMs = now - lastSuccess;
    if (ageMs <= STALE_AFTER_MS) continue;
    log(
      { source: state.source, ageHours: Math.floor(ageMs / 3600_000), lastError: lastError(state.lastStats) },
      "Agriculture ingestion source is stale",
    );
  }
}

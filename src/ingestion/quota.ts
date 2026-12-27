/** Free-tier Gemini embeddings allow about 1,000 texts per day on the ingest key. */
export const INGEST_DAILY_TEXT_BUDGET = 1000;

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", dateStyle: "short" });

export function pacificQuotaDay(at: Date = new Date()): string {
  return dayFormat.format(at);
}

export interface QuotaState {
  lastRunAt?: string;
  lastStats?: Record<string, unknown>;
}

/** Texts this source has already embedded on the current Pacific day. */
export function textsRecordedToday(state: QuotaState, today = pacificQuotaDay()): number {
  const stats = state.lastStats ?? {};
  if (stats.quotaDate === today && typeof stats.embeddingTextsToday === "number" && Number.isFinite(stats.embeddingTextsToday)) {
    return Math.max(0, stats.embeddingTextsToday);
  }
  if (!state.lastRunAt || pacificQuotaDay(new Date(state.lastRunAt)) !== today) return 0;
  if (typeof stats.youtubeTextsToday === "number" && Number.isFinite(stats.youtubeTextsToday)) return Math.max(0, stats.youtubeTextsToday);
  const embedding = stats.embedding as { texts?: number } | undefined;
  return typeof embedding?.texts === "number" && Number.isFinite(embedding.texts) ? Math.max(0, embedding.texts) : 0;
}

export function remainingEmbeddingTexts(states: QuotaState[], budget = INGEST_DAILY_TEXT_BUDGET, today = pacificQuotaDay()): number {
  const used = states.reduce((sum, state) => sum + textsRecordedToday(state, today), 0);
  return Math.max(0, budget - used);
}

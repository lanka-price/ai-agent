import { describe, expect, it } from "vitest";
import { ingestDailyTextCap, pacificQuotaDay, remainingEmbeddingTexts, textsRecordedToday, usedEmbeddingTexts } from "../../src/ingestion/quota.js";

describe("ingest embedding budget", () => {
  it("counts only the current Pacific day and prefers the accumulated daily total", () => {
    const today = pacificQuotaDay(new Date("2026-12-27T20:00:00.000Z"));
    expect(textsRecordedToday({
      lastRunAt: "2026-12-27T19:00:00.000Z",
      lastStats: { quotaDate: today, embeddingTextsToday: 40, embedding: { texts: 12 } },
    }, today)).toBe(40);
    expect(textsRecordedToday({
      lastRunAt: "2026-12-26T20:30:00.000Z",
      lastStats: { embedding: { texts: 885 } },
    }, today)).toBe(0);
  });

  it("subtracts every source's recorded texts from the daily budget", () => {
    const today = "2026-12-27";
    const remaining = remainingEmbeddingTexts([
      { lastRunAt: "2026-12-27T12:00:00.000Z", lastStats: { quotaDate: today, embeddingTextsToday: 68 } },
      { lastRunAt: "2026-12-27T19:40:00.000Z", lastStats: { quotaDate: today, embeddingTextsToday: 200 } },
    ], 1000, today);
    expect(remaining).toBe(732);
  });

  it("uses 1,000 texts on a free key and 50,000 on a paid key", () => {
    expect(ingestDailyTextCap(false)).toBe(1000);
    expect(ingestDailyTextCap(true)).toBe(50_000);
    expect(ingestDailyTextCap(true, 1200)).toBe(1200);
    const today = "2026-12-27";
    const states = [{ lastStats: { quotaDate: today, embeddingTextsToday: 900 } }];
    expect(usedEmbeddingTexts(states, today)).toBe(900);
    expect(remainingEmbeddingTexts(states, ingestDailyTextCap(false), today)).toBe(100);
    expect(remainingEmbeddingTexts(states, ingestDailyTextCap(true), today)).toBe(49_100);
  });
});

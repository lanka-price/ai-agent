export type PriceClassification =
  | "historically_high"
  | "historically_low"
  | "within_normal_variation"
  | "insufficient_history";

export interface PricePosition {
  classification: PriceClassification;
  count: number;
  median: number | null;
  percentile: number | null;
}

export function classificationFromPercentile(count: number, percentile: number, median: number, minimum = 8): PricePosition {
  if (count < minimum) {
    return { classification: "insufficient_history", count, median: count ? median : null, percentile: null };
  }
  const classification: PriceClassification = percentile >= 85
    ? "historically_high"
    : percentile <= 15
      ? "historically_low"
      : "within_normal_variation";
  return { classification, count, median, percentile };
}

/** Same-series position. A one-day move is not enough to call a price unusual. */
export function classifyPricePosition(current: number, history: number[], minimum = 8): PricePosition {
  const values = history.filter((value) => Number.isFinite(value));
  if (values.length < minimum || !Number.isFinite(current)) {
    return { classification: "insufficient_history", count: values.length, median: null, percentile: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0
    ? Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 100) / 100
    : Math.round(sorted[mid] * 100) / 100;
  const percentile = Math.round((sorted.filter((value) => value <= current).length / sorted.length) * 100);
  return classificationFromPercentile(sorted.length, percentile, median, minimum);
}

export function sameMonthLastYear(anchorIso: string): { currentStart: string; currentEnd: string; priorStart: string; priorEnd: string } | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(anchorIso);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = match[2];
  const day = match[3];
  return {
    currentStart: `${year}-${month}-01`,
    currentEnd: anchorIso,
    priorStart: `${year - 1}-${month}-01`,
    priorEnd: `${year - 1}-${month}-${day}`,
  };
}

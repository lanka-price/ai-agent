import { Unit } from "../../schemas/common.js";

export interface PricePoint {
  date: Date;
  price: number;
}

export interface SummaryStatistics {
  min: number;
  max: number;
  mean: number;
  median: number;
  count: number;
}

export interface AnomalyPoint {
  date: string;
  price: number;
  zScore: number;
  mean: number;
  stdDev: number;
}

export interface TrendAnalysisResult {
  currentPrice: number;
  previousPrice: number;
  percentageChange: number;
  direction: "up" | "down" | "stable";
  volatility: number;
  movingAverage7d?: number;
  movingAverage30d?: number;
  anomalies: AnomalyPoint[];
}

export interface MarketComparisonResult {
  markets: {
    marketId: string;
    marketName: string;
    modalPrice: number;
    minPrice: number | null;
    maxPrice: number | null;
    unit: string;
  }[];
  spreadPercentage: number;
  highestMarket: string;
  lowestMarket: string;
  averagePrice: number;
}

/**
 * Calculates Min, Max, Mean, and Median deterministically from a list of numbers.
 */
export function calculateSummaryStatistics(prices: number[]): SummaryStatistics {
  if (!prices || prices.length === 0) {
    return { min: 0, max: 0, mean: 0, median: 0, count: 0 };
  }

  const valid = prices.filter((p) => typeof p === "number" && !isNaN(p) && isFinite(p));
  if (valid.length === 0) {
    return { min: 0, max: 0, mean: 0, median: 0, count: 0 };
  }

  const sorted = [...valid].sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const sum = sorted.reduce((acc, curr) => acc + curr, 0);
  const mean = Math.round((sum / sorted.length) * 100) / 100;

  let median: number;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    median = Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 100) / 100;
  } else {
    median = Math.round(sorted[mid] * 100) / 100;
  }

  return { min, max, mean, median, count: sorted.length };
}

/**
 * Computes standard deviation and coefficient of variation (volatility).
 */
export function calculateVolatility(prices: number[]): number {
  if (!prices || prices.length < 2) return 0;

  const valid = prices.filter((p) => typeof p === "number" && !isNaN(p) && isFinite(p));
  if (valid.length < 2) return 0;

  const stats = calculateSummaryStatistics(valid);
  if (stats.mean === 0) return 0;

  const variance =
    valid.reduce((acc, p) => acc + Math.pow(p - stats.mean, 2), 0) / (valid.length - 1);
  const stdDev = Math.sqrt(variance);

  // Volatility as coefficient of variation percentage rounded to 2 decimal places
  const cv = (stdDev / stats.mean) * 100;
  return Math.round(cv * 100) / 100;
}

/**
 * Computes simple moving average for a specified window size.
 */
export function calculateMovingAverage(
  series: PricePoint[],
  windowDays: number
): number | undefined {
  if (!series || series.length === 0 || windowDays <= 0) return undefined;

  const sorted = [...series].sort((a, b) => a.date.getTime() - b.date.getTime());
  const windowSlice = sorted.slice(-windowDays);
  if (windowSlice.length === 0) return undefined;

  const sum = windowSlice.reduce((acc, item) => acc + item.price, 0);
  return Math.round((sum / windowSlice.length) * 100) / 100;
}

/**
 * Detects statistical anomalies in a time series using Z-score threshold.
 */
export function detectAnomalies(
  series: PricePoint[],
  zThreshold: number = 2.0
): AnomalyPoint[] {
  if (!series || series.length < 4) return [];

  const prices = series.map((s) => s.price);
  const stats = calculateSummaryStatistics(prices);
  if (stats.count < 4) return [];

  const variance =
    prices.reduce((acc, p) => acc + Math.pow(p - stats.mean, 2), 0) / (prices.length - 1);
  const stdDev = Math.sqrt(variance);

  if (stdDev === 0) return [];

  const anomalies: AnomalyPoint[] = [];

  for (const point of series) {
    const zScore = (point.price - stats.mean) / stdDev;
    if (Math.abs(zScore) >= zThreshold) {
      anomalies.push({
        date: point.date.toISOString().split("T")[0],
        price: point.price,
        zScore: Math.round(zScore * 100) / 100,
        mean: stats.mean,
        stdDev: Math.round(stdDev * 100) / 100,
      });
    }
  }

  return anomalies;
}

/**
 * Calculates percentage change between two values.
 */
export function calculatePercentageChange(current: number, previous: number): number {
  if (previous === 0) return 0;
  const change = ((current - previous) / previous) * 100;
  return Math.round(change * 100) / 100;
}

/**
 * Computes Month-over-Month change from monthly aggregated series.
 */
export function calculateMoM(
  monthlyData: { month: string; price: number }[]
): { month: string; price: number; momChangePercentage: number }[] {
  if (!monthlyData || monthlyData.length === 0) return [];

  const result: { month: string; price: number; momChangePercentage: number }[] = [];
  for (let i = 0; i < monthlyData.length; i++) {
    const current = monthlyData[i];
    if (i === 0) {
      result.push({ ...current, momChangePercentage: 0 });
    } else {
      const prev = monthlyData[i - 1];
      const mom = calculatePercentageChange(current.price, prev.price);
      result.push({ ...current, momChangePercentage: mom });
    }
  }
  return result;
}

/**
 * Computes Year-over-Year change from yearly aggregated series.
 */
export function calculateYoY(
  yearlyData: { year: number; price: number }[]
): { year: number; price: number; yoyChangePercentage: number }[] {
  if (!yearlyData || yearlyData.length === 0) return [];

  const sorted = [...yearlyData].sort((a, b) => a.year - b.year);
  const result: { year: number; price: number; yoyChangePercentage: number }[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const current = sorted[i];
    if (i === 0) {
      result.push({ ...current, yoyChangePercentage: 0 });
    } else {
      const prev = sorted[i - 1];
      const yoy = calculatePercentageChange(current.price, prev.price);
      result.push({ ...current, yoyChangePercentage: yoy });
    }
  }
  return result;
}

/**
 * Calculates market spread across multiple markets.
 */
export function calculateMarketSpread(
  marketList: {
    marketId: string;
    marketName: string;
    modalPrice: number;
    minPrice: number | null;
    maxPrice: number | null;
    unit: string;
  }[]
): MarketComparisonResult {
  if (!marketList || marketList.length === 0) {
    return {
      markets: [],
      spreadPercentage: 0,
      highestMarket: "",
      lowestMarket: "",
      averagePrice: 0,
    };
  }

  const sorted = [...marketList].sort((a, b) => a.modalPrice - b.modalPrice);
  const lowest = sorted[0];
  const highest = sorted[sorted.length - 1];
  const sum = sorted.reduce((acc, m) => acc + m.modalPrice, 0);
  const averagePrice = Math.round((sum / sorted.length) * 100) / 100;

  const spread =
    lowest.modalPrice > 0
      ? calculatePercentageChange(highest.modalPrice, lowest.modalPrice)
      : 0;

  return {
    markets: sorted,
    spreadPercentage: spread,
    highestMarket: highest.marketName,
    lowestMarket: lowest.marketName,
    averagePrice,
  };
}

/**
 * Unit conversion mapping to standard base units (e.g. grams/kg for weight).
 */
const WEIGHT_TO_KG_FACTORS: Record<string, number> = {
  kg: 1,
  g: 0.001,
  tonne: 1000,
  "100kg": 100,
};

export function normalizeUnits(value: number, fromUnit: Unit, toUnit: Unit): number {
  if (fromUnit === toUnit) return value;

  const fromFactor = WEIGHT_TO_KG_FACTORS[fromUnit];
  const toFactor = WEIGHT_TO_KG_FACTORS[toUnit];

  if (fromFactor !== undefined && toFactor !== undefined) {
    // Convert value (price per fromUnit -> price per toUnit)
    // If fromUnit is 'g' (price per gram) and toUnit is 'kg', price per kg = price per g * 1000
    const pricePerKg = value / fromFactor;
    return Math.round(pricePerKg * toFactor * 100) / 100;
  }

  // Count/Volume units cannot be converted to weight silently
  throw new Error(`Incompatible unit conversion from ${fromUnit} to ${toUnit}`);
}

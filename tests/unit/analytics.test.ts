import { describe, it, expect } from "vitest";
import {
  calculateSummaryStatistics,
  calculateVolatility,
  calculateMovingAverage,
  detectAnomalies,
  calculatePercentageChange,
  calculateMoM,
  calculateYoY,
  calculateMarketSpread,
  normalizeUnits,
} from "../../src/graphs/market/analytics.js";

describe("Deterministic Market Analytics Engine", () => {
  it("computes min, max, mean, and median accurately", () => {
    const prices = [100, 200, 300, 400, 500];
    const stats = calculateSummaryStatistics(prices);
    expect(stats.min).toBe(100);
    expect(stats.max).toBe(500);
    expect(stats.mean).toBe(300);
    expect(stats.median).toBe(300);
    expect(stats.count).toBe(5);

    // Even count
    const evenPrices = [100, 200, 300, 400];
    const evenStats = calculateSummaryStatistics(evenPrices);
    expect(evenStats.median).toBe(250);
  });

  it("calculates volatility as coefficient of variation percentage", () => {
    const prices = [200, 205, 195, 200];
    const vol = calculateVolatility(prices);
    expect(vol).toBeGreaterThan(0);
    expect(vol).toBeLessThan(10); // low volatility
  });

  it("calculates moving average over rolling window", () => {
    const series = [
      { date: new Date(2026, 0, 1), price: 100 },
      { date: new Date(2026, 0, 2), price: 110 },
      { date: new Date(2026, 0, 3), price: 120 },
      { date: new Date(2026, 0, 4), price: 130 },
      { date: new Date(2026, 0, 5), price: 140 },
    ];
    const ma3 = calculateMovingAverage(series, 3);
    // last 3 are 120, 130, 140 -> mean is 130
    expect(ma3).toBe(130);
  });

  it("detects statistical anomalies using z-score", () => {
    const series = [
      { date: new Date(2026, 0, 1), price: 200 },
      { date: new Date(2026, 0, 2), price: 205 },
      { date: new Date(2026, 0, 3), price: 198 },
      { date: new Date(2026, 0, 4), price: 202 },
      { date: new Date(2026, 0, 5), price: 200 },
      { date: new Date(2026, 0, 6), price: 500 }, // massive spike
    ];
    const anomalies = detectAnomalies(series, 2.0);
    expect(anomalies.length).toBe(1);
    expect(anomalies[0].price).toBe(500);
    expect(anomalies[0].zScore).toBeGreaterThan(2.0);
  });

  it("calculates percentage change, MoM, and YoY", () => {
    expect(calculatePercentageChange(250, 200)).toBe(25);
    expect(calculatePercentageChange(150, 200)).toBe(-25);

    const monthly = [
      { month: "2026-01", price: 200 },
      { month: "2026-02", price: 250 },
    ];
    const mom = calculateMoM(monthly);
    expect(mom[1].momChangePercentage).toBe(25);

    const yearly = [
      { year: 2024, price: 100 },
      { year: 2025, price: 150 },
    ];
    const yoy = calculateYoY(yearly);
    expect(yoy[1].yoyChangePercentage).toBe(50);
  });

  it("calculates market spread across wholesale markets", () => {
    const markets = [
      { marketId: "dambulla_dec", marketName: "Dambulla", modalPrice: 200, minPrice: 180, maxPrice: 220, unit: "kg" },
      { marketId: "pettah_wh", marketName: "Pettah", modalPrice: 260, minPrice: 240, maxPrice: 280, unit: "kg" },
    ];
    const spread = calculateMarketSpread(markets);
    expect(spread.lowestMarket).toBe("Dambulla");
    expect(spread.highestMarket).toBe("Pettah");
    expect(spread.spreadPercentage).toBe(30); // ((260 - 200) / 200) * 100 = 30%
    expect(spread.averagePrice).toBe(230);
  });

  it("normalizes compatible weight units and throws on incompatible units", () => {
    // 1kg = Rs. 200 -> 1g = Rs. 0.2
    expect(normalizeUnits(200, "kg", "g")).toBe(0.2);
    // 1g = Rs. 0.5 -> 1kg = Rs. 500
    expect(normalizeUnits(0.5, "g", "kg")).toBe(500);
    // 1 tonne = Rs. 100,000 -> 1kg = Rs. 100
    expect(normalizeUnits(100000, "tonne", "kg")).toBe(100);

    // Incompatible units (e.g. dozen to kg) should throw
    expect(() => normalizeUnits(500, "dozen", "kg")).toThrow();
  });
});

import { describe, expect, it } from "vitest";
import { readWeatherCurrent, readWeatherForecast } from "../../src/infrastructure/weather/provider.js";

describe("weather observation mapping", () => {
  it("keeps only readings the provider returned", () => {
    const observation = readWeatherCurrent("weatherapi", "Badulla", {
      location: { name: "Badulla" },
      current: { last_updated_epoch: 1_700_000_000, temp_c: 24.5, humidity: 80, condition: { text: "Patchy rain" } },
    });
    expect(observation).toMatchObject({
      location: "Badulla",
      source: "weatherapi",
      temperatureC: 24.5,
      humidityPct: 80,
      condition: "Patchy rain",
    });
    expect(observation.rainfallMm).toBeUndefined();
    expect(observation.observedAt).toBe(new Date(1_700_000_000 * 1000).toISOString());
    const forecast = readWeatherForecast("weatherapi", { date: "2026-12-12", day: { maxtemp_c: 28 } });
    expect(forecast.forecastFor).toBe("2026-12-12");
    expect(forecast.maxTemperatureC).toBe(28);
    expect(forecast.rainfallMm).toBeUndefined();
    expect(forecast.minTemperatureC).toBeUndefined();
  });
});

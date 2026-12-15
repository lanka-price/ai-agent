import { describe, expect, it } from "vitest";
import {
  readOpenWeatherCurrent,
  readOpenWeatherForecastDays,
  readWeatherCurrent,
  readWeatherForecast,
} from "../../src/infrastructure/weather/provider.js";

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

  it("maps OpenWeatherMap current and daily forecast without inventing rain", () => {
    const observation = readOpenWeatherCurrent("openweathermap", "Welimada", {
      name: "Welimada",
      dt: 1_700_000_000,
      main: { temp: 22.1, humidity: 70 },
      weather: [{ description: "broken clouds" }],
      wind: { speed: 2.5 },
    });
    expect(observation).toMatchObject({
      location: "Welimada",
      source: "openweathermap",
      temperatureC: 22.1,
      humidityPct: 70,
      condition: "broken clouds",
      windKph: 9,
    });
    expect(observation.rainfallMm).toBeUndefined();

    const days = readOpenWeatherForecastDays(
      "openweathermap",
      [
        {
          dt_txt: "2026-12-13 09:00:00",
          main: { temp_min: 18, temp_max: 24 },
          weather: [{ description: "light rain" }],
          rain: { "3h": 1.2 },
          pop: 0.4,
        },
        {
          dt_txt: "2026-12-13 12:00:00",
          main: { temp_min: 19, temp_max: 26 },
          weather: [{ description: "moderate rain" }],
          rain: { "3h": 2.3 },
          pop: 0.7,
        },
        {
          dt_txt: "2026-12-14 09:00:00",
          main: { temp_min: 17, temp_max: 23 },
          weather: [{ description: "clear sky" }],
          pop: 0.1,
        },
      ],
      2
    );
    expect(days).toHaveLength(2);
    expect(days[0]).toMatchObject({
      date: "2026-12-13",
      minTemperatureC: 18,
      maxTemperatureC: 26,
      rainfallMm: 3.5,
      precipitationChancePercent: 70,
      condition: "light rain",
    });
    expect(days[1].rainfallMm).toBeUndefined();
    expect(days[1].maxTemperatureC).toBe(23);
  });
});

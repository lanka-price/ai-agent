import { WeatherForecastDay, WeatherObservation, WeatherProvider } from "../../application/ports/weather-provider.js";
import { config } from "../../config/index.js";

export class WeatherProviderUnavailableError extends Error {
  constructor(message = "No verified weather provider is configured.") { super(`WEATHER_PROVIDER_UNAVAILABLE: ${message}`); }
}

class UnconfiguredWeatherProvider implements WeatherProvider {
  readonly name = "unconfigured";
  async current(_location: string): Promise<WeatherObservation> { throw new WeatherProviderUnavailableError(); }
  async forecast(_location: string, _days: number): Promise<WeatherForecastDay[]> { throw new WeatherProviderUnavailableError(); }
  async health() { return { status: "unavailable" as const, provider: this.name, detail: "WEATHER_API_KEY is not configured" }; }
}

function finite(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

/** Maps a WeatherAPI current.json body. Absent readings are left unset. */
export function readWeatherCurrent(source: string, requestedLocation: string, data: {
  location?: { name?: string };
  current?: { last_updated_epoch?: number; temp_c?: unknown; humidity?: unknown; precip_mm?: unknown; wind_kph?: unknown; condition?: { text?: string } };
}): WeatherObservation {
  const temperatureC = finite(data.current?.temp_c);
  const humidityPct = finite(data.current?.humidity);
  const rainfallMm = finite(data.current?.precip_mm);
  const windKph = finite(data.current?.wind_kph);
  const condition = typeof data.current?.condition?.text === "string" && data.current.condition.text.trim()
    ? data.current.condition.text.trim()
    : undefined;
  const observedAt = data.current?.last_updated_epoch ? new Date(data.current.last_updated_epoch * 1000).toISOString() : undefined;
  return {
    source,
    provider: source,
    location: data.location?.name || requestedLocation,
    ...(observedAt ? { observedAt } : {}),
    ...(temperatureC !== undefined ? { temperatureC } : {}),
    ...(humidityPct !== undefined ? { humidityPct, humidityPercent: humidityPct } : {}),
    ...(rainfallMm !== undefined ? { rainfallMm, precipitationMm: rainfallMm } : {}),
    ...(windKph !== undefined ? { windKph } : {}),
    ...(condition ? { condition } : {}),
  };
}

export function readWeatherForecast(source: string, item: {
  date?: string;
  day?: { mintemp_c?: unknown; maxtemp_c?: unknown; totalprecip_mm?: unknown; daily_chance_of_rain?: unknown; condition?: { text?: string } };
}): WeatherForecastDay {
  const minTemperatureC = finite(item.day?.mintemp_c);
  const maxTemperatureC = finite(item.day?.maxtemp_c);
  const rainfallMm = finite(item.day?.totalprecip_mm);
  const chance = finite(item.day?.daily_chance_of_rain);
  const condition = typeof item.day?.condition?.text === "string" && item.day.condition.text.trim()
    ? item.day.condition.text.trim()
    : undefined;
  return {
    date: String(item.date ?? ""),
    forecastFor: item.date ? String(item.date) : undefined,
    source,
    ...(minTemperatureC !== undefined ? { minTemperatureC } : {}),
    ...(maxTemperatureC !== undefined ? { maxTemperatureC } : {}),
    ...(rainfallMm !== undefined ? { rainfallMm, precipitationMm: rainfallMm } : {}),
    ...(chance !== undefined ? { precipitationChancePercent: chance } : {}),
    ...(condition ? { condition } : {}),
  };
}

/** Maps an OpenWeatherMap 2.5 /weather body. Absent readings stay unset. */
export function readOpenWeatherCurrent(source: string, requestedLocation: string, data: {
  name?: string;
  dt?: number;
  main?: { temp?: unknown; humidity?: unknown };
  weather?: Array<{ description?: string }>;
  rain?: { "1h"?: unknown; "3h"?: unknown };
  wind?: { speed?: unknown };
}): WeatherObservation {
  const temperatureC = finite(data.main?.temp);
  const humidityPct = finite(data.main?.humidity);
  const rainfallMm = finite(data.rain?.["1h"] ?? data.rain?.["3h"]);
  const windMs = finite(data.wind?.speed);
  const windKph = windMs !== undefined ? Math.round(windMs * 3.6 * 10) / 10 : undefined;
  const condition = typeof data.weather?.[0]?.description === "string" && data.weather[0].description.trim()
    ? data.weather[0].description.trim()
    : undefined;
  const observedAt = data.dt ? new Date(data.dt * 1000).toISOString() : undefined;
  return {
    source,
    provider: source,
    location: data.name || requestedLocation,
    ...(observedAt ? { observedAt } : {}),
    ...(temperatureC !== undefined ? { temperatureC } : {}),
    ...(humidityPct !== undefined ? { humidityPct, humidityPercent: humidityPct } : {}),
    ...(rainfallMm !== undefined ? { rainfallMm, precipitationMm: rainfallMm } : {}),
    ...(windKph !== undefined ? { windKph } : {}),
    ...(condition ? { condition } : {}),
  };
}

type OpenWeatherForecastItem = {
  dt_txt?: string;
  main?: { temp_min?: unknown; temp_max?: unknown };
  weather?: Array<{ description?: string }>;
  rain?: { "3h"?: unknown };
  pop?: unknown;
};

/** Collapse OpenWeatherMap 3-hour steps into daily rows. Missing fields stay unset. */
export function readOpenWeatherForecastDays(source: string, list: OpenWeatherForecastItem[], days: number): WeatherForecastDay[] {
  const byDate = new Map<string, {
    min?: number;
    max?: number;
    rain: number;
    rainSeen: boolean;
    chance?: number;
    condition?: string;
  }>();

  for (const item of list) {
    const date = typeof item.dt_txt === "string" ? item.dt_txt.slice(0, 10) : "";
    if (!date) continue;
    const bucket = byDate.get(date) ?? { rain: 0, rainSeen: false };
    const min = finite(item.main?.temp_min);
    const max = finite(item.main?.temp_max);
    if (min !== undefined) bucket.min = bucket.min === undefined ? min : Math.min(bucket.min, min);
    if (max !== undefined) bucket.max = bucket.max === undefined ? max : Math.max(bucket.max, max);
    const rain = finite(item.rain?.["3h"]);
    if (rain !== undefined) {
      bucket.rain += rain;
      bucket.rainSeen = true;
    }
    const pop = finite(item.pop);
    if (pop !== undefined) {
      const pct = Math.round(pop * 100);
      bucket.chance = bucket.chance === undefined ? pct : Math.max(bucket.chance, pct);
    }
    const condition = typeof item.weather?.[0]?.description === "string" && item.weather[0].description.trim()
      ? item.weather[0].description.trim()
      : undefined;
    if (condition && !bucket.condition) bucket.condition = condition;
    byDate.set(date, bucket);
  }

  return [...byDate.entries()]
    .slice(0, Math.min(Math.max(days, 1), 5))
    .map(([date, bucket]) => ({
      date,
      forecastFor: date,
      source,
      ...(bucket.min !== undefined ? { minTemperatureC: bucket.min } : {}),
      ...(bucket.max !== undefined ? { maxTemperatureC: bucket.max } : {}),
      ...(bucket.rainSeen ? { rainfallMm: Math.round(bucket.rain * 10) / 10, precipitationMm: Math.round(bucket.rain * 10) / 10 } : {}),
      ...(bucket.chance !== undefined ? { precipitationChancePercent: bucket.chance } : {}),
      ...(bucket.condition ? { condition: bucket.condition } : {}),
    }));
}

class WeatherApiProvider implements WeatherProvider {
  readonly name = "weatherapi";
  constructor(private readonly apiKey: string) {}

  private async request(path: string, params: Record<string, string>): Promise<any> {
    const url = new URL(`https://api.weatherapi.com/v1/${path}`);
    url.searchParams.set("key", this.apiKey);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`WEATHER_PROVIDER_FAILED: HTTP ${response.status}`);
    return response.json();
  }

  async current(location: string): Promise<WeatherObservation> {
    const data = await this.request("current.json", { q: location, aqi: "no" });
    return readWeatherCurrent(this.name, location, data);
  }

  async forecast(location: string, days: number): Promise<WeatherForecastDay[]> {
    const data = await this.request("forecast.json", { q: location, days: String(Math.min(Math.max(days, 1), 10)), aqi: "no", alerts: "no" });
    return (data.forecast?.forecastday ?? []).map((item: any) => readWeatherForecast(this.name, item));
  }

  async health() { return { status: "ok" as const, provider: this.name }; }
}

class OpenWeatherMapProvider implements WeatherProvider {
  readonly name = "openweathermap";
  constructor(private readonly apiKey: string) {}

  private async request(path: string, params: Record<string, string>): Promise<any> {
    const url = new URL(`https://api.openweathermap.org/data/2.5/${path}`);
    url.searchParams.set("appid", this.apiKey);
    url.searchParams.set("units", "metric");
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`WEATHER_PROVIDER_FAILED: HTTP ${response.status}`);
    return response.json();
  }

  async current(location: string): Promise<WeatherObservation> {
    const data = await this.request("weather", { q: location });
    return readOpenWeatherCurrent(this.name, location, data);
  }

  async forecast(location: string, days: number): Promise<WeatherForecastDay[]> {
    const data = await this.request("forecast", { q: location });
    return readOpenWeatherForecastDays(this.name, data.list ?? [], days);
  }

  async health() { return { status: "ok" as const, provider: this.name }; }
}

function buildWeatherProvider(): WeatherProvider {
  if (!config.weatherApiKey) return new UnconfiguredWeatherProvider();
  if (config.weatherProvider === "weatherapi") return new WeatherApiProvider(config.weatherApiKey);
  if (config.weatherProvider === "openweathermap") return new OpenWeatherMapProvider(config.weatherApiKey);
  return new UnconfiguredWeatherProvider();
}

let singleton: WeatherProvider | undefined;
export function getWeatherProvider(): WeatherProvider {
  singleton ??= buildWeatherProvider();
  return singleton;
}

/** Test helper — clears the cached provider after env changes. */
export function resetWeatherProviderForTests(): void {
  singleton = undefined;
}

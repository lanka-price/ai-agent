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

let singleton: WeatherProvider | undefined;
export function getWeatherProvider(): WeatherProvider {
  singleton ??= config.weatherProvider === "weatherapi" && config.weatherApiKey
    ? new WeatherApiProvider(config.weatherApiKey) : new UnconfiguredWeatherProvider();
  return singleton;
}

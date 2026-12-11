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
    return { provider: this.name, location: data.location?.name ?? location,
      observedAt: data.current?.last_updated_epoch ? new Date(data.current.last_updated_epoch * 1000).toISOString() : new Date().toISOString(),
      temperatureC: Number(data.current?.temp_c), humidityPercent: Number(data.current?.humidity),
      precipitationMm: Number(data.current?.precip_mm), windKph: Number(data.current?.wind_kph),
      condition: String(data.current?.condition?.text ?? "unknown") };
  }

  async forecast(location: string, days: number): Promise<WeatherForecastDay[]> {
    const data = await this.request("forecast.json", { q: location, days: String(Math.min(Math.max(days, 1), 10)), aqi: "no", alerts: "no" });
    return (data.forecast?.forecastday ?? []).map((item: any) => ({ date: String(item.date),
      minTemperatureC: Number(item.day?.mintemp_c), maxTemperatureC: Number(item.day?.maxtemp_c),
      precipitationMm: Number(item.day?.totalprecip_mm), precipitationChancePercent: Number(item.day?.daily_chance_of_rain),
      condition: String(item.day?.condition?.text ?? "unknown") }));
  }

  async health() { return { status: "ok" as const, provider: this.name }; }
}

let singleton: WeatherProvider | undefined;
export function getWeatherProvider(): WeatherProvider {
  singleton ??= config.weatherProvider === "weatherapi" && config.weatherApiKey
    ? new WeatherApiProvider(config.weatherApiKey) : new UnconfiguredWeatherProvider();
  return singleton;
}

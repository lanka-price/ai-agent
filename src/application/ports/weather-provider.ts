export interface WeatherObservation {
  provider: string;
  location: string;
  observedAt: string;
  temperatureC: number;
  humidityPercent: number;
  precipitationMm: number;
  windKph: number;
  condition: string;
}

export interface WeatherForecastDay {
  date: string;
  minTemperatureC: number;
  maxTemperatureC: number;
  precipitationMm: number;
  precipitationChancePercent?: number;
  condition: string;
}

export interface WeatherProvider {
  readonly name: string;
  current(location: string): Promise<WeatherObservation>;
  forecast(location: string, days: number): Promise<WeatherForecastDay[]>;
  health(): Promise<{ status: "ok" | "unavailable"; provider: string; detail?: string }>;
}

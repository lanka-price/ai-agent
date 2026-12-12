/** Only fields the provider actually returned are set. A missing reading stays absent. */
export interface WeatherObservation {
  location: string;
  source: string;
  observedAt?: string;
  forecastFor?: string;
  temperatureC?: number;
  rainfallMm?: number;
  humidityPct?: number;
  condition?: string;
  /** Same value as source. Kept so earlier readers do not break. */
  provider?: string;
  humidityPercent?: number;
  precipitationMm?: number;
  windKph?: number;
}

export interface WeatherForecastDay {
  date: string;
  forecastFor?: string;
  minTemperatureC?: number;
  maxTemperatureC?: number;
  rainfallMm?: number;
  precipitationMm?: number;
  precipitationChancePercent?: number;
  condition?: string;
  source?: string;
}

export interface WeatherProvider {
  readonly name: string;
  current(location: string): Promise<WeatherObservation>;
  forecast(location: string, days: number): Promise<WeatherForecastDay[]>;
  health(): Promise<{ status: "ok" | "unavailable"; provider: string; detail?: string }>;
}

import { z } from "zod";
import { WeatherObservation } from "../../application/ports/weather-provider.js";
import { getWeatherProvider, WeatherProviderUnavailableError } from "../../infrastructure/weather/provider.js";

export const WeatherQueryInputSchema = z.object({
  location: z.string().min(2).max(120),
  daysBack: z.number().int().min(1).max(90).default(14),
});

export interface WeatherDataResult {
  status: "OK" | "PROVIDER_UNAVAILABLE";
  location: string;
  message: string;
  summary: string;
  current?: WeatherObservation;
}

export class WeatherTool {
  public static async getWeatherData(input: z.infer<typeof WeatherQueryInputSchema>): Promise<WeatherDataResult> {
    const provider = getWeatherProvider();
    try {
      const current = await provider.current(input.location);
      const humidity = current.humidityPct ?? current.humidityPercent;
      const rain = current.rainfallMm ?? current.precipitationMm;
      const parts = [`Verified ${current.source || provider.name} observation for ${current.location}`];
      if (current.condition) parts.push(current.condition);
      if (current.temperatureC !== undefined) parts.push(`${current.temperatureC}°C`);
      if (humidity !== undefined) parts.push(`humidity ${humidity}%`);
      if (rain !== undefined) parts.push(`rainfall ${rain} mm`);
      const summary = `${parts.join(", ")}.`;
      return { status: "OK", location: current.location, message: summary, summary, current };
    } catch (error) {
      const message = error instanceof WeatherProviderUnavailableError
        ? `No verified weather provider is configured for ${input.location}.`
        : `Verified weather data is currently unavailable for ${input.location}.`;
      return { status: "PROVIDER_UNAVAILABLE", location: input.location, message, summary: message };
    }
  }
}

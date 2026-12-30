import { beforeEach, expect, it, vi } from "vitest";
import { clearConversationForTests, rememberFocus } from "../../src/graphs/farmer/conversation.js";
import { runFarmerAgent } from "../../src/graphs/farmer/graph.js";
import {
  askForecastCrop, forecastAnswer, forecastTarget, isForecastQuestion, readPriceForecast, reasonSentence, type ForecastRow, type PriceForecast,
} from "../../src/graphs/farmer/price-forecast.js";

const explanation = {
  today: 200, change: -14.2, advice: "sell" as const, rose: 0.17, fell: 0.7, cases: 879, error: 14.1,
  reasons: [{ code: "settle", effect: -9.1, value: 22.4 }, { code: "rain", effect: 1.2, value: 210, days: 30, place: "nuwara_eliya" }],
};
const row = (market_id: number, price: number): ForecastRow => ({
  forecast_id: `f${market_id}`, market_id, forecast_date: "2026-12-29", target_date: "2027-01-05",
  predicted_price_avg: price, predicted_low_avg: price * 0.8, predicted_high_avg: price * 1.2, explanation,
});
const deps = {
  rows: async () => [row(1, 171.6), row(6, 240)],
  commodity: async (name: string) => ({ id: 21, name }),
  market: async (name: string) => ({ "1": { id: 1, name: "Dambulla" }, Dambulla: { id: 1, name: "Dambulla" }, "6": { id: 6, name: "Pettah" }, Pettah: { id: 6, name: "Pettah" } }[name] ?? { id: 99, name }),
  now: new Date("2026-12-30T06:00:00Z"),
};

beforeEach(() => clearConversationForTests());

it.each([
  "Should I sell my tomatoes now or wait?", "What will the price of beans be next week?", "Tomato price forecast", "Will carrot go up next week?",
  "Thakkali dan wikunannada?", "Heta bonchi mila kohomada?", "තක්කාලි දැන් විකුණන්නද?", "ලබන සතියේ බෝංචි මිල කීයක් වෙයිද?",
  "தக்காளி இப்போது விற்கலாமா?", "அடுத்த வாரம் கேரட் விலை எப்படி இருக்கும்?",
  ...(["en", "si", "ta"] as const).flatMap((language) => askForecastCrop(language).options),
])("treats %s as a forecast question", (message) => {
  expect(isForecastQuestion({ message })).toBe(true);
  expect(forecastTarget({ message }).commodity).toBeTruthy();
});

it.each([
  "What is the price of tomato today?", "Why is this price high?", "Will it rain tomorrow?", "Weather forecast for Dambulla", "Compared with last month",
  "තක්කාලි මිල කීයද?", "Which spray should I use on tomato next week?", "ලබන සතියේ වැස්ස එයිද?", "Where can I sell mangoes?", "Pettah",
])("leaves %s to the other answers", (message) => expect(isForecastQuestion({ message })).toBe(false));

it("uses the crop the farmer named, never the open card", () => {
  const screen = { commodityName: "Tomato", marketName: "Dambulla" };
  expect(forecastTarget({ message: "Should I sell leeks now?", screen })).toEqual({ commodity: "Leeks", market: "Dambulla" });
  expect(forecastTarget({ message: "Should I sell this now?", screen })).toEqual({ commodity: "Tomato", market: "Dambulla" });
  expect(forecastTarget({ message: "කැරට් අලෙවි කරන්නද දැන්", screen }).commodity).toBe("Carrot");
  expect(forecastTarget({ message: "දැන් අලෙවි කරලා විකුණන්නද?" }).commodity).toBeUndefined();
  expect(forecastTarget({ message: "பச்சை மிளகாய் நீர்கொழும்பு விலை நாளை" })).toEqual({ commodity: "Green Chilli", market: "Negombo" });
});

it("continues with another crop or market only after a forecast question", () => {
  rememberFocus("s", { commodity: "Tomato", market: "Pettah", task: "price_forecast" });
  expect(isForecastQuestion({ message: "What about Dambulla?", sessionId: "s" })).toBe(true);
  expect(forecastTarget({ message: "What about Dambulla?", sessionId: "s" })).toEqual({ commodity: "Tomato", market: "Dambulla" });
  expect(isForecastQuestion({ message: "What is the carrot price?", sessionId: "s" })).toBe(false);
});

it("reads the coming week, lists other markets and never swaps a named market", async () => {
  const found = await readPriceForecast({ commodity: "Tomato", market: "Dambulla" }, deps);
  expect(found).toMatchObject({ status: "OK", evidenceRefs: ["forecast:f1"], data: { market: "Dambulla", price: 171.6, others: [{ market: "Pettah", price: 240 }] } });
  expect((await readPriceForecast({ commodity: "Tomato", market: "Kandy" }, deps)).status).toBe("NO_DATA");
  expect((await readPriceForecast({ commodity: "Tomato" }, { ...deps, rows: async () => [row(6, 240)] })).data).toMatchObject({ market: "Pettah" });
  expect((await readPriceForecast({ commodity: "Tomato" }, { ...deps, rows: async () => [{ ...row(1, 1), explanation: null }] })).status).toBe("NO_DATA");
});

it("answers with the advice, the numbers, the reasons and the past record, without asking a model", async () => {
  const decide = vi.fn();
  const { data } = await readPriceForecast({ commodity: "Tomato", market: "Dambulla" }, deps);
  const call = vi.fn(async (tool: string) => ({ status: "OK" as const, data, meta: { tool, latencyMs: 0 } }));
  const result = await runFarmerAgent({ message: "Should I sell tomatoes now or wait?", sessionId: "s", screen: { marketName: "Dambulla" } }, { chat: { decide }, tools: { call } });
  expect(decide).not.toHaveBeenCalled();
  expect(result.execution.stopReason).toBe("forecast_answered");
  if (result.response.type !== "answer") throw new Error("Expected an answer");
  for (const part of [/^Selling sooner looks better/, /Highest: about Rs\. 206\/kg\n- Average: about Rs\. 172\/kg\n- Lowest: about Rs\. 137\/kg/, /22% above its two-week average.*down 9\.1%/, /Nuwara Eliya over the last 30 days was 210 mm/, /rose 2 times in 10 and fell 7 times/, /Pettah Rs\. 240/, /not proof/]) {
    expect(result.response.content).toMatch(part);
  }
  expect(isForecastQuestion({ message: "Pettah?", sessionId: "s" })).toBe(true);
});

it("asks for the crop, and says so when there is no forecast or the lookup failed", async () => {
  const run = (message: string, status: "NO_DATA" | "ERROR") => runFarmerAgent({ message }, { chat: { decide: vi.fn() }, tools: { call: async (tool) => ({ status, meta: { tool, latencyMs: 0 } }) } });
  expect((await run("Should I sell now or wait?", "NO_DATA")).response).toMatchObject({ type: "clarification" });
  expect((await run("Should I sell leeks now?", "NO_DATA")).response).toMatchObject({ content: expect.stringContaining("no current price forecast for Leeks") });
  expect((await run("Should I sell leeks now?", "ERROR")).response).toMatchObject({ content: expect.stringContaining("try again") });
});

it("writes every reason and advice in all three languages without leftovers", async () => {
  const { data } = await readPriceForecast({ commodity: "Tomato", market: "Dambulla" }, deps);
  for (const language of ["en", "si", "ta"] as const) {
    for (const code of ["settle", "trend", "steady", "other_markets", "shop", "market", "season", "rain", "dollar", "usual",
      "growing_rain", "heat", "rain_last_year", "heat_last_year", "last_year_price", "holiday", "fuel"]) {
      for (const value of [12, -12]) expect(reasonSentence({ code, value, effect: value, days: 7, place: "colombo" }, language)).not.toMatch(/undefined|NaN|^$/);
    }
    for (const advice of ["sell", "wait", "none"] as const) {
      expect(forecastAnswer({ ...(data as PriceForecast), explanation: { ...explanation, advice } }, language)).not.toMatch(/undefined|NaN/);
    }
  }
  expect(reasonSentence({ code: "season", effect: -2 }, "en")).toBe("The time of year.");
});

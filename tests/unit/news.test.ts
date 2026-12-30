import { describe, expect, it } from "vitest";
import { assembleNews, contentItems, priceItems, resolveNewsQuery, warningItems, type ContentRow, type PriceRow, type WarningRow } from "../../src/api/news.js";
import type { AgriChunkMetadata } from "../../src/ingestion/types.js";

function meta(partial: Partial<AgriChunkMetadata>): AgriChunkMetadata {
  return {
    source_name: "DMC",
    source_url: "https://dmc.gov.lk/warning",
    doc_title: "Flood warning",
    crop: null,
    district: null,
    language: "en",
    published_date: "2026-12-29",
    doc_type: "disaster_warning",
    image_urls: [],
    issued_at: "2026-12-29T10:30:00.000Z",
    valid_until: "2026-12-31T10:30:00.000Z",
    event_key: "flood:kandy",
    event_type: "flood",
    ...partial,
  };
}

describe("news feed", () => {
  const now = Date.parse("2026-12-30T00:00:00.000Z");

  it("keeps an active island-wide warning and a matching district warning", () => {
    const rows: WarningRow[] = [
      { content: "Heavy rain over the island.", metadata: meta({ district: null, event_key: "rain:island", doc_title: "Met forecast" }) },
      { content: "Landslide watch in Kandy.", metadata: meta({ district: "Kandy", event_key: "landslide:kandy", doc_title: "Landslide watch" }) },
      { content: "Landslide watch in Galle.", metadata: meta({ district: "Galle", event_key: "landslide:galle", doc_title: "Galle watch" }) },
      { content: "Expired rain.", metadata: meta({ event_key: "rain:old", valid_until: "2026-12-28T10:30:00.000Z" }) },
    ];
    expect(warningItems(rows, "Kandy", now).map((item) => item.title)).toEqual(["Met forecast", "Landslide watch"]);
    expect(warningItems(rows, undefined, now)).toHaveLength(3);
    expect(warningItems([{ content: "Met Department forecast (2026-12-29): Temperature (0C) Relative Humidity (%) City Weather Max Min.", metadata: meta({ doc_title: "Weather Forecast", event_key: "weather:land:3" }) }], undefined, now)).toEqual([]);
    expect(warningItems([{ content: "Met Department forecast (2026-12-29): Heavy falls above 100 mm are likely in the west.", metadata: meta({ doc_title: "Weather Forecast", event_key: "weather:land:4" }) }], undefined, now)[0].title).toMatch(/Heavy falls/);
  });

  it("returns the three largest day-to-day price moves", () => {
    const rows: PriceRow[] = [
      { date: "2026-12-28", commodity_id: 1, commodity_name: "Tomato", price_avg: 200 },
      { date: "2026-12-28", commodity_id: 2, commodity_name: "Beans", price_avg: 100 },
      { date: "2026-12-28", commodity_id: 3, commodity_name: "Carrot", price_avg: 90 },
      { date: "2026-12-28", commodity_id: 4, commodity_name: "Cabbage", price_avg: 80 },
      { date: "2026-12-24", commodity_id: 1, commodity_name: "Tomato", price_avg: 100 },
      { date: "2026-12-24", commodity_id: 2, commodity_name: "Beans", price_avg: 110 },
      { date: "2026-12-24", commodity_id: 3, commodity_name: "Carrot", price_avg: 90 },
      { date: "2026-12-24", commodity_id: 4, commodity_name: "Cabbage", price_avg: 70 },
    ];
    expect(priceItems(rows).map((item) => item.title)).toEqual(["Tomato +100%", "Cabbage +14.3%", "Beans -9.1%"]);
  });

  it("lists the newest unique guides and videos", () => {
    const rows: ContentRow[] = [
      { id: 4, content: "English soybean notes.", metadata: meta({ doc_type: "video_transcript", language: "en", video_url: "https://youtu.be/soy", video_title: "Soybean", source_url: "https://youtu.be/soy", doc_title: "Soybean" }) },
      { id: 3, content: "New chilli video transcript.", metadata: meta({ doc_type: "video_transcript", language: "si", video_url: "https://youtu.be/abc", video_title: "Chilli wilt", source_url: "https://youtu.be/abc", doc_title: "Chilli" }) },
      { id: 2, content: "Same video second chunk.", metadata: meta({ doc_type: "video_transcript", language: "si", video_url: "https://youtu.be/abc", video_title: "Chilli wilt", source_url: "https://youtu.be/abc" }) },
      { id: 1, content: "Banana spacing notes.", metadata: meta({ doc_type: "guide", language: "si", source_url: "https://doa.gov.lk/banana.pdf", doc_title: "Banana guide" }) },
    ];
    expect(contentItems(rows, "si").map((item) => item.title)).toEqual(["Chilli wilt", "Banana guide"]);
  });

  it("assembles the public envelope and rejects an unknown district", () => {
    const feed = assembleNews({
      warnings: [{ content: "Rain.", metadata: meta({ district: null, doc_title: "Rain" }) }],
      prices: [],
      content: [],
    }, { language: "si" }, now);
    expect(feed).toMatchObject({ language: "si" });
    expect(feed.items[0]).toMatchObject({ type: "warning", title: "Rain" });
    expect(resolveNewsQuery("ta", "kandy")).toEqual({ language: "ta", district: "Kandy" });
    expect(resolveNewsQuery("si", "Nowhere")).toEqual({ error: "INVALID_DISTRICT" });
  });
});

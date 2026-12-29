import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { chunkSections } from "../../src/ingestion/chunker.js";
import { parseRobots, robotsAllows } from "../../src/ingestion/crawler.js";
import { confidentCrop, detectCrop } from "../../src/ingestion/crops.js";
import { estimateTokens, TokenBudget } from "../../src/ingestion/embedder.js";
import { fmToUnicode, isFmFont, isOtherLegacyFont } from "../../src/ingestion/parsers/fm-sinhala.js";
import {
  EVENT_MAX_CHARS, parseDmcListing, parseLandslideReport, parseSituationReport, parseWaterLevelReport, parseWeatherBulletin, slTime,
} from "../../src/ingestion/parsers/disaster.js";
import { figureCaption, type Run } from "../../src/ingestion/parsers/pdf.js";
import { isoDurationSeconds, transcriptSections } from "../../src/ingestion/parsers/youtube.js";
import { CERTIFICATE_TEXT, pestTopics } from "../../src/ingestion/pest-topics.js";
import { DAPH_CIRCULAR, DAPH_PDF, INSTITUTE_SKIP, instituteHostEnabled, languageFromInstituteUrl, pdfUrlsInHtml } from "../../src/ingestion/institutes.js";
import { encodeHref, faoPdfUrl, parseHartiListing, parseWpJson } from "../../src/ingestion/sources.js";
import { docSlug } from "../../src/ingestion/supabaseWriter.js";

const sentence = (n: number) => `Sentence number ${n} explains one step of banana cultivation in plain words for farmers.`;

describe("agri chunker", () => {
  it("keeps chunks within 500-800 characters with the heading on every chunk", () => {
    const text = Array.from({ length: 40 }, (_, i) => sentence(i)).join(" ");
    const chunks = chunkSections([{ heading: "Pest control", text, page: 3 }]);
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(800);
      expect(chunk.content.startsWith("Pest control")).toBe(true);
      expect(chunk.heading).toBe("Pest control");
      expect(chunk.pages).toEqual([3]);
    }
    for (const chunk of chunks.slice(0, -1)) expect(chunk.content.length).toBeGreaterThanOrEqual(500);
  });

  it("overlaps consecutive chunks by about 100 characters at a sentence boundary", () => {
    const text = Array.from({ length: 30 }, (_, i) => sentence(i)).join(" ");
    const [first, second] = chunkSections([{ heading: "Fertilizer", text }]);
    const firstBody = first.content.replace(/^Fertilizer\s*/, "");
    const secondBody = second.content.replace(/^Fertilizer\s*/, "");
    const opening = secondBody.slice(0, 40);
    expect(firstBody).toContain(opening);
    const overlap = firstBody.length - firstBody.indexOf(opening);
    expect(overlap).toBeGreaterThan(40);
    expect(overlap).toBeLessThanOrEqual(200);
    expect(secondBody).toMatch(/^Sentence number \d+/);
  });

  it("starts a new chunk at a heading instead of mixing two long sections", () => {
    const long = (topic: string) => Array.from({ length: 8 }, (_, i) => `${topic} detail ${i} is described here with enough words to matter.`).join(" ");
    const chunks = chunkSections([
      { heading: "Land preparation", text: long("Land") },
      { heading: "Harvesting", text: long("Harvest") },
    ]);
    expect(chunks.some((chunk) => chunk.content.includes("Land detail") && chunk.content.includes("Harvest detail"))).toBe(false);
    expect(chunks.find((chunk) => chunk.content.includes("Harvest detail"))?.heading).toBe("Harvesting");
  });

  it("merges short sections so tiny fragments do not become rows", () => {
    const chunks = chunkSections([
      { heading: "Variety", text: "Use Ambul for home gardens." },
      { heading: "Spacing", text: "Plant 2.5 m by 2.5 m apart." },
      { heading: "Water", text: "Irrigate weekly in the dry season." },
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].sectionIndexes).toEqual([0, 1, 2]);
  });
});

describe("polite crawler robots rules", () => {
  const robots = `User-agent: *\nDisallow: /results\nDisallow: /api/\nAllow: /api/public\nCrawl-delay: 5\n\nUser-agent: GPTBot\nDisallow: /`;

  it("uses the * group when no group names our bot", () => {
    const policy = parseRobots(robots);
    expect(policy.crawlDelayMs).toBe(5000);
    expect(robotsAllows(policy, "/results?q=x")).toBe(false);
    expect(robotsAllows(policy, "/api/timedtext")).toBe(false);
    expect(robotsAllows(policy, "/api/public/list")).toBe(true);
    expect(robotsAllows(policy, "/watch?v=1")).toBe(true);
  });

  it("prefers a group that names our bot", () => {
    const policy = parseRobots(`${robots}\n\nUser-agent: LankaPriceAgriBot\nDisallow: /private`);
    expect(robotsAllows(policy, "/results")).toBe(true);
    expect(robotsAllows(policy, "/private/x")).toBe(false);
  });
});

describe("embedding token budget", () => {
  it("counts Sinhala at about two characters per token", () => {
    expect(estimateTokens("කෘෂිකර්මය")).toBeGreaterThan(estimateTokens("farming!!"));
  });

  it("waits for the window to slide before going over the per-minute budget", async () => {
    let clock = 0;
    const waits: number[] = [];
    const budget = new TokenBudget(1000, () => clock, async (ms) => {
      waits.push(ms);
      clock += ms;
    });
    await budget.take(600);
    await budget.take(300);
    expect(waits).toEqual([]);
    await budget.take(400);
    expect(waits.length).toBe(1);
    expect(clock).toBeGreaterThanOrEqual(60_000);
  });
});

describe("legacy FM Sinhala fonts", () => {
  it("converts FM glyph text to Unicode Sinhala", () => {
    expect(fmToUnicode("lDIs")).toBe("කෘෂි");
    expect(fmToUnicode("j.d")).toBe("වගා");
    expect(fmToUnicode("±lafjk")).toBe("දැක්වෙන");
    expect(fmToUnicode("YS%")).toBe("ශ්‍රී");
    expect(fmToUnicode("² w‚")).toBe("• අණි");
  });

  it("recognises FM and other legacy subset fonts", () => {
    expect(isFmFont("HVLJVT+FMSamanthax")).toBe(true);
    expect(isFmFont("ABCDEF+Sandaya")).toBe(true);
    expect(isFmFont("MJIAME+Aradana")).toBe(true);
    expect(isFmFont("NotoSansSinhala")).toBe(false);
    expect(isOtherLegacyFont("XYZ+DL-Manel")).toBe(true);
  });
});

describe("crop detection", () => {
  it("finds crops in English, Sinhala, Tamil and file names", () => {
    expect(detectCrop("Banana Farmer Guide")).toBe("banana");
    expect(detectCrop("කුඹුරු වගාව")).toBe("paddy");
    expect(detectCrop("StickyTrapsbrinjalEnglish")).toBe("brinjal");
    expect(detectCrop("මාළු මිරිස් වගාව")).toBe("capsicum");
    expect(detectCrop("2. Guvava Information")).toBe("guava");
    expect(detectCrop("Weather bulletin")).toBeNull();
    expect(detectCrop("ගොවා වගාව")).toBe("cabbage");
    expect(detectCrop("තේ වගාව")).toBe("tea");
    expect(detectCrop("rubber fertilizer")).toBe("rubber");
    expect(detectCrop("sugarcane seedcane")).toBe("sugarcane");
    expect(detectCrop("cardamom Vazhukka")).toBe("cardamom");
    expect(detectCrop("ගම්මිරිස් වගාව")).toBe("pepper");
    expect(detectCrop("Sepalika Flower Tea")).toBeNull();
    expect(detectCrop("sweet potato spacing")).toBe("sweet_potato");
    expect(detectCrop("How to Grow Beets")).toBe("beetroot");
    expect(detectCrop("පතෝල වගාව")).toBe("snake_gourd");
    expect(detectCrop("වැල් දොඩම් වගාව")).toBeNull();
    expect(detectCrop("bindhi cultivation")).toBe("okra");
    expect(detectCrop("ඉඩු වගාව")).toBe("groundnut");
    expect(detectCrop("බෝගවලට පොහොර යෙදීම")).toBeNull();
    expect(detectCrop("මෑ වගාව")).toBe("cowpea");
  });

  it("tags a crop only when the title and opening name it more than once", () => {
    expect(confidentCrop("Okra guide", "බණ්ඩක්කා වගාව")).toBe("okra");
    expect(confidentCrop("Weather bulletin", "today rain")).toBeNull();
    expect(confidentCrop("Tomato and chilli", "tomato chilli")).toBeNull();
    expect(confidentCrop("Carrot", "spacing")).toBeNull();
  });
});

function landslideText(): string {
  const row = (district: string, l1: string, l2: string, l3: string) =>
    `${district.padEnd(14)}${l1.padEnd(32)}${l2.padEnd(32)}${l3}`;
  return [
    "Message ID : NBRO/LEWS/2026/77",
    "Validity: From 16:00 hrs on 20.12.2026 To 16:00 hrs on 21.12.2026",
    `District      ${"Level 1 (Yellow)".padEnd(32)}${"Level 2 (Amber)".padEnd(32)}Level 3 (Red)`,
    row("Badulla", "", "Haliela, Passara and", ""),
    row("", "", "Divisional Secretariat", ""),
    row("", "", "Division(s) (DSD) and", ""),
    row("", "", "surrounding areas.", ""),
    row("Kegalle", "Rambukkana and", "", ""),
    row("", "Divisional Secretariat", "", ""),
    row("", "Division(s) (DSD) and", "", ""),
    row("", "surrounding areas.", "", ""),
    "Note: be watchful",
  ].join("\n");
}

describe("disaster bulletins", () => {
  it("turns a landslide warning into one short event per district with validity", () => {
    const events = parseLandslideReport(landslideText(), "https://www.dmc.gov.lk/x.pdf");
    expect(events.map((event) => event.metadata.event_key)).toEqual(["landslide:badulla", "landslide:kegalle"]);
    expect(events[0].content).toContain("Level 2 (Amber)");
    expect(events[0].content).toContain("Haliela, Passara");
    expect(events[0].metadata.valid_until).toBe(slTime(2026, 12, 21, 16, 0));
    expect(events[0].metadata.severity).toBe("moderate");
    expect(events[1].metadata.severity).toBe("low");
    for (const event of events) expect(event.content.length).toBeLessThanOrEqual(EVENT_MAX_CHARS);
  });

  it("keys situation reports by district so the next report replaces the row", () => {
    const text = [
      "Situation Report Date 20th December 2026 at 1200 hrs",
      "1   Western     Colombo",
      "    Kolonnawa   Flood   2026.12.18   3 DS Divisions",
      "                            District Total    120   450   0   1   0",
    ].join("\n");
    const [event] = parseSituationReport(text, "https://www.dmc.gov.lk/s.pdf", slTime(2026, 12, 20));
    expect(event.metadata.event_key).toBe("situation:colombo");
    expect(event.metadata.district).toBe("Colombo");
    expect(event.content).toContain("120 families (450 people)");
    expect(event.metadata.issued_at).toBe(slTime(2026, 12, 20, 12, 0));
  });

  it("reads gauging stations from the water level table", () => {
    const text = [
      "DATE : 20-Dec-2026   TIME : 9:30 AM",
      "Kelani Ganga    Nagalagam Street    ft  4.00  5.00  7.00  3.10  3.30  Normal  Rising  12.5",
      "Kalu Ganga    Putupaula    m  3.00  4.00  5.00  4.10  4.30  Minor Flood  Rising  80.0",
    ].join("\n");
    const events = parseWaterLevelReport(text, "https://www.dmc.gov.lk/w.pdf", slTime(2026, 12, 20));
    expect(events.map((event) => event.metadata.event_key)).toEqual(["water:nagalagam-street", "water:putupaula"]);
    expect(events[1].metadata.event_type).toBe("flood_warning");
    expect(events[1].content).toContain("Minor Flood");
  });

  it("splits a Met forecast into events of at most 300 characters", () => {
    const text = [
      "Issued at 05.30 a.m. on 20 December 2026",
      "WEATHER FORECAST FOR 20 DECEMBER 2026",
      ...Array.from({ length: 6 }, (_, i) => `Showers or thundershowers will occur at several places in the Western province during period ${i + 1}.`),
    ].join("\n");
    const events = parseWeatherBulletin(text, "https://www.dmc.gov.lk/m.pdf", "Weather Forecast", slTime(2026, 12, 20));
    expect(events.length).toBeGreaterThan(1);
    expect(events[0].metadata.issued_at).toBe(slTime(2026, 12, 20, 5, 30));
    expect(events[0].metadata.severity).toBeNull();
    expect(events[0].metadata.district).toBeNull();
    for (const event of events) expect(event.content.length).toBeLessThanOrEqual(EVENT_MAX_CHARS);
  });

  it("extracts a single named district and explicit severity from a weather bulletin", () => {
    const text = [
      "WEATHER FORECAST FOR 20 DECEMBER 2026",
      "Heavy rain is expected in Badulla district during the evening.",
    ].join("\n");
    const [event] = parseWeatherBulletin(text, "https://www.dmc.gov.lk/m.pdf", "Weather Advisory", slTime(2026, 12, 20));
    expect(event.metadata.district).toBe("Badulla");
    expect(event.metadata.severity).toBe("high");
  });

  it("lists report PDFs with their dates", () => {
    const html = `<table><tr><td>Landslide Warning</td><td>2026-12-20</td><td>16:00</td><td><a href="/images/a b.pdf">pdf</a></td></tr></table>`;
    expect(parseDmcListing(html, "https://www.dmc.gov.lk")).toEqual([
      { title: "Landslide Warning", date: "2026-12-20", time: "16:00", url: "https://www.dmc.gov.lk/images/a%20b.pdf" },
    ]);
  });
});

describe("source helpers", () => {
  it("reads WordPress JSON followed by PHP warnings", () => {
    expect(parseWpJson<number[]>("[1,2]<br />\n<b>Warning</b>: Imagick")).toEqual([1, 2]);
    expect(() => parseWpJson("<br /><b>Fatal error</b>: Maximum execution time")).toThrow(/WP_JSON_INVALID/);
  });

  it("parses HARTI listing rows", () => {
    const html = `<table><tr><td><img/></td><td>Paddy Marketing Study</td><td>A. Author</td><td>2024</td><td>RR 250</td><td>Research</td><td><a href="uploads/rr 250.pdf">pdf</a></td></tr></table>`;
    expect(parseHartiListing(html)).toEqual([
      { title: "Paddy Marketing Study", author: "A. Author", year: 2024, number: "RR 250", url: "https://www.harti.gov.lk/uploads/rr%20250.pdf" },
    ]);
  });

  it("encodes raw spaces and brackets in hrefs", () => {
    expect(encodeHref("files/Banana Guide (Sinhala).pdf", "https://slgap.doa.gov.lk/")).toBe("https://slgap.doa.gov.lk/files/Banana%20Guide%20(Sinhala).pdf");
  });

  it("builds stable ASCII storage slugs", () => {
    const slug = docSlug("https://slgap.doa.gov.lk/files/Banana%20Farmer%20Guide.pdf");
    expect(slug).toMatch(/^banana-farmer-guide-[0-9a-f]{6}$/);
    expect(docSlug("https://slgap.doa.gov.lk/files/Banana%20Farmer%20Guide.pdf")).toBe(slug);
  });

  it("reads YouTube durations and transcript headings", () => {
    expect(isoDurationSeconds("PT12M5S")).toBe(725);
    expect(isoDurationSeconds("PT1H")).toBe(3600);
    const sections = transcriptSections("පළිබෝධ පාලනය\nකොළ කන දළඹුවන් අතින් ඉවත් කරන්න. නීම් යොදන්න.\n\nඅස්වැන්න\nපැසුණු කරල් කඩන්න.");
    expect(sections.map((section) => section.heading)).toEqual(["පළිබෝධ පාලනය", "අස්වැන්න"]);
  });
});

describe("picture topics", () => {
  it("names pests and diseases through Sinhala inflections, Tamil and English", () => {
    expect(pestTopics("කෙසෙල් ගස්වල කුඩිත්තන් පාලනය")).toEqual(["aphid"]);
    expect(pestTopics("පෙන්ටලෝනියා නිග්‍රොනවෝසා නැමති කෙසෙල් කුඩිත්තාගෙන් වඳ පීදීම පැතිරේ")).toEqual(["aphid", "bunchy_top"]);
    expect(pestTopics("රූපය 20. කෙසෙල් ගොබ ගුල්ලා")).toEqual(["weevil"]);
    expect(pestTopics("ත්‍රිප්ස් හානිය")).toEqual(["thrips"]);
    expect(pestTopics("வாழை அசுவினி கட்டுப்பாடு")).toEqual(["aphid"]);
    expect(pestTopics("Banana aphids spread bunchy top virus")).toEqual(["aphid", "bunchy_top"]);
  });

  it("does not read pests into ordinary English words", () => {
    expect(pestTopics("Mitigation of carrot rotation costs, a trusted scaled map and a submitted report")).toEqual([]);
  });

  it("recognises certificate pages but not certified seed", () => {
    expect(CERTIFICATE_TEXT.test("SL-GAP සහතිකකරණය මගින්")).toBe(true);
    expect(CERTIFICATE_TEXT.test("CERTIFICATE OF SL-GAP")).toBe(true);
    expect(CERTIFICATE_TEXT.test("සහතික කළ බීජ භාවිතා කරන්න")).toBe(false);
  });
});

describe("PDF figure captions", () => {
  const run = (text: string, top: number, left: number, width = 260): Run => ({ text, top, left, width, height: 18, size: 12, bold: false });
  const figure = { top: 105, left: 460, width: 203, height: 269 };

  it("takes the numbered caption under the figure, not the body text beside it", () => {
    const runs = [
      run("පැනමා රෝගය ගැන දිගු විස්තරයක්", 150, 106),
      run("රූපය 25. පැනමා රෝගය සහිත පත්‍ර", 380, 429),
      run("කඩා වැටීම", 404, 532, 63),
      run("පාලනය", 438, 425, 52),
    ];
    expect(figureCaption(figure, runs)).toBe("රූපය 25. පැනමා රෝගය සහිත පත්‍ර කඩා වැටීම පාලනය");
  });

  it("uses a numbered caption above the figure", () => {
    const runs = [run("Figure 3. Banana weevil adult", 80, 460), run("unrelated line far below", 600, 460)];
    expect(figureCaption(figure, runs)).toBe("Figure 3. Banana weevil adult");
  });

  it("falls back to the text printed beside an uncaptioned figure", () => {
    const runs = [run("SL-GAP සහතිකකරණය මගින් ගොවිපළ", 200, 150, 290)];
    expect(figureCaption(figure, runs)).toBe("SL-GAP සහතිකකරණය මගින් ගොවිපළ");
  });
});

describe("institute guide filters", () => {
  it("skips DAPH monthly bulletins, outlooks and forecasts", () => {
    for (const url of [
      "https://daph.gov.lk/files/uploads/documents/downloads/Poultry Monthly Bulietin August 2024.pdf",
      "https://daph.gov.lk/files/uploads/documents/downloads/Aug_2018.pdf",
      "https://daph.gov.lk/files/uploads/documents/downloads/October.pdf",
      "https://daph.gov.lk/files/uploads/documents/downloads/Livestock Outlook 2024 - 2025.pdf",
      "https://daph.gov.lk/files/uploads/documents/downloads/Poultry_Sector_Forecast_2024.pdf",
      "https://daph.gov.lk/files/uploads/documents/downloads/MonthlyReturn2019January.pdf",
      "https://daph.gov.lk/files/uploads/documents/downloads/dairy_buetin.pdf",
      "https://daph.gov.lk/files/uploads/documents/downloads/dairy_bull2019.pdf",
      "https://daph.gov.lk/files/uploads/documents/downloads/live_stat_bul_2017.pdf",
      "https://daph.gov.lk/files/uploads/documents/downloads/Sept_095300.pdf",
      "https://daph.gov.lk/files/uploads/documents/downloads/Annual_Report_DAPH_2022.pdf",
      "https://daph.gov.lk/files/uploads/documents/downloads/ar_2015_new.pdf",
      "http://www.dea.gov.lk/technicalbooks/Cinnamon.pdf",
    ]) {
      expect(INSTITUTE_SKIP.test(url), url).toBe(true);
    }
  });

  it("keeps numbered DAPH circulars and breeding guidelines", () => {
    expect(DAPH_CIRCULAR.test("https://daph.gov.lk/files/uploads/documents/downloads/6-2005....pdf")).toBe(true);
    expect(DAPH_PDF.test("Guideline (S) https://daph.gov.lk/files/uploads/pdf_document/0-1725344230.pdf")).toBe(true);
    expect(INSTITUTE_SKIP.test("Application for Breed-able Goats")).toBe(true);
    expect(INSTITUTE_SKIP.test("https://daph.gov.lk/files/uploads/documents/downloads/10_things_to_do_si.pdf")).toBe(false);
    expect(INSTITUTE_SKIP.test("https://tri.lk/wp-content/uploads/2026/06/Advisory_Circular_DM1e_2024.pdf")).toBe(false);
    expect(INSTITUTE_SKIP.test("https://daph.gov.lk/files/uploads/documents/downloads/2-2000.pdf")).toBe(false);
    expect(INSTITUTE_SKIP.test("http://www.dea.gov.lk/wp-content/uploads/2020/07/2018-final-admin-report-English.pdf")).toBe(true);
    expect(languageFromInstituteUrl("http://www.dea.gov.lk/wp-content/uploads/2020/07/CinnamonPests_sn.pdf")).toBe("si");
    expect(languageFromInstituteUrl("https://dea.gov.lk/cinnamon/", "Cinnamon")).toBeUndefined();
    expect(instituteHostEnabled("dea.gov.lk", false)).toBe(false);
    expect(instituteHostEnabled("daph.gov.lk", false)).toBe(false);
    expect(instituteHostEnabled("tri.lk", false)).toBe(true);
    expect(instituteHostEnabled("dea.gov.lk", true)).toBe(true);
    expect(pdfUrlsInHtml('src="https://rrisl-backend.77.42.26.240.sslip.io/uploads/Hand_Book_Volume_1_Agronomy_d93fc548ae.pdf\\"', "https://www.rrisl.gov.lk/")).toEqual([
      "https://rrisl-backend.77.42.26.240.sslip.io/uploads/Hand_Book_Volume_1_Agronomy_d93fc548ae.pdf",
    ]);
  });
});

describe("FAO PDF URL", () => {
  it("turns the HTML bitstream download into the PDF content URL", () => {
    expect(faoPdfUrl("http://openknowledge.fao.org/bitstreams/692d8626-9640-4710-a1b3-a5d65251fdf5/download"))
      .toBe("https://openknowledge.fao.org/server/api/core/bitstreams/692d8626-9640-4710-a1b3-a5d65251fdf5/content");
    expect(faoPdfUrl(undefined)).toBeUndefined();
  });

  it("allows the bitstream content path that robots.txt names", () => {
    const robots = parseRobots("User-agent: *\nAllow: /server/api/core/bitstreams\nDisallow: /server/api/*\n");
    expect(robotsAllows(robots, "/server/api/core/bitstreams/692d8626-9640-4710-a1b3-a5d65251fdf5/content")).toBe(true);
    expect(robotsAllows(robots, "/server/api/core/items")).toBe(false);
  });
});

describe("agri_documents migration safety", () => {
  const sql = readFileSync(new URL("../../docs/sql/70_agri_documents.sql", import.meta.url), "utf8");

  it("is atomic and leaves price tables alone", () => {
    expect(sql).toMatch(/\bbegin\s*;/i);
    expect(sql).toMatch(/\bcommit\s*;/i);
    expect(sql).not.toMatch(/\b(?:delete\s+from|update|insert\s+into|truncate(?:\s+table)?|drop\s+table|alter\s+table)\s+(?:public\.)?price\b/i);
  });

  it("keeps the corpus and its RPC server-side only", () => {
    expect(sql).toContain("revoke all on public.agri_documents, public.ingestion_state from anon, authenticated");
    expect(sql).toMatch(/revoke execute on function public\.match_documents[^;]*from public, anon, authenticated/);
    expect(sql).toMatch(/using hnsw \(embedding extensions\.vector_cosine_ops\)/);
    expect(sql).toMatch(/0\.7 \* s\.similarity \+ 0\.3 \* s\.lexical_rank/);
  });

  it("71 keeps the RPC's contract while matching any word with a rank in [0, 1]", () => {
    const lexical = readFileSync(new URL("../../docs/sql/71_agri_match_lexical.sql", import.meta.url), "utf8");
    expect(lexical).toMatch(/\bbegin\s*;[\s\S]*\bcommit\s*;/i);
    expect(lexical).not.toMatch(/\bprice\b/i);
    expect(lexical.replace(/--.*$/gm, "")).not.toMatch(/plainto_tsquery|ts_rank/);
    expect(lexical).toContain("returns table (\n  id bigint,\n  content text,\n  metadata jsonb,\n  similarity double precision,\n  lexical_rank double precision,\n  score double precision\n)");
    expect(lexical).toMatch(/string_agg\('\(' \|\| w\.tsq::text \|\| '\)', ' \| '\)/);
    expect(lexical).toMatch(/\/ l\.total/);
    expect(lexical).toMatch(/0\.7 \* s\.similarity \+ 0\.3 \* s\.lexical_rank/);
    expect(lexical).toMatch(/revoke execute on function public\.match_documents[^;]*from public, anon, authenticated/);
  });
});

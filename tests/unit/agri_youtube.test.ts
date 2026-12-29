import { describe, expect, it } from "vitest";
import { chunkSections } from "../../src/ingestion/chunker.js";
import {
  isEntertainmentTitle,
  preferOfficialChannels,
  parseYoutubeTranscript,
  youtubeSkipReason,
  searchYoutube,
  transcriptSections,
  type YoutubeVideo,
} from "../../src/ingestion/parsers/youtube.js";

// Saved shape samples from the YouTube Data API v3 (search.list and videos.list), trimmed to the
// fields the parser reads. Tests run entirely against these fixtures — no network.

const SEARCH_SAMPLE = {
  items: [
    { id: { videoId: "abc123defgh" } },
    { id: { videoId: "xyz987wvuts" } },
    { id: { videoId: "abc123defgh" } }, // duplicate across terms must collapse
    { id: { videoId: "noCaption00" } },
  ],
};

const VIDEOS_SAMPLE = {
  items: [
    {
      id: "abc123defgh",
      snippet: {
        title: "මිරිස් වගාවේ පළිබෝධ පාලනය",
        channelTitle: "DOA Sri Lanka - කෘෂිකර්ම දෙපාර්තමේන්තුව",
        publishedAt: "2026-11-02T08:30:00Z",
        description: "කෘෂිකර්ම උපදේශක වූ මිරිස් වගාව පිළිබඳ විස්තරය",
        thumbnails: { high: { url: "https://i.ytimg.com/vi/abc123defgh/hqdefault.jpg" } },
      },
      contentDetails: { duration: "PT8M12S", caption: "true" },
    },
    {
      id: "xyz987wvuts",
      snippet: {
        title: "කාබනික වගා ක්‍රම",
        channelTitle: "FarmLife LK",
        publishedAt: "2026-10-19T12:00:00Z",
        description: "",
        thumbnails: { medium: { url: "https://i.ytimg.com/vi/xyz987wvuts/mqdefault.jpg" } },
      },
      contentDetails: { duration: "PT1H2M", caption: "true" },
    },
    {
      id: "noCaption00",
      snippet: {
        title: "වී වගා තාක්ෂණ",
        channelTitle: "Random Agri",
        publishedAt: "2026-09-01T00:00:00Z",
        description: "",
        thumbnails: { default: { url: "https://i.ytimg.com/vi/noCaption00/default.jpg" } },
      },
      contentDetails: { duration: "PT5M", caption: "false" },
    },
  ],
};

function fixtureFetcher() {
  return async (url: string) => {
    if (url.includes("/search?")) {
      return { status: 200, json: async () => SEARCH_SAMPLE };
    }
    if (url.includes("/videos?")) {
      return { status: 200, json: async () => VIDEOS_SAMPLE };
    }
    return { status: 404, json: async () => ({}) };
  };
}

describe("searchYoutube", () => {
  it("merges term results, drops duplicate ids and reads metadata from videos.list", async () => {
    const videos = await searchYoutube("test-key", ["මිරිස් වගා", "කුඹුරු වගා"], { fetcher: fixtureFetcher() });
    expect(videos.map((video) => video.id)).toEqual(["abc123defgh", "xyz987wvuts", "noCaption00"]);
    const doa = videos[0];
    expect(doa).toMatchObject({
      url: "https://www.youtube.com/watch?v=abc123defgh",
      title: "මිරිස් වගාවේ පළිබෝධ පාලනය",
      channel: "DOA Sri Lanka - කෘෂිකර්ම දෙපාර්තමේන්තුව",
      publishedAt: "2026-11-02T08:30:00Z",
      thumbnailUrl: "https://i.ytimg.com/vi/abc123defgh/hqdefault.jpg",
      durationSeconds: 492,
      hasCaptions: true,
    });
    expect(videos[2].hasCaptions).toBe(false);
  });

  it("surfaces API errors instead of returning an empty corpus silently", async () => {
    const failing = async () => ({ status: 403, json: async () => ({ error: { errors: [{ reason: "quotaExceeded" }] } }) });
    await expect(searchYoutube("bad-key", ["වගා"], { fetcher: failing })).rejects.toThrow("quotaExceeded");
  });
});

describe("video selection hygiene", () => {
  it("flags entertainment titles and leaves farming titles alone", () => {
    expect(isEntertainmentTitle("නව ගීතය - agriculture song 2026")).toBe(true);
    expect(isEntertainmentTitle("comedy shorts ගොවි ජීවිතය")).toBe(true);
    expect(isEntertainmentTitle("DJ remix වගා ක්‍රම")).toBe(true);
    expect(isEntertainmentTitle("මිරිස් වගාවේ පළිබෝධ පාලනය")).toBe(false);
    expect(isEntertainmentTitle("කාබනික වගා ක්‍රම - උපදේශන")).toBe(false);
  });

  it("ranks official and educational channels ahead of commercial ones, stably", () => {
    const videos: YoutubeVideo[] = [
      { id: "1", url: "u1", title: "a", channel: "FarmShop LK", publishedAt: "", description: "", durationSeconds: 300, hasCaptions: true },
      { id: "2", url: "u2", title: "b", channel: "DOA Sri Lanka", publishedAt: "", description: "", durationSeconds: 300, hasCaptions: true },
      { id: "3", url: "u3", title: "c", channel: "Agri Extension Circle", publishedAt: "", description: "", durationSeconds: 300, hasCaptions: true },
      { id: "4", url: "u4", title: "d", channel: "SeedsMart", publishedAt: "", description: "", durationSeconds: 300, hasCaptions: true },
    ];
    const ranked = preferOfficialChannels(videos);
    expect(ranked.map((video) => video.id)).toEqual(["2", "3", "1", "4"]);
    // Ranking must not mutate the input order.
    expect(videos.map((video) => video.id)).toEqual(["1", "2", "3", "4"]);
  });
});

describe("transcript to chunks", () => {
  it("preserves transcript provenance and emits overlapping 500–800 character chunks", async () => {
    // Fixture includes heading lines so section parsing is covered too.
    const transcript = [
      "මිරිස් වගාවේ පළිබෝධ පාලනය\nමිරිස් වගාවේදී මුලින්ම මූණිස්සන් පළිබෝධය ගැන සැලකිලිමත් විය යුතුය. පළිබෝධය පළවෙනිව පටන් ගන්නේ පහළ පත්‍ර මතුපිටිනි. ඒ නිසා සූර්ය දිනවල දළඹුවන් අතින් ඉවත් කිරීම ප්‍රථම පියවරයි. දිගටම එකම භූමියේ වගා නොකිරීමෙන් පළිබෝධ පීඩනය අඩු වේ. කෘමිනාශක යෙදීම අවශ්‍ය වූ විට කෘෂිකර්ම නිලධාරියාගෙන් නිර්දේශ ලබා ගත යුතුය. මිරිස් වගාවේ දිලීර රෝග සඳහා ජලය බැස යන ස්ථාන තෝරා ගැනීම වැදගත්ය. පැළ අතර පරතරය ප්‍රමාණවත් විය යුතුය.",
      "කාබනික පොහොර\nකොම්පෝස්ට් පොහොර මිරිස් වගාවට වඩාත් සුදුසුය. එය මිශ්‍ර කිරීම පැල සිටුවීමට දෙසතියකට පෙර කළ යුතුය.",
      "වගා කළ භූමියේ ආර්ද්‍රතාව රැකීමට වැලි ආවරණයක් භාවිත කළ හැකිය. මේ ආකාරයට කළ විට පොහොර දිලුවීම අඩු වේ.",
    ].join("\n\n");
    const sections = transcriptSections(transcript);
    expect(sections.map((section) => section.heading)).toEqual(["මිරිස් වගාවේ පළිබෝධ පාලනය", "කාබනික පොහොර"]);

    const video = (await searchYoutube("test-key", ["මිරිස්"], { fetcher: fixtureFetcher() }))[0];
    const doc = parseYoutubeTranscript(video, transcript);
    expect(doc).toMatchObject({ language: "si", extra: {
      video_url: video.url, video_title: video.title, thumbnail_url: video.thumbnailUrl,
      published_at: video.publishedAt, video_duration_seconds: 492, transcript_method: "gemini_video",
    } });
    expect(parseYoutubeTranscript(video, "NO_USABLE_TRANSCRIPT")).toBeUndefined();
    const longSection = `${sections[0].text} ${sections[0].text} ${sections[0].text}`;
    const chunks = chunkSections([{ text: longSection }]);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks.slice(0, -1)) {
      expect(chunk.content.length).toBeLessThanOrEqual(800);
      expect(chunk.content.length).toBeGreaterThanOrEqual(500);
    }
    const first = chunks[0].content;
    expect(chunks[1].content).toContain(first.slice(-45));
  });
});

it("skips a short upload, vlog or missing caption without transcribing it", async () => {
  const video = (await searchYoutube("test-key", ["මිරිස්"], { fetcher: fixtureFetcher() }))[0];
  expect(youtubeSkipReason(video)).toBeUndefined();
  expect(youtubeSkipReason({ ...video, durationSeconds: 59 })).toBe("duration outside 60s–1200s");
  expect(youtubeSkipReason({ ...video, title: "Weekend vlog" })).toBe("entertainment title");
  expect(youtubeSkipReason({ ...video, title: "Pol Sambol පොල් සම්බෝල" })).toBe("cooking title");
  expect(youtubeSkipReason({ ...video, title: "ආණ්ඩුවට ඡන්දය දුන් ගොවියෝ අද කියන කතා" })).toBe("political coverage");
  expect(youtubeSkipReason({ ...video, title: "Life in My Korean Village" })).toBe("no agriculture topic in title");
  expect(youtubeSkipReason({ ...video, title: "තක්කාලි වගාව" })).toBeUndefined();
  expect(youtubeSkipReason({ ...video, title: "ගෝවා පැළ තවාන" })).toBeUndefined();
  expect(youtubeSkipReason({ ...video, title: "කෙසෙල් වගාවේ පැල පාලනය" })).toBeUndefined();
  expect(youtubeSkipReason({ ...video, title: "ගොවා වගාවේ දිලීර රෝග" })).toBeUndefined();
  expect(youtubeSkipReason({ ...video, title: "පොල් මැල්ලුම හදමු" })).toBe("cooking title");
  expect(youtubeSkipReason({ ...video, title: "කෝමාරිකා වගාව" })).toBe("not cultivation guidance");
  expect(youtubeSkipReason({ ...video, title: "අක්කර 2 ඉඩම් කඩම් පොල් වගාව" })).toBe("not cultivation guidance");
  expect(youtubeSkipReason({ ...video, title: "악귀를 쫓는 불교의 기도문" })).toBe("no agriculture topic in title");
  expect(youtubeSkipReason({ ...video, hasCaptions: false })).toBe("no captions");
  expect(youtubeSkipReason({ ...video, thumbnailUrl: undefined })).toBe("incomplete metadata");
});

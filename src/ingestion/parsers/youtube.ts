import { GoogleGenAI } from "@google/genai";
import type { ParsedAgriDocument, Section } from "../types.js";

/**
 * youtube.com disallows /results, /api/ (caption tracks) and /youtubei/ in robots.txt, so nothing here scrapes it.
 * Discovery and metadata come from the YouTube Data API; the transcript comes from Gemini reading the public video.
 */
const DATA_API = "https://www.googleapis.com/youtube/v3";

export interface YoutubeVideo {
  id: string;
  url: string;
  title: string;
  channel: string;
  channelId?: string;
  publishedAt: string;
  thumbnailUrl?: string;
  description: string;
  durationSeconds: number;
  hasCaptions: boolean;
}

type Fetch = (url: string) => Promise<{ status: number; json: () => Promise<unknown> }>;

export function isoDurationSeconds(value: string): number {
  const match = value.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) return 0;
  const [, d, h, m, s] = match.map((part) => Number(part ?? 0));
  return d * 86400 + h * 3600 + m * 60 + s;
}

async function getJson(fetcher: Fetch, url: string): Promise<Record<string, unknown>> {
  const response = await fetcher(url);
  const body = await response.json() as Record<string, unknown>;
  if (response.status !== 200) {
    const reason = (body.error as { errors?: Array<{ reason?: string }> } | undefined)?.errors?.[0]?.reason;
    throw new Error(`YOUTUBE_DATA_API: HTTP_${response.status}${reason && /^\w+$/.test(reason) ? ` ${reason}` : ""}`);
  }
  return body;
}

/** Sinhala-relevant videos for each search term, with caption availability from contentDetails. */
export async function searchYoutube(
  apiKey: string,
  terms: string[],
  options: { perTerm?: number; publishedAfter?: string; channelId?: string; channelIds?: string[]; fetcher?: Fetch } = {},
): Promise<YoutubeVideo[]> {
  const fetcher: Fetch = options.fetcher ?? ((url) => fetch(url, { signal: AbortSignal.timeout(15_000) }));
  const ids = new Set<string>();
  const channelIds = [...new Set([...(options.channelIds ?? []), ...(options.channelId ? [options.channelId] : [])])];
  const searches = [
    ...channelIds.map((channelId) => ({ channelId, term: "" })),
    ...terms.map((term) => ({ term, channelId: undefined as string | undefined })),
  ];
  for (const { term, channelId } of searches) {
    const params = new URLSearchParams({
      part: "snippet", type: "video", maxResults: String(options.perTerm ?? 10),
      relevanceLanguage: "si", regionCode: "LK", safeSearch: "strict", videoCaption: "closedCaption", key: apiKey,
    });
    if (channelId) params.set("channelId", channelId);
    if (term) params.set("q", term);
    if (options.publishedAfter) params.set("publishedAfter", `${options.publishedAfter}T00:00:00Z`);
    const body = await getJson(fetcher, `${DATA_API}/search?${params}`);
    for (const item of (body.items as Array<{ id?: { videoId?: string } }> | undefined) ?? []) {
      if (item.id?.videoId) ids.add(item.id.videoId);
    }
  }
  const videos: YoutubeVideo[] = [];
  const list = [...ids];
  for (let offset = 0; offset < list.length; offset += 50) {
    const params = new URLSearchParams({ part: "snippet,contentDetails", id: list.slice(offset, offset + 50).join(","), key: apiKey });
    const body = await getJson(fetcher, `${DATA_API}/videos?${params}`);
    for (const item of (body.items as Array<Record<string, any>> | undefined) ?? []) {
      if (!/^[\w-]{11}$/.test(item.id) || !ids.has(item.id)) continue;
      const snippet = item.snippet ?? {};
      const thumbs = snippet.thumbnails ?? {};
      videos.push({
        id: item.id,
        url: `https://www.youtube.com/watch?v=${item.id}`,
        title: String(snippet.title ?? ""),
        channel: String(snippet.channelTitle ?? ""),
        channelId: snippet.channelId,
        publishedAt: String(snippet.publishedAt ?? ""),
        thumbnailUrl: (thumbs.maxres ?? thumbs.standard ?? thumbs.high ?? thumbs.medium ?? thumbs.default)?.url,
        description: String(snippet.description ?? "").slice(0, 1000),
        durationSeconds: isoDurationSeconds(String(item.contentDetails?.duration ?? "")),
        hasCaptions: item.contentDetails?.caption === "true",
      });
    }
  }
  return videos;
}

const TRANSCRIBE_PROMPT = `Transcribe the speech in this Sri Lankan agriculture video in the language spoken (usually Sinhala, in Sinhala script).
Write plain paragraphs of spoken words only. Do not translate, summarise, add headings or timestamps, or describe music.
If the speech is unavailable or unintelligible, return only NO_USABLE_TRANSCRIPT.`;

/** Music, comedy and promo titles are not farming guidance however well they caption. */
const ENTERTAINMENT_TITLE = /\b(?:song|music|comedy|funny|shorts?|vlogs?|trailer|movie|reaction|dj|remix|challenge|poetry|prayer)\b|ගීත|සංගීත|හාස්‍ය|චිත්‍රපට|කවියා|வலைப்பதிவு|பாடல்|நகைச்சுவை/i;
const CAMPAIGN_TITLE = /\b(?:election(?:s)?|voted for|campaign rally)\b|ඡන්දය|මැතිවරණ|தேர்தல்/i;
/** A crop name in a recipe title is not cultivation guidance. Bare searches such as පොල් return these. */
const COOKING_TITLE = /\b(?:recipe|cooking|cake|pudding|popsicles?|toffee|sambol|toddy|curry|mallung|mallum|rott?i|aggala|juice)\b|සම්බෝල|රා හද|COOKING SHOW|උයමු|හදමු|හදන්න|මැල්ලුම|රොටි|අග්ගලා/i;
const NOT_GUIDANCE_TITLE = /\b(?:land sale|for sale|tower pot|making ideas)\b|අක්කර|ඉඩම් කඩම්|Idam Kadam|කෝමාරිකා|aloe/i;
/** Cultivation titles, including the spellings පැල/පැළ and ගෝවා/ගොවා. */
export const CULTIVATION_TITLE = /වගා|ගොවි|කෘෂි|පැළ|පැල|තවාන|පළිබෝධ|පොහොර|බොන්සායි|\b(?:cultivat\w*|nursery|bonsai|pest|deficien\w*|fertili[sz]\w*|white fly|whitefly|plantation)\b/i;
const NEWS_CHANNEL = /news\s?first|ada derana|hiru news|news\./i;
const AGRICULTURE_TITLE = /\b(?:agri\w*|farm\w*|crop\w*|cultivat\w*|gardening|harvest\w*|paddy|planting|transplanting|irrigation|pest|fertili[sz]\w*|compost|fungicide|coconut|cabbage|tomato|nursery|bonsai|anthurium)\b|වගා|ගොවි|කෘෂි|පළිබෝධ|අස්වැන්න|අස්වනු|කුඹුරු|ගොයම්|ගෙවත්තේ|පොහොර|පැළ|පැල|වවමු|කොළ කොඩ|කොල කොඩ|දිලීර|පොල්|ගෝවා|ගොවා|තක්කාලි|තවාන්|මධ්‍යස්ථාන|බොන්සායි|ඇල් හාලේ|තේ|කුරුඳු|விவசாய|பயிர்|அறுவடை|உரம்|பூச்சி/i;

export function isEntertainmentTitle(title: string): boolean {
  return ENTERTAINMENT_TITLE.test(title);
}

/** Official and educational channels first; commercial channels are kept, ranked behind them. */
const OFFICIAL_CHANNEL = /(?:department of agriculture|\bdoa\b|krushi|agricultur|govt|government|extension|university|research institute|පොල්|කෘෂි|ගොවි|උපදේශ|වගාකරු|නිල)/i;

export const DOA_KRUSHI_TV_CHANNEL_ID = "UCwqwTedFo7F-ZzirNV2iEOQ";
/** Official channels searched with the corrected cultivation terms. Captioned uploads only. */
export const OFFICIAL_YOUTUBE_CHANNELS = [
  DOA_KRUSHI_TV_CHANNEL_ID,
  "UCIPcQA_orCGHCvJK5P3RLWA", // Department of Export Agriculture
  "UC_7RQoVLpawM0DaVIfOgkjg", // Tea Research Institute
  "UCCnooEjr_2SZKkvyJIwybQA", // Coconut Research Institute
];

export function preferOfficialChannels<T extends { channel: string; channelId?: string }>(videos: T[]): T[] {
  const priority = (video: T) => video.channelId === DOA_KRUSHI_TV_CHANNEL_ID ? 2 : Number(OFFICIAL_CHANNEL.test(video.channel));
  return [...videos].sort((a, b) => priority(b) - priority(a));
}

export function youtubeSkipReason(video: YoutubeVideo): string | undefined {
  if (!video.title.trim() || !video.channel.trim() || !video.thumbnailUrl?.startsWith("https://") ||
      !Number.isFinite(Date.parse(video.publishedAt))) return "incomplete metadata";
  if (isEntertainmentTitle(video.title)) return "entertainment title";
  if (COOKING_TITLE.test(video.title)) return "cooking title";
  if (NOT_GUIDANCE_TITLE.test(video.title) || NEWS_CHANNEL.test(video.channel)) return "not cultivation guidance";
  if (CAMPAIGN_TITLE.test(video.title)) return "political coverage";
  if (!AGRICULTURE_TITLE.test(video.title)) return "no agriculture topic in title";
  if (!video.hasCaptions) return "no captions";
  if (video.durationSeconds < 60 || video.durationSeconds > 1_200) return "duration outside 60s–1200s";
}

/** Heading lines are short and carry no sentence end; everything else is body text. */
export function transcriptSections(transcript: string): Section[] {
  const sections: Section[] = [];
  let current: Section = { text: "" };
  for (const block of transcript.split(/\n{2,}/)) {
    const lines = block.split("\n").map((line) => line.replace(/^#+\s*|\*\*/g, "").trim()).filter(Boolean);
    if (!lines.length) continue;
    const [first, ...rest] = lines;
    if (first.length <= 80 && !/[.!?।]$/.test(first) && rest.length) {
      if (current.text.trim()) sections.push(current);
      current = { heading: first, text: rest.join(" ") };
    } else {
      current.text += `${current.text ? "\n" : ""}${lines.join(" ")}`;
    }
  }
  if (current.text.trim()) sections.push(current);
  return sections;
}

export async function transcribeYoutube(video: YoutubeVideo, apiKey: string, model: string, attempts = 3): Promise<ParsedAgriDocument | undefined> {
  const client = new GoogleGenAI({ apiKey, httpOptions: { timeout: 90_000 } });
  let text = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const response = await client.models.generateContent({
      model,
      contents: [{ role: "user", parts: [{ fileData: { fileUri: video.url, mimeType: "video/*" } }, { text: TRANSCRIBE_PROMPT }] }],
      config: { temperature: 0, mediaResolution: "MEDIA_RESOLUTION_LOW" as never },
    });
    const finish = response.candidates?.[0]?.finishReason;
    if (finish && finish !== "STOP") throw new Error(`TRANSCRIPT_INCOMPLETE: ${finish}`);
    // A reply with no video tokens means the video was never fetched; the model then claims there is no speech.
    const sawVideo = (response.usageMetadata?.promptTokensDetails ?? []).some((detail) => detail.modality === "VIDEO" && (detail.tokenCount ?? 0) > 0);
    text = (response.text ?? "").trim();
    if (sawVideo) break;
    text = "";
  }
  return parseYoutubeTranscript(video, text);
}

export function parseYoutubeTranscript(video: YoutubeVideo, transcript: string): ParsedAgriDocument | undefined {
  const text = transcript.trim();
  if (text.length < 200 || /^NO_USABLE_TRANSCRIPT\b/i.test(text)) return undefined;
  return {
    url: video.url,
    title: video.title,
    language: /[\u0D80-\u0DFF]/.test(text) ? "si" : /[\u0B80-\u0BFF]/.test(text) ? "ta" : "en",
    publishedDate: video.publishedAt.slice(0, 10) || undefined,
    sections: transcriptSections(text),
    images: [],
    quality: "ok",
    warnings: [],
    extra: {
      video_url: video.url,
      video_title: video.title,
      video_duration_seconds: video.durationSeconds,
      channel: video.channel,
      published_at: video.publishedAt,
      transcript_method: "gemini_video",
      ...(video.thumbnailUrl ? { thumbnail_url: video.thumbnailUrl } : {}),
    },
  };
}

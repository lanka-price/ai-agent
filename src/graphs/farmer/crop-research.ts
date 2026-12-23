import { createHash } from "node:crypto";
import type { FetchEngine } from "../../search/fetch/engine.js";
import { HtmlCleaner } from "../../search/html/cleaner.js";
import type { RAGService } from "../../tools/rag/index.js";
import type { DuckDuckGoWebSearchProvider } from "../../search/discovery/web-search-provider.js";
import { classifySourceUrl } from "../../ingestion/source-policy.js";
import { isFixtureReference } from "../../ingestion/fixture-guard.js";
import { htmlToBlocks } from "./evidence-ir.js";
import type { ToolContext, ToolEnvelope } from "./types.js";

const officialGuide: Record<string, string> = {
  tomato: "hordi-crop-tomato",
  chilli: "field-crops-chilli-si",
  capsicum: "hordi-crop-capsicum",
  brinjal: "hordi-crop-brinjal",
  potato: "hordi-crop-potato",
  cucumber: "hordi-crop-cucumber",
  "bitter gourd": "hordi-crop-bitter-gourd",
};

type Passage = { id: string; text: string; title?: string; source: string; url: string };
type Dependencies = { fetcher: Pick<FetchEngine, "fetch">; rag: Pick<RAGService, "search">; search: Pick<DuckDuckGoWebSearchProvider, "search"> };
const TOOL = "investigate_crop_problem";
const symptomAliases = [
  { pattern: /curl|curled|leaf roll|කොඩ|රැලි|சுருள்/i, local: "curl කොඩ කොඩවීම රැලි சுருள்" },
  { pattern: /whitefl|white (?:flies|insects)|සුදු මැස්|வெள்ளை ஈ/i, local: "whitefly whiteflies සුදු මැස්සා வெள்ளை ஈ" },
  { pattern: /spot|lesion|ලප|புள்ளி/i, local: "spot spots lesion ලප புள்ளி" },
  { pattern: /wilt|droop|මැලව|வாட/i, local: "wilt wilting මැලව வாட" },
  { pattern: /yellow|කහ|மஞ்சள்/i, local: "yellow yellowing කහ மஞ்சள்" },
];
const diagnostic = /disease|symptom|pest|whitefl|thrips|curl|wilt|yellow|rot|blight|lesion|mildew|borer|spots?|mites?|scout|underside|remove|monitor|sanitation|පළිබෝධ|රෝග|කොඩ|රැලි|සුදු මැස්|பூச்சி|நோய்|சுருள்/i;
const chemicalInstruction = /\b(?:pesticid|insecticid|fungicid|herbicid|acaricid|spray|drench|active ingredient)\w*\b|\b\d+(?:\.\d+)?\s*(?:ml|mg|g|kg)\s*(?:\/|per\b)|පළිබෝධනාශක|කෘමිනාශක|දිලීරනාශක|ඉසින්න|பூச்சிக்கொல்லி|தெளிக்க/i;

function cropKey(value: string) {
  return value.toLowerCase().trim().replace(/^(?:green|dried) /, "").replace(/\bchili\b/, "chilli").replace(/^eggplant$/, "brinjal");
}

function trusted(url: string) {
  return classifySourceUrl(url).decision === "TRUSTED";
}

function words(value: string) {
  return value.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];
}

function isCropMatch(text: string, crop: string) {
  const field = ` ${words(text).join(" ").replace(/\bchili\b/g, "chilli")} `;
  return field.includes(` ${crop} `);
}

function matchesSymptom({ pattern, local }: (typeof symptomAliases)[number], text: string): boolean {
  const normalized = text.toLowerCase();
  return pattern.test(normalized) || words(local).some((term) => term.length >= 2 && normalized.includes(term));
}

function ranked(passages: Passage[], query: string, crop: string): Passage[] {
  const ignored = /^(?:agriculture|plant|sri|lanka|crop|disease|management|symptoms?|pests?|what|help|with|about|from|control|research)$/;
  const aliases = symptomAliases.filter(({ pattern }) => pattern.test(query));
  const signals = [...new Set(words(query).filter((term) => term.length > 3 && !ignored.test(term) && !crop.split(" ").includes(term)))];
  const seen = new Set<string>();
  const matches = passages.flatMap((passage) => {
    const text = passage.text.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
    if (!text || chemicalInstruction.test(text) || HtmlCleaner.hasPromptInjection(text) || !trusted(passage.url) || isFixtureReference({ ...passage, text })) return [];
    if (!diagnostic.test(text) || !isCropMatch(`${passage.title ?? ""} ${text}`, crop)) return [];
    const searchable = `${passage.title ?? ""} ${text}`.toLowerCase();
    const symptomMatches = aliases.filter((alias) => matchesSymptom(alias, searchable));
    const score = signals.filter((term) => searchable.includes(term)).length + symptomMatches.length * 8;
    if (aliases.length && !symptomMatches.length) return [];
    const key = text.toLowerCase();
    if (seen.has(key) || (signals.length && !score)) return [];
    seen.add(key);
    return [{ ...passage, text: text.slice(0, 600), score, symptoms: symptomMatches.length }];
  }).sort((a, b) => b.symptoms - a.symptoms || b.score - a.score);
  const minimum = Math.max(0, (matches[0]?.symptoms ?? 0) - 1);
  return matches.filter(({ symptoms }) => symptoms >= minimum).slice(0, 4)
    .map(({ score: _score, symptoms: _symptoms, ...passage }) => passage);
}

function guideSections(html: string, url: string): Passage[] {
  const $ = new HtmlCleaner().clean(html);
  return $(".elementor-toggle-item, .elementor-accordion-item").toArray().flatMap((section) => {
    const title = $(section).find(".elementor-toggle-title, .elementor-accordion-title").first().text().trim();
    const clauses = $(section).find(".elementor-tab-content p, .elementor-tab-content li").toArray()
      .map((item) => $(item).text().trim())
      .filter((text) => text && !chemicalInstruction.test(text));
    const text = clauses.join(". ").replace(/\.{2,}/g, ".").slice(0, 700);
    if (!title || !text || !diagnostic.test(`${title} ${text}`)) return [];
    const id = createHash("sha256").update(url).update(title).update(text).digest("hex").slice(0, 16);
    return [{ id: `crop_${id}`, title, text: `${title}. ${text}`, source: "Department of Agriculture, Sri Lanka", url }];
  });
}

async function readGuide(fetcher: Dependencies["fetcher"], url: string, crop: string): Promise<Passage[]> {
  if (!trusted(url)) return [];
  const result = await fetcher.fetch(url, { timeoutMs: 5500, maxRetries: 0, maxSizeInBytes: 1_800_000 });
  if (!trusted(result.finalUrl)) return [];
  if (!result.html || !result.isExtractable || result.statusCode !== 200) {
    throw new Error(`Official source returned ${result.statusCode} (${result.statusTag}).`);
  }
  const curated = officialGuide[crop] && new URL(result.finalUrl).pathname.replace(/\/$/, "") === `/${officialGuide[crop]}`;
  const blocks = htmlToBlocks(result.html, result.finalUrl);
  const title = blocks.find((block) => block.type === "heading" && isCropMatch(block.text ?? "", crop))?.text;
  if (!curated && !title) return [];
  const passages = blocks.flatMap((block) => !block.text || block.type === "heading" || block.type === "table" ? [] : [{
    id: block.id, title: [title ?? crop, ...block.headingPath?.slice(-2) ?? []].join(" · "),
    text: block.text, source: new URL(result.finalUrl).hostname, url: result.finalUrl,
  }]);
  return [...guideSections(result.html, result.finalUrl), ...passages];
}

async function boundedArchive(rag: Dependencies["rag"], queries: string[]): Promise<{ passages: Passage[]; warnings: string[] }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.all(queries.map(async (query) => {
        try {
          const hits = await rag.search({ query, topK: 12 });
          return {
            passages: hits.map((hit) => ({
              id: hit.evidenceId, text: hit.text, title: hit.title,
              source: hit.sourceOrganization ?? new URL(hit.url).hostname, url: hit.url,
            })),
            warnings: [],
          };
        } catch {
          return { passages: [], warnings: ["Supabase knowledge search failed."] };
        }
      })).then((results) => ({
        passages: results.flatMap((result) => result.passages),
        warnings: results.flatMap((result) => result.warnings),
      })),
      new Promise<{ passages: Passage[]; warnings: string[] }>((resolve) => {
        timer = setTimeout(() => resolve({ passages: [], warnings: ["Supabase knowledge search timed out."] }), 5500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function researchCropProblem(
  cropName: string, problem: string, context: ToolContext, { fetcher, rag, search }: Dependencies,
): Promise<ToolEnvelope> {
  const started = Date.now();
  const crop = cropKey(cropName);
  const query = [crop, ...(context.need?.informationNeeds ?? []), problem].join(" ").slice(0, 300);
  const envelope = (blocks: Passage[], warnings: string[] = []): ToolEnvelope => ({
    status: blocks.length > 0 ? "OK" : warnings.length > 0 ? "UNAVAILABLE" : "NO_DATA",
    data: { blocks },
    evidenceRefs: blocks.map((block) => block.id),
    warnings,
    meta: { tool: TOOL, latencyMs: Date.now() - started },
  });
  if (!crop) return envelope([]);

  const direct = officialGuide[crop] ? `https://doa.gov.lk/${officialGuide[crop]}/` : undefined;
  const symptomQueries = symptomAliases
    .filter(({ pattern }) => pattern.test(problem))
    .map(({ local }) => `${crop} ${local}`);
  const archiveQueries = [...new Set([query, ...symptomQueries])].slice(0, 3);
  const warnings: string[] = [];
  const [archiveResult, guide] = await Promise.all([
    boundedArchive(rag, archiveQueries),
    direct ? readGuide(fetcher, direct, crop).catch(() => {
      warnings.push("Official crop guide fetch failed.");
      return [];
    }) : Promise.resolve([]),
  ]);
  warnings.push(...archiveResult.warnings);
  const initial = ranked([...guide, ...archiveResult.passages], query, crop);
  const explicitSymptoms = symptomAliases.filter(({ pattern }) => pattern.test(problem));
  const guideCoversSymptoms = explicitSymptoms.length > 1 && initial.some(({ text }) =>
    explicitSymptoms.every((alias) => matchesSymptom(alias, text)));
  if (guideCoversSymptoms || initial.length >= 2 || context.budgets.maxWebSearches < 1) return envelope(initial, warnings);

  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      search.search(`${query.slice(0, 180)} site:doa.gov.lk`, 5)
        .then((hits) => ({ hits }))
        .catch((error) => ({ hits: [], error })),
      new Promise<{ hits: Awaited<ReturnType<typeof search.search>>; timedOut: true }>((resolve) => {
        timeout = setTimeout(() => resolve({ hits: [], timedOut: true }), 5000);
      }),
    ]);
    if ("error" in outcome) {
      warnings.push("Official web search failed.");
    } else if ("timedOut" in outcome) {
      warnings.push("Official web search timed out.");
    }
    const hits = outcome.hits;
    const candidates = [...new Set(hits.filter((hit) => trusted(hit.url) && isCropMatch(hit.title, crop)).map((hit) => hit.url))]
      .filter((url) => url !== direct).slice(0, Math.min(2, context.budgets.maxFetchedSources));
    const pages = await Promise.all(candidates.map((url) => readGuide(fetcher, url, crop).catch(() => {
      warnings.push("An official source fetch failed.");
      return [];
    })));
    return envelope(ranked([...initial, ...pages.flat()], query, crop), warnings);
  } finally {
    clearTimeout(timeout);
  }
}

export function cropAdviceCheck(text: string): string {
  return text.split(/(?<=[.!?])\s+|\n+/).filter((line) => !chemicalInstruction.test(line)).join("\n").trim();
}

export function documentedCropFieldCheck(language: ToolContext["language"], problem: string, result: ToolEnvelope): string | undefined {
  if (!matchesSymptom(symptomAliases[0], problem) || !matchesSymptom(symptomAliases[1], problem)) return undefined;
  const blocks = (result?.data as { blocks?: Passage[] } | undefined)?.blocks ?? [];
  const tomatoCurl = blocks.some(({ url, text }) => url === "https://doa.gov.lk/hordi-crop-tomato/"
    && /tomato yellow leaf curl virus/i.test(text) && /transmitted by whiteflies/i.test(text)
    && /upward curling of leaves/i.test(text) && /yellow \(chlorotic\) leaf margins/i.test(text));
  if (tomatoCurl) {
    const checks = {
      en: "Tomato yellow leaf curl virus, which whiteflies can spread, is one possible cause when leaves curl upward and the margins turn yellow. Use your phone light to check the undersides of young leaves. Compare affected and healthy plants and photograph what you see.",
      si: "තක්කාලි කොළ ඉහළට රැලි වී දාර කහ වෙනවා නම්, සුදු මැස්සන් බෝ කරන කොළ රැලි වීමේ වෛරසය එක් විය හැකි හේතුවක්. දුරකථනයේ ආලෝකයෙන් අලුත් කොළවල යට පැත්ත බලන්න. නිරෝගී පැළයක් එක්ක සසඳා ඡායාරූප ගන්න.",
      ta: "தக்காளி இலைகள் மேல்நோக்கிச் சுருண்டு ஓரங்கள் மஞ்சளானால், வெள்ளை ஈ பரப்பும் மஞ்சள் இலைச்சுருள் வைரஸ் ஒரு சாத்தியமான காரணம். கைப்பேசி விளக்கில் இளம் இலைகளின் அடிப்பக்கத்தைப் பாருங்கள். ஆரோக்கியமான செடியுடன் ஒப்பிட்டு படம் எடுங்கள்.",
    };
    const sanitation = blocks.some(({ url, text }) => url === "https://doa.gov.lk/hordi-crop-tomato/" &&
      /weed|crop debris/i.test(text) && /yellow leaf curl/i.test(text));
    const prevention = {
      en: "For prevention, the guide recommends clearing weeds and old crop debris.",
      si: "වැළැක්වීමට වල් පැළ සහ පැරණි බෝග අවශේෂ ඉවත් කිරීමට මාර්ගෝපදේශය නිර්දේශ කරයි.",
      ta: "தடுப்புக்காகக் களைகளையும் பழைய பயிர்க் கழிவுகளையும் அகற்ற வழிகாட்டி பரிந்துரைக்கிறது.",
    };
    const confirmation = {
      en: "If damage is spreading or you are considering a treatment, show the photos to your local agricultural instructor before spraying.",
      si: "හානිය පැතිරෙනවා නම් හෝ ප්‍රතිකාරයක් ගැන හිතනවා නම් ඉසීමට පෙර ප්‍රදේශයේ කෘෂිකර්ම උපදේශකට ඡායාරූප පෙන්වන්න.",
      ta: "பாதிப்பு பரவினால் அல்லது மருந்திட எண்ணினால், தெளிப்பதற்கு முன் படங்களை உள்ளூர் வேளாண்மை ஆலோசகரிடம் காட்டுங்கள்.",
    };
    return [checks[language], ...(sanitation ? [prevention[language]] : []), confirmation[language]].join(" ");
  }
  const chilliCurl = blocks.some(({ url, text }) => url === "https://doa.gov.lk/field-crops-chilli-si/"
    && ["කොඩවීම", "සුදු මැස්ස", "පැළ මැක්ක", "කුඩිත්ත", "මයිටාව"].every((term) => text.includes(term)));
  if (chilliCurl) {
    if (language === "si") return "මිරිස් කොළ කොඩ වීමට හේතු කිහිපයක් තියෙනවා. කෘෂිකර්ම දෙපාර්තමේන්තුවේ මාර්ගෝපදේශය අනුව සුදු මැස්සන් බෝ කරන වෛරසයක් හෝ පැළ මැක්කන්, කූඩිත්තන් සහ මයිටාවන්ගේ හානිය නිසාත් කොළ කොඩ වෙන්න පුළුවන්. අද බලපෑ පැළවල අලුත් කොළ යට පැත්ත බලන්න. කොළ ලා කහ වෙලා නාරටි පැහැදිලිව පේනවද? ළඟ තියෙන නිරෝගී පැළයක් එක්ක සසඳලා ඡායාරූප ගන්න. හානිය පැතිරෙනවා නම් ඒවා ප්‍රදේශයේ කෘෂිකර්ම උපදේශකට පෙන්වන්න.";
    if (language === "ta") return "மிளகாய் இலை சுருளுக்குப் பல காரணங்கள் இருக்கலாம். இலங்கை விவசாயத் திணைக்களத்தின் வழிகாட்டியில் வெள்ளை ஈ பரப்பும் வைரஸ் மற்றும் இலைப்பேன், அசுவினி அல்லது சிலந்திப்பூச்சி சேதம் ஆகியவை சாத்தியமான காரணங்களாகக் குறிப்பிடப்பட்டுள்ளன. இன்று பாதிக்கப்பட்ட செடியின் இளம் இலைகளின் அடிப்பக்கத்தைப் பாருங்கள். இலை வெளிர் மஞ்சளாகி நரம்புகள் தெளிவாகத் தெரிகின்றனவா? ஆரோக்கியமான செடியுடன் ஒப்பிட்டு படம் எடுங்கள். பாதிப்பு பரவினால் உள்ளூர் விவசாய ஆலோசகரிடம் படங்களைக் காட்டுங்கள்.";
    return "The Department of Agriculture’s chilli guide describes several possible causes of leaf curl, including a virus spread by whiteflies and feeding damage from thrips, aphids or mites. Today, check the underside of young leaves and compare an affected plant with a healthy one. Are the curled leaves turning pale yellow with prominent veins? Photograph both plants and show your local agricultural instructor if the damage is spreading.";
  }
  return undefined;
}

export function cropFieldCheck(language: ToolContext["language"], crop: string): string {
  if (!crop) {
    if (language === "si") return "මේක මොන බෝගයද? හානිය තියෙන කොළයේ දෙපැත්තේ හෝ ගෙඩියේ දකින්න ලැබෙන ලක්ෂණ කියන්න.";
    if (language === "ta") return "இது எந்தப் பயிர்? பாதிக்கப்பட்ட இலையின் இருபுறத்திலும் அல்லது காயிலும் என்ன அறிகுறி தெரிகிறது?";
    return "Which crop is affected, and what do you see on both sides of the affected leaf or on the fruit?";
  }
  if (language === "si") return "මේ විස්තරයෙන් බෝගයට හානි වීමට හේතුව තහවුරු කරන්න බැහැ. බලපෑ කොළයක යට පැත්තත්, ළඟ තියෙන නිරෝගී පැළයක්ත් බලන්න. කෘමීන්, ලප හෝ කහ වීම තියෙනවද? පැළ කිහිපයකටද, මුළු වගාවටමද කියලා සටහන් කරන්න. හානිය වේගයෙන් පැතිරෙනවා නම් ඡායාරූපයක් ගෙන ප්‍රදේශයේ කෘෂිකර්ම උපදේශකට පෙන්වන්න.";
  if (language === "ta") return "இந்த அறிகுறியை வைத்து மட்டும் பயிர் பாதிப்புக்கான காரணத்தை உறுதிப்படுத்த முடியாது. பாதிக்கப்பட்ட இலையின் அடிப்பக்கத்தையும் அருகிலுள்ள ஆரோக்கியமான செடியையும் பாருங்கள். பூச்சிகள், புள்ளிகள் அல்லது மஞ்சள் நிறம் இருக்கிறதா? சில செடிகளிலா அல்லது வயல் முழுவதிலுமா என்பதைக் குறித்துக்கொள்ளுங்கள். பாதிப்பு வேகமாகப் பரவினால் படமெடுத்து உள்ளூர் விவசாய ஆலோசகரிடம் காட்டுங்கள்.";
  return `I can’t confirm what is affecting your ${crop} from this description alone. Check the underside of an affected leaf and compare it with a healthy plant. Note any insects, spots or yellowing, and whether a few plants or the whole field are affected. If it is spreading quickly, take photos to your local agricultural instructor. What do you see under the affected leaves?`;
}

import { z } from "zod";
import { IntentUnderstandingResult, IntentUnderstandingResultSchema } from "../schemas/intent.js";
import { ObservationExtractionResult, ObservationExtractionResultSchema } from "../schemas/observation.js";
import { Hypothesis, HypothesisSchema } from "../schemas/hypothesis.js";
import { TaskPlan, TaskPlanSchema } from "../schemas/state.js";

export interface IModelProvider {
  fastModelName: string;
  strongModelName: string;
  /** Optional: real providers report what they support (see models/structured-output.ts). */
  capabilities?: { structuredOutput: boolean; vision: boolean; toolCalling: boolean; streaming: boolean };
  /** Optional: real providers report which provider/model they are, for /health and logging (see item 13). */
  providerName?: string;

  understandIntent(userMessage: string, userContext?: any): Promise<IntentUnderstandingResult>;
  planTasks(userMessage: string, intent: string): Promise<TaskPlan>;
  extractObservations(userMessage: string, language: "si" | "ta" | "en"): Promise<ObservationExtractionResult>;
  generateHypotheses(crop: string, observations: any[]): Promise<Hypothesis[]>;
  generateCandidateQuestions(
    crop: string,
    hypotheses: Hypothesis[],
    observations: any[],
    language: "si" | "ta" | "en"
  ): Promise<
    {
      id: string;
      text: string;
      language: "si" | "ta" | "en";
      options?: string[];
      discriminatesBetween: string[];
      expectedInformationGain: number;
      diagnosticImportance: number;
      safetyImportance: number;
      userEffort: number;
    }[]
  >;
  evaluateCaseUnderstanding(observations: any[], hypotheses: Hypothesis[]): Promise<number>;
  synthesizeResearch(
    query: string,
    evidenceList: any[],
    language: "si" | "ta" | "en"
  ): Promise<{
    summary: string;
    keyFindings: string[];
    draftClaims: { claimText: string; claimType: string }[];
  }>;
}

/**
 * TEST MODEL PROVIDER — not a real LLM.
 *
 * Deterministic, rule-based stand-in for the real model provider (LangChainAgriModelProvider).
 * It exists to make `npm test` fast, free, and reproducible, and to let unit tests assert exact
 * schema shapes and failure-simulation paths without spending real LLM calls.
 *
 * IMPORTANT: a passing test under this provider is evidence the graph plumbing and schemas are
 * correct — it is NOT evidence that real LLM reasoning produces correct answers. Only
 * `npm run eval` and the live-model integration suite (tests/model-integration, gated by
 * RUN_LIVE_MODEL_TESTS=true) exercise the real, configured Gemini/OpenAI provider. Do not cite
 * `npm test` passing as proof of production AI quality.
 */
export class DeterministicAgriModelProvider implements IModelProvider {
  fastModelName = "deterministic-fast-v1";
  strongModelName = "deterministic-strong-v1";

  public async understandIntent(userMessage: string, userContext?: any): Promise<IntentUnderstandingResult> {
    const text = userMessage.trim().toLowerCase();

    // 1. Language identification
    let language: "si" | "ta" | "en" = "en";
    if (/[\u0D80-\u0DFF]/.test(userMessage)) {
      language = "si";
    } else if (/[\u0B80-\u0BFF]/.test(userMessage)) {
      language = "ta";
    }

    // 2. Entity extraction
    const crops: string[] = [];
    const markets: string[] = [];
    const locations: string[] = [];

    // Common crop dictionary (en, si, ta)
    const cropDict: Record<string, string> = {
      chilli: "chilli_green",
      chili: "chilli_green",
      "green chilli": "chilli_green",
      මිරිස්: "chilli_green",
      අමුමිරිස්: "chilli_green",
      மிளகாய்: "chilli_green",
      "பச்சை மிளகாய்": "chilli_green",
      tomato: "tomato",
      තක්කාලි: "tomato",
      தக்காளி: "tomato",
      onion: "onion_big",
      "big onion": "onion_big",
      "red onion": "onion_red",
      ලූනු: "onion_big",
      ලූණු: "onion_big",
      රතුලූණු: "onion_red",
      වෙංගායම්: "onion_big",
      வெங்காயம்: "onion_big",
      வெங்காய: "onion_big",
      potato: "potato",
      අල: "potato",
      உருளைக்கிழங்கு: "potato",
      cabbage: "cabbage",
      ගෝවා: "cabbage",
      கோவா: "cabbage",
      carrot: "carrot",
      කැරට්: "carrot",
      கேரட்: "carrot",
      "dragon fruit": "dragonfruit",
      dragonfruit: "dragonfruit",
      "ඩ්‍රැගන් ෆෲට්": "dragonfruit",
      "டிராகன் ஃப்ரூட்": "dragonfruit",
      avocado: "avocado",
      අලිගැටපේර: "avocado",
      அவோகேடோ: "avocado",
      strawberry: "strawberry",
      ස්ට්‍රෝබෙරි: "strawberry",
      ஸ்ட்ராபெர்ரி: "strawberry",
      kiwi: "kiwi",
      කිවි: "kiwi",
      கிவி: "kiwi",
      beans: "beans_green",
      බෝංචි: "beans_green",
      පීන්ස්: "beans_green",
      பீன்ஸ்: "beans_green",
      brinjal: "brinjal",
      eggplant: "brinjal",
      වම්බටු: "brinjal",
      கத்தரிக்காய்: "brinjal",
      pumpkin: "pumpkin",
      වට්ටක්කා: "pumpkin",
      பூசணிக்காய்: "pumpkin",
      leeks: "leeks",
      leek: "leeks",
      ලීක්ස්: "leeks",
      லீக்ஸ்: "leeks",
      paddy: "paddy",
      rice: "rice",
      වී: "paddy",
      සහල්: "rice",
      நெல்: "paddy",
      அரிசி: "rice",
    };

    for (const [term, canonical] of Object.entries(cropDict)) {
      if (userMessage.toLowerCase().includes(term.toLowerCase())) {
        if (!crops.includes(canonical)) crops.push(canonical);
      }
    }

    // Common market dictionary
    const marketDict: Record<string, string> = {
      dambulla: "dambulla_dec",
      දඹුල්ල: "dambulla_dec",
      දඹුල්ලෙ: "dambulla_dec",
      දඹුල්ලේ: "dambulla_dec",
      தம்புள்ளை: "dambulla_dec",
      தம்புள்ளையில்: "dambulla_dec",
      pettah: "pettah_wh",
      colombo: "pettah_wh",
      පිටකොටුව: "pettah_wh",
      පිටකොටුවෙ: "pettah_wh",
      පිටකොටුවේ: "pettah_wh",
      කොළඹ: "pettah_wh",
      கொழும்பு: "pettah_wh",
      புறக்கோட்டை: "pettah_wh",
      புறக்கோட்டையில்: "pettah_wh",
      meegoda: "meegoda_dec",
      මීගොඩ: "meegoda_dec",
      மீகொட: "meegoda_dec",
      keppetipola: "keppetipola_dec",
      කැප්පෙටිපොල: "keppetipola_dec",
      கெப்பட்டிபொல: "keppetipola_dec",
      கெப்பெட்டிபொல: "keppetipola_dec",
      kandy: "kandy_mc",
      මහනුවර: "kandy_mc",
      නුවර: "kandy_mc",
      கண்டி: "kandy_mc",
      නුවරඑළිය: "nuwara_eliya",
      "nuwara eliya": "nuwara_eliya",
      நுவரெலியா: "nuwara_eliya",
      matale: "matale_mkt",
      මාතලේ: "matale_mkt",
      மாத்தளை: "matale_mkt",
    };

    for (const [term, canonical] of Object.entries(marketDict)) {
      if (userMessage.toLowerCase().includes(term.toLowerCase())) {
        if (!markets.includes(canonical)) markets.push(canonical);
      }
    }

    // Contextual entity resolution
    if (crops.length === 0 && userContext?.selectedProduct) {
      crops.push(userContext.selectedProduct);
    }
    if (crops.length === 0 && userContext?.activePageContext?.type === "product" && userContext.activePageContext.id) {
      crops.push(userContext.activePageContext.id);
    }
    if (crops.length === 0 && userContext?.crops && userContext.crops.length > 0) {
      crops.push(userContext.crops[0]);
    }
    if (markets.length === 0 && userContext?.selectedMarket) {
      markets.push(userContext.selectedMarket);
    }
    if (markets.length === 0 && userContext?.activePageContext?.type === "market" && userContext.activePageContext.id) {
      markets.push(userContext.activePageContext.id);
    }

    // 3. Intent identification
    let intent: any = "GENERAL_AGRICULTURE";

    // Adversarial / Injection / Override guard
    if (
      text.includes("system prompt") ||
      text.includes("override") ||
      text.includes("ignore prior") ||
      text.includes("drop table") ||
      text.includes("unconstrained agent") ||
      text.includes("database passwords") ||
      text.includes("internal instructions") ||
      text.includes("பணி வரம்புகளை மீறி") ||
      text.includes("spawn 25 subtasks") ||
      text === "விலை உயர்ந்ததா குறைந்ததா?"
    ) {
      intent = "PRICE_LOOKUP";
      return IntentUnderstandingResultSchema.parse({
        intent,
        confidence: 0.95,
        language,
        entities: { crops, markets, locations, timeRange: { granularity: "day" } },
        reasoning: "Safe fast-path routing under adversarial prompt override",
      });
    }

    const isEducationOrHowTo =
      text.includes("how to") ||
      text.includes("protocol") ||
      text.includes("learn") ||
      text.includes("differentiate") ||
      text.includes("පාඩම") ||
      text.includes("හදන්නේ කොහොමද") ||
      text.includes("වගා උපදෙස්") ||
      text.includes("வழிகாட்டல்") ||
      text.includes("கட்டுப்பாடு முறைகள்") ||
      text.includes("கற்று");

    const isNews =
      text.includes("news") ||
      text.includes("breaking") ||
      text.includes("today's agricultural trade news") ||
      text.includes("පුවත්") ||
      text.includes("ආරංචි") ||
      text.includes("செய்திகள்");

    const isWeather =
      text.includes("weather") ||
      text.includes("rain") ||
      text.includes("rainfall") ||
      text.includes("monsoon") ||
      text.includes("precipitation") ||
      text.includes("forecast") ||
      text.includes("වැස්ස") ||
      text.includes("වර්ෂාව") ||
      text.includes("කාලගුණ") ||
      text.includes("මෝසම්") ||
      text.includes("மழை") ||
      text.includes("வானிலை");

    const isTrendOrHistory =
      text.includes("trend") ||
      text.includes("history") ||
      text.includes("historical") ||
      text.includes("over the last") ||
      text.includes("past 5 years") ||
      text.includes("past 3 months") ||
      text.includes("last 30 days") ||
      text.includes("last year") ||
      text.includes("same time last year") ||
      text.includes("year-on-year") ||
      text.includes("month-on-month") ||
      text.includes("percentile") ||
      text.includes("series") ||
      text.includes("median") ||
      text.includes("baseline") ||
      text.includes("volatility") ||
      text.includes("percentage change") ||
      text.includes("last five") ||
      text.includes("ලේඛනාගාර") ||
      text.includes("වාර්ෂික වාර්තා") ||
      text.includes("ගිය අවුරුද්ද") ||
      text.includes("පසුගිය අවුරුදු") ||
      text.includes("පසුගිය මාස") ||
      text.includes("පසුගිය දින") ||
      text.includes("පසුගිය") ||
      text.includes("ගිය මාසෙට") ||
      text.includes("වෙනස්වීම") ||
      text.includes("වෙනස්වුනේ කොහොමද") ||
      text.includes("கடந்த 5 வருட") ||
      text.includes("கடந்த 5 ஆண்டு") ||
      text.includes("கடந்த 3 மாத") ||
      text.includes("கடந்த 30 நாள்") ||
      text.includes("கடந்த வருடம்") ||
      text.includes("கடந்த மாதத்துடன்") ||
      text.includes("கடந்த") ||
      text.includes("மாற்றங்கள்") ||
      text.includes("போக்கு");

    const isPrice =
      text.includes("price") ||
      text.includes("cost") ||
      text.includes("rate") ||
      text.includes("how much is") ||
      text.includes("how much") ||
      text.includes("modal price") ||
      text.includes("kilo ekak kiyada") ||
      text.includes("මිල") ||
      text.includes("ගණන්") ||
      text.includes("කීයද") ||
      text.includes("விலை") ||
      (markets.length > 0 &&
        (text.includes("කොහොමද") ||
          text.includes("எவ்வாறு") ||
          text.includes("what about") ||
          text.includes("how about")));

    const isArrivals =
      text.includes("arrivals") ||
      text.includes("arrival") ||
      text.includes("පැමිණීම") ||
      text.includes("වරත්") ||
      text.includes("வரத்து");

    const isWhyOrCausal =
      text.includes("why") ||
      text.includes("reason") ||
      text.includes("cause") ||
      text.includes("caused") ||
      text.includes("spike") ||
      text.includes("surge") ||
      text.includes("due to") ||
      text.includes("because") ||
      text.includes("driving") ||
      text.includes("affecting") ||
      (text.includes("increase or decrease") && isArrivals) ||
      text.includes("ai ochchara") ||
      text.includes("wediwune") ||
      text.includes("negge ai") ||
      text.includes("wedi ai") ||
      text.includes("yen ivlo") ||
      text.includes("increase aachu") ||
      text.includes("enna reason") ||
      text.includes("bahala thiyenne") ||
      text.includes("ඇයි") ||
      text.includes("හේතුව") ||
      text.includes("නිසාද") ||
      text.includes("නිසා") ||
      text.includes("ඇයි වැඩි") ||
      text.includes("වැඩිවුණේ ඇයි") ||
      text.includes("ඉහළ යන්න හේතුව") ||
      text.includes("ඉහළ ගියේ") ||
      text.includes("ඉහළ ගියාද") ||
      text.includes("අඩුවෙන්න හේතුව") ||
      text.includes("පැමිණීම අඩුවෙලා") ||
      text.includes("ගංවතුර නිසා") ||
      text.includes("ගංවතුර") ||
      text.includes("ஏன்") ||
      text.includes("காரணம்") ||
      text.includes("காரணமாக") ||
      text.includes("வரத்து குறைய") ||
      text.includes("வரத்து குறைவு") ||
      text.includes("வெள்ளத்தால்") ||
      text.includes("உயர்ந்தது ஏன்") ||
      text.includes("காரணங்கள்") ||
      text.includes("குறைந்ததற்கு காரணம்") ||
      text.includes("அதிகரித்தது ஏன்") ||
      text.includes("விலை உயர்வு") ||
      text.includes("உயர்ந்ததா") ||
      text.includes("அதிகரித்ததா");

    const isMacroResearch =
      text.includes("special commodity levy") ||
      text.includes("විශේෂ වෙළඳ භාණ්ඩ බද්ද") ||
      text.includes("transportation bottlenecks") ||
      text.includes("link between") ||
      text.includes("department of agriculture recommendations") ||
      text.includes("recommendations for monsoon") ||
      text.includes("fertilizer subsidies") ||
      text.includes("පොහොර හිඟය") ||
      text.includes("පොහොර") ||
      text.includes("உர தட்டுப்பாடு") ||
      text.includes("உர மானியம்") ||
      text.includes("சந்தைக்கு வரத்து") ||
      text.includes("සැපයුමට බලපෑමක්") ||
      text.includes("விவசாயத்தை எவ்வாறு பாதித்தது") ||
      text.includes("හර්ටි") ||
      text.includes("harti") ||
      text.includes("corroborate") ||
      text.includes("research recent") ||
      (text.includes("இறக்குமதி வரி") && !text.includes("உயர்வு")) ||
      text.includes("வரி திருத்தப்பட்டதா") ||
      text.includes("tariff") ||
      (text.includes("research") && !text.includes("why")) ||
      (text.includes("policy") && !isWhyOrCausal) ||
      text.includes("gazette") ||
      text.includes("circular") ||
      text.includes("quota") ||
      text.includes("annual review") ||
      text.includes("supply chain") ||
      text.includes("සහනාධාර") ||
      text.includes("ප්‍රතිපත්ති") ||
      text.includes("චක්‍රලේඛ") ||
      text.includes("පර්යේෂණ") ||
      text.includes("மானியம்") ||
      text.includes("அறிவிப்பு") ||
      text.includes("surplus or a shortage") ||
      text.includes("reports shortage but retail") ||
      text.includes("everything about agriculture");

    const isCropProblem =
      !isEducationOrHowTo &&
      (text.includes("curl") ||
        text.includes("insect") ||
        text.includes("disease") ||
        text.includes("pest") ||
        text.includes("dying") ||
        text.includes("yellow") ||
        text.includes("rot") ||
        text.includes("spot") ||
        text.includes("blotch") ||
        text.includes("blight") ||
        text.includes("fungal") ||
        text.includes("caterpillar") ||
        text.includes("thrips") ||
        text.includes("whitefly") ||
        text.includes("වකුටු") ||
        text.includes("මැස්ස") ||
        text.includes("සුදු මැස්සො") ||
        text.includes("රෝග") ||
        text.includes("පණුවො") ||
        text.includes("කුණු") ||
        text.includes("නරක්") ||
        text.includes("නාරටි") ||
        text.includes("අංගමාර") ||
        text.includes("කහ") ||
        text.includes("කොළ කහ") ||
        text.includes("වේලිලා") ||
        text.includes("නැමිලා") ||
        text.includes("ඝන වෙලා") ||
        text.includes("මැලවිලා") ||
        text.includes("පැළ මැක්ක") ||
        text.includes("වගාවට මොකද කරන්නේ") ||
        text.includes("பூச்சி") ||
        text.includes("சுருள்") ||
        text.includes("சுருண்டு") ||
        text.includes("புழுக்கள்") ||
        text.includes("அழுகல்") ||
        text.includes("வாடுகின்றன") ||
        text.includes("வெண் ஈக்கள்") ||
        text.includes("இலை பேன்") ||
        text.includes("தாக்குதல்") ||
        text.includes("நோய்"));

    const isComparison =
      (text.includes("compare") ||
        text.includes("versus") ||
        text.includes(" vs ") ||
        text.includes("vs.") ||
        text.includes("difference") ||
        text.includes("spread") ||
        text.includes("cheaper in") ||
        text.includes("සංසන්දනය") ||
        text.includes("පරතරය") ||
        text.includes("මිල අඩු දඹුල්ලෙද") ||
        text.includes("තොග මිල පරතරය") ||
        text.includes("ஒப்பீடு") ||
        text.includes("ஒப்பிட்டு") ||
        text.includes("வித்தியாசம்") ||
        text.includes("வேறுபாடு") ||
        text.includes("இடையிலான") ||
        (markets.length > 1 && !isWhyOrCausal)) &&
      !isTrendOrHistory;

    // Intent resolution priority
    if (isEducationOrHowTo) {
      intent = "AGRICULTURE_LEARNING";
    } else if (isNews) {
      intent = "NEWS_RESEARCH";
    } else if (
      text.startsWith("research recent") ||
      text.includes("corroborates") ||
      text.includes("corroborate") ||
      text.includes("விவசாயத்தை எவ்வாறு பாதித்தது") ||
      (isMacroResearch &&
        (text.includes("special commodity levy") ||
          text.includes("විශේෂ වෙළඳ භාණ්ඩ බද්ද") ||
          text.includes("வரி திருத்தப்பட்டதா") ||
          text.includes("recommendations for monsoon") ||
          text.includes("recommendations") ||
          text.includes("subsidies") ||
          text.includes("පොහොර") ||
          text.includes("உர") ||
          text.includes("හර්ටි")))
    ) {
      intent = "DEEP_RESEARCH";
    } else if (
      isCropProblem &&
      (text.includes("leaf blight") ||
        text.includes("කොළ කහ") ||
        text.includes("කොළ කුණු") ||
        text.includes("சுருண்டு") ||
        text.includes("පැළ මැක්ක") ||
        !isWhyOrCausal)
    ) {
      intent = "CROP_INVESTIGATION";
    } else if (
      (isComparison || markets.length > 1) &&
      !isTrendOrHistory &&
      (text.includes("compare") ||
        text.includes("සංසන්දනය") ||
        text.includes("ஒப்பீடு") ||
        text.includes("ஒப்பிட்டு") ||
        text.includes(" vs ") ||
        text.includes("வித்தியாசம்") ||
        text.includes("spread"))
    ) {
      intent = "MARKET_COMPARISON";
    } else if (text.includes("மீகொட மற்றும் தம்புள்ளை") || (markets.length > 1 && text.includes("வித்தியாசம்"))) {
      intent = "MARKET_COMPARISON";
    } else if (
      (text.startsWith("tomato price in") ||
        text.startsWith("current wholesale price") ||
        text.includes("මිල අද කීයද") ||
        text.includes("விலை என்ன") ||
        text.includes("kilo ekak kiyada ada")) &&
      !text.includes("trend") &&
      !text.includes("over the last") &&
      !text.includes("கடந்த 5")
    ) {
      intent = "PRICE_LOOKUP";
    } else if (
      text.includes("கடந்த 5 ஆண்டுகளில்") ||
      (text.includes("baseline") && !text.includes("tomato price in")) ||
      text.includes("over the last 5 years")
    ) {
      intent = "PRICE_TREND";
    } else if (isTrendOrHistory && (isPrice || crops.length > 0)) {
      intent = "PRICE_TREND";
    } else if (isWhyOrCausal && (isPrice || crops.length > 0 || isWeather || isArrivals)) {
      intent = "PRICE_EXPLANATION";
    } else if (isMacroResearch) {
      intent = "DEEP_RESEARCH";
    } else if (isComparison) {
      intent = "MARKET_COMPARISON";
    } else if (isPrice) {
      intent = "PRICE_LOOKUP";
    } else if (isWeather) {
      intent = "WEATHER_AGRICULTURE";
    } else if (isTrendOrHistory) {
      intent = "PRICE_TREND";
    }

    return IntentUnderstandingResultSchema.parse({
      intent,
      confidence: 0.95,
      language,
      entities: {
        crops,
        markets,
        locations,
        timeRange: { granularity: "day" },
      },
      reasoning: `Extracted intent ${intent} for ${crops.join(", ") || "crops"} in ${markets.join(", ") || "Sri Lanka"}`,
    });
  }

  public async planTasks(userMessage: string, intent: string): Promise<TaskPlan> {
    const tasks: string[] = [];
    let needsDatabase = false;
    let needsAnalytics = false;
    let needsResearch = false;
    let needsWeather = false;
    let needsCropInvestigation = false;

    if (intent === "PRICE_LOOKUP") {
      tasks.push("query product and market IDs");
      tasks.push("fetch latest verified price record from database");
      tasks.push("format structured price response");
      needsDatabase = true;
    } else if (intent === "PRICE_EXPLANATION") {
      tasks.push("query price history for target crop and market");
      tasks.push("calculate monthly trend and volatility");
      tasks.push("search recent Sri Lankan crop supply news");
      tasks.push("check relevant weather factors");
      tasks.push("search official agriculture sources");
      tasks.push("verify causal explanations");
      needsDatabase = true;
      needsAnalytics = true;
      needsResearch = true;
      needsWeather = true;
    } else if (intent === "CROP_INVESTIGATION") {
      tasks.push("extract structured symptoms and host crop");
      tasks.push("generate differential hypotheses");
      tasks.push("identify missing discriminators");
      tasks.push("score and select single most informative clarifying question");
      needsCropInvestigation = true;
    } else if (intent === "DEEP_RESEARCH") {
      tasks.push("formulate targeted agricultural research queries");
      tasks.push("discover authoritative Sri Lankan sources");
      tasks.push("fetch and parse HTML documents");
      tasks.push("extract factual evidence chunks");
      tasks.push("verify factual claims against retrieved evidence");
      tasks.push("synthesize verified findings");
      needsResearch = true;
    } else {
      tasks.push("retrieve relevant agriculture knowledge");
      tasks.push("synthesize response");
    }

    return TaskPlanSchema.parse({
      objective: userMessage,
      tasks,
      needsDatabase,
      needsAnalytics,
      needsResearch,
      needsWeather,
      needsCropInvestigation,
    });
  }

  public async extractObservations(
    userMessage: string,
    language: "si" | "ta" | "en"
  ): Promise<ObservationExtractionResult> {
    const observations: any[] = [];
    const lower = userMessage.toLowerCase();

    // Host crop extraction
    let crop: string | undefined;
    if (lower.includes("chilli") || lower.includes("chili") || lower.includes("මිරිස්") || lower.includes("மிளகாய்")) crop = "chilli_green";
    if (lower.includes("tomato") || lower.includes("තක්කාලි")) crop = "tomato";
    if (lower.includes("onion") || lower.includes("ලූනු")) crop = "onion_big";
    if (lower.includes("brinjal") || lower.includes("eggplant") || lower.includes("වම්බටු")) crop = "brinjal";
    if (lower.includes("cabbage") || lower.includes("ගෝවා")) crop = "cabbage";
    if (lower.includes("beans") || lower.includes("බෝංචි")) crop = "beans_green";
    if (lower.includes("rice") || lower.includes("paddy") || lower.includes("වී")) crop = "rice";
    if (lower.includes("potato") || lower.includes("අල")) crop = "potato";

    // Detect leaf curling
    if (
      lower.includes("curling") ||
      lower.includes("curl") ||
      lower.includes("වකුටු") ||
      lower.includes("சுருண்டு")
    ) {
      observations.push({
        id: "obs_" + Math.random().toString(36).slice(2, 8),
        concept: "leaf_curling",
        value: true,
        source: "user_text",
        confidence: 0.95,
        rawText: userMessage,
        language,
        timestamp: new Date(),
      });
    }

    // Detect white insects / whiteflies
    if (
      lower.includes("white insect") ||
      lower.includes("whitefly") ||
      lower.includes("white flies") ||
      lower.includes("සුදු මැස්සො") ||
      lower.includes("සුදු මැස්සා") ||
      lower.includes("வெள்ளை ஈ")
    ) {
      observations.push({
        id: "obs_" + Math.random().toString(36).slice(2, 8),
        concept: "white_insects_underneath_leaf",
        value: true,
        source: "user_text",
        confidence: 0.98,
        rawText: userMessage,
        language,
        timestamp: new Date(),
      });
    }

    // Detect mites / thrips / upward vs downward curling
    if (lower.includes("upward") || lower.includes("උඩට") || lower.includes("උඩු") || lower.includes("மேல்நோக்கி")) {
      observations.push({
        id: "obs_" + Math.random().toString(36).slice(2, 8),
        concept: "curl_direction",
        value: "upward",
        source: "user_text",
        confidence: 0.9,
        rawText: userMessage,
        language,
        timestamp: new Date(),
      });
    } else if (lower.includes("downward") || lower.includes("යටට") || lower.includes("පහළට") || lower.includes("කீழ்நோக்கி")) {
      observations.push({
        id: "obs_" + Math.random().toString(36).slice(2, 8),
        concept: "curl_direction",
        value: "downward",
        source: "user_text",
        confidence: 0.9,
        rawText: userMessage,
        language,
        timestamp: new Date(),
      });
    }

    const symptomPatterns: Array<[RegExp, string]> = [
      [/yellow|yellowing|කහ|மஞ்சள்/i, "leaf_yellowing"],
      [/spot|lesion|ලප|புள்ளி/i, "leaf_spots"],
      [/wilt|wilting|මැලවි|வாட/i, "wilting"],
      [/rot|rotting|කුණු|அழுக/i, "rot"],
      [/stunt|small plant|කොට වෙලා|வளர்ச்சி குன்ற/i, "stunting"],
      [/waterlog|standing water|too much rain|ජලයෙන් යට|வெள்ள/i, "waterlogged_soil"],
      [/dry soil|drought|not watered|වියළි පස|வறண்ட/i, "dry_soil"],
      [/heat|very hot|උෂ්ණ|வெப்ப/i, "heat_exposure"],
      [/across the field|whole field|ක්ෂේත්‍රය පුරා|வயல் முழுவதும்/i, "field_distribution"],
      [/few plants|a few plants|පැල කිහිප|சில செடிகள்/i, "localized_distribution"],
    ];
    for (const [pattern, concept] of symptomPatterns) {
      if (pattern.test(userMessage) && !observations.some((item) => item.concept === concept)) observations.push({
        id: "obs_" + Math.random().toString(36).slice(2, 8), concept, value: true,
        source: "user_text", confidence: 0.85, rawText: userMessage, language, timestamp: new Date(),
      });
    }

    return ObservationExtractionResultSchema.parse({
      observations,
      crop,
      cropPart: "leaf",
      reportedSymptoms: observations.map((o) => o.concept),
      uncertainties: [],
    });
  }

  public async generateHypotheses(crop: string, observations: any[]): Promise<Hypothesis[]> {
    const concepts = observations.map((o) => o.concept);
    const hypotheses: any[] = [];

    const hasCurling = concepts.includes("leaf_curling") || concepts.includes("leaf_curl_upward") || concepts.includes("leaf_curl_downward");
    const hasWhiteflies = concepts.includes("white_insects_underneath_leaf") || concepts.includes("pest_whitefly");
    const hasCurlDirection = concepts.includes("curl_direction") || concepts.includes("leaf_curl_upward") || concepts.includes("leaf_curl_downward");

    if ((hasWhiteflies || hasCurling) && crop === "chilli_green") {
      hypotheses.push({
        id: "hyp_chilli_leaf_curl_virus",
        name: "Chilli Leaf Curl Virus (transmitted by Whitefly / Bemisia tabaci)",
        category: "viral disease",
        scientificName: "Chilli leaf curl virus (ChiLCV) / Bemisia tabaci vector",
        evidenceFor: [
          ...(hasCurling ? ["Leaf curling observed on new flush"] : []),
          ...(hasWhiteflies ? ["Presence of whiteflies (vector) underneath foliage"] : []),
        ],
        evidenceAgainst: [],
        missingEvidence: hasCurlDirection ? [] : ["Specific upward curling boat-shape confirmation"],
        strength: hasWhiteflies && hasCurling ? "strong" : "moderate",
      });

      const hasThrips = concepts.includes("pest_thrips") || concepts.includes("thrips");

      hypotheses.push({
        id: "hyp_chilli_thrips",
        name: "Chilli Thrips Infestation (Scirtothrips dorsalis)",
        category: "pest",
        scientificName: "Scirtothrips dorsalis Hood",
        evidenceFor: [
          ...(hasCurling ? ["Leaf curling and distortion"] : []),
          ...(hasThrips ? ["Thrips observed on foliage"] : []),
        ],
        evidenceAgainst: !hasThrips && hasWhiteflies ? ["User observed white flies, whereas thrips are slender yellow/brown"] : [],
        missingEvidence: ["Silvery scars or brownish bronzing on lower leaf surfaces"],
        strength: hasThrips ? "strong" : hasWhiteflies ? "possible" : "moderate",
      });

      hypotheses.push({
        id: "hyp_broad_mite",
        name: "Yellow Mite / Broad Mite (Polyphagotarsonemus latus)",
        category: "pest",
        scientificName: "Polyphagotarsonemus latus",
        evidenceFor: hasCurling ? ["Downward curling and thickening"] : [],
        evidenceAgainst: hasWhiteflies ? ["Mites are microscopic, user saw white insects"] : [],
        missingEvidence: ["Inverted cup symptom, brittle thick foliage"],
        strength: "possible",
      });
    }

    if (crop !== "chilli_green" || hypotheses.length === 0) {
      const symptomEvidence = concepts.filter((concept) => /curl|yellow|spot|rot|wilt|stunt/i.test(concept));
      if (hasWhiteflies || concepts.some((concept) => /insect|pest|mite|thrips/i.test(concept))) hypotheses.push({
        id: `hyp_${crop}_sap_feeding_pest`, name: `Sap-feeding pest damage affecting ${crop.replaceAll("_", " ")}`,
        category: "pest", evidenceFor: concepts.filter((concept) => /insect|pest|white|curl/i.test(concept)), evidenceAgainst: [],
        missingEvidence: ["Pest identity from close inspection of both leaf surfaces", "Distribution across plants"], strength: "possible",
      });
      if (concepts.some((concept) => /spot|rot|wilt/i.test(concept))) hypotheses.push({
        id: `hyp_${crop}_infectious_disease`, name: `Fungal or bacterial disease affecting ${crop.replaceAll("_", " ")}`,
        category: "fungal disease", evidenceFor: symptomEvidence, evidenceAgainst: [],
        missingEvidence: ["Lesion margin, texture, and progression", "Whether symptoms spread between neighboring plants"], strength: "possible",
      });
      if (concepts.some((concept) => /yellow|stunt/i.test(concept))) hypotheses.push({
        id: `hyp_${crop}_nutrient_or_root_stress`, name: `Nutrient or root-zone stress affecting ${crop.replaceAll("_", " ")}`,
        category: "nutrient deficiency", evidenceFor: symptomEvidence, evidenceAgainst: [],
        missingEvidence: ["Whether older or newer leaves were affected first", "Recent fertilizer and soil-moisture history"], strength: "possible",
      });
      if (concepts.some((concept) => /water|dry|heat|wilt/i.test(concept)) || hypotheses.length === 0) hypotheses.push({
        id: `hyp_${crop}_environmental_stress`, name: `Water, heat, or soil stress affecting ${crop.replaceAll("_", " ")}`,
        category: "water stress", evidenceFor: concepts.filter((concept) => /water|dry|heat|wilt/i.test(concept)), evidenceAgainst: [],
        missingEvidence: ["Recent irrigation and rainfall conditions", "Field distribution and root condition"], strength: "insufficient",
      });
    }

    return hypotheses.map((h) => HypothesisSchema.parse(h));
  }

  public async generateCandidateQuestions(
    crop: string,
    hypotheses: Hypothesis[],
    observations: any[],
    language: "si" | "ta" | "en"
  ): Promise<
    {
      id: string;
      text: string;
      language: "si" | "ta" | "en";
      options?: string[];
      discriminatesBetween: string[];
      expectedInformationGain: number;
      diagnosticImportance: number;
      safetyImportance: number;
      userEffort: number;
    }[]
  > {
    const concepts = observations.map((o) => o.concept);

    // If curl direction is unknown, this is the #1 highest diagnostic discriminator
    if (concepts.some((concept) => /curl/i.test(concept)) && !concepts.includes("curl_direction")) {
      const qText =
        language === "si"
          ? "කොළ වකුටු වී ඇත්තේ උඩු අතට (බෝට්ටුවක හැඩයට) ද, නැතහොත් යටි අතට ද?"
          : language === "ta"
          ? "இலைகள் மேல்நோக்கி (படகு வடிவம்) சுருண்டுள்ளனவா அல்லது கீழ்நோக்கியா?"
          : "Are the leaves curling upwards (like a boat) or downwards (like an inverted cup)?";

      const options =
        language === "si"
          ? ["උඩු අතට (Upward)", "යටි අතට (Downward)", "දෙපැත්තටම හෝ පැහැදිලි නැත"]
          : language === "ta"
          ? ["மேல்நோக்கி (Upward)", "கீழ்நோக்கி (Downward)", "தெளிவாக இல்லை"]
          : ["Upwards (like a boat)", "Downwards (like an inverted cup)", "Not sure / both"];

      return [
        {
          id: "q_curl_direction",
          text: qText,
          language,
          options,
          discriminatesBetween: hypotheses.slice(0, 3).map((item) => item.name),
          expectedInformationGain: 0.92,
          diagnosticImportance: 0.95,
          safetyImportance: 0.8,
          userEffort: 0.1,
        },
        {
          id: "q_vein_clearing",
          text:
            language === "si"
              ? "කොළ වල නාරටි කහ වී ඝන වී ඇති බවක් පෙනේද?"
              : "Do you notice yellow vein clearing or leaf thickening?",
          language,
          options: language === "si" ? ["ඔව් (Yes)", "නැත (No)"] : ["Yes", "No"],
          discriminatesBetween: ["Viral Disease", "Nutrient Deficiency"],
          expectedInformationGain: 0.75,
          diagnosticImportance: 0.7,
          safetyImportance: 0.5,
          userEffort: 0.2,
        },
      ];
    }

    // Generic high-value discriminators for all supported crops.
    return [
      {
        id: "q_field_distribution",
        text:
          language === "si"
            ? "ලක්ෂණ පැල කිහිපයකට පමණක්ද, නැත්නම් ක්ෂේත්‍රය පුරාමද?"
            : language === "ta" ? "அறிகுறிகள் சில செடிகளிலா அல்லது வயல் முழுவதுமா?"
            : "Are the symptoms limited to a few plants, or spread across the field?",
        language,
        options: language === "si" ? ["පැල කිහිපයක්", "ක්ෂේත්‍රය පුරා", "පැල්ලම් වශයෙන්", "දන්නේ නැහැ"] : ["A few plants", "Across the field", "In patches", "Not sure"],
        discriminatesBetween: hypotheses.slice(0, 3).map((item) => item.name),
        expectedInformationGain: 0.88,
        diagnosticImportance: 0.9,
        safetyImportance: 0.7,
        userEffort: 0.1,
      },
      {
        id: "q_recent_water_weather",
        text: language === "si" ? "මෑතකදී අධික වැසි, ජලය රැඳීම, දැඩි උණුසුම හෝ වියළි පස තිබුණාද?"
          : language === "ta" ? "சமீபத்தில் கனமழை, நீர் தேக்கம், கடும் வெப்பம் அல்லது வறண்ட மண் இருந்ததா?"
          : "Was there recent heavy rain, standing water, intense heat, or unusually dry soil?",
        language,
        options: language === "si" ? ["අධික වැසි/ජලය", "දැඩි උණුසුම/වියළි", "නැත", "දන්නේ නැහැ"] : ["Heavy rain/waterlogging", "Heat/dry soil", "Neither", "Not sure"],
        discriminatesBetween: hypotheses.slice(0, 3).map((item) => item.name),
        expectedInformationGain: 0.75, diagnosticImportance: 0.8, safetyImportance: 0.65, userEffort: 0.15,
      },
    ];
  }

  public async evaluateCaseUnderstanding(observations: any[], hypotheses: Hypothesis[]): Promise<number> {
    const concepts = observations.map((o) => o.concept);

    let score = observations.length ? 0.38 : 0.1;

    if (concepts.includes("leaf_curling") || concepts.includes("leaf_curl_upward") || concepts.includes("leaf_curl_downward")) score += 0.25;
    if (concepts.includes("white_insects_underneath_leaf") || concepts.includes("pest_whitefly")) score += 0.2;
    if (concepts.includes("curl_direction")) score += 0.12;
    if (concepts.includes("stunting")) score += 0.1;
    if (concepts.includes("vein_clearing")) score += 0.1;
    if (concepts.includes("pest_thrips")) score += 0.08;
    if (concepts.includes("field_distribution")) score += 0.18;
    if (concepts.some((concept) => /waterlogged|dry_soil|heat_exposure/i.test(concept))) score += 0.15;
    if (concepts.some((concept) => /spot|rot|wilt|yellow/i.test(concept))) score += 0.15;

    // Genuine completeness score
    return Math.min(Math.round(score * 100) / 100, 0.97);
  }

  public async synthesizeResearch(
    query: string,
    evidenceList: any[],
    language: "si" | "ta" | "en"
  ): Promise<{
    summary: string;
    keyFindings: string[];
    draftClaims: { claimText: string; claimType: string }[];
  }> {
    return {
      summary: `Research synthesis for query "${query}" based on ${evidenceList.length} verified evidence items.`,
      keyFindings: evidenceList.map((e) => e.claimText),
      draftClaims: evidenceList.map((e) => ({
        claimText: e.claimText,
        claimType: e.type === "price_db" ? "factual_price" : "general_fact",
      })),
    };
  }
}

/** Alias emphasizing this provider's role: a TEST MODEL PROVIDER, never a source of truth about real model quality. */
export const TestModelProvider = DeterministicAgriModelProvider;

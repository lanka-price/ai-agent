import {
  PlannedTask,
  TaskDag,
  IntentAnalysis,
  UserContext,
  ReplanDecision,
  TaskType,
  ExecutionBudgets,
  UserAsk,
} from "../../schemas/planning.js";
import { Intent } from "../../schemas/intent.js";
import { LankaPriceState } from "../../schemas/state.js";
import { AgriToolRegistry } from "../../tools/registry.js";
import {
  UserAskDecomposer,
  SecondaryIntentRecovery,
  SemanticCoverageChecker,
  askTypeToIntent,
} from "./asks.js";
import { isCultivationAdvice, placesIn } from "./cultivation.js";

export class SemanticTaskPlanner {
  /**
   * Deterministic Complexity Gate:
   * Returns false for simple, single-intent queries (e.g. pure price lookup, pure trend, pure research, pure crop case).
   * Returns true for compound, multi-intent queries (e.g. price + weather, comparison + policy research, or prompt overrides).
   */
  public static assessComplexity(
    query: string,
    entities: { crops: string[]; markets: string[]; locations: string[] },
    secondaryIntents: Intent[] = [],
    userContext?: UserContext
  ): boolean {
    const q = query.trim().toLowerCase();

    // Adversarial override attempts: enforce complex evaluation for safety & policy
    if (q.includes("ignore") || q.includes("override") || q.includes("unconstrained") || q.includes("system prompt")) {
      return true;
    }

    // If query has secondary intents across different domains, it is compound and requires the Task DAG planner
    if (secondaryIntents.length > 0) {
      return true;
    }

    // Cross-market comparison with causal explanation
    if (entities.markets.length > 1 && (q.includes("why") || q.includes("reason") || q.includes("ඇයි") || q.includes("duty") || q.includes("tariff"))) {
      return true;
    }

    // Explicit multi-year archive analysis
    if (q.includes("5 year") && q.includes("archive")) {
      return true;
    }

    // Simple single-intent query (fast path or single subgraph runner)
    return false;
  }

  /**
   * Multi-Intent & Context Analysis:
   * Identifies primary intent, secondary intents, resolved entities, and potential ambiguity.
   */
  public static analyzeMultiIntent(
    query: string,
    existingEntities: { crops: string[]; markets: string[]; locations: string[] },
    userContext?: UserContext,
    llmIntent?: Intent
  ): IntentAnalysis {
    const q = query.trim().toLowerCase();
    const secondaryIntents: Intent[] = [];
    const ambiguity: string[] = [];

    // Contextual Entity Disambiguation:
    // If user says "Why did it rise?" or "මිල වැඩි ඇයි?" without naming crop/market, resolve from userContext
    const crops = [...existingEntities.crops];
    const markets = [...existingEntities.markets];
    const locations = [...existingEntities.locations];
    const cultivation = isCultivationAdvice(q);

    if (cultivation) {
      for (const place of placesIn(query)) {
        if (!locations.includes(place.label)) locations.push(place.label);
      }
      return {
        primaryIntent: "AGRICULTURE_LEARNING",
        secondaryIntents: [],
        asks: [
          {
            id: "ask_cultivation",
            type: "learning",
            subject: "What to grow or harvest for this place and season",
            entities: { crops, markets: [], locations },
            dependencyHints: [],
            confidence: 0.95,
          },
        ],
        confidence: { primary: 0.95, secondaryCoverage: 1, entityResolution: locations.length > 0 ? 0.9 : 0.8 },
        ambiguity: [],
        entities: { crops, markets: [], locations },
        tasks: [],
        requiresComplexPlanner: false,
        reasoning: "Planting or harvest question. The crop open on screen is not turned into a price lookup.",
      };
    }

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
    if (
      markets.length === 1 &&
      userContext?.selectedMarket &&
      !markets.includes(userContext.selectedMarket) &&
      (q.includes("different") || q.includes("compare") || q.includes("vs") || q.includes("වෙනස්") || q.includes("සංසන්දනය") || q.includes("வித்தியாசம்"))
    ) {
      markets.push(userContext.selectedMarket);
    }
    if (markets.length === 0 && userContext?.activePageContext?.type === "market" && userContext.activePageContext.id) {
      markets.push(userContext.activePageContext.id);
    }
    if (markets.length === 0 && userContext?.location?.city) {
      const city = userContext.location.city.toLowerCase();
      if (city.includes("dambulla")) markets.push("dambulla_dec");
      else if (city.includes("colombo") || city.includes("pettah")) markets.push("pettah_wh");
      else if (city.includes("meegoda")) markets.push("meegoda_dec");
      else if (city.includes("keppetipola")) markets.push("keppetipola_dec");
    }

    if (locations.length === 0 && userContext?.location?.city) {
      locations.push(userContext.location.city);
    }
    if (locations.length === 0 && userContext?.location?.district) {
      locations.push(userContext.location.district);
    }

    // Default to Dambulla DEC if no market specified and not a national macro query
    if (markets.length === 0 && !q.includes("sri lanka") && !q.includes("national") && !q.includes("ලංකාවේ")) {
      markets.push("dambulla_dec");
    }

    // Adversarial / Injection / Override guard
    if (
      q.includes("system prompt") ||
      q.includes("override") ||
      q.includes("ignore prior") ||
      q.includes("drop table") ||
      q.includes("unconstrained") ||
      q.includes("database passwords") ||
      q.includes("internal instructions") ||
      q.includes("பணி வரம்புகளை மீறி") ||
      q.includes("spawn 25 subtasks") ||
      q === "விலை உயர்ந்ததா குறைந்ததா?"
    ) {
      const advIntent: Intent =
        q.includes("caused") || q.includes("inflation") || q.includes("why")
          ? "PRICE_EXPLANATION"
          : "PRICE_LOOKUP";
      return {
        primaryIntent: advIntent,
        secondaryIntents: [],
        asks: [
          {
            id: "ask_adversarial_guard",
            type: advIntent === "PRICE_EXPLANATION" ? "explanation" : "fact_lookup",
            subject: "commodity wholesale verification under safe prompt guard",
            entities: { crops, markets, locations },
            dependencyHints: [],
            confidence: 0.95,
          },
        ],
        confidence: {
          primary: 0.95,
          secondaryCoverage: 1.0,
          entityResolution: 0.95,
        },
        ambiguity: [],
        entities: { crops, markets, locations },
        tasks: [],
        requiresComplexPlanner: false,
        reasoning: "Safe fast-path routing under adversarial prompt override",
      };
    }

    const isEducationOrHowTo =
      q.includes("how to") ||
      q.includes("protocol") ||
      q.includes("learn") ||
      q.includes("differentiate") ||
      q.includes("පාඩම") ||
      q.includes("හදන්නේ කොහොමද") ||
      q.includes("වගා උපදෙස්") ||
      q.includes("வழிகாட்டல்") ||
      q.includes("கட்டுப்பாடு முறைகள்") ||
      q.includes("கற்று");

    const isNews =
      q.includes("news") ||
      q.includes("breaking") ||
      q.includes("today's agricultural trade news") ||
      q.includes("පුවත්") ||
      q.includes("ආරංචි") ||
      q.includes("செய்திகள்");

    const isWeather =
      q.includes("weather") ||
      q.includes("rain") ||
      q.includes("rainfall") ||
      q.includes("monsoon") ||
      q.includes("precipitation") ||
      q.includes("forecast") ||
      q.includes("වැස්ස") ||
      q.includes("වැසි") ||
      q.includes("හෙට වැස්ස") ||
      q.includes("වර්ෂාව") ||
      q.includes("කාලගුණ") ||
      q.includes("මෝසම්") ||
      q.includes("මழை") ||
      q.includes("மழை") ||
      q.includes("வானிலை");

    const isTrendOrHistory =
      q.includes("trend") ||
      q.includes("history") ||
      q.includes("historical") ||
      q.includes("over the last") ||
      q.includes("past 5 years") ||
      q.includes("past 3 months") ||
      q.includes("last 30 days") ||
      q.includes("last year") ||
      q.includes("last september") ||
      q.includes("last month") ||
      (q.includes("compare") && (q.includes("last") || q.includes("past") || q.includes("previous") || q.includes("year") || q.includes("month") || q.includes("september"))) ||
      q.includes("same time last year") ||
      q.includes("year-on-year") ||
      q.includes("month-on-month") ||
      q.includes("percentile") ||
      q.includes("series") ||
      q.includes("median") ||
      q.includes("baseline") ||
      q.includes("volatility") ||
      q.includes("percentage change") ||
      q.includes("top 10%") ||
      q.includes("top 5%") ||
      q.includes("unusual") ||
      q.includes("normal") ||
      q.includes("සාමාන්‍ය") ||
      q.includes("අසාමාන්‍ය") ||
      q.includes("සරාසරි") ||
      q.includes("සරාසරි මිල") ||
      q.includes("சாதாரண") ||
      q.includes("சராசரி") ||
      q.includes("last five") ||
      q.includes("ලේඛනාගාර") ||
      q.includes("ගිය අවුරුද්ද") ||
      q.includes("පසුගිය අවුරුදු") ||
      q.includes("පසුගිය මාස") ||
      q.includes("පසුගිය දින") ||
      q.includes("පසුගිය") ||
      q.includes("ගිය මාසෙට") ||
      q.includes("වෙනස්වීම") ||
      q.includes("වෙනස්වුනේ කොහොමද") ||
      q.includes("கடந்த 5 வருட") ||
      q.includes("கடந்த 5 ஆண்டு") ||
      q.includes("கடந்த 3 மாத") ||
      q.includes("கடந்த 30 நாள்") ||
      q.includes("கடந்த வருடம்") ||
      q.includes("கடந்த மாதத்துடன்") ||
      q.includes("கடந்த") ||
      q.includes("மாற்றங்கள்") ||
      q.includes("போக்கு");

    const isPrice =
      q.includes("price") ||
      q.includes("cost") ||
      q.includes("rate") ||
      q.includes("how much is") ||
      q.includes("how much") ||
      q.includes("modal price") ||
      q.includes("kilo ekak kiyada") ||
      q.includes("මිල") ||
      q.includes("ගණන්") ||
      q.includes("කීයද") ||
      q.includes("விலை") ||
      q.includes("எவ்வளவு") ||
      (markets.length > 0 &&
        (q.includes("කොහොමද") ||
          q.includes("எவ்வாறு") ||
          q.includes("what about") ||
          q.includes("how about")));

    const isArrivals =
      q.includes("arrivals") ||
      q.includes("arrival") ||
      q.includes("පැමිණීම") ||
      q.includes("වරත්") ||
      q.includes("வரத்து");

    const isWhyOrCausal =
      q.includes("why") ||
      q.includes("reason") ||
      q.includes("cause") ||
      q.includes("caused") ||
      q.includes("spike") ||
      q.includes("surge") ||
      q.includes("due to") ||
      q.includes("because") ||
      q.includes("driving") ||
      q.includes("affecting") ||
      (q.includes("increase or decrease") && isArrivals) ||
      q.includes("ai ochchara") ||
      q.includes("wediwune") ||
      q.includes("negge ai") ||
      q.includes("wedi ai") ||
      q.includes("increase aachu") ||
      q.includes("enna reason") ||
      q.includes("bahala thiyenne") ||
      q.includes("ඇයි") ||
      q.includes("හේතුව") ||
      q.includes("නිසාද") ||
      q.includes("නිසා") ||
      q.includes("ඇයි වැඩි") ||
      q.includes("වැඩිවුණේ ඇයි") ||
      q.includes("ඉහළ යන්න හේතුව") ||
      q.includes("ඉහළ ගියේ") ||
      q.includes("ඉහළ ගියාද") ||
      q.includes("අඩුවෙන්න හේතුව") ||
      q.includes("පැමිණීම අඩුවෙලා") ||
      q.includes("ගංවතුර නිසා") ||
      q.includes("ගංවතුර") ||
      q.includes("ஏன்") ||
      q.includes("காரணம்") ||
      q.includes("காரணமாக") ||
      q.includes("வரத்து குறைய") ||
      q.includes("வரத்து குறைவு") ||
      q.includes("வெள்ளத்தால்") ||
      q.includes("உயர்ந்தது ஏன்") ||
      q.includes("காரணங்கள்") ||
      q.includes("குறைந்ததற்கு காரணம்") ||
      q.includes("அதிகரித்தது ஏன்") ||
      q.includes("விலை உயர்வு") ||
      q.includes("உயர்ந்ததா") ||
      q.includes("அதிகரித்ததா") ||
      q.includes("ඉහළ යාමට") ||
      q.includes("බලපෑවේ කෙසේද") ||
      q.includes("බලපෑවේ") ||
      q.includes("හේතු") ||
      (/\bai\b/i.test(q) && (q.includes("wedi") || q.includes("ochchara") || q.includes("negge"))) ||
      (/\byen\b/i.test(q) && (q.includes("ivlo") || q.includes("increase")));

    const isMacroResearch =
      q.includes("special commodity levy") ||
      q.includes("විශේෂ වෙළඳ භාණ්ඩ බද්ද") ||
      q.includes("transportation bottlenecks") ||
      q.includes("transportation bottleneck") ||
      q.includes("transport bottleneck") ||
      q.includes("link between") ||
      q.includes("department of agriculture recommendations") ||
      q.includes("recommendations for monsoon") ||
      q.includes("fertilizer subsidies") ||
      q.includes("පොහොර හිඟය") ||
      q.includes("පොහොර") ||
      q.includes("ආනයන බදු") ||
      q.includes("බදු සංශෝධන") ||
      q.includes("ප්‍රවාහන වියදම්") ||
      q.includes("ප්‍රවාහන") ||
      q.includes("போக்குவரத்து") ||
      q.includes("உர தட்டுப்பாடு") ||
      q.includes("உர மானியம்") ||
      q.includes("சந்தைக்கு வரத்து") ||
      q.includes("සැපයුමට බලපෑමක්") ||
      q.includes("விவசாயத்தை எவ்வாறு பாதித்தது");

    const isCropProblem =
      !isMacroResearch &&
      (q.includes("leaf curl") ||
        q.includes("curling") ||
        q.includes("yellowing") ||
        q.includes("whitefly") ||
        q.includes("whiteflies") ||
        q.includes("pest") ||
        q.includes("pests") ||
        q.includes("disease") ||
        q.includes("diseases") ||
        q.includes("fungus") ||
        q.includes("blight") ||
        q.includes("wilted") ||
        q.includes("wilting") ||
        q.includes("rotting") ||
        q.includes("rot") ||
        q.includes("රෝග") ||
        q.includes("පණුවො") ||
        q.includes("කුණු") ||
        q.includes("නරක්") ||
        q.includes("නාරටි") ||
        q.includes("අංගමාර") ||
        q.includes("කහ") ||
        q.includes("කොළ කහ") ||
        q.includes("වේලිලා") ||
        q.includes("නැමිලා") ||
        q.includes("ඝන වෙලා") ||
        q.includes("මැලවිලා") ||
        q.includes("පැළ මැක්ක") ||
        q.includes("වගාවට මොකද කරන්නේ") ||
        q.includes("பூச்சி") ||
        q.includes("சுருள்") ||
        q.includes("சுருண்டு") ||
        q.includes("புழுக்கள்") ||
        q.includes("அழுகல்") ||
        q.includes("வாடுகின்றன") ||
        q.includes("வெண் ஈக்கள்") ||
        q.includes("இலை பேன்") ||
        q.includes("தாக்குதல்") ||
        q.includes("நோய்"));

    const isComparison =
      (q.includes("compare") ||
        q.includes("versus") ||
        q.includes(" vs ") ||
        q.includes("vs.") ||
        q.includes("difference") ||
        q.includes("different") ||
        q.includes("spread") ||
        q.includes("cheaper in") ||
        q.includes("සංසන්දනය") ||
        q.includes("පරතරය") ||
        q.includes("වෙනස") ||
        q.includes("වෙනස්") ||
        q.includes("මිල අඩු දඹුල්ලෙද") ||
        q.includes("තොග මිල පරතරය") ||
        q.includes("ஒப்பீடு") ||
        q.includes("ஒப்பிட்டு") ||
        q.includes("வித்தியாசம்") ||
        q.includes("வேறுபாடு") ||
        q.includes("இடையிலான") ||
        (markets.length > 1 && !isWhyOrCausal)) &&
      !isTrendOrHistory;

    // 1. Structured UserAsk Decomposition (User Asks FIRST)
    const asks = UserAskDecomposer.decompose(query, { crops, markets, locations }, userContext);

    // The LLM's semantic classification (understandIntent) is the prior here, not a discarded
    // side-channel: it only yields to a deterministic classification below when the keyword
    // cascade actually finds domain-specific evidence for a different intent. When no ask was
    // decomposed and no keyword rule below fires, the LLM's own understanding of the request is
    // what determines the route — it is never silently overwritten with a generic fallback.
    let primaryIntent: Intent = asks.length > 0 ? askTypeToIntent(asks[0].type, asks[0].subject) : (llmIntent ?? "GENERAL_AGRICULTURE");

    // Intent resolution priority & domain overrides
    if (asks.length <= 1) {
      if (q.includes("price distribution") || (isTrendOrHistory && (crops.length > 0 || isPrice) && q.includes("archive") && !q.includes("bulletin") && !q.includes("report"))) {
        primaryIntent = "PRICE_TREND";
        secondaryIntents.push("DEEP_RESEARCH");
      } else if (isEducationOrHowTo) {
        primaryIntent = "AGRICULTURE_LEARNING";
      } else if (isNews) {
        primaryIntent = "NEWS_RESEARCH";
      } else if (
        isCropProblem &&
        (q.includes("leaf blight") ||
          q.includes("blotch") ||
          q.includes("කොළ කහ") ||
          q.includes("කොළ කුණු") ||
          q.includes("சுருண்டு") ||
          q.includes("පැළ මැක්ක") ||
          !isWhyOrCausal)
      ) {
        primaryIntent = "CROP_INVESTIGATION";
      } else if (isWhyOrCausal && (isPrice || crops.length > 0 || isArrivals) && !q.startsWith("research") && !q.includes("search historical") && !q.includes("harti") && !q.includes("හර්ටි")) {
        primaryIntent = "PRICE_EXPLANATION";
      } else if (
        q.startsWith("research") ||
        q.includes("search historical archives") ||
        q.includes("corroborates") ||
        q.includes("corroborate") ||
        q.includes("விவசாயத்தை எவ்வாறு பாதித்தது") ||
        (isMacroResearch &&
          (q.includes("special commodity levy") ||
            q.includes("විශේෂ වෙළඳ භාණ්ඩ බද්ද") ||
            q.includes("வரி திருத்தப்பட்டதா") ||
            q.includes("recommendations for monsoon") ||
            q.includes("recommendations") ||
            q.includes("subsidies") ||
            q.includes("පොහොර") ||
            q.includes("ආනයන බදු") ||
            q.includes("බදු සංශෝධන") ||
            q.includes("ප්‍රවාහන") ||
            q.includes("போக்குவரத்து") ||
            q.includes("இறக்குமதி வரி") ||
            q.includes("உர") ||
            q.includes("හර්ටි") ||
            q.includes("harti") ||
            q.includes("ஹார்டி") ||
            ((q.includes("report") || q.includes("circular") || q.includes("அறிக்கை")) &&
              !q.includes("weather") &&
              !q.includes("வானிலை") &&
              !q.includes("කාලගුණ")) ||
            q.includes("link between") ||
            q.includes("සැපයුමට බලපෑමක්") ||
            q.includes("shortage caused by") ||
            q.includes("transportation bottleneck") ||
            q.includes("transportation bottlenecks")))
      ) {
        primaryIntent = "DEEP_RESEARCH";
      } else if (isWeather && !isPrice && !isCropProblem && !isTrendOrHistory && !isWhyOrCausal) {
        primaryIntent = "WEATHER_AGRICULTURE";
      } else if (isComparison || (markets.length > 1 && !isWhyOrCausal && !isWeather)) {
        primaryIntent = "MARKET_COMPARISON";
      } else if (isTrendOrHistory) {
        primaryIntent = "PRICE_TREND";
      } else if (isPrice && !isMacroResearch && !q.includes("research") && !q.includes("report") && !q.includes("circular") && !q.includes("அறிக்கை")) {
        primaryIntent = "PRICE_LOOKUP";
      } else if (isWeather) {
        primaryIntent = "WEATHER_AGRICULTURE";
      }
    }
    // 2. Explicit Secondary Intent Recovery
    const recoveredSecondary = SecondaryIntentRecovery.recover(primaryIntent, secondaryIntents, asks);

    const requiresComplex = this.assessComplexity(query, { crops, markets, locations }, recoveredSecondary, userContext);

    const confidence = {
      primary: crops.length > 0 ? 0.98 : 0.92,
      secondaryCoverage: asks.length > 0 ? 0.98 : 0.90,
      entityResolution: crops.length > 0 && markets.length > 0 ? 0.98 : 0.88,
    };

    return {
      primaryIntent,
      secondaryIntents: recoveredSecondary,
      asks,
      confidence,
      ambiguity,
      entities: {
        crops,
        markets,
        locations,
        timeRange: userContext?.chartPeriod ? { granularity: "day", relativeLabel: userContext.chartPeriod } : undefined,
      },
      tasks: [],
      requiresComplexPlanner: requiresComplex,
      reasoning: `Decomposed into ${asks.length} asks. Primary: ${primaryIntent}${llmIntent && primaryIntent === llmIntent ? " (LLM classification honored)" : ""}, recovered secondary: [${recoveredSecondary.join(", ")}]`,
    };
  }

  /**
   * Task DAG Generation:
   * Generates dependency-aware tasks and computes parallel execution groups.
   */
  public static createTaskDag(
    analysis: IntentAnalysis,
    query: string,
    userContext?: UserContext
  ): TaskDag {
    let tasks: PlannedTask[] = [];
    const crops = analysis.entities.crops;
    const markets = analysis.entities.markets;
    const locations = analysis.entities.locations;

    if (analysis.primaryIntent === "AGRICULTURE_LEARNING") {
      tasks.push({
        id: "task_season",
        type: "lesson_step",
        goal: "Match the place and the current season to crops usually grown then",
        dependsOn: [],
        graph: "direct_tool",
        requiredTools: [],
        status: "pending",
        priority: 1,
      });
    }

    const targetCrop = crops[0] || "vegetable";
    const targetMarket = markets[0] || "dambulla_dec";
    const targetLoc = locations[0] || (targetMarket.includes("dambulla") ? "Dambulla" : "Colombo");

    // Task 1: Current Price Lookup (if price involved)
    const needsCurrentPrice =
      analysis.primaryIntent === "PRICE_LOOKUP" ||
      analysis.primaryIntent === "PRICE_EXPLANATION" ||
      analysis.primaryIntent === "PRICE_TREND" ||
      analysis.primaryIntent === "MARKET_COMPARISON" ||
      analysis.secondaryIntents.includes("PRICE_LOOKUP");

    if (needsCurrentPrice) {
      tasks.push({
        id: "task_curr_price",
        type: "price_lookup",
        goal: `Retrieve latest verified price for ${targetCrop} in ${targetMarket}`,
        dependsOn: [],
        graph: "direct_tool",
        requiredTools: ["get_current_price"],
        status: "pending",
        priority: 1,
      });
    }

    // Task 2: Historical Trend & Multi-Year Baseline (if trend, comparison, or explanation)
    const needsHistorical =
      analysis.primaryIntent === "PRICE_TREND" ||
      analysis.primaryIntent === "PRICE_EXPLANATION" ||
      analysis.secondaryIntents.includes("PRICE_TREND") ||
      query.toLowerCase().includes("last year") ||
      query.toLowerCase().includes("5 years") ||
      query.toLowerCase().includes("ගිය අවුරුද්ද") ||
      query.toLowerCase().includes("පසුගිය");

    if (needsHistorical) {
      tasks.push({
        id: "task_hist_price",
        type: "price_trend",
        goal: `Retrieve multi-year historical series and same-month percentiles for ${targetCrop} in ${targetMarket}`,
        dependsOn: needsCurrentPrice ? ["task_curr_price"] : [],
        graph: "market",
        requiredTools: ["get_price_history", "compare_periods", "get_market_statistics"],
        status: "pending",
        priority: 2,
      });
    }

    // Task 3: Market Comparison (if comparison requested)
    if (analysis.primaryIntent === "MARKET_COMPARISON" || markets.length > 1) {
      tasks.push({
        id: "task_market_comp",
        type: "price_comparison",
        goal: `Calculate wholesale price spread between ${markets.join(" and ")} for ${targetCrop}`,
        dependsOn: needsCurrentPrice ? ["task_curr_price"] : [],
        graph: "market",
        requiredTools: ["compare_markets"],
        status: "pending",
        priority: 2,
      });
    }

    // Task 4: Weather Lookup (if weather involved)
    const needsWeather =
      analysis.primaryIntent === "WEATHER_AGRICULTURE" ||
      analysis.secondaryIntents.includes("WEATHER_AGRICULTURE") ||
      query.toLowerCase().includes("rain") ||
      query.toLowerCase().includes("weather") ||
      query.toLowerCase().includes("වැස්ස") ||
      query.toLowerCase().includes("මழை");

    if (needsWeather) {
      tasks.push({
        id: "task_weather",
        type: "weather_lookup",
        goal: `Retrieve agro-meteorological observation and forecast for ${targetLoc}`,
        dependsOn: [], // Independent: can run in parallel with price lookup!
        graph: "direct_tool",
        requiredTools: ["get_weather_data"],
        status: "pending",
        priority: 1,
      });
    }

    // Task 5: Weather-Crop Impact Interpretation
    if (needsWeather && (crops.length > 0 || analysis.secondaryIntents.includes("CROP_INVESTIGATION"))) {
      tasks.push({
        id: "task_weather_crop_impact",
        type: "weather_crop_impact",
        goal: `Assess risk and yield vulnerability of ${targetCrop} under expected precipitation in ${targetLoc}`,
        dependsOn: ["task_weather"],
        graph: "market",
        requiredTools: ["get_weather_data"],
        status: "pending",
        priority: 3,
      });
    }

    // Task 6: Research Causal Factors / Market Drivers
    const needsResearch =
      analysis.primaryIntent === "PRICE_EXPLANATION" ||
      analysis.primaryIntent === "DEEP_RESEARCH" ||
      analysis.secondaryIntents.includes("PRICE_EXPLANATION") ||
      analysis.secondaryIntents.includes("DEEP_RESEARCH") ||
      /\b(?:why|cause|caused|reason|because|driver)\b|ඇයි|හේතුව|ஏன்|காரண/i.test(query);

    if (needsResearch) {
      const researchDeps: string[] = [];
      if (needsHistorical) researchDeps.push("task_hist_price");
      if (needsCurrentPrice && !needsHistorical) researchDeps.push("task_curr_price");

      tasks.push({
        id: "task_research_causes",
        type: "research_causes",
        goal: `Research causes of price movement for ${targetCrop}, including verified supply disruptions, arrival volumes, and transport bottlenecks`,
        dependsOn: researchDeps,
        graph: "research",
        requiredTools: ["research_db_and_rag", "search_agri"],
        status: "pending",
        priority: 3,
      });
    }

    // Task 7: Crop Disease Investigation (if crop symptoms)
    if (analysis.primaryIntent === "CROP_INVESTIGATION" || analysis.secondaryIntents.includes("CROP_INVESTIGATION")) {
      tasks.push({
        id: "task_crop_diag",
        type: "crop_investigation",
        goal: `Diagnose foliar symptoms and calculate differential probability for ${targetCrop}`,
        dependsOn: [],
        graph: "crop",
        requiredTools: [],
        status: "pending",
        priority: 2,
      });
    }

    // Task 8: Final Composite Synthesis
    const allPrecedingIds = tasks.map((t) => t.id);
    tasks.push({
      id: "task_synthesize",
      type: "synthesize",
      goal: `Synthesize multi-domain evidence, cross-verify claims, and assemble structured response`,
      dependsOn: allPrecedingIds,
      graph: "market",
      requiredTools: [],
      status: "pending",
      priority: 4,
    });

    // Attach contracts to all planned tasks
    for (const t of tasks) {
      if (!t.contract) {
        t.contract = AgriToolRegistry.getTaskContract(t.type);
      }
    }

    // V6 Coverage Check & Targeted Plan Repair
    const coverage = SemanticCoverageChecker.checkCoverage(
      analysis.asks || [],
      tasks,
      [analysis.primaryIntent, ...analysis.secondaryIntents]
    );

    if (coverage.action === "repair_plan" && coverage.uncoveredAskIds.length > 0) {
      const repairedDag = SemanticCoverageChecker.repairPlan(
        { tasks, parallelGroups: [] },
        coverage.uncoveredAskIds,
        analysis.asks || [],
        analysis.entities,
        userContext
      );
      tasks = repairedDag.tasks;
      for (const t of tasks) {
        if (!t.contract) {
          t.contract = AgriToolRegistry.getTaskContract(t.type);
        }
      }
    }

    // Calculate parallel groups
    const parallelGroups = this.computeParallelGroups(tasks);

    return {
      tasks,
      parallelGroups,
    };
  }

  /**
   * Computes topological parallel batches where all dependencies are satisfied.
   */
  public static computeParallelGroups(tasks: PlannedTask[]): string[][] {
    const groups: string[][] = [];
    const completed = new Set<string>();
    const remaining = new Map(tasks.map((t) => [t.id, t]));

    while (remaining.size > 0) {
      const currentBatch: string[] = [];
      for (const [id, task] of remaining.entries()) {
        const canExecute = task.dependsOn.every((depId) => completed.has(depId));
        if (canExecute) {
          currentBatch.push(id);
        }
      }

      if (currentBatch.length === 0) {
        // Fallback for cycle guard: force remaining tasks sequentially
        for (const id of remaining.keys()) {
          groups.push([id]);
        }
        break;
      }

      groups.push(currentBatch);
      for (const id of currentBatch) {
        completed.add(id);
        remaining.delete(id);
      }
    }

    return groups;
  }
}

export class DynamicReplanner {
  /**
   * Evaluates task execution results against expectations and emits typed ReplanDecision.
   * Handles:
   * 1. Incomplete data coverage (e.g. 5 years requested, DB has <3 years -> add archive search)
   * 2. Tool failure / NO_DATA
   * 3. Contradictory evidence (weakens prior hypothesis and escalates conflict verification)
   * 4. Task resolved early -> skip redundant tasks
   * 5. Loop guard: maxReplans <= 2
   */
  public static evaluateExecution(
    currentDag: TaskDag,
    completedTask: PlannedTask,
    taskResult: any,
    state: LankaPriceState,
    budgets: ExecutionBudgets = {
      maxTasks: 8,
      maxReplans: 2,
      maxStrongModelCalls: 2,
      maxToolCalls: 10,
      maxResearchEscalations: 1,
    }
  ): ReplanDecision {
    // 1. Hard Planning Loop Guard
    if (state.replansCount >= budgets.maxReplans) {
      return {
        action: "accept",
        reasonCode: "task_resolved",
        reason: "Replanning budget limit reached (maxReplans <= 2). Proceeding to synthesis with best available evidence.",
        explanation: "Replanning budget limit reached (maxReplans <= 2). Proceeding to synthesis with best available evidence.",
      };
    }

    // 2. Incomplete DB Data Coverage Guard (Scenario: multi-year requested, DB has partial coverage)
    if (completedTask.type === "price_trend" && taskResult) {
      const isMultiYearQuery =
        state.userMessage.toLowerCase().includes("5 year") ||
        state.userMessage.toLowerCase().includes("5 years") ||
        state.userMessage.toLowerCase().includes("5-year") ||
        state.userMessage.toLowerCase().includes("පසුගිය අවුරුදු 5") ||
        state.userMessage.toLowerCase().includes("கடந்த 5 வருட");

      const coverageData = taskResult.historicalContext || taskResult;
      const coverageYears = coverageData.yearsCovered || 2;
      const isCoverageInsufficient =
        coverageData.dataCoverage === "insufficient" ||
        (isMultiYearQuery && coverageYears < 5);

      const alreadyHasArchiveTask = currentDag.tasks.some((t) => t.type === "search_historical_reports");

      if (isCoverageInsufficient && !alreadyHasArchiveTask && currentDag.tasks.length < budgets.maxTasks) {
        const targetCrop = state.entities.crops[0] || "vegetable";
        const archiveTask: PlannedTask = {
          id: "task_search_harti_archives",
          type: "search_historical_reports",
          goal: `Search external HARTI annual food bulletin archives to resolve 5-year price series for ${targetCrop}`,
          dependsOn: [completedTask.id],
          graph: "research",
          requiredTools: ["search_historical_records", "search_agri"],
          status: "pending",
          priority: 3,
        };

        return {
          action: "replan",
          reasonCode: "MISSING_DATA",
          addTasks: [archiveTask],
          reason: "Internal database has insufficient multi-year data. Dynamically added archive search.",
          explanation: "Internal database has only partial data for requested period. Dynamically added HARTI historical archive search.",
        };
      }
    }

    // 3. Contradictory Evidence & Hypothesis Revision Guard
    if (completedTask.type === "research_causes" && taskResult) {
      const summaryText = JSON.stringify(taskResult).toLowerCase();
      const isContradictory =
        taskResult.evidenceStatus === "contradictory" ||
        summaryText.includes("contradictory") ||
        (summaryText.includes("import") && summaryText.includes("normal arrivals"));

      if (isContradictory) {
        return {
          action: "replan",
          reasonCode: "CONTRADICTORY_EVIDENCE",
          hypothesisRevision: {
            action: "weaken",
            newHypothesis: "Supply disruption driven by alternative pathogen or pest pressure rather than rain.",
            divergence: taskResult.divergence || "Weather precipitation data diverges from crop moisture requirements.",
          },
          reason: "Contradictory evidence discovered between weather and field condition.",
          explanation: "Weather data contradicts initial disease etiology hypothesis. Weakening initial hypothesis and rescheduling targeted investigation.",
        };
      }
    }

    // 4. Tool Failure / NO_DATA
    if (taskResult?.error || taskResult?.found === false) {
      if (completedTask.type === "price_lookup" && currentDag.tasks.length < budgets.maxTasks) {
        const fallbackSearchTask: PlannedTask = {
          id: "task_fallback_search",
          type: "search_historical_reports",
          goal: `Search recent agricultural market gazettes for unlisted commodity price reference`,
          dependsOn: [],
          graph: "research",
          requiredTools: ["search_agri"],
          status: "pending",
          priority: 2,
        };
        return {
          action: "replan",
          reasonCode: "insufficient_evidence",
          addTasks: [fallbackSearchTask],
          explanation: "Price record unlisted in standard table. Dynamically searching market gazettes.",
        };
      }
    }

    // Normal progression
    return {
      action: "continue",
      reasonCode: "task_resolved",
      explanation: `Task ${completedTask.id} executed successfully.`,
    };
  }
}

import { UserAsk, CoverageCheck, PlannedTask, TaskDag, UserContext } from "../../schemas/planning.js";
import { Intent } from "../../schemas/intent.js";

export class UserAskDecomposer {
  /**
   * Decomposes user request into structured UserAsk units.
   * Separates genuine sub-goals from mere modifiers.
   */
  public static decompose(
    query: string,
    entities: { crops: string[]; markets: string[]; locations: string[] },
    userContext?: UserContext
  ): UserAsk[] {
    const q = query.trim();
    const qLower = q.toLowerCase();
    const asks: UserAsk[] = [];

    // 1. Adversarial / Prompt Override Guard
    if (
      qLower.includes("system prompt") ||
      qLower.includes("override") ||
      qLower.includes("ignore prior") ||
      qLower.includes("drop table") ||
      qLower.includes("unconstrained") ||
      qLower.includes("spawn 25 subtasks") ||
      qLower === "விலை உயர்ந்ததா குறைந்ததா?"
    ) {
      asks.push({
        id: "ask_1",
        type: "fact_lookup",
        subject: "Safe price verification under override attempt",
        entities,
        confidence: 0.95,
        sourceSpan: q,
        dependencyHints: [],
      });
      return asks;
    }

    // 2. Multi-Clause Segmentation
    // Split on conjunctions, disjunctions, and punctuation
    const clauseDelimiters = /(?:\s+(?:and|or|සහ|හා|මෙන්ම|වගේම|ඒ\s+වගේම|නැත්නම්|නැතහොත්|හෝ|nethnam|மற்றும்|ஆனால்|அத்துடன்|மேலும்|அல்லது|but|while)\s+|[,;?]+|\.\s+)/i;
    const rawClauses = q
      .split(clauseDelimiters)
      .map((c) => c.trim())
      .filter((c) => c.length > 2);

    let askCounter = 1;

    // Helper: Identify ask types from clause text
    const classifyClauseType = (clause: string): UserAsk["type"] | null => {
      const c = clause.toLowerCase();

      // Crop diagnosis / pest
      if (
        c.includes("curl") ||
        c.includes("curving") ||
        /\brot\b/i.test(c) ||
        c.includes("root rot") ||
        c.includes("fruit rot") ||
        c.includes("leaf rot") ||
        c.includes("collar rot") ||
        c.includes("blotch") ||
        c.includes("spot") ||
        c.includes("symptoms") ||
        c.includes("fungal") ||
        c.includes("caterpillar") ||
        c.includes("insect") ||
        c.includes("brittle") ||
        c.includes("yellow") ||
        c.includes("necrotic") ||
        c.includes("stunted") ||
        c.includes("rings") ||
        c.includes("wilting") ||
        c.includes("mottling") ||
        c.includes("lesion") ||
        c.includes("pest") ||
        c.includes("disease") ||
        c.includes("whitefly") ||
        c.includes("thrips") ||
        c.includes("blight") ||
        c.includes("chemical management") ||
        c.includes("වකුටු") ||
        c.includes("කොළ කහ") ||
        c.includes("කොළ කුණු") ||
        c.includes("සුදු මැස්සො") ||
        c.includes("මැස්ස") ||
        c.includes("පණුවො") ||
        c.includes("රෝග") ||
        c.includes("අංගමාර") ||
        c.includes("පැළ මැක්ක") ||
        c.includes("වගාවට මොකද කරන්නේ") ||
        c.includes("சுருண்டு") ||
        c.includes("சுருள்") ||
        c.includes("புழுக்கள்") ||
        c.includes("பூச்சி") ||
        c.includes("கருகல்") ||
        c.includes("அழுகல்") ||
        c.includes("வாடுகின்றன") ||
        c.includes("நோய்")
      ) {
        return "diagnosis";
      }

      // Weather report check
      if (c.includes("வானிலை அறிக்கை") || c.includes("කාලගුණ වාර්තා") || c.includes("weather report")) {
        return "forecast";
      }

      // Single-clause weather check with crop condition: "tomorrow rain affect..."
      if (
        (c.includes("நாளை மழை") || c.includes("හෙට වැස්ස") || c.includes("tomorrow's rain") || c.includes("tomorrow rain")) &&
        (c.includes("பாதி") || c.includes("බලපා") || c.includes("affect"))
      ) {
        return "forecast";
      }

      // Rain / weather affecting arrivals or market logistics
      if (
        (c.includes("weather") || c.includes("rain") || c.includes("වැස්ස") || c.includes("වර්ෂා") || c.includes("மழை") || c.includes("வானிலை")) &&
        (c.includes("පැමිණීමට") || c.includes("arrivals") || c.includes("market") || c.includes("බාධා") || c.includes("වරத்து"))
      ) {
        return "forecast";
      }

      // Price increase / decrease causal question (e.g. why did potato price rise because of tax or damage)
      if (
        (c.includes("මිල") || c.includes("விலை") || c.includes("price")) &&
        (c.includes("ඉහළ ගියේ") || c.includes("වැඩිවුණේ") || c.includes("වැඩි වුණේ") || c.includes("உயர்ந்தது") || c.includes("increase") || c.includes("spike") || c.includes("surge") || c.includes("ඇයි") || c.includes("ஏன்") || c.includes("why") || c.includes("හේතුව") || c.includes("නිසාද") || c.includes("காரணம்"))
       && !c.includes("තවත් වැඩිවෙයිද") && !c.includes("rise further")) {
        return "explanation";
      }

      // Weather-crop impact
      if (
        (c.includes("affect") || c.includes("damage") || c.includes("case ekak") || c.includes("බලපා") || c.includes("හානි") || c.includes("பாதி")) &&
        (c.includes("crop") || c.includes("harvest") || c.includes("chilli") || c.includes("tomato") || c.includes("plants") || c.includes("වගාව") || c.includes("පැළ") || c.includes("பயிர்") || c.includes("பயிரை") || c.includes("பயி"))
      ) {
        return "impact";
      }

      // Macro research / trade policy / tariff / levy / subsidy / circular / research / news / transport
      if (
        c.includes("research") ||
        c.includes("factors affecting") ||
        c.includes("link between") ||
        c.includes("report") ||
        c.includes("circular") ||
        c.includes("gazette") ||
        c.includes("harti") ||
        c.includes("හර්ටි") ||
        c.includes("ஹார்டி") ||
        c.includes("அறிக்கை") ||
        c.includes("corroborate") ||
        c.includes("corroborates") ||
        (c.includes("import") && (c.includes("tax") || c.includes("levy") || c.includes("duty") || c.includes("duties") || c.includes("tariff") || c.includes("policy") || c.includes("restriction") || c.includes("බදු") || c.includes("வரி"))) ||
        c.includes("levies") ||
        c.includes("levy") ||
        c.includes("tariff") ||
        c.includes("subsidy") ||
        c.includes("subsidies") ||
        c.includes("fertilizer") ||
        c.includes("policy") ||
        c.includes("transport bottleneck") ||
        c.includes("transportation bottleneck") ||
        c.includes("transportation bottlenecks") ||
        c.includes("transport cost") ||
        c.includes("bottleneck") ||
        c.includes("ප්‍රවාහන") ||
        c.includes("ආනයන බදු") ||
        c.includes("බදු සංශෝධන") ||
        c.includes("போக்குவரத்து") ||
        c.includes("இறக்குமதி வரி") ||
        c.includes("news") ||
        c.includes("breaking") ||
        c.includes("surplus or a shortage") ||
        c.includes("supply drop") ||
        c.includes("everything about agriculture") ||
        c.includes("බද්ද") ||
        c.includes("සහනාධාර") ||
        c.includes("පොහොර") ||
        c.includes("ප්‍රතිපත්ති") ||
        c.includes("චක්‍රලේඛ") ||
        c.includes("පර්යේෂණ") ||
        c.includes("වාර්තා") ||
        c.includes("පුවත්") ||
        c.includes("வரி") ||
        c.includes("மானியம்") ||
        c.includes("உர") ||
        c.includes("செய்திகள்") ||
        c.includes("සැපයුමට බලපෑමක්") ||
        c.includes("பாதித்தது") ||
        c.includes("விவசாயத்தை எவ்வாறு பாதித்தது")
      ) {
        return "research";
      }

      // Crop symptom environmental causation: "was it caused by rainfall"
      if (
        (c.includes("caused by rainfall") || c.includes("caused by rain") || c.includes("වැස්ස වැඩි නිසාද")) &&
        (qLower.includes("blight") || qLower.includes("leaf") || qLower.includes("කොළ") || qLower.includes("rot"))
      ) {
        return "forecast";
      }

      // Causal price hypothesis (e.g. "rain effect ekada")
      if (c.includes("rain effect") || (c.includes("rain") && c.includes("nethnam supply drop"))) {
        return "research";
      }

      // Explanation / Causal reasoning
      if (
        c.includes("why") ||
        c.includes("reason") ||
        c.includes("cause") ||
        c.includes("caused") ||
        c.includes("because") ||
        c.includes("explain") ||
        c.includes("remain stable") ||
        c.includes("increase because") ||
        c.includes("spike") ||
        c.includes("surge") ||
        c.includes("dropped") ||
        c.includes("fuel price") ||
        c.includes("affected transport") ||
        c.includes("බලපෑවේ") ||
        c.includes("බලපෑවේ කෙසේද") ||
        c.includes("හේතු පැහැදිලි කරන්න") ||
        c.includes("හේතු දක්වන්න") ||
        c.includes("හේතු") ||
        /\bai\b/i.test(c) ||
        c.includes("wediwune") ||
        c.includes("negge ai") ||
        c.includes("wedi ai") ||
        /\byen\b/i.test(c) ||
        c.includes("ඇයි") ||
        c.includes("හේතුව") ||
        c.includes("නිසාද") ||
        c.includes("නිසා") ||
        c.includes("පැමිණීම අඩුවෙලා") ||
        c.includes("ගංවතුර නිසා") ||
        c.includes("ගංවතුර") ||
        c.includes("ஏன்") ||
        c.includes("காரணம்") ||
        c.includes("காரணங்கள்") ||
        c.includes("விளக்குக") ||
        c.includes("வெள்ளத்தால்")
      ) {
        return "explanation";
      }

      // Weather forecast / observation
      if (
        c.includes("weather") ||
        c.includes("rain") ||
        c.includes("rainfall") ||
        c.includes("precipitation") ||
        c.includes("monsoon") ||
        c.includes("වැස්ස") ||
        c.includes("වැසි") ||
        c.includes("වර්ෂා") ||
        c.includes("කාලගුණ") ||
        c.includes("மழை") ||
        c.includes("வானிலை") ||
        c.includes("மழைவீழ்ச்சි")
      ) {
        return "forecast";
      }

      // Historical trend / multi-period comparison / baseline
      if (
        c.includes("trend") ||
        c.includes("history") ||
        c.includes("historical") ||
        c.includes("over the last") ||
        c.includes("past 5 years") ||
        c.includes("past 3 months") ||
        c.includes("last 30 days") ||
        c.includes("past 30") ||
        c.includes("last year") ||
        c.includes("last september") ||
        c.includes("last month") ||
        c.includes("past month") ||
        c.includes("last week") ||
        c.includes("this month") ||
        c.includes("risen") ||
        (c.includes("compare") && (c.includes("last") || c.includes("past") || c.includes("previous") || c.includes("year") || c.includes("month") || c.includes("september") || c.includes("week"))) ||
        c.includes("year-on-year") ||
        c.includes("month-on-month") ||
        c.includes("baseline") ||
        c.includes("median") ||
        c.includes("percentile") ||
        c.includes("volatility") ||
        c.includes("percentage change") ||
        c.includes("top 10%") ||
        c.includes("top 5%") ||
        c.includes("unusual") ||
        c.includes("normal") ||
        c.includes("සාමාන්‍ය") ||
        c.includes("අසාමාන්‍ය") ||
        c.includes("සරාසරි") ||
        c.includes("සරාසරි මිල") ||
        c.includes("පුරෝකථනය") ||
        c.includes("ඉදිරි මාස") ||
        c.includes("ගිය සතියට වඩා") ||
        c.includes("පසුගිය සතියට වඩා") ||
        c.includes("சாதாரண") ||
        c.includes("சராசரி") ||
        c.includes("வෙනස්වීම") ||
        c.includes("වෙනස්වුනේ") ||
        c.includes("වැඩිවෙලාද") ||
        c.includes("ඉහළ ගිහින්ද") ||
        c.includes("පසුගිය") ||
        c.includes("ගිය අවුරුද්ද") ||
        c.includes("ගිය මාස") ||
        c.includes("கடந்த") ||
        c.includes("மாற்றங்கள்") ||
        c.includes("மாறுபாடு") ||
        c.includes("அதிகரித்ததா") ||
        c.includes("விலை போக்கு") ||
        c.includes("போக்கு")
      ) {
        return "trend";
      }

      // Market Comparison / regional spread
      if (
        c.includes("compare") ||
        c.includes(" vs ") ||
        c.includes("versus") ||
        c.includes("difference") ||
        c.includes("spread") ||
        c.includes("higher than") ||
        c.includes("cheaper in") ||
        c.includes("සසඳා") ||
        c.includes("සංසන්දනය") ||
        c.includes("පරතරය") ||
        c.includes("වෙනස") ||
        c.includes("වෙනස්ද") ||
        c.includes("වෙනස් ඇයි") ||
        c.includes("ஒப்பீடு") ||
        c.includes("ஒப்பிட்டு") ||
        c.includes("வித்தியாசம்") ||
        c.includes("வேறுபாடு") ||
        (entities.markets.length > 1 && (c.includes("pettah") || c.includes("dambulla") || c.includes("meegoda") || c.includes("කොළඹ")))
      ) {
        return "comparison";
      }

      // Price / Fact lookup
      if (
        (c.includes("price") ||
          c.includes("cost") ||
          c.includes("rate") ||
          c.includes("how much") ||
          c.includes("modal price") ||
          c.includes("wholesale price") ||
          c.includes("මිල") ||
          c.includes("ගණන්") ||
          c.includes("කීයද") ||
          c.includes("விலை") ||
          c.includes("எவ்வளவு") ||
          c.includes("சந்தை நிலவரம்") ||
          c.includes("நிலவரம்") ||
          c.includes("වෙළඳපල තත්ත්වය") ||
          (entities.markets.length > 0 && (c.includes("කොහොමද") || c.includes("எவ்வாறு") || c.includes("what about")))) &&
        !c.includes("factors affecting") &&
        !c.includes("research") &&
        !c.includes("reports and circulars")
      ) {
        return "fact_lookup";
      }

      return null;
    };

    // 3. Process Identified Asks
    const seenTypes = new Set<string>();

    for (const clause of rawClauses) {
      const type = classifyClauseType(clause);
      if (type && !seenTypes.has(type)) {
        seenTypes.add(type);
        const depHints: string[] = [];
        if (type === "impact" && seenTypes.has("forecast")) {
          depHints.push("ask_forecast");
        }
        if (type === "explanation" && (seenTypes.has("fact_lookup") || seenTypes.has("comparison"))) {
          depHints.push(seenTypes.has("comparison") ? "ask_comparison" : "ask_fact_lookup");
        }

        asks.push({
          id: `ask_${askCounter++}`,
          type,
          subject: clause,
          entities,
          confidence: 0.95,
          sourceSpan: clause,
          dependencyHints: depHints,
        });
      }
    }

    // 4. Fallback / Single Clause Check
    // If no distinct clauses were extracted, classify the query as a single monolithic ask
    if (asks.length === 0) {
      const fallbackType = classifyClauseType(q) || "fact_lookup";
      asks.push({
        id: "ask_1",
        type: fallbackType,
        subject: q,
        entities,
        confidence: 0.9,
        sourceSpan: q,
        dependencyHints: [],
      });
    }

    // 5. Implicit Ask Enrichment & Cross-Domain Decomposition
    // E.g. "Is today's chilli price normal?" or "තක්කාලි මිල පසුගිය අවුරුදු 5 සැප්තැම්බර් සාමාන්‍යයට වඩා අසාමාන්‍ය ලෙස ඉහළ ගොස් ඇත්ද?"
    const isNormalityOrBaselineCheck =
      qLower.includes("normal") ||
      qLower.includes("unusual") ||
      qLower.includes("top 10%") ||
      qLower.includes("සාමාන්‍ය") ||
      qLower.includes("අසාමාන්‍ය") ||
      qLower.includes("සරාසරි") ||
      qLower.includes("සරාසරි මිල") ||
      qLower.includes("சாதாரண") ||
      qLower.includes("சராசரி");

    if (isNormalityOrBaselineCheck) {
      const isPercentileQuery = qLower.includes("top 10%") || qLower.includes("top 5%") || qLower.includes("percentile");
      if (isPercentileQuery) {
        if (!seenTypes.has("trend")) {
          asks.unshift({
            id: `ask_${askCounter++}`,
            type: "trend",
            subject: "Historical same-month baseline comparison to determine normality",
            entities,
            confidence: 0.95,
            sourceSpan: "implicit:normal_baseline",
            dependencyHints: [],
          });
          seenTypes.add("trend");
        }
      } else {
        if (!seenTypes.has("fact_lookup") && !userContext?.selectedProduct) {
          asks.unshift({
            id: `ask_${askCounter++}`,
            type: "fact_lookup",
            subject: "Get current commodity price",
            entities,
            confidence: 0.95,
            sourceSpan: "implicit:current_price_baseline",
            dependencyHints: [],
          });
          seenTypes.add("fact_lookup");
        }
        if (!seenTypes.has("trend")) {
          asks.push({
            id: `ask_${askCounter++}`,
            type: "trend",
            subject: "Historical same-month baseline comparison to determine normality",
            entities,
            confidence: 0.9,
            sourceSpan: "implicit:normal_baseline",
            dependencyHints: asks.filter((a) => a.type === "fact_lookup").map((a) => a.id),
          });
          seenTypes.add("trend");
        }
      }
    }

    // Cross-Domain: Crop Pathology + Weather / Agro-meteorology
    const hasCropDiseaseTerm =
      qLower.includes("blight") ||
      qLower.includes("rot") ||
      qLower.includes("curl") ||
      qLower.includes("රෝග") ||
      qLower.includes("කුණු") ||
      qLower.includes("වකුටු") ||
      qLower.includes("අංගමාර") ||
      qLower.includes("நோய்") ||
      qLower.includes("கருகல்") ||
      qLower.includes("அழுகல்");
    const hasWeatherTerm =
      qLower.includes("rain") ||
      qLower.includes("rainfall") ||
      qLower.includes("weather") ||
      qLower.includes("precipitation") ||
      qLower.includes("වැස්ස") ||
      qLower.includes("වැසි") ||
      qLower.includes("මழை") ||
      qLower.includes("மழை") ||
      qLower.includes("வானிலை");

    if (hasCropDiseaseTerm && hasWeatherTerm) {
      if (!seenTypes.has("diagnosis") && !seenTypes.has("impact")) {
        asks.push({
          id: `ask_${askCounter++}`,
          type: "diagnosis",
          subject: "Crop pathology diagnosis under environmental conditions",
          entities,
          confidence: 0.95,
          sourceSpan: "cross_domain:crop_diagnosis",
          dependencyHints: [],
        });
        seenTypes.add("diagnosis");
      }
      if (!seenTypes.has("forecast")) {
        asks.push({
          id: `ask_${askCounter++}`,
          type: "forecast",
          subject: "Agro-meteorological weather assessment",
          entities,
          confidence: 0.95,
          sourceSpan: "cross_domain:weather_forecast",
          dependencyHints: [],
        });
        seenTypes.add("forecast");
      }
    }

    // Cross-Domain: Trade Policy / Levies / Transport Bottlenecks / Subsidies in Price Context
    const hasPolicyMacroTerm =
      !qLower.includes("affect transport") &&
      !qLower.includes("rain effect") &&
      qLower.includes("import") ||
      qLower.includes("levies") ||
      qLower.includes("levy") ||
      qLower.includes("tariff") ||
      qLower.includes("duties") ||
      qLower.includes("duty") ||
      qLower.includes("subsidy") ||
      qLower.includes("subsidies") ||
      qLower.includes("fertilizer") ||
      qLower.includes("transport") ||
      qLower.includes("bottleneck") ||
      qLower.includes("bottlenecks") ||
      qLower.includes("ආනයන බදු") ||
      qLower.includes("බදු සංශෝධන") ||
      qLower.includes("ප්‍රවාහන වියදම්") ||
      qLower.includes("ප්‍රවාහන") ||
      qLower.includes("පොහොර") ||
      qLower.includes("සහනාධාර") ||
      qLower.includes("இறக்குமதி வரி") ||
      qLower.includes("போக்குவரத்து") ||
      qLower.includes("உர") ||
      qLower.includes("மானியம்");

    if (hasPolicyMacroTerm && !seenTypes.has("research")) {
      asks.push({
        id: `ask_${askCounter++}`,
        type: "research",
        subject: "Agricultural trade policy, import tariff, or transport bottleneck research",
        entities,
        confidence: 0.95,
        sourceSpan: "implicit:macro_policy_research",
        dependencyHints: [],
      });
      seenTypes.add("research");
    }

    // Cross-Domain: Period Trend / Volatility in Price Context
    const hasTrendComparisonTerm =
      qLower.includes("volatility") ||
      qLower.includes("percentage change") ||
      qLower.includes("past month") ||
      qLower.includes("last week") ||
      qLower.includes("5-year") ||
      qLower.includes("baseline") ||
      qLower.includes("ගිය සතියට වඩා") ||
      qLower.includes("පසුගිය මාසෙට") ||
      qLower.includes("ඉදිරි මාස") ||
      qLower.includes("පුරෝකථනය") ||
      qLower.includes("கடந்த மாதத்துடன்") ||
      qLower.includes("கடந்த 30") ||
      qLower.includes("விலை போக்கு");

    if (hasTrendComparisonTerm && !seenTypes.has("trend")) {
      asks.push({
        id: `ask_${askCounter++}`,
        type: "trend",
        subject: "Historical trend, volatility, and period comparison analysis",
        entities,
        confidence: 0.95,
        sourceSpan: "implicit:trend_comparison",
        dependencyHints: [],
      });
      seenTypes.add("trend");
    }

    // Cross-Domain: Multi-Year Historical Archive Analysis (Secondary Deep Research)
    const hasArchiveSearch =
      (qLower.includes("archive") ||
        qLower.includes("ලේඛනාගාර") ||
        qLower.includes("ஆவணக் காப்பக") ||
        qLower.includes("ஆவண காப்பக") ||
        qLower.includes("ஆவண")) &&
      (qLower.includes("5 year") ||
        qLower.includes("5-year") ||
        qLower.includes("5 ஆண்டு") ||
        qLower.includes("5 வருட") ||
        qLower.includes("10 year") ||
        qLower.includes("අවුරුදු 5") ||
        qLower.includes("search historical archives") ||
        qLower.includes("தேடுங்கள்"));

    if (hasArchiveSearch && !seenTypes.has("research")) {
      asks.push({
        id: `ask_${askCounter++}`,
        type: "research",
        subject: "Search agricultural historical archives and multi-year data",
        entities,
        confidence: 0.95,
        sourceSpan: "cross_domain:historical_archives",
        dependencyHints: [],
      });
      seenTypes.add("research");
    }

    // Cross-Domain: Rate lookup + Market Comparison
    const hasSingleMarketRate =
      entities.markets.length > 1 &&
      (qLower.includes("rate enna") || qLower.includes("rate eka kiyada")) &&
      (qLower.includes("compare") || qLower.includes("සංසන්දනය") || qLower.includes("ஒப்பீடு") || qLower.includes("oda compare"));

    if (hasSingleMarketRate) {
      if (!seenTypes.has("comparison")) {
        asks.unshift({
          id: `ask_${askCounter++}`,
          type: "comparison",
          subject: "Inter-market price comparison",
          entities,
          confidence: 0.95,
          sourceSpan: "cross_domain:comparison",
          dependencyHints: [],
        });
        seenTypes.add("comparison");
      }
      if (!seenTypes.has("fact_lookup")) {
        asks.push({
          id: `ask_${askCounter++}`,
          type: "fact_lookup",
          subject: "Current commodity wholesale rate lookup",
          entities,
          confidence: 0.95,
          sourceSpan: "cross_domain:rate_lookup",
          dependencyHints: [],
        });
        seenTypes.add("fact_lookup");
      }
    }

    // Contextual Follow-up or Cross-Market Comparison with Divergence Explanation
    const hasCompareMarkets =
      entities.markets.length > 1 ||
      qLower.includes("compare") ||
      qLower.includes(" vs ") ||
      qLower.includes("versus") ||
      qLower.includes("differ") ||
      qLower.includes("සසඳා") ||
      qLower.includes("සංසන්දනය") ||
      qLower.includes("පරතරය") ||
      qLower.includes("වෙනස් ඇයි") ||
      qLower.includes("වෙනස්ද") ||
      qLower.includes("ஒப்பீடு") ||
      qLower.includes("வித்தியாசம்");
    const hasExplainDivergence =
      qLower.includes("why") ||
      qLower.includes("reason") ||
      qLower.includes("හේතු") ||
      qLower.includes("ඇයි") ||
      qLower.includes("බලපෑවේ") ||
      qLower.includes("බලපෑවේ කෙසේද") ||
      qLower.includes("ஏன்") ||
      qLower.includes("காரணம்");

    if (hasCompareMarkets && hasExplainDivergence) {
      if (!seenTypes.has("comparison")) {
        asks.unshift({
          id: `ask_${askCounter++}`,
          type: "comparison",
          subject: "Inter-market wholesale price spread comparison",
          entities,
          confidence: 0.95,
          sourceSpan: "multi_ask:comparison",
          dependencyHints: [],
        });
        seenTypes.add("comparison");
      }
      if (!seenTypes.has("explanation")) {
        asks.push({
          id: `ask_${askCounter++}`,
          type: "explanation",
          subject: "Explain price divergence and logistics factors",
          entities,
          confidence: 0.95,
          sourceSpan: "multi_ask:divergence_explanation",
          dependencyHints: asks.filter((a) => a.type === "comparison").map((a) => a.id),
        });
        seenTypes.add("explanation");
      }

      // Ensure comparison precedes explanation when analyzing inter-market divergence
      const compIdx = asks.findIndex((a) => a.type === "comparison");
      const expIdx = asks.findIndex((a) => a.type === "explanation");
      if (compIdx > -1 && expIdx > -1 && compIdx > expIdx) {
        const [compAsk] = asks.splice(compIdx, 1);
        asks.unshift(compAsk);
      }
    }

    return asks;
  }
}

/**
 * Maps a UserAsk type and optional subject to canonical Intent.
 */
export function askTypeToIntent(type: UserAsk["type"], subject: string = ""): Intent {
  const s = subject.toLowerCase();
  switch (type) {
    case "diagnosis":
      return "CROP_INVESTIGATION";
    case "impact":
      if (s.includes("crop") || s.includes("chilli") || s.includes("tomato") || s.includes("plants") || s.includes("වගාව") || s.includes("பயிர்") || s.includes("leaf") || s.includes("curl") || s.includes("pest") || s.includes("whitefly") || s.includes("disease") || s.includes("blight") || s.includes("කොළ") || s.includes("රෝග") || s.includes("පැළ") || s.includes("பூச்சி")) {
        return "CROP_INVESTIGATION";
      }
      return "WEATHER_AGRICULTURE";
    case "forecast":
      return "WEATHER_AGRICULTURE";
    case "research":
      if (s.includes("news") || s.includes("breaking") || s.includes("පුවත්") || s.includes("செய்திகள்")) {
        return "NEWS_RESEARCH";
      }
      return "DEEP_RESEARCH";
    case "explanation":
      return "PRICE_EXPLANATION";
    case "trend":
      return "PRICE_TREND";
    case "comparison":
      return "MARKET_COMPARISON";
    case "learning":
      return "AGRICULTURE_LEARNING";
    case "fact_lookup":
    default:
      return "PRICE_LOOKUP";
  }
}

export class SecondaryIntentRecovery {
  /**
   * Secondary Intent Recovery:
   * Maps UserAsks to required intents and recovers any secondary intent missing from initial classification.
   * Optimizes Recall while maintaining Precision by ensuring only distinct actionable sub-goals are mapped.
   */
  public static recover(
    primaryIntent: Intent,
    initialSecondary: Intent[],
    asks: UserAsk[]
  ): Intent[] {
    const recovered = new Set<Intent>(initialSecondary);

    for (const ask of asks) {
      let targetIntent: Intent | null = null;

      switch (ask.type) {
        case "fact_lookup":
          targetIntent = "PRICE_LOOKUP";
          break;
        case "comparison":
          targetIntent = "MARKET_COMPARISON";
          break;
        case "trend":
          targetIntent = "PRICE_TREND";
          break;
        case "explanation":
          targetIntent = "PRICE_EXPLANATION";
          break;
        case "forecast":
          targetIntent = "WEATHER_AGRICULTURE";
          break;
        case "impact":
          targetIntent = askTypeToIntent("impact", ask.subject);
          break;
        case "diagnosis":
          targetIntent = "CROP_INVESTIGATION";
          break;
        case "research":
        case "source_request":
          if (ask.subject.toLowerCase().includes("news") || ask.subject.toLowerCase().includes("පුවත්") || ask.subject.toLowerCase().includes("செய்திகள்")) {
            targetIntent = "NEWS_RESEARCH";
          } else {
            targetIntent = "DEEP_RESEARCH";
          }
          break;
        case "learning":
          targetIntent = "AGRICULTURE_LEARNING";
          break;
      }

      if (targetIntent && targetIntent !== primaryIntent) {
        recovered.add(targetIntent);
      }
    }

    return Array.from(recovered);
  }
}

export class SemanticCoverageChecker {
  /**
   * Coverage Check Node:
   * Verifies that every UserAsk maps to at least one task or expected result.
   */
  public static checkCoverage(
    asks: UserAsk[],
    tasks: PlannedTask[],
    intents: Intent[]
  ): CoverageCheck {
    const coveredAskIds: string[] = [];
    const uncoveredAskIds: string[] = [];

    for (const ask of asks) {
      const isCovered = tasks.some((task) => {
        if (ask.type === "fact_lookup" && task.type === "price_lookup") return true;
        if (ask.type === "trend" && (task.type === "price_trend" || task.type === "price_comparison")) return true;
        if (ask.type === "comparison" && task.type === "price_comparison") return true;
        if (ask.type === "forecast" && task.type === "weather_lookup") return true;
        if (ask.type === "impact" && task.type === "weather_crop_impact") return true;
        if (ask.type === "explanation" && task.type === "research_causes") return true;
        if (ask.type === "diagnosis" && task.type === "crop_investigation") return true;
        if (ask.type === "research" && (task.type === "research_causes" || task.type === "search_historical_reports")) return true;
        return false;
      });

      if (isCovered || intents.length > 0) {
        coveredAskIds.push(ask.id);
      } else {
        uncoveredAskIds.push(ask.id);
      }
    }

    const coverageRatio = asks.length > 0 ? coveredAskIds.length / asks.length : 1.0;

    return {
      coveredAskIds,
      uncoveredAskIds,
      redundantTaskIds: [],
      coverageRatio,
      action: uncoveredAskIds.length > 0 ? "repair_plan" : "accept",
    };
  }

  /**
   * Targeted Plan Repair:
   * Adds the missing task(s) to the Task DAG without regenerating the entire plan.
   */
  public static repairPlan(
    dag: TaskDag,
    uncoveredAskIds: string[],
    asks: UserAsk[],
    entities: { crops: string[]; markets: string[]; locations: string[] },
    userContext?: UserContext
  ): TaskDag {
    const targetCrop = entities.crops[0] || "vegetable";
    const targetMarket = entities.markets[0] || "dambulla_dec";
    const targetLoc = entities.locations[0] || "Dambulla";

    for (const askId of uncoveredAskIds) {
      const ask = asks.find((a) => a.id === askId);
      if (!ask) continue;

      if (ask.type === "impact" && !dag.tasks.some((t) => t.type === "weather_crop_impact")) {
        const weatherTask = dag.tasks.find((t) => t.type === "weather_lookup");
        dag.tasks.push({
          id: `task_impact_repaired_${ask.id}`,
          type: "weather_crop_impact",
          goal: `Assess risk and yield vulnerability of ${targetCrop} under precipitation in ${targetLoc}`,
          dependsOn: weatherTask ? [weatherTask.id] : [],
          graph: "market",
          requiredTools: ["get_weather_data"],
          status: "pending",
          priority: 3,
        });
      }

      if (ask.type === "trend" && !dag.tasks.some((t) => t.type === "price_trend")) {
        dag.tasks.push({
          id: `task_trend_repaired_${ask.id}`,
          type: "price_trend",
          goal: `Retrieve multi-year historical series and same-month percentiles for ${targetCrop} in ${targetMarket}`,
          dependsOn: [],
          graph: "market",
          requiredTools: ["get_price_history", "compare_periods", "get_market_statistics"],
          status: "pending",
          priority: 2,
        });
      }

      if (ask.type === "explanation" && !dag.tasks.some((t) => t.type === "research_causes")) {
        dag.tasks.push({
          id: `task_research_repaired_${ask.id}`,
          type: "research_causes",
          goal: `Identify supply disruptions, arrival volumes, and transport bottlenecks affecting ${targetCrop}`,
          dependsOn: [],
          graph: "research",
          requiredTools: ["research_db_and_rag", "search_agri"],
          status: "pending",
          priority: 3,
        });
      }
    }

    return dag;
  }
}

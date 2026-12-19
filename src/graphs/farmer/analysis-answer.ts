import { formatRupees } from "./price-format.js";

type Language = "en" | "si" | "ta";

interface ToolRecord {
  name: string;
  args: Record<string, unknown>;
  envelope: { status: string; warnings?: string[]; data?: unknown };
}

const PRICE_ANSWER_TOOLS = new Set(["get_current_price", "compare_periods", "get_market_statistics"]);

function row(data: unknown): Record<string, unknown> {
  return data && typeof data === "object" ? data as Record<string, unknown> : {};
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function kind(priceType: unknown, language: Language): string {
  const retail = priceType === "retail";
  if (language === "si") return retail ? "සිල්ලර" : "තොග";
  if (language === "ta") return retail ? "சில்லறை" : "மொத்த";
  return retail ? "retail" : "wholesale";
}

function classificationLabel(value: unknown, language: Language): string {
  if (language === "si") {
    if (value === "historically_high") return "ඓතිහාසිකව ඉහළ";
    if (value === "historically_low") return "ඓතිහාසිකව අඩු";
    if (value === "within_normal_variation") return "සාමාන්‍ය පරාසය තුළ";
    return "වර්ග කිරීමට ඉතිහාසය ප්‍රමාණවත් නැත";
  }
  if (language === "ta") {
    if (value === "historically_high") return "வரலாற்று ரீதியாக உயர்ந்தது";
    if (value === "historically_low") return "வரலாற்று ரீதியாக குறைந்தது";
    if (value === "within_normal_variation") return "வழக்கமான வரம்பிற்குள்";
    return "வகைப்படுத்த போதுமான வரலாறு இல்லை";
  }
  if (value === "historically_high") return "historically high";
  if (value === "historically_low") return "historically low";
  if (value === "within_normal_variation") return "within normal variation";
  return "not classified, because the history is too thin";
}

function directionLabel(change: number, language: Language): string {
  const direction = change > 2 ? "up" : change < -2 ? "down" : "flat";
  if (language === "si") return direction === "up" ? "වැඩිය" : direction === "down" ? "අඩුය" : "පාහේ සමානය";
  if (language === "ta") return direction === "up" ? "அதிகம்" : direction === "down" ? "குறைவு" : "ஏறக்குறைய சமம்";
  return direction === "up" ? "higher" : direction === "down" ? "lower" : "about the same";
}

function seasonSentence(data: Record<string, unknown>, language: Language): string | undefined {
  const start = text(data.lastYearStart);
  const end = text(data.lastYearEnd);
  if (!start || !end) return undefined;
  const formatter = new Intl.DateTimeFormat(language === "si" ? "si-LK" : language === "ta" ? "ta-LK" : "en-GB", {
    timeZone: "UTC", day: "numeric", month: "short", year: "numeric",
  });
  const range = (from: unknown, to: unknown) => `${formatter.format(new Date(String(from)))} – ${formatter.format(new Date(String(to)))}`;
  const recent = num(data.recentMean);
  const earlier = num(data.earlierMean);
  const unit = text(data.unit) ?? "kg";
  const priorRange = range(start, end);
  const missing = language === "si" ? `${priorRange} සඳහා මේ තොග මිල මාලාවේ වාර්තා නැහැ.` :
    language === "ta" ? `${priorRange} காலத்திற்கு இந்த மொத்த விலைத் தொடரில் பதிவுகள் இல்லை.` :
      `There are no records in this wholesale price series for ${priorRange}.`;
  const countLabel = language === "si" ? "වාර්තා" : language === "ta" ? "பதிவுகள்" : "reports";
  const period = (from: unknown, to: unknown, mean: number, count: unknown) =>
    `${range(from, to)} · ${formatRupees(mean, unit)} (${count} ${countLabel})`;
  const headline = `${data.commodity} · ${data.market} · ${data.source}`;
  const lines = [headline];
  if (!data.lastYearCount) lines.push(missing);
  if (recent !== undefined) {
    const label = language === "si" ? "අවසන් දින 30" : language === "ta" ? "கடைசி 30 நாட்கள்" : "Last 30 days";
    lines.push(`${label} · ${period(data.recentStart, data.recentEnd, recent, data.recentCount)}`);
  }
  if (earlier !== undefined) {
    const lastYear = data.comparison === "year";
    const label = language === "si" ? (lastYear ? "ගිය වසරේ එම කාලය" : "ඊට පෙර දින 30") :
      language === "ta" ? (lastYear ? "கடந்த ஆண்டின் இதே காலம்" : "அதற்கு முந்தைய 30 நாட்கள்") :
        lastYear ? "Same period last year" : "Previous 30 days";
    lines.push(`${label} · ${period(data.earlierStart, data.earlierEnd, earlier, data.earlierCount)}`);
    const change = num(data.changePercent);
    if (change !== undefined) {
      const diff = language === "si" ? "සාමාන්‍ය මිලේ වෙනස" : language === "ta" ? "சராசரி விலை மாற்றம்" : "Change in average price";
      lines.push(`${diff} · ${change > 0 ? "+" : ""}${change}%`);
    }
  }
  return lines.join("\n\n");
}

function comparisonSentence(data: Record<string, unknown>, language: Language): string | undefined {
  const recent = num(data.recentMean);
  const earlier = num(data.earlierMean);
  const change = num(data.changePercent);
  const unit = text(data.unit) ?? "kg";
  const commodity = text(data.commodity) ?? "This crop";
  const market = text(data.market) ?? "that market";
  if (recent === undefined || earlier === undefined || change === undefined) return undefined;
  const recentCount = num(data.recentCount) ?? 0;
  const earlierCount = num(data.earlierCount) ?? 0;
  const now = formatRupees(recent, unit);
  const then = formatRupees(earlier, unit);
  const latest = num(data.modalPrice);
  const latestText = latest === undefined ? "" : formatRupees(latest, unit);
  const date = text(data.observedDate) ?? "";
  const how = directionLabel(change, language);
  const signed = `${change > 0 ? "+" : ""}${change}%`;
  const comparison = text(data.comparison);
  const source = text(data.source);
  const attribution = source ? ` (${source})` : "";
  if (language === "si") {
    const earlierLabel = comparison === "year" ? "පසුගිය වසරේ එම මාසය" : comparison === "month" ? "පසුගිය මාසය" : "ඊට පෙර කාලය";
    return `${commodity} ${market} ${kind(data.priceType, language)} මිල${attribution}. මෙම කාලයේ සාමාන්‍යය ${now} (නිරීක්ෂණ ${recentCount}). ${earlierLabel} සාමාන්‍යය ${then} (නිරීක්ෂණ ${earlierCount}). වෙනස ${signed}, එනම් ${how}. අවසන් වාර්තාව ${date} දින ${latestText}.`.trim();
  }
  if (language === "ta") {
    const earlierLabel = comparison === "year" ? "கடந்த ஆண்டு இதே மாதம்" : comparison === "month" ? "கடந்த மாதம்" : "அதற்கு முந்தைய காலம்";
    return `${commodity}, ${market}, ${kind(data.priceType, language)} விலை${attribution}. இந்த கால சராசரி ${now} (பதிவுகள் ${recentCount}). ${earlierLabel} சராசரி ${then} (பதிவுகள் ${earlierCount}). மாற்றம் ${signed}, அதாவது ${how}. கடைசி பதிவு ${date} அன்று ${latestText}.`.trim();
  }
  const earlierLabel = comparison === "year" ? "The same month last year" : comparison === "month" ? "Last month" : "The previous window";
  return `${commodity} at ${market}, ${kind(data.priceType, language)}${attribution}. This period averaged ${now} across ${recentCount} observations. ${earlierLabel} averaged ${then} across ${earlierCount} observations. The change is ${signed}, so the price is ${how}. The latest observation is ${latestText} on ${date}.`.trim();
}

function statisticsSentence(data: Record<string, unknown>, language: Language): string | undefined {
  const price = num(data.modalPrice);
  const unit = text(data.unit);
  const commodity = text(data.commodity);
  const market = text(data.market);
  if (price === undefined || !unit || !commodity || !market) return undefined;
  const money = formatRupees(price, unit);
  const date = text(data.observedDate) ?? "";
  const source = text(data.source) ?? "";
  const label = classificationLabel(data.classification, language);
  const count = num(data.sameMonthCount) ?? 0;
  const median = num(data.sameMonthMedian);
  const percentile = num(data.historicalPercentile);
  if (data.classification === "insufficient_history" || median === undefined) {
    if (language === "si") return `${commodity} ${market} මිල ${date} දින ${money} (${source} ${kind(data.priceType, language)}). එම මාසයේ පෙර නිරීක්ෂණ ${count}ක් පමණි. ${label}.`;
    if (language === "ta") return `${commodity}, ${market}, ${date} அன்று ${money} (${source} ${kind(data.priceType, language)}). இதே மாதத்தின் முந்தைய பதிவுகள் ${count} மட்டும். ${label}.`;
    const coverage = count ? `Only ${count} earlier observations exist for that month.` : "There are no earlier observations for that month in this series.";
    return `${commodity} at ${market} was ${money} on ${date} (${source} ${kind(data.priceType, language)}). ${coverage} There is too little history to classify the price.`;
  }
  const typical = formatRupees(median, unit);
  if (language === "si") return `${commodity} ${market} මිල ${date} දින ${money} (${source} ${kind(data.priceType, language)}). එම මාසයේ පෙර නිරීක්ෂණ ${count}ක මධ්‍යනය ${typical}. මෙම මිල ${percentile} වන ප්‍රතිශතකයේය. ${label}.`;
  if (language === "ta") return `${commodity}, ${market}, ${date} அன்று ${money} (${source} ${kind(data.priceType, language)}). இதே மாதத்தின் முந்தைய ${count} பதிவுகளின் இடைநிலை ${typical}. இந்த விலை ${percentile}வது சதவீத நிலையில் உள்ளது. ${label}.`;
  return `${commodity} at ${market} was ${money} on ${date} (${source} ${kind(data.priceType, language)}). Across ${count} earlier observations for that month, the median is ${typical} and this price is at percentile ${percentile}. It is ${label}.`;
}

function isGenericNoData(warning: string): boolean {
  return /no verified price data available/i.test(warning) || /no verified price record/i.test(warning);
}

function missingSentence(record: ToolRecord, language: Language): string {
  const warning = record.envelope.warnings?.[0] ?? "";
  const unknown = /^Unknown market:\s*(.+)$/i.exec(warning);
  const commodity = text(record.args.commodity) ?? "that crop";
  const market = text(record.args.market);
  if (record.envelope.status === "ERROR" || record.envelope.status === "UNAVAILABLE") {
    if (language === "si") return "දැනට මිල වාර්තා ලබාගැනීමට නොහැකියි. නැවත උත්සාහ කරන්න.";
    if (language === "ta") return "இப்போது விலைப் பதிவுகளைப் பெற முடியவில்லை. மீண்டும் முயற்சிக்கவும்.";
    return "I couldn't load the price records. Please try again.";
  }
  if (unknown) {
    const named = unknown[1];
    if (language === "si") return `${named} යනු මිල වාර්තාවල ඇති වෙළඳපොළක් නොවේ. ${commodity} සඳහා එහි තහවුරු මිලක් නැත.`;
    if (language === "ta") return `${named} விலை பதிவுகளில் உள்ள சந்தை அல்ல. ${commodity}க்கு அங்கு உறுதிப்படுத்தப்பட்ட விலை இல்லை.`;
    return `${named} is not a market in the price records. There is no verified ${commodity} price there.`;
  }
  const options = row(record.envelope.data).options;
  if (record.envelope.status === "AMBIGUOUS" && Array.isArray(options)) {
    const labels = options.map((option) => text(row(option).label)).filter((label): label is string => Boolean(label)).slice(0, 8);
    if (language === "si") return `ඒ නමට වාර්තා කිහිපයක් තියෙනවා: ${labels.join(", ")}. එකක් කියන්න.`;
    if (language === "ta") return `அந்தப் பெயருக்கு பல பதிவுகள் உள்ளன: ${labels.join(", ")}. ஒன்றைச் சொல்லுங்கள்.`;
    return `That name matches more than one record: ${labels.join(", ")}. Tell me which one.`;
  }
  // Tool warnings stay English internally. The farmer-facing sentence must match the answer language.
  if (language === "si") {
    if (!warning || isGenericNoData(warning)) {
      return market
        ? `${market} හි ${commodity} සඳහා තහවුරු මිල වාර්තාවක් නැත.`
        : `${commodity} සඳහා තහවුරු මිල වාර්තාවක් නැත.`;
    }
    return `${market ? `${market} හි ` : ""}${commodity} සඳහා මේ කාලයේ තහවුරු මිල වාර්තා ලැබුණේ නැහැ.`;
  }
  if (language === "ta") {
    if (!warning || isGenericNoData(warning)) {
      return market
        ? `${market} சந்தையில் ${commodity}க்கு உறுதிப்படுத்தப்பட்ட விலைப் பதிவு இல்லை.`
        : `${commodity}க்கு உறுதிப்படுத்தப்பட்ட விலைப் பதிவு இல்லை.`;
    }
    return `${market ? `${market} சந்தையில் ` : ""}${commodity}க்கு இந்தக் காலத்தில் உறுதிப்படுத்தப்பட்ட விலைப் பதிவுகள் கிடைக்கவில்லை.`;
  }
  return warning || `No verified price record is available for ${commodity}.`;
}

/** Numbers in the farmer's answer are copied from the tool payload. */
export function spokenPriceAnalysis(records: ToolRecord[], language: Language): string | undefined {
  const record = [...records].reverse().find((item) => PRICE_ANSWER_TOOLS.has(item.name));
  if (!record) return undefined;
  const data = row(record.envelope.data);
  const season = record.name === "compare_periods" ? seasonSentence(data, language) : undefined;
  if (season) return season;
  if (record.envelope.status !== "OK") return missingSentence(record, language);
  if (record.name === "get_market_statistics") return statisticsSentence(data, language);
  if (record.name === "compare_periods") return comparisonSentence(data, language);
  const price = num(data.modalPrice);
  const unit = text(data.unit);
  const commodity = text(data.productName) ?? text(record.args.commodity);
  const market = text(data.marketName) ?? text(record.args.market);
  const date = text(data.observedDate) ?? text(data.date) ?? "";
  if (price === undefined || !unit || !commodity || !market) return missingSentence(record, language);
  const money = formatRupees(price, unit);
  if (language === "si") return `${market} හි ${commodity} මිල ${date} දින ${money}.`;
  if (language === "ta") return `${market} சந்தையில் ${commodity} விலை ${date} அன்று ${money}.`;
  return `${commodity} at ${market} was ${money} on ${date}.`;
}

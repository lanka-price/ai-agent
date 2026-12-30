import type { PublicTask } from "../../api/agent-progress.js";
import { publishAgentTasks } from "../../api/agent-progress.js";
import { sseManager } from "../../api/sse.js";

export function emitProgress(runId: string | undefined, tasks: PublicTask[], event: string, data: Record<string, unknown>): PublicTask[] {
  publishAgentTasks(runId, tasks);
  if (runId) sseManager.broadcast(runId, event, data);
  return tasks;
}

const GOAL: Record<string, { en: string; si: string; ta: string }> = {
  verify_claims: {
    en: "Checking the answer against the records",
    si: "ලැබුණු තොරතුරු මූලාශ්‍ර සමඟ පරීක්ෂා කරමින් පවතී",
    ta: "கிடைத்த தகவல்கள் ஆதாரங்களுடன் சரிபார்க்கப்படுகின்றன",
  },
  analyze_photo: {
    en: "Reading the photo you sent",
    si: "ඔබ එවූ ඡායාරූපය බලමින්",
    ta: "நீங்கள் அனுப்பிய படம் பார்க்கப்படுகிறது",
  },
  get_price_forecast: {
    en: "Checking the price forecast and its reasons",
    si: "මිල ඇස්තමේන්තුව සහ හේතු බලමින් පවතී",
    ta: "விலைக் கணிப்பையும் காரணங்களையும் பார்க்கிறோம்",
  },
  verify_relation: {
    en: "Checking that each relationship comes from one record",
    si: "සෑම සම්බන්ධයක්ම එක් වාර්තාවකින් එනවාද කියා පරීක්ෂා කරමින් පවතී",
    ta: "ஒவ்வொரு தொடர்பும் ஒரே பதிவிலிருந்து வருகிறதா என்று சரிபார்க்கப்படுகிறது",
  },
};

export function toolGoal(name: string, args: Record<string, unknown>, language: "en" | "si" | "ta" = "en"): string {
  const fixed = GOAL[name];
  if (fixed) return fixed[language];
  const commodity = typeof args.commodity === "string" ? args.commodity : "";
  const market = typeof args.market === "string" ? args.market : "";
  const where = [commodity, market].filter(Boolean).join(" at ");
  if (language === "si") {
    if (name === "get_current_price") return where ? `${where} සඳහා නිල මිල බලමින් පවතී` : "නිල මිල බලමින් පවතී";
    if (name === "get_price_history") return where ? `${where} සඳහා පැරණි මිල බලමින් පවතී` : "පැරණි මිල බලමින් පවතී";
    if (name === "compare_periods") return where ? `${where} කාල සංසන්දනය කරමින් පවතී` : "කාල සංසන්දනය කරමින් පවතී";
    if (name === "get_market_statistics") return where ? `${where} මිල අසාමාන්‍යද කියා බලමින් පවතී` : "මිල අසාමාන්‍යද කියා බලමින් පවතී";
    if (name === "resolve_location") return "ස්ථානය හඳුනාගනිමින් පවතී";
    if (name === "get_crop_guidance" || name === "get_crop_calendar" || name === "search_rag") return "නිල වගා තොරතුරු සොයමින් පවතී";
    if (name === "discover_sources" || name === "inspect_source" || name === "inspect_document") return "අදාළ මූලාශ්‍ර පරීක්ෂා කරමින් පවතී";
    if (name === "get_weather_data") return "කාලගුණ වාර්තාව බලමින් පවතී";
    if (name === "read_crop_guide") return "කෘෂිකර්ම දෙපාර්තමේන්තුවේ නිල මාර්ගෝපදේශය කියවමින් පවතී";
    if (name === "investigate_crop_problem") return "බෝගයේ ප්‍රශ්නය ගැන තොරතුරු සොයමින් පවතී";
    if (name === "discover_images") return "පින්තූරයක් සොයමින් පවතී";
    if (name === "ask_farmer") return "ගොවියාගෙන් විමසීමට සූදානම් වෙමින්";
    if (name === "present_answer") return "පිළිතුර සකසමින් පවතී";
  }
  if (language === "ta") {
    if (name === "get_current_price") return where ? `${where} அதிகாரப்பூர்வ விலையைப் பார்க்கிறோம்` : "அதிகாரப்பூர்வ விலையைப் பார்க்கிறோம்";
    if (name === "get_price_history") return where ? `${where} பழைய விலைகளைப் பார்க்கிறோம்` : "பழைய விலைகளைப் பார்க்கிறோம்";
    if (name === "compare_periods") return where ? `${where} கால ஒப்பீடு செய்யப்படுகிறது` : "கால ஒப்பீடு செய்யப்படுகிறது";
    if (name === "get_market_statistics") return where ? `${where} விலை அசாதாரணமா என்று பார்க்கிறோம்` : "விலை அசாதாரணமா என்று பார்க்கிறோம்";
    if (name === "resolve_location") return "இடத்தை அடையாளம் காண்கிறோம்";
    if (name === "get_crop_guidance" || name === "get_crop_calendar" || name === "search_rag") return "அதிகாரப்பூர்வ சாகுபடி குறிப்புகளைத் தேடுகிறோம்";
    if (name === "discover_sources" || name === "inspect_source" || name === "inspect_document") return "பொருத்தமான ஆதாரங்களைப் பார்க்கிறோம்";
    if (name === "get_weather_data") return "வானிலைப் பதிவைப் பார்க்கிறோம்";
    if (name === "read_crop_guide") return "வேளாண்மைத் திணைக்களத்தின் அதிகாரப்பூர்வ வழிகாட்டியைப் படிக்கிறோம்";
    if (name === "investigate_crop_problem") return "பயிர் பிரச்சனை பற்றிய தகவல்களைத் தேடுகிறோம்";
    if (name === "discover_images") return "படம் ஒன்றைத் தேடுகிறோம்";
    if (name === "ask_farmer") return "விவசாயியிடம் கேட்க ஒரு கேள்வியை தயார் செய்கிறோம்";
    if (name === "present_answer") return "பதிலை எழுதுகிறோம்";
  }
  switch (name) {
    case "get_current_price":
      return where ? `Check the official price for ${where}` : "Check the official price";
    case "get_price_history":
      return where ? `Read recorded prices for ${where}` : "Read recorded prices";
    case "compare_markets":
      return `Compare markets for ${commodity || "the crop"}`;
    case "compare_commodities":
      return `Compare crops at ${typeof args.market === "string" ? args.market : "the market"}`;
    case "compare_periods":
      return `Compare two periods for ${where || "the crop"}`;
    case "get_market_statistics":
      return `See if the recorded price is unusual for ${where || "the crop"}`;
    case "get_data_coverage":
      return `See which dates have records for ${commodity || "the crop"}`;
    case "get_weather_data":
      return `Check the weather record for ${typeof args.location === "string" ? args.location : "the place"}`;
    case "resolve_location":
      return `Check the location ${typeof args.query === "string" ? args.query : ""}`.trim();
    case "get_crop_guidance":
      return "Search official guidance";
    case "get_crop_calendar":
      return "Search planting calendar records";
    case "search_rag":
      return "Search official bulletins already on file";
    case "discover_sources":
      return "Find official sources";
    case "inspect_source":
      return "Read one source";
    case "investigate_crop_problem":
      return "Research the crop problem";
    case "read_crop_guide":
      return "Read the official crop guide";
    case "inspect_document":
      return "Read one document";
    case "discover_images":
      return "Find a picture";
    case "ask_farmer":
      return "Preparing a question for the farmer";
    case "present_answer":
      return "Writing the answer";
    case "get_agriculture_lesson_evidence":
      return `Find guidance on ${typeof args.topic === "string" ? args.topic : "this topic"}`;
    default:
      return name;
  }
}

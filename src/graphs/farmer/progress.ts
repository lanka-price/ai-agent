import type { PublicTask } from "../../api/agent-progress.js";
import { publishAgentTasks } from "../../api/agent-progress.js";
import { sseManager } from "../../api/sse.js";

export function emitProgress(runId: string | undefined, tasks: PublicTask[], event: string, data: Record<string, unknown>): PublicTask[] {
  publishAgentTasks(runId, tasks);
  if (runId) sseManager.broadcast(runId, event, data);
  return tasks;
}

export function toolGoal(name: string, args: Record<string, unknown>): string {
  const commodity = typeof args.commodity === "string" ? args.commodity : "";
  const market = typeof args.market === "string" ? args.market : "";
  const where = [commodity, market].filter(Boolean).join(" at ");
  switch (name) {
    case "get_current_price":
      return where ? `Check the official price for ${where}` : "Check the official price";
    case "get_price_history":
      return where ? `Read recorded prices for ${where}` : "Read recorded prices";
    case "compare_markets":
      return `Compare markets for ${commodity || "the crop"}`;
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
      return "Look at the crop problem";
    case "get_agriculture_lesson_evidence":
      return `Find guidance on ${typeof args.topic === "string" ? args.topic : "this topic"}`;
    default:
      return name;
  }
}

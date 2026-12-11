import pino from "pino";
import { config } from "../config/index.js";

export const logger = pino({
  level: config.logLevel,
  redact: {
    paths: [
      "*.apiKey",
      "*.secret",
      "*.authorization",
      "*.password",
      "*.token",
      "headers.authorization",
      "req.headers.authorization",
      "chainOfThought",
      "rawThoughts",
    ],
    censor: "[REDACTED]",
  },
  base: {
    env: config.nodeEnv,
    service: "lanka-price",
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

export interface LogContext {
  requestId?: string;
  userId?: string;
  sessionId?: string;
  graph?: string;
  node?: string;
  tool?: string;
  model?: string;
  durationMs?: number;
  tokenUsage?: number;
  sourceIds?: string[];
  stopReason?: string;
}

export function createGraphLogger(context: LogContext) {
  return logger.child(context);
}

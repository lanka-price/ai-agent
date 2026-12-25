import { z } from "zod";
import { config } from "../../config/index.js";
import { createGraphLogger } from "../../observability/logger.js";
import { getSupabaseServerClient } from "../../infrastructure/database/supabase/client.js";
import {
  deleteAgentSessionMemory,
  deleteStaleAgentSessionMemory,
  readAgentSessionMemory,
  writeAgentSessionMemory,
} from "../../infrastructure/checkpoints/agent-session-memory-repository.js";
import { recallFocus, hasLiveFocus, restoreFocus, snapshotFocus, type ConversationFocus } from "./conversation.js";
import { recallCase, restoreCase, snapshotCase, type ResearchCase } from "./research-case.js";
import { isPriceFacts, type PriceFacts } from "./price-answer.js";
import { FarmerUnderstandingSchema } from "./understanding.js";

const logger = createGraphLogger({ graph: "session-memory" });

/**
 * Durable farmer conversation memory.
 *
 * The conversation focus (conversation.ts) and the research case (research-case.ts) live in
 * process memory with 30/60-minute TTLs. Every deploy restarts this service (see
 * .github/workflows/deploy.yml), so before this module a farmer mid-conversation — "what about
 * Dambulla?", a crop case with a pending question and its tap options — silently lost all context
 * on each release. This module adds read-through/write-through persistence to the
 * agent_session_memory table (docs/sql/72_agent_session_memory.sql) while keeping every existing
 * synchronous call site untouched: the in-memory maps stay the source of truth during a request,
 * hydration seeds them before a turn starts, and persistence runs after the answer is composed.
 *
 * DEGRADATION POLICY (same shape as src/api/distributed-store.ts): before the additive SQL is
 * applied, or during any database outage, the table probe fails once per process lifetime, a
 * warning is logged, and the agent behaves exactly like the previous in-memory-only code. A
 * missing table must never fail a farmer's question, and neither hydration nor persistence is
 * allowed to throw — every entry point here catches its own errors.
 */

/** Rows untouched for two days are deleted by the cleanup cron; the longest payload TTL is 60 minutes. */
const STALE_ROW_MS = 2 * 24 * 60 * 60_000;
const MAX_HYDRATED_SESSIONS = 5_000;

let tableAvailable: boolean | undefined;

/** PostgREST and other clients throw plain objects, which String() renders as "[object Object]". */
function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err).slice(0, 300);
  } catch {
    return String(err);
  }
}

async function isSessionMemoryAvailable(): Promise<boolean> {
  if (tableAvailable !== undefined) return tableAvailable;
  try {
    const { error } = await readProbe();
    tableAvailable = !error;
    if (error) {
      logger.warn({ error: error.message }, "agent_session_memory is unavailable — conversation memory stays in-process. Apply docs/sql/72_agent_session_memory.sql to activate persistence.");
    }
  } catch (err) {
    tableAvailable = false;
    logger.warn({ error: describeError(err) }, "agent_session_memory probe failed — conversation memory stays in-process.");
  }
  return tableAvailable;
}

/** Read-only existence probe; one failed network call per process when the table is missing. */
async function readProbe(): Promise<{ error: { message: string } | null }> {
  const { error } = await getSupabaseServerClient()
    .from("agent_session_memory")
    .select("session_id", { head: true, count: "exact" })
    .limit(1);
  return { error: error ? { message: error.message } : null };
}

/**
 * Sessions already hydrated in this process. A session whose focus is missing here but was
 * already read (or known to have no row) must not hit the database again on every turn.
 */
const hydratedSessions = new Set<string>();

function markHydrated(sessionId: string): void {
  hydratedSessions.add(sessionId);
  if (hydratedSessions.size > MAX_HYDRATED_SESSIONS) {
    const oldest = hydratedSessions.keys().next().value;
    if (oldest !== undefined) hydratedSessions.delete(oldest);
  }
}

/** A persisted observation must satisfy what the rendering path actually reads. */
function validObservation(value: unknown): value is PriceFacts {
  if (!isPriceFacts(value)) return false;
  const row = value as unknown as Record<string, unknown>;
  return typeof row.date === "string" && typeof row.unit === "string" && typeof row.sourceOrganization === "string";
}

/** Validates a stored focus payload; undefined means "not restorable" (absent or corrupt). */
export function parsePersistedFocus(value: unknown): ConversationFocus | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const readText = (key: string): string | undefined => (typeof raw[key] === "string" ? (raw[key] as string) : undefined);
  const focus: ConversationFocus = {};
  const fields = ["commodity", "market", "location", "crop", "task"] as const;
  for (const field of fields) {
    const text = readText(field);
    if (text !== undefined) focus[field] = text;
  }
  if (raw.observation !== undefined && raw.observation !== null) {
    if (!validObservation(raw.observation)) return undefined;
    focus.observation = raw.observation;
  }
  return Object.keys(focus).length > 0 ? focus : undefined;
}

const PersistedCaseSchema = z.object({
  openedAt: z.number(),
  expires: z.number(),
  language: z.enum(["en", "si", "ta"]),
  turns: z.array(z.object({
    who: z.enum(["farmer", "assistant"]),
    text: z.string(),
  })),
  pending: z.object({ question: z.string(), options: z.array(z.string()).min(1) }).optional(),
  questions: z.number(),
  findings: z.array(z.object({
    tool: z.string(),
    args: z.record(z.unknown()),
    content: z.string(),
  })),
  understanding: FarmerUnderstandingSchema.optional(),
});

/** Validates a stored research case; undefined means "not restorable" (absent or corrupt). */
export function parsePersistedCase(value: unknown): ResearchCase | undefined {
  const parsed = PersistedCaseSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** The shape written for one turn, kept next to the parsers so write and read cannot drift apart. */
export interface SessionMemorySnapshot {
  focus: ConversationFocus | null;
  focusExpiresAt: number | null;
  researchCase: ResearchCase | null;
}

/** Serializes the live memory into exactly what the row stores (JSON-safe). */
export function captureSessionMemory(sessionId: string): SessionMemorySnapshot {
  const focusEntry = snapshotFocus(sessionId);
  const researchCase = snapshotCase(sessionId);
  return {
    focus: focusEntry?.focus ?? null,
    focusExpiresAt: focusEntry?.expiresAt ?? null,
    researchCase: researchCase ?? null,
  };
}

/**
 * Loads a session's stored focus and case into process memory before a turn reads them.
 * Skips sessions this process already serves (their memory is at least as fresh as the row).
 * Never throws; on any failure the turn proceeds with whatever in-process memory holds.
 */
export async function hydrateSessionMemory(sessionId?: string): Promise<void> {
  try {
    if (!sessionId || !config.persistentSessionMemoryEnabled) return;
    // A live in-process entry means this process served the previous turn and also holds the case
    // if one exists; a session already hydrated here has no row worth re-reading. recallFocus
    // cannot be the signal: it returns {} (truthy) even for sessions this process never saw.
    if (hasLiveFocus(sessionId) || recallCase(sessionId) || hydratedSessions.has(sessionId)) return;
    // Marked before the await: a concurrent request for the same session proceeds on in-process
    // memory instead of firing a second read — at worst it behaves like the pre-persistence code.
    markHydrated(sessionId);
    if (!(await isSessionMemoryAvailable())) return;
    const record = await readAgentSessionMemory(sessionId);
    if (!record) return;
    const focus = parsePersistedFocus(record.focus);
    // The focus payload carries no expiry of its own, so the row's column is the authority.
    if (focus && record.focusExpiresAt) {
      restoreFocus(sessionId, focus, Date.parse(record.focusExpiresAt));
    }
    // The case carries its own absolute expiry inside the payload.
    const researchCase = parsePersistedCase(record.researchCase);
    if (researchCase) {
      restoreCase(sessionId, researchCase);
    }
  } catch (err) {
    logger.warn({ sessionId, error: describeError(err) }, "Session-memory hydration failed; continuing with in-process memory only.");
  }
}

/**
 * Stores the session's live focus and case after a turn, or deletes the row once a session has
 * nothing left to remember. Never throws; on any failure the conversation simply stays in-process.
 */
export async function persistSessionMemory(sessionId?: string): Promise<void> {
  try {
    if (!sessionId || !config.persistentSessionMemoryEnabled) return;
    if (!(await isSessionMemoryAvailable())) return;
    const snapshot = captureSessionMemory(sessionId);
    if (!snapshot.focus && !snapshot.researchCase) {
      try {
        await deleteAgentSessionMemory(sessionId);
      } catch (err) {
        logger.warn({ sessionId, error: describeError(err) }, "Stale session-memory row could not be deleted; the cleanup cron will remove it.");
      }
      return;
    }
    await writeAgentSessionMemory({
      sessionId,
      focus: snapshot.focus,
      focusExpiresAt: snapshot.focusExpiresAt ? new Date(snapshot.focusExpiresAt).toISOString() : null,
      researchCase: snapshot.researchCase,
      researchCaseExpiresAt: snapshot.researchCase ? new Date(snapshot.researchCase.expires).toISOString() : null,
    });
  } catch (err) {
    logger.warn({ sessionId, error: describeError(err) }, "Session-memory persistence failed; the conversation continues in-process only.");
  }
}

/** Daily Inngest cron entry point: deletes rows untouched for two days. Never throws. */
export async function cleanupExpiredSessionMemory(): Promise<{ deleted: number; reason?: string }> {
  if (!config.persistentSessionMemoryEnabled) return { deleted: 0, reason: "PERSISTENT_SESSION_MEMORY_ENABLED is off" };
  try {
    if (!(await isSessionMemoryAvailable())) return { deleted: 0, reason: "agent_session_memory unavailable" };
    const deleted = await deleteStaleAgentSessionMemory(new Date(Date.now() - STALE_ROW_MS).toISOString());
    if (deleted > 0) logger.info({ deleted }, "Cleaned stale agent session-memory rows");
    return { deleted };
  } catch (err) {
    logger.warn({ error: describeError(err) }, "Session-memory cleanup failed; rows stay until the next run.");
    return { deleted: 0 };
  }
}

/** Test-only: re-probe the table and forget which sessions were hydrated. */
export function resetSessionMemoryForTests(): void {
  tableAvailable = undefined;
  hydratedSessions.clear();
}

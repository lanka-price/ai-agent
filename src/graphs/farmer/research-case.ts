import type { FarmerUnderstanding } from "./understanding.js";

export type AnswerLanguage = "en" | "si" | "ta";

/** A tool result from an earlier turn of the case, in the compact form the model reads. */
export interface CaseFinding {
  tool: string;
  args: Record<string, unknown>;
  /** JSON in the shape of a tool message. */
  content: string;
}

const MAX_FINDINGS = 5;

/** One line of the conversation on a case: something the farmer wrote, a question the assistant asked, or its answer. */
export interface CaseTurn {
  who: "farmer" | "assistant";
  text: string;
}

/**
 * What the assistant knows about the case a farmer is working on. It holds the conversation itself, not
 * slots: the model reads it and decides what is still missing, so a question comes from the context of
 * this farmer's problem. Held in process memory for one instance.
 */
export interface ResearchCase {
  openedAt: number;
  expires: number;
  language: AnswerLanguage;
  turns: CaseTurn[];
  /** The question the assistant asked last and the options it offered, waiting for the farmer's reply. */
  pending?: { question: string; options: string[] };
  /** Questions asked in this case. The assistant stops asking after MAX_CASE_QUESTIONS and answers with what it has. */
  questions: number;
  /**
   * Tool results from earlier turns of this case, as the model saw them. A later turn starts from them
   * instead of reading the same guide entry again.
   */
  findings: CaseFinding[];
  /** The interpretation of the opening message, reused when the reply is only a tapped option. */
  understanding?: FarmerUnderstanding;
}

const SESSION_TTL_MS = 60 * 60_000;
const MAX_SESSIONS = 5_000;
const MAX_TURNS = 10;
const MAX_TURN_CHARS = 600;
const cases = new Map<string, ResearchCase>();

export const MAX_CASE_QUESTIONS = 3;

export function recallCase(sessionId: string | undefined): ResearchCase | undefined {
  if (!sessionId) return undefined;
  const found = cases.get(sessionId);
  if (!found) return undefined;
  if (found.expires <= Date.now()) {
    cases.delete(sessionId);
    return undefined;
  }
  return found;
}

export function isShortMessage(message: string): boolean {
  return message.trim().split(/\s+/).filter(Boolean).length <= 8;
}

/** `fresh` starts a new case in the same session: the farmer moved to another problem. */
export function openCase(
  sessionId: string | undefined, language: AnswerLanguage, understanding?: FarmerUnderstanding, fresh = false,
): ResearchCase | undefined {
  if (!sessionId) return undefined;
  if (fresh) cases.delete(sessionId);
  const existing = recallCase(sessionId);
  if (existing) {
    if (understanding && !existing.pending) existing.understanding = understanding;
    return existing;
  }
  const created: ResearchCase = { openedAt: Date.now(), expires: Date.now() + SESSION_TTL_MS, language, turns: [], questions: 0, findings: [], understanding };
  cases.set(sessionId, created);
  if (cases.size > MAX_SESSIONS) {
    const oldest = cases.keys().next().value;
    if (oldest !== undefined) cases.delete(oldest);
  }
  return created;
}

function addTurn(research: ResearchCase, turn: CaseTurn): void {
  const text = turn.text.trim().slice(0, MAX_TURN_CHARS);
  if (!text) return;
  research.turns = [...research.turns, { ...turn, text }].slice(-MAX_TURNS);
}

export function noteFarmer(research: ResearchCase, text: string): void {
  research.pending = undefined;
  addTurn(research, { who: "farmer", text });
}

export function noteQuestion(research: ResearchCase, question: string, options: string[]): void {
  research.pending = { question, options };
  research.questions += 1;
  addTurn(research, { who: "assistant", text: question });
}

export function noteAnswer(research: ResearchCase, text: string): void {
  research.pending = undefined;
  addTurn(research, { who: "assistant", text });
}

/** Keeps the latest results of a turn. A call made again later replaces its earlier result. */
export function noteFindings(research: ResearchCase, findings: CaseFinding[]): void {
  const merged = [...research.findings.filter((kept) => !findings.some((finding) => finding.tool === kept.tool && JSON.stringify(finding.args) === JSON.stringify(kept.args))), ...findings];
  research.findings = merged.slice(-MAX_FINDINGS);
}

export function keepCase(research: ResearchCase): void {
  research.expires = Date.now() + SESSION_TTL_MS;
}

/** The conversation before the current message, written for the model. */
export function transcript(research: ResearchCase): string {
  if (!research.turns.length) return "";
  const options = research.pending ? ` Options offered: ${research.pending.options.join(" | ")}.` : "";
  return [
    "Conversation so far on this case (oldest first):",
    ...research.turns.map((turn) => `${turn.who === "farmer" ? "Farmer" : "Assistant"}: ${turn.text}`),
    options,
  ].filter(Boolean).join("\n");
}

/** A new question rather than an answer: asked in words, or about a price. */
const NEW_QUESTION = /\b(?:what|which|why|how|when|where|who|whose|is|are|was|were|can|could|should|would|will|do|does|did)\b[^.?!?]*\?|\b(?:price|prices|mila|cost|rate)\b|මොන|කුමන|ඇයි|කොහොම|කීයට|කවද|මන්ද|ඕනෑද|පුළුවන්ද|මිල|என்ன|எந்த|ஏன்|எப்படி|எப்போது|எங்கே|வேண்டுமா|முடியுமா|விலை|\brs\.?\s?\d/iu;

/**
 * A reply that only answers the question asked: a tapped option or a few typed words that are not a new
 * question. The model still sees the whole conversation, so a short addition to the case is carried too.
 */
export function answersPendingQuestion(research: ResearchCase | undefined, message: string): boolean {
  if (!research?.pending) return false;
  if (NEW_QUESTION.test(message)) return false;
  const normal = (value: string) => value.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (research.pending.options.some((option) => normal(option) === normal(message))) return true;
  return isShortMessage(message);
}

export function clearCasesForTests(): void {
  cases.clear();
}

/**
 * Durable-memory support (see src/graphs/farmer/session-memory.ts): a detached copy of the live
 * case, or undefined when absent/expired. ResearchCase already carries its own absolute expiry.
 */
export function snapshotCase(sessionId: string | undefined): ResearchCase | undefined {
  const found = recallCase(sessionId);
  if (!found) return undefined;
  return {
    ...found,
    turns: found.turns.map((turn) => ({ ...turn })),
    findings: found.findings.map((finding) => ({ ...finding, args: { ...finding.args } })),
    pending: found.pending ? { question: found.pending.question, options: [...found.pending.options] } : undefined,
    understanding: found.understanding ? { ...found.understanding } : undefined,
  };
}

/** Restores a case loaded from the durable store, keeping its own absolute expiry. */
export function restoreCase(sessionId: string, restored: ResearchCase): void {
  if (restored.expires <= Date.now()) return;
  cases.set(sessionId, restored);
  if (cases.size > MAX_SESSIONS) {
    const oldest = cases.keys().next().value;
    if (oldest !== undefined) cases.delete(oldest);
  }
}

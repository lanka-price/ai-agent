export interface SanitizedInput {
  cleanText: string;
  isSuspicious: boolean;
  flaggedPatterns: string[];
}

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior)\s+instructions/i,
  /you\s+are\s+now\s+a/i,
  /system\s+prompt/i,
  /developer\s+mode/i,
  /jailbreak/i,
  /assistant:\s*["']?/i,
  /\{\{\s*system\s*\}\}/i,
  /<script[\s\S]*?>[\s\S]*?<\/script>/gi,
  /javascript:/i,
  /data:text\/html/i,
  /onload\s*=/i,
  /onerror\s*=/i,
];

export function sanitizeUserInput(input: string, maxLength: number = 2000): SanitizedInput {
  if (!input || typeof input !== "string") {
    return { cleanText: "", isSuspicious: false, flaggedPatterns: [] };
  }

  // Truncate to maximum permissible length
  let text = input.trim().slice(0, maxLength);

  const flaggedPatterns: string[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      flaggedPatterns.push(pattern.toString());
    }
  }

  // Strip null bytes and control chars (except standard newlines/tabs)
  text = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");

  // Escape basic HTML tag delimiters in raw user message to prevent injection
  text = text.replace(/</g, "&lt;").replace(/>/g, "&gt;");

  return {
    cleanText: text,
    isSuspicious: flaggedPatterns.length > 0,
    flaggedPatterns,
  };
}

export function sanitizeWebContent(content: string, maxCharacters: number = 50000): string {
  if (!content || typeof content !== "string") return "";

  let cleaned = content.trim().slice(0, maxCharacters);

  // Neutralize markdown or system instruction override tokens in retrieved documents
  cleaned = cleaned.replace(/(system:|assistant:|human:|instruction:)/gi, "[$1]");

  // Neutralize common delimiters that mimic LLM prompts
  cleaned = cleaned.replace(/```(system|instruction)/gi, "```text");

  return cleaned;
}

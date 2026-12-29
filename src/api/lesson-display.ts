import { shreeToUnicode } from "../ingestion/parsers/shree-tamil.js";
import type { AgriLanguage } from "../ingestion/types.js";

const GLOSSARY = /පාරිභාෂික\s*ශබ්ද|கலைச்\s*சொற்கள்|\bGlossary\b/i;
const REAL_START = /මෙම (?:පාඩම|ඒකකය)|இந்த அத்தியாய|(?:^|\n)\s*0?\d{1,2}(?:[.)]|\s)/;

/** Lesson text as the farmer should see it. Corpus rows stay unchanged. */
export function displayLessonText(content: string, language?: AgriLanguage): string {
  return language === "ta" ? shreeToUnicode(content) : content;
}

/** Drop a leading previous-chapter glossary so a lesson opens on its own heading. */
export function stripLeadingGlossary(content: string): string {
  const head = content.slice(0, 240);
  if (!GLOSSARY.test(head)) return content;
  const match = REAL_START.exec(content);
  if (!match || match.index === undefined) return "";
  const at = match.index + (match[0].startsWith("\n") ? 1 : 0);
  return content.slice(at).trim();
}

export function displayLessonChunks(
  chunks: Array<{ content: string; source_url: string }>,
  language?: AgriLanguage,
): Array<{ content: string; source_url: string }> {
  const shown = chunks.map((chunk) => ({ ...chunk, content: displayLessonText(chunk.content, language) }));
  while (shown.length) {
    const stripped = stripLeadingGlossary(shown[0].content);
    if (stripped) {
      shown[0] = { ...shown[0], content: stripped };
      break;
    }
    shown.shift();
  }
  return shown;
}

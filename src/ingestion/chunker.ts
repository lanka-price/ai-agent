import type { Section } from "./types.js";

export interface ChunkOptions {
  /** Short sections are merged with the next one until a block reaches this size. */
  minChars?: number;
  /** Hard upper bound for a chunk, heading line included. */
  maxChars?: number;
  /** Text carried from the end of one chunk into the next within the same section. */
  overlapChars?: number;
}

export interface Chunk {
  index: number;
  content: string;
  heading?: string;
  pages: number[];
  sectionIndexes: number[];
}

interface Block {
  heading?: string;
  text: string;
  pages: number[];
  sectionIndexes: number[];
}

const SENTENCE_END = /(?<=[.!?।።](?:["'”’)\]]*))\s+/u;

export function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u00A0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface Unit { text: string; paragraphStart: boolean }

function units(text: string, max: number): Unit[] {
  const result: Unit[] = [];
  for (const paragraph of text.split(/\n+/)) {
    let first = true;
    const push = (value: string) => {
      result.push({ text: value, paragraphStart: first });
      first = false;
    };
    for (const sentence of paragraph.split(SENTENCE_END)) {
      let rest = sentence.trim();
      while (rest.length > max) {
        const cut = rest.lastIndexOf(" ", max);
        const at = cut > max * 0.5 ? cut : max;
        push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
      }
      if (rest) push(rest);
    }
  }
  return result;
}

/** Splits text into sentences, then cuts any sentence longer than max at word boundaries. */
export function sentenceUnits(text: string, max: number): string[] {
  return units(text, max).map((unit) => unit.text);
}

/** The last `size` characters of a chunk, starting at a sentence or word boundary. */
function overlapTail(text: string, size: number): string {
  if (size <= 0 || text.length <= size) return "";
  const tail = text.slice(-size);
  const sentence = tail.search(/[.!?।\n]\s*\S/u);
  if (sentence >= 0 && sentence < tail.length - 20) return tail.slice(sentence + 1).trim();
  const space = tail.indexOf(" ");
  return (space >= 0 ? tail.slice(space + 1) : tail).trim();
}

function mergeShortSections(sections: Section[], minChars: number, maxChars: number): Block[] {
  const blocks: Block[] = [];
  sections.forEach((section, sectionIndex) => {
    const text = normalizeText(section.text);
    if (!text) return;
    const heading = section.heading ? normalizeText(section.heading).replace(/\n/g, " ") : undefined;
    const last = blocks[blocks.length - 1];
    const asText = heading ? `${heading}\n${text}` : text;
    const lastSize = last ? (last.heading ? last.heading.length + 1 : 0) + last.text.length : 0;
    if (last && lastSize < minChars && lastSize + asText.length + 2 <= maxChars) {
      last.text = `${last.text}\n\n${asText}`;
      if (section.page && !last.pages.includes(section.page)) last.pages.push(section.page);
      last.sectionIndexes.push(sectionIndex);
      return;
    }
    blocks.push({ heading, text, pages: section.page ? [section.page] : [], sectionIndexes: [sectionIndex] });
  });
  return blocks;
}

/**
 * Structure first: a chunk never spans two sections unless both were too short to stand alone.
 * Inside a section, whole sentences are packed up to maxChars and the next chunk repeats the tail.
 */
export function chunkSections(sections: Section[], options: ChunkOptions = {}): Chunk[] {
  const minChars = options.minChars ?? 500;
  const maxChars = options.maxChars ?? 800;
  const overlapChars = options.overlapChars ?? 100;
  const chunks: Chunk[] = [];
  for (const block of mergeShortSections(sections, minChars, maxChars)) {
    const prefix = block.heading ? `${block.heading.slice(0, 160)}\n` : "";
    const budget = maxChars - prefix.length;
    const pieces = units(block.text, Math.max(budget - overlapChars - 1, 120));
    let body = "";
    const emit = () => {
      if (!body.trim()) return;
      chunks.push({ index: chunks.length, content: `${prefix}${body.trim()}`, heading: block.heading, pages: [...block.pages], sectionIndexes: [...block.sectionIndexes] });
    };
    for (const { text: unit, paragraphStart } of pieces) {
      const joined = body ? `${body}${paragraphStart ? "\n" : " "}${unit}` : unit;
      if (joined.length <= budget) {
        body = joined;
        continue;
      }
      emit();
      const tail = overlapTail(body, overlapChars);
      body = tail && tail.length + unit.length + 1 <= budget ? `${tail} ${unit}` : unit;
    }
    emit();
  }
  return chunks;
}

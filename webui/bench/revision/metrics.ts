// Measures for the phase-2 revision bench: how much of the phase-1 text a revision kept
// (numbers and codes, bold terms, headings, long technical words, length) and how many
// repeated sentences are left. Pure functions: bench.ts reads the files and calls Gemini.

import { SEAM_WINDOW_CHARS, buildRevisionSections, chunkSeams, joinChunkTexts } from '../../src/web/pipeline/text';

/** Lowercase, letters and digits only, single spaces: robust to markup and punctuation changes. */
export function normalizeWords(text: string): string {
  return (text ?? '')
    // NFKC: a subscript or superscript digit (CCl₄, m²) counts as the digit.
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Markdown without heading marks, bold/italic markers, list bullets and table pipes. The same
 * formula written CCl4, CCl₄ or $CCl_4$ reads as CCl4: a revision that changes the notation has
 * not lost it.
 */
export function plainText(md: string): string {
  return (md ?? '')
    .normalize('NFKC')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+●○■]|\d+[.)])\s+/gm, '')
    .replace(/\*\*|__/g, '')
    .replace(/[$_^{}]/g, '')
    .replace(/\|/g, ' ');
}

/** Numbers and codes with a digit (37, 7,4, 10%, CD4, IL-6, O2), with "," read as ".". */
export function numberTokens(md: string): Set<string> {
  const out = new Set<string>();
  for (const match of plainText(md).matchAll(/[\p{L}\p{N}]+(?:[-–/.,][\p{L}\p{N}]+)*/gu)) {
    const token = match[0];
    if (/\p{N}/u.test(token)) out.add(token.toLowerCase().replace(/,/g, '.').replace(/–/g, '-'));
  }
  return out;
}

/** Distinct bold terms (`**term**`), normalized; very short or sentence-long spans are skipped. */
export function boldTerms(md: string): Set<string> {
  const out = new Set<string>();
  for (const match of (md ?? '').matchAll(/\*\*(.+?)\*\*/g)) {
    const term = normalizeWords(match[1]);
    if (term.length >= 3 && term.length <= 80) out.add(term);
  }
  return out;
}

/** Distinct heading texts (any level), normalized. */
export function headings(md: string): Set<string> {
  const out = new Set<string>();
  for (const match of (md ?? '').matchAll(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const text = normalizeWords(match[1]);
    if (text) out.add(text);
  }
  return out;
}

export const LONG_WORD_MIN = 10;

/** Distinct words of at least LONG_WORD_MIN letters: a proxy for the technical vocabulary. */
export function longWords(md: string): Set<string> {
  const out = new Set<string>();
  for (const word of normalizeWords(plainText(md)).split(' ')) {
    if (word.length >= LONG_WORD_MIN && /^\p{L}+$/u.test(word)) out.add(word);
  }
  return out;
}

export interface Recall {
  total: number;
  kept: number;
  lost: string[];
}

/** Items of `source` still found by `found`; lost items keep the source order. */
export function recall(source: Set<string>, found: (item: string) => boolean): Recall {
  const lost = [...source].filter(item => !found(item));
  return { total: source.size, kept: source.size - lost.length, lost };
}

export const ratio = (kept: number, total: number): number => (total ? kept / total : 1);

export interface RepeatedSentences {
  /** Sentences of at least MIN_SENTENCE_WORDS words. */
  sentences: number;
  /** Sentences that repeat an earlier one (shared word trigrams >= REPEAT_CONTAINMENT). */
  repeated: number;
  examples: Array<[earlier: string, later: string]>;
}

export const MIN_SENTENCE_WORDS = 10;
export const REPEAT_CONTAINMENT = 0.6;

function sentenceList(md: string): string[] {
  const out: string[] = [];
  for (const line of plainText(md).split(/\n+/)) {
    for (const sentence of line.split(/(?<=[.!?;])\s+/)) {
      const trimmed = sentence.trim();
      if (normalizeWords(trimmed).split(' ').length >= MIN_SENTENCE_WORDS) out.push(trimmed);
    }
  }
  return out;
}

function trigrams(sentence: string): Set<string> {
  const words = normalizeWords(sentence).split(' ');
  const out = new Set<string>();
  for (let i = 0; i + 3 <= words.length; i += 1) out.add(words.slice(i, i + 3).join(' '));
  return out;
}

/**
 * Near-duplicate sentences: a sentence counts as repeated when at least REPEAT_CONTAINMENT of the
 * smaller trigram set is shared with an earlier sentence. Catches seam copies and light
 * rewordings, not full paraphrases, so it is a lower bound.
 */
export function repeatedSentences(md: string, maxExamples = 5): RepeatedSentences {
  const list = sentenceList(md);
  const sets = list.map(trigrams);
  const index = new Map<string, number[]>();
  const examples: Array<[string, string]> = [];
  let repeated = 0;
  sets.forEach((set, j) => {
    const shared = new Map<number, number>();
    for (const gram of set) for (const i of index.get(gram) ?? []) shared.set(i, (shared.get(i) ?? 0) + 1);
    let match = -1;
    for (const [i, count] of shared) {
      if (count / Math.max(1, Math.min(set.size, sets[i].size)) >= REPEAT_CONTAINMENT) {
        match = i;
        break;
      }
    }
    if (match >= 0) {
      repeated += 1;
      if (examples.length < maxExamples) examples.push([list[match], list[j]]);
    }
    for (const gram of set) {
      const posting = index.get(gram);
      if (posting) posting.push(j);
      else index.set(gram, [j]);
    }
  });
  return { sentences: list.length, repeated, examples };
}

export interface DetailMeasure {
  inputChars: number;
  outputChars: number;
  numbers: Recall;
  bold: Recall;
  headings: Recall;
  words: Recall;
  repeatedIn: RepeatedSentences;
  repeatedOut: RepeatedSentences;
}

/**
 * Compares a whole revised lecture with its phase-1 text. Lecture-level, so content moved across
 * sections still counts as kept. Bold terms count as kept when their words are still in the
 * text, bold or not; headings only when they are still headings.
 */
export function measure(input: string, output: string): DetailMeasure {
  const outWords = ` ${normalizeWords(plainText(output))} `;
  const outNumbers = numberTokens(output);
  const outHeadings = headings(output);
  const outLong = longWords(output);
  return {
    inputChars: input.length,
    outputChars: output.length,
    numbers: recall(numberTokens(input), item => outNumbers.has(item)),
    bold: recall(boldTerms(input), item => outWords.includes(` ${item} `)),
    headings: recall(headings(input), item => outHeadings.has(item)),
    words: recall(longWords(input), item => outLong.has(item)),
    repeatedIn: repeatedSentences(input),
    repeatedOut: repeatedSentences(output),
  };
}

/** The text phase 2 splits, built exactly like run.ts phase2(). */
/** The phase-2 text the app revises (run.ts joins the chunks the same way). */
export const phase2Input = joinChunkTexts;

/** Characters around a seam where its overlap repeats usually sit: the app's own window. */
export const SEAM_WINDOW = SEAM_WINDOW_CHARS;

export interface SectionPlan {
  sections: string[];
  /** Offsets in phase2Input() where chunk k+1 starts. */
  seams: number[];
  /** Offsets where section k+1 starts. */
  boundaries: number[];
  /** Seams with a section boundary within SEAM_WINDOW: their repeats go to two separate revisions. */
  splitSeams: number[];
}

export function sectionPlan(chunks: string[], limit: number): SectionPlan {
  const sections = buildRevisionSections(chunks, limit);
  const seams = chunkSeams(chunks);
  const boundaries: number[] = [];
  let offset = 0;
  sections.forEach((section, k) => {
    offset += section.length;
    if (k < sections.length - 1) boundaries.push(offset);
  });
  const splitSeams = seams.filter(seam => boundaries.some(b => Math.abs(b - seam) <= SEAM_WINDOW));
  return { sections, seams, boundaries, splitSeams };
}

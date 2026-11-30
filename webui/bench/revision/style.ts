// Language measures for a phase-1 text: how long and how "bureaucratic" its sentences are.
// Used to compare models and the plain-language rule of the phase-1 prompt. Pure functions.

export interface StyleStats {
  words: number;
  /** Mean words per prose sentence (headings, list items and table rows left out). */
  sentenceWords: number;
  /** Share of prose sentences over 35 words: the ones to read twice. */
  longSentenceShare: number;
  /** Nouns in -zione/-zioni per 1000 words: abstract, nominal style. */
  nominalPer1k: number;
  /** Bureaucratic formulas per 1000 words ("si articola", "finalizzato a", "nell'ambito di"...). */
  formulaPer1k: number;
  /** Share of non-empty lines that are list items. */
  listShare: number;
  tableRows: number;
}

const LONG_SENTENCE = 35;
const FORMULAS = /\b(si articol\w+|finalizzat\w+ a|nell'ambito d\w*|in ambito|al fine di|si configura|si caratterizza|rappresenta(?:no)? un\w*|costituisc\w+|risulta(?:no)? essere|in virtù d\w*|mediante|deputat\w+ a)\b/giu;

export function styleStats(md: string): StyleStats {
  const lines = (md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const filled = lines.filter(line => line.trim());
  const isList = (line: string) => /^\s*([-*+•●○]|\d+[.)])\s/.test(line);
  const prose = filled.filter(line => !/^\s*(#|\|)/.test(line) && !isList(line)).join(' ').replace(/\*\*|__|\*/g, '');
  const sentences = prose
    .split(/(?<=[.!?])\s+(?=[A-ZÀ-Ý])/u)
    .map(s => s.split(/\s+/).filter(Boolean).length)
    .filter(n => n > 3);
  const text = (md ?? '').replace(/[#*|_>$]/g, ' ');
  const words = (text.match(/\p{L}+/gu) ?? []).length;
  const per1k = (count: number) => (words ? (count * 1000) / words : 0);
  return {
    words,
    sentenceWords: sentences.length ? sentences.reduce((a, b) => a + b, 0) / sentences.length : 0,
    longSentenceShare: sentences.length ? sentences.filter(n => n > LONG_SENTENCE).length / sentences.length : 0,
    nominalPer1k: per1k((text.match(/\p{L}+zion[ei]\b/giu) ?? []).length),
    formulaPer1k: per1k((text.match(FORMULAS) ?? []).length),
    listShare: filled.length ? filled.filter(isList).length / filled.length : 0,
    tableRows: filled.filter(line => /^\s*\|/.test(line)).length,
  };
}

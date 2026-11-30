// Measures for the phase-1 bench: how many details of a reference transcription (15-minute
// chunks) a transcription made with other chunk lengths still has, overall, by window of the
// lecture and by position inside its own chunks. Pure functions: phase1.ts reads the files.

import { boldTerms, longWords, normalizeWords, numberTokens, plainText, recall, type Recall } from './metrics';

/** One chunk of a cut: where it starts in the audio and how long it lasts, in seconds. */
export interface PlanChunk {
  startSec: number;
  durationSec: number;
}

export type DetailKind = 'numero' | 'grassetto' | 'parola';
export const DETAIL_KINDS: DetailKind[] = ['numero', 'grassetto', 'parola'];

/** A distinct detail of the reference, at the audio time where it first appears. */
export interface TimedItem {
  kind: DetailKind;
  item: string;
  sec: number;
}

/**
 * Distinct details of a transcription (numbers and codes, bold terms, words of 10+ letters, the
 * same items as the phase-2 metrics), each with an estimated audio time: its line's middle, read
 * as a share of the chunk's text, placed on the chunk's span. The text is not spoken at an even
 * pace, so the time is approximate, but good enough to tell the start of a chunk from its end.
 */
export function timedItems(chunks: readonly string[], plan: readonly PlanChunk[]): TimedItem[] {
  const seen = new Set<string>();
  const out: TimedItem[] = [];
  chunks.forEach((text, j) => {
    const span = plan[j];
    if (!span) return;
    let offset = 0;
    for (const line of text.split('\n')) {
      const share = text.length ? (offset + line.length / 2) / text.length : 0;
      const sec = span.startSec + share * span.durationSec;
      offset += line.length + 1;
      const add = (kind: DetailKind, items: Set<string>) => {
        for (const item of items) {
          const key = `${kind}:${item}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ kind, item, sec });
        }
      };
      add('numero', numberTokens(line));
      add('grassetto', boldTerms(line));
      add('parola', longWords(line));
    }
  });
  return out;
}

/**
 * Whether a detail is still in a text, with the phase-2 rules: numbers and long words as tokens,
 * bold terms as words, bold or not.
 */
export function presenceIn(text: string): (item: TimedItem) => boolean {
  const numbers = numberTokens(text);
  const words = longWords(text);
  const all = ` ${normalizeWords(plainText(text))} `;
  return ({ kind, item }) => (kind === 'numero' ? numbers.has(item) : kind === 'parola' ? words.has(item) : all.includes(` ${item} `));
}

/**
 * The chunk an audio time falls in, and how far into it (0 = start, 1 = end). Chunks overlap by
 * a minute: a time in the overlap goes to the later chunk, so it counts as that chunk's start.
 */
export function chunkPosition(sec: number, plan: readonly PlanChunk[]): { chunk: number; rel: number } {
  let chunk = 0;
  plan.forEach((span, i) => {
    if (span.startSec <= sec) chunk = i;
  });
  const span = plan[chunk];
  const rel = span && span.durationSec > 0 ? Math.min(1, Math.max(0, (sec - span.startSec) / span.durationSec)) : 0;
  return { chunk, rel };
}

const recallOf = (items: readonly TimedItem[], has: (item: TimedItem) => boolean): Recall =>
  recall(new Set(items.map(item => `${item.kind}:${item.item}`)), key => {
    const [kind, ...rest] = key.split(':');
    return has({ kind: kind as DetailKind, item: rest.join(':'), sec: 0 });
  });

export function recallByKind(items: readonly TimedItem[], has: (item: TimedItem) => boolean): Record<DetailKind, Recall> {
  const out = {} as Record<DetailKind, Recall>;
  for (const kind of DETAIL_KINDS) out[kind] = recallOf(items.filter(item => item.kind === kind), has);
  return out;
}

export const THIRDS = ['inizio', 'metà', 'fine'] as const;

/**
 * Details kept, by where they fall inside the chunks of `plan` (the transcription being
 * measured): first, middle or last third. A drop in the last third of long chunks only is what
 * a too long chunk looks like.
 */
export function recallByThird(items: readonly TimedItem[], plan: readonly PlanChunk[], has: (item: TimedItem) => boolean): Recall[] {
  const buckets: TimedItem[][] = THIRDS.map(() => []);
  for (const item of items) buckets[Math.min(2, Math.floor(chunkPosition(item.sec, plan).rel * 3))].push(item);
  return buckets.map(bucket => recallOf(bucket, has));
}

/** Details kept, by window of the lecture: the chunks of `windows` (the reference's cut). */
export function recallByWindow(items: readonly TimedItem[], windows: readonly PlanChunk[], has: (item: TimedItem) => boolean): Recall[] {
  const buckets: TimedItem[][] = windows.map(() => []);
  for (const item of items) buckets[chunkPosition(item.sec, windows).chunk].push(item);
  return buckets.map(bucket => recallOf(bucket, has));
}

/** "37:05" */
export function clock(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

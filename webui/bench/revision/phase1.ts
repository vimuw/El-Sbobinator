// Phase-1 bench (commands fase1-*, dispatched by bench.ts): how long the transcription chunks can
// be before detail drops. It cuts a lecture's audio with the app's own chunker (chunkAudio, 60 s
// overlap), encodes each chunk to Opus 24 kbps mono like the app (ffmpeg here, WebCodecs in the
// browser), transcribes the chunks in order with the app's phase-1 request (PROMPT_SISTEMA,
// buildChunkPrompt with the previous chunk's last 2000 characters, the model's temperature) and
// compares every chunk length with the 15-minute transcription. See README.md.
//
// A variant can also use a model the app doesn't offer (BENCH_ONLY_MODELS) or drop the previous
// chunk's tail (--no-tail), which is what independent chunks sent in parallel would look like: then
// --parallel sends several chunks at once, paced by the model's per-minute limit.

import { spawn } from 'node:child_process';
import { existsSync, openAsBlob } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import {
  PROFILE_DEFAULT_MODEL,
  PROFILE_MODEL_OPTIONS,
  PROMPT_SISTEMA,
  buildChunkPrompt,
  profileModel,
  type ProfileModelOption as ModelOption,
} from '../../src/generationProfile';
import { chunkAudio } from '../../src/web/chunker';
import { OPUS_BITRATE, OPUS_MIME } from '../../src/web/chunker/opus';
import { GEMINI_BASE, GeminiClient, GeminiHttpError, type GenerateResult, type Part } from '../../src/web/pipeline/gemini';
import { errorText, isInvalidKey } from '../../src/web/pipeline/retry';
import { PIPELINE_DEFAULTS } from '../../src/web/pipeline/run';
import { detectDegenerateOutput, joinChunkTexts } from '../../src/web/pipeline/text';
import { apiKeys, list, mib, opt, pad3, pct, sha256, sleep, slugify, type Options } from './cli';
import { ratio, repeatedSentences, type Recall } from './metrics';
import {
  DETAIL_KINDS,
  THIRDS,
  clock,
  presenceIn,
  recallByKind,
  recallByThird,
  recallByWindow,
  timedItems,
  type PlanChunk,
  type TimedItem,
} from './phase1Metrics';

export const PHASE1_COMMANDS = ['fase1-prepare', 'fase1-plan', 'fase1-run', 'fase1-report'];

const DEFAULT_MINUTES = '15,20,30';
const DEFAULT_RUNS = '1';
/** Free-tier requests per minute of the app's Flash models (apiUsage.ts RPM_LIMIT). */
const PROFILE_RPM = 5;

/**
 * Models the bench may send although the app doesn't offer them, with their free-tier requests per
 * minute (the user's AI Studio limits, 2026-12-02: Flash-Lite 15 per minute, 500 per day). They
 * take the default option's settings (temperature, no thinking budget), so only the model changes.
 */
export const BENCH_ONLY_MODELS: Readonly<Record<string, { rpm: number }>> = {
  'gemini-3.5-flash-lite': { rpm: 15 },
};

export const PHASE1_HELP = `Banco della fase 1 (durata dei blocchi e modello), cartella .bench/phase1

  fase1-prepare  taglia e codifica l'audio di una lezione (--audio <file> [--title "..."] [--ffmpeg <percorso>]); nessuna richiesta
  fase1-plan     blocchi, dimensioni e richieste per ogni durata (nessuna chiamata)
  fase1-run      trascrive i blocchi mancanti (--yes per inviarli davvero, --base <url> per un finto Gemini)
                   --model <id>   --runs ${DEFAULT_RUNS}   modello e ripetizioni (anche per fase1-plan)
                   --no-tail      ogni blocco senza la coda del precedente, come blocchi mandati in parallelo
                   --parallel N   con --no-tail, fino a N blocchi in contemporanea (default 1)
                   --gap S        secondi tra due invii (default: 60 / richieste al minuto del modello, + 1)
  fase1-report   confronta ogni trascrizione salvata (ogni modello e ripetizione) con il riferimento e scrive report.md
                   --ref 15 --ref-model ${PROFILE_DEFAULT_MODEL}   il riferimento (sempre con la coda, come l'app)

Opzioni comuni: --minutes ${DEFAULT_MINUTES}  --only slug,slug  --dir <cartella>
Modelli: ${[...PROFILE_MODEL_OPTIONS.map(o => o.id), ...Object.keys(BENCH_ONLY_MODELS)].join(', ')}`;

/** The model with this exact id: a profile option, or a bench-only model with the default option's settings. */
export function benchModel(id: string): ModelOption {
  const cleaned = id.trim();
  if (!cleaned) return profileModel('');
  const own = PROFILE_MODEL_OPTIONS.find(option => option.id === cleaned);
  if (own) return own;
  if (BENCH_ONLY_MODELS[cleaned]) return { ...profileModel(''), id: cleaned, label: cleaned, summary: '', is_default: false };
  // profileModel would quietly send the default model instead.
  throw new Error(`Modello sconosciuto: ${cleaned}. Modelli: ${[...PROFILE_MODEL_OPTIONS.map(o => o.id), ...Object.keys(BENCH_ONLY_MODELS)].join(', ')}`);
}

/** Seconds between two requests that keep within the model's per-minute limit. */
export const defaultGapSec = (model: ModelOption) => Math.ceil(60 / (BENCH_ONLY_MODELS[model.id]?.rpm ?? PROFILE_RPM)) + 1;

/** How a transcription is made: the model, and whether each chunk gets the previous chunk's tail (the app) or not. */
export interface Variant {
  model: ModelOption;
  tail: boolean;
}

const NO_TAIL_SUFFIX = '--senza-coda';

/** The results folder of a variant, under M<minutes>: the model id, as before, for the app's way. */
export const variantFolder = (variant: Variant) => (variant.tail ? variant.model.id : `${variant.model.id}${NO_TAIL_SUFFIX}`);

/** The variant saved in a results folder, null for a folder that isn't one (audio, unknown model). */
export function variantOfFolder(name: string): Variant | null {
  const tail = !name.endsWith(NO_TAIL_SUFFIX);
  const id = tail ? name : name.slice(0, -NO_TAIL_SUFFIX.length);
  if (!PROFILE_MODEL_OPTIONS.some(option => option.id === id) && !BENCH_ONLY_MODELS[id]) return null;
  return { model: benchModel(id), tail };
}

export const variantLabel = (variant: Variant, minutes: number) => `${minutes} min ${variant.model.id.replace(/^gemini-/, '')}${variant.tail ? '' : ' senza coda'}`;

/** The phase-1 prompt for a chunk (run.ts phase1 + transcribe); without the tail, every chunk is asked like the first. */
export const promptFor = (variant: Variant, previous: string | undefined) =>
  buildChunkPrompt(variant.tail && previous ? previous.slice(-PIPELINE_DEFAULTS.prevMemoryChars) : '');

interface SourceMeta {
  title: string;
  audio: string;
  bytes: number;
  mtimeMs: number;
  durationSec: number;
  description: string;
}

interface PlanEntry extends PlanChunk {
  /** Opus file size and hash: a re-encoded chunk makes the saved answers stale. */
  bytes: number;
  sha256: string;
}

interface PlanFile {
  minutes: number;
  chunkSec: number;
  stepSec: number;
  source: { bytes: number; mtimeMs: number };
  chunks: PlanEntry[];
}

interface ChunkRecord {
  status: 'ok' | 'truncated' | 'failed';
  finishReason?: string;
  /** sha256 of everything that shapes the request: model, prompts, previous tail, audio, settings. */
  requestHash: string;
  mode?: 'inline' | 'upload';
  outputChars?: number;
  outputTokens?: number;
  thoughtsTokens?: number;
  /** Requests sent for this chunk, a regeneration after an invalid output included. */
  requests?: number;
  regenerated?: string;
  /**
   * Request time: from each answered send to its answer, summed over the chunk's requests, so a
   * regeneration adds its own request but not the --gap wait before it. Pacing, the parallel queue,
   * per-minute waits and retries are left out. Records saved before `queuedMs` existed timed the
   * whole wait instead: the report gives them no response time. A failed record keeps the time from
   * its first answered send (or from its turn) to the failure.
   */
  ms?: number;
  /** The rest of the chunk's time, from its turn to its last answer: pacing, queue, per-minute waits, retries. */
  queuedMs?: number;
  error?: string;
  at: string;
}

interface Lecture {
  slug: string;
  source: SourceMeta;
  plans: Map<number, PlanFile>;
}

interface Settings {
  minutes: number[];
  runs: number;
  variant: Variant;
  gapSec: number;
  parallel: number;
}

const minutesOf = (options: Options) => list(opt(options, 'minutes', DEFAULT_MINUTES)).map(item => {
  const n = Number(item);
  if (!Number.isInteger(n) || n < 2 || n > 60) throw new Error(`Durata non valida: ${item} (minuti interi da 2 a 60)`);
  return n;
}).sort((a, b) => a - b);

/**
 * The model id given to --<name>. The shared parser stores a flag with no value (last, or followed by
 * another flag) as `true`: refused here, or `opt` would fall back and send the default model in silence.
 */
const modelOpt = (options: Options, name: string, fallback: string) => {
  if (options[name] === true) throw new Error(`--${name} vuole l'id di un modello, per esempio --${name} gemini-3.5-flash-lite`);
  return opt(options, name, fallback);
};

export function settingsOf(options: Options): Settings {
  const runs = Number(opt(options, 'runs', DEFAULT_RUNS));
  if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs deve essere un intero >= 1');
  const variant: Variant = { model: benchModel(modelOpt(options, 'model', '')), tail: !options['no-tail'] };
  const parallel = Number(opt(options, 'parallel', '1'));
  if (!Number.isInteger(parallel) || parallel < 1) throw new Error('--parallel deve essere un intero >= 1');
  // With the tail each chunk waits for the previous one's text: nothing to send in parallel.
  if (parallel > 1 && variant.tail) throw new Error('--parallel serve con --no-tail: con la coda ogni blocco aspetta il testo del precedente');
  const gapSec = Number(opt(options, 'gap', String(defaultGapSec(variant.model))));
  if (!Number.isFinite(gapSec) || gapSec < 0) throw new Error('--gap deve essere un numero di secondi >= 0');
  return { minutes: [...new Set(minutesOf(options))], runs, variant, gapSec, parallel };
}

const variantText = (variant: Variant) => `${variant.model.id}${variant.tail ? '' : ' senza la coda del blocco precedente'}`;

const minutesDir = (dir: string, slug: string, minutes: number) => join(dir, slug, `M${minutes}`);
const audioPath = (dir: string, slug: string, minutes: number, index: number) => join(minutesDir(dir, slug, minutes), 'audio', `chunk_${pad3(index + 1)}.ogg`);
const runDir = (dir: string, slug: string, minutes: number, variant: Variant, run: number) => join(minutesDir(dir, slug, minutes), variantFolder(variant), `run${run}`);
const resultBase = (dir: string, slug: string, minutes: number, variant: Variant, run: number, index: number) =>
  join(runDir(dir, slug, minutes, variant, run), `chunk_${pad3(index + 1)}`);
/** Wall-clock time of a transcription sent whole in one fase1-run: what the user would wait. */
const timingPath = (dir: string, slug: string, minutes: number, variant: Variant, run: number) => join(runDir(dir, slug, minutes, variant, run), 'tempo.json');

/** When a transcription's first request left (answered or not): where its wallMs starts. */
interface SendClock {
  firstSentAt?: number;
}

interface Timing {
  /** From the transcription's first send to its last answer. */
  wallMs: number;
  parallel: number;
  gapSec: number;
  at: string;
}

// ------------------------------------------------------------------ prepare

function encodeOpus(ffmpeg: string, input: string, output: string): Promise<void> {
  // The app's encoder settings (opus.ts): Opus 24 kbps, mono, 48 kHz, in Ogg.
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', String(OPUS_BITRATE), '-f', 'ogg', output];
  return new Promise((done, fail) => {
    const child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    child.stderr.on('data', data => {
      errors += String(data);
    });
    child.on('error', error => fail(new Error(`ffmpeg non avviato (${error.message}): installalo o indica il percorso con --ffmpeg`)));
    child.on('close', code => (code === 0 ? done() : fail(new Error(`ffmpeg: ${errors.trim() || `uscita ${code}`}`))));
  });
}

async function commandPrepare(options: Options, dir: string) {
  if (typeof options.audio !== 'string') throw new Error('Indica il file audio con --audio <percorso>.');
  const path = resolve(options.audio);
  if (!existsSync(path)) throw new Error(`File audio non trovato: ${path}`);
  const info = await stat(path);
  const title = opt(options, 'title', basename(path, extname(path)));
  const slug = opt(options, 'slug', slugify(title));
  const ffmpeg = opt(options, 'ffmpeg', 'ffmpeg');
  const blob = await openAsBlob(path);
  let source: SourceMeta | null = null;

  for (const minutes of minutesOf(options)) {
    const folder = minutesDir(dir, slug, minutes);
    const planPath = join(folder, 'plan.json');
    if (existsSync(planPath) && !options.force) {
      const saved: PlanFile = JSON.parse(await readFile(planPath, 'utf8'));
      if (saved.source.bytes === info.size && saved.source.mtimeMs === info.mtimeMs) {
        console.log(`= ${slug} M${minutes}: già pronta (${saved.chunks.length} blocchi)`);
        continue;
      }
      console.log(`~ ${slug} M${minutes}: il file audio è cambiato, rifaccio il taglio`);
    }
    const chunkSec = minutes * 60;
    const stepSec = Math.max(1, chunkSec - PIPELINE_DEFAULTS.overlapSeconds);
    const cut = await chunkAudio(blob, { chunkSec, stepSec });
    source = {
      title,
      audio: path,
      bytes: info.size,
      mtimeMs: info.mtimeMs,
      durationSec: cut.info.durationSec,
      description: `${cut.info.format} ${cut.info.sampleRate} Hz ${cut.info.channels === 1 ? 'mono' : 'stereo'} ~${cut.info.bitrateKbps} kbps`,
    };
    await rm(join(folder, 'audio'), { recursive: true, force: true });
    await mkdir(join(folder, 'audio'), { recursive: true });
    const scratch = await mkdtemp(join(tmpdir(), 'sbobinator-bench-'));
    const chunks: PlanEntry[] = [];
    try {
      for (const [i, chunk] of cut.chunks.entries()) {
        process.stdout.write(`  M${minutes}: codifico il blocco ${i + 1}/${cut.chunks.length}\r`);
        const input = join(scratch, `chunk.${chunk.ext}`);
        await writeFile(input, new Uint8Array(await chunk.blob.arrayBuffer()));
        const output = audioPath(dir, slug, minutes, i);
        await encodeOpus(ffmpeg, input, output);
        const bytes = await readFile(output);
        chunks.push({ startSec: chunk.startSec, durationSec: chunk.durationSec, bytes: bytes.length, sha256: sha256(bytes) });
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    const plan: PlanFile = { minutes, chunkSec, stepSec, source: { bytes: info.size, mtimeMs: info.mtimeMs }, chunks };
    await writeFile(planPath, JSON.stringify(plan, null, 2));
    const largest = Math.max(...chunks.map(c => c.bytes));
    const upload = largest > PIPELINE_DEFAULTS.inlineMaxBytes ? ", oltre il limite dell'invio diretto: andrà caricato con la Files API" : '';
    console.log(`+ ${slug} M${minutes}: ${chunks.length} blocchi, Opus ${mib(chunks.reduce((t, c) => t + c.bytes, 0))} (il più grande ${mib(largest)}${upload})`);
  }
  if (source) await writeFile(join(dir, slug, 'source.json'), JSON.stringify(source, null, 2));
  console.log(`\nLezione in ${join(dir, slug)}`);
}

// ------------------------------------------------------------------ chains

async function loadLectures(dir: string, only: string[], minutes: number[]): Promise<Lecture[]> {
  if (!existsSync(dir)) throw new Error('Nessuna lezione preparata: esegui prima "fase1-prepare --audio <file>".');
  const lectures: Lecture[] = [];
  for (const slug of (await readdir(dir)).sort()) {
    if (only.length && !only.includes(slug)) continue;
    const sourcePath = join(dir, slug, 'source.json');
    if (!existsSync(sourcePath)) continue;
    const source: SourceMeta = JSON.parse(await readFile(sourcePath, 'utf8'));
    const plans = new Map<number, PlanFile>();
    for (const m of minutes) {
      const planPath = join(minutesDir(dir, slug, m), 'plan.json');
      if (!existsSync(planPath)) throw new Error(`${slug}: manca il taglio da ${m} minuti. Esegui "fase1-prepare --audio <file> --minutes ${minutes.join(',')}".`);
      plans.set(m, JSON.parse(await readFile(planPath, 'utf8')));
    }
    lectures.push({ slug, source, plans });
  }
  if (!lectures.length) throw new Error(only.length ? 'Nessuna lezione corrisponde a --only.' : 'Nessuna lezione preparata: esegui prima "fase1-prepare --audio <file>".');
  return lectures;
}

const requestHash = (model: ModelOption, prompt: string, audioSha: string) =>
  sha256(JSON.stringify([model.id, PROMPT_SISTEMA, prompt, audioSha, model.phase1_temperature, model.phase1_thinking_budget ?? null]));

async function readRecord(base: string): Promise<ChunkRecord | null> {
  try {
    return JSON.parse(await readFile(`${base}.json`, 'utf8'));
  } catch {
    return null;
  }
}

interface Chain {
  /** Valid answers by chunk index; holes where `missing` says. */
  texts: string[];
  records: ChunkRecord[];
  /** Chunks without a valid answer, in order; empty when the transcription is complete. */
  missing: number[];
}

/**
 * The saved answers of one transcription that are still valid. With the tail, each chunk's request
 * carries the previous chunk's text, so a missing or redone chunk makes every later one stale;
 * without it the chunks are independent.
 */
async function readChain(dir: string, lecture: Lecture, minutes: number, run: number, variant: Variant): Promise<Chain> {
  const plan = lecture.plans.get(minutes)!;
  const texts: string[] = [];
  const records: ChunkRecord[] = [];
  const missing: number[] = [];
  for (const [i, chunk] of plan.chunks.entries()) {
    if (variant.tail && missing.length) {
      missing.push(i);
      continue;
    }
    const base = resultBase(dir, lecture.slug, minutes, variant, run, i);
    const record = await readRecord(base);
    if (!record || record.status === 'failed' || record.requestHash !== requestHash(variant.model, promptFor(variant, texts[i - 1]), chunk.sha256) || !existsSync(`${base}.md`)) {
      missing.push(i);
      continue;
    }
    texts[i] = (await readFile(`${base}.md`, 'utf8')).trim();
    records[i] = record;
  }
  return { texts, records, missing };
}

async function readTiming(path: string): Promise<Timing | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ plan

async function commandPlan(options: Options, dir: string) {
  const settings = settingsOf(options);
  const lectures = await loadLectures(dir, typeof options.only === 'string' ? list(options.only) : [], settings.minutes);
  console.log(`Modello: ${variantText(settings.variant)} · ripetizioni: ${settings.runs}\n`);
  let pending = 0;
  let total = 0;
  for (const lecture of lectures) {
    console.log(`${lecture.slug} (${clock(lecture.source.durationSec)}, ${lecture.source.description})`);
    for (const m of settings.minutes) {
      const plan = lecture.plans.get(m)!;
      const largest = Math.max(...plan.chunks.map(c => c.bytes));
      const left: number[] = [];
      for (let run = 1; run <= settings.runs; run += 1) left.push((await readChain(dir, lecture, m, run, settings.variant)).missing.length);
      pending += left.reduce((a, b) => a + b, 0);
      total += plan.chunks.length * settings.runs;
      const mode = largest > PIPELINE_DEFAULTS.inlineMaxBytes ? 'caricamento' : 'invio diretto';
      console.log(`  ${String(m).padStart(2)} min: ${String(plan.chunks.length).padStart(2)} blocchi, Opus max ${mib(largest)} (${mode}); da inviare per ripetizione: ${left.join(', ')}`);
    }
  }
  console.log(`\nTotale: ${total} richieste, ${total - pending} già salvate, ${pending} da inviare (più una per ogni risposta non valida da rigenerare).`);
}

// ------------------------------------------------------------------ run

export class KeyPool {
  index = 0;
  client: GeminiClient;
  constructor(private keys: string[], private base: string) {
    this.client = new GeminiClient(keys[0], base);
  }
  /** False when every key is used up; the index then stays on the last key, so the label never goes past N/N. */
  next(): boolean {
    if (this.index + 1 >= this.keys.length) return false;
    this.index += 1;
    this.client = new GeminiClient(this.keys[this.index], this.base);
    return true;
  }
  get label() {
    return `${this.index + 1}/${this.keys.length}`;
  }
}

/** Ends the whole run: every worker stops before its next send and no chunk not sent gets a failed record. */
class RunStopped extends Error {}
class QuotaExhausted extends RunStopped {}
/** A refused key or model (401, 403, 404, or an invalid key on the last one): every later request would fail the same way. */
class RequestRejected extends RunStopped {}

async function generateWithAudio(client: GeminiClient, model: ModelOption, prompt: string, audio: Buffer, name: string): Promise<{ result: GenerateResult; mode: 'inline' | 'upload' }> {
  const request = (audioPart: Part) => client.generate({
    model: model.id,
    systemInstruction: PROMPT_SISTEMA,
    parts: [{ text: prompt }, audioPart],
    temperature: model.phase1_temperature,
    thinkingBudget: model.phase1_thinking_budget,
    signal: AbortSignal.timeout(PIPELINE_DEFAULTS.requestTimeoutSec * 1000),
  });
  if (audio.length <= PIPELINE_DEFAULTS.inlineMaxBytes) {
    return { result: await request({ inlineData: { mimeType: OPUS_MIME, data: audio.toString('base64') } }), mode: 'inline' };
  }
  let file = await client.uploadFile(new Blob([new Uint8Array(audio)], { type: OPUS_MIME }), OPUS_MIME, name, AbortSignal.timeout(PIPELINE_DEFAULTS.requestTimeoutSec * 1000));
  try {
    const deadline = Date.now() + 15 * 60_000;
    while (file.state && file.state !== 'ACTIVE') {
      if (file.state === 'FAILED' || Date.now() > deadline) throw new Error(`caricamento non riuscito (${file.state})`);
      await sleep(3);
      file = await client.getFile(file.name, AbortSignal.timeout(60_000));
    }
    return { result: await request({ fileData: { mimeType: OPUS_MIME, fileUri: file.uri } }), mode: 'upload' };
  } finally {
    void client.deleteFile(file.name).catch(() => undefined);
  }
}

/**
 * Lets callers through one at a time, each at least `gapSec` after the previous one: the requests of
 * parallel chunks still keep within the per-minute limit.
 */
export function pacer(gapSec: number, wait: (sec: number) => Promise<unknown> = sleep, now = () => Date.now()) {
  let last = -Infinity;
  let gate: Promise<void> = Promise.resolve();
  return () => {
    const turn = gate.then(async () => {
      const left = gapSec - (now() - last) / 1000;
      if (left > 0) await wait(left);
      last = now();
    });
    gate = turn.catch(() => undefined);
    return turn;
  };
}

const minutesText = (ms: number) => `${(ms / 60_000).toFixed(1)} min`;

async function commandRun(options: Options, dir: string) {
  const settings = settingsOf(options);
  const { variant } = settings;
  const { model } = variant;
  const lectures = await loadLectures(dir, typeof options.only === 'string' ? list(options.only) : [], settings.minutes);
  let pending = 0;
  for (let run = 1; run <= settings.runs; run += 1) {
    for (const lecture of lectures) {
      for (const m of settings.minutes) pending += (await readChain(dir, lecture, m, run, variant)).missing.length;
    }
  }
  const pacing = `${settings.parallel > 1 ? `fino a ${settings.parallel} alla volta, ` : ''}un invio ogni ${settings.gapSec} s`;
  console.log(`Modello: ${variantText(variant)}: ${pending} blocchi da trascrivere (${pacing}).`);
  if (!pending) return console.log('Niente da fare: esegui "fase1-report".');
  if (!options.yes) return console.log('Nessuna richiesta inviata. Aggiungi --yes per inviarle (consumano la quota delle chiavi).');
  const pool = new KeyPool(apiKeys(), opt(options, 'base', GEMINI_BASE));
  const pace = pacer(settings.gapSec);
  let sent = 0;
  let stopped: RunStopped | null = null;

  /**
   * One request, with the per-minute waits and the key rotation of the phase-2 bench. Every send,
   * answered or not, can start the transcription's clock.
   */
  const send = async (label: string, prompt: string, audio: Buffer, name: string, clock: SendClock) => {
    let quotaHits = 0;
    let failures = 0;
    for (;;) {
      if (stopped) throw stopped;
      await pace();
      // Another worker may have stopped the run while this one waited for its turn.
      if (stopped) throw stopped;
      const client = pool.client;
      const sentAt = Date.now();
      clock.firstSentAt = Math.min(clock.firstSentAt ?? sentAt, sentAt);
      try {
        return { ...(await generateWithAudio(client, model, prompt, audio, name)), sentAt };
      } catch (error) {
        // Gemini answers a wrong or revoked key with 400 INVALID_ARGUMENT "API key not valid": the
        // app's own test (retry.ts) on the same text, so it isn't taken for a problem of this chunk.
        const invalidKey = error instanceof GeminiHttpError && error.status === 400 && isInvalidKey(errorText(error), error.status);
        let quotaOut = false;
        if (error instanceof GeminiHttpError && error.status === 429) {
          quotaHits += 1;
          const wait = error.retryAfterSec ?? 60;
          if (quotaHits <= 2 && wait <= 120) {
            console.log(`${label}: limite al minuto, attendo ${Math.ceil(wait)} s`);
            await sleep(wait + 2);
            continue;
          }
          quotaOut = true;
        }
        // A used-up or invalid key: the chunk goes again on the next key, with no failed record.
        if (quotaOut || invalidKey) {
          const http = error as GeminiHttpError;
          // A parallel request may already have moved to the next key: then just retry on it, unless
          // it found that key bad too and stopped the run while this request was in flight.
          const movedByOther = pool.client !== client;
          if (movedByOther ? stopped : !pool.next()) {
            stopped ??= quotaOut
              ? new QuotaExhausted()
              : new RequestRejected(`Chiave API non valida (chiave ${pool.label}, ${http.status} ${http.apiStatus}) e nessun'altra chiave da provare: controlla GEMINI_API_KEYS. ${http.apiMessage}`, { cause: error });
            throw stopped;
          }
          if (!movedByOther) console.log(`${label}: ${quotaOut ? 'quota della chiave esaurita' : 'chiave non valida'}, passo alla chiave ${pool.label}`);
          quotaHits = 0;
          continue;
        }
        // A refused key or model fails every chunk alike: stop the run instead of sending the rest.
        if (error instanceof GeminiHttpError && [401, 403, 404].includes(error.status)) {
          stopped ??= new RequestRejected(`Gemini ha rifiutato la richiesta (${error.status} ${error.apiStatus}, chiave ${pool.label}): controlla chiave e modello. ${error.apiMessage}`, { cause: error });
          throw stopped;
        }
        // Any other 400 can be about this chunk alone (its audio): it fails, the others go on.
        if (error instanceof GeminiHttpError && error.status === 400) {
          throw new Error(`Gemini ha rifiutato il blocco (${error.status} ${error.apiStatus}). ${error.apiMessage}`, { cause: error });
        }
        failures += 1;
        if (failures >= 3) throw error;
        console.log(`${label}: ${error instanceof Error ? error.message : String(error)}, riprovo tra ${PIPELINE_DEFAULTS.phase1RetrySleepSec} s`);
        await sleep(PIPELINE_DEFAULTS.phase1RetrySleepSec);
      }
    }
  };

  /** Transcribes one chunk and saves it: its text, or null when it failed (a RunStopped propagates, with no record). */
  const transcribe = async (lecture: Lecture, m: number, run: number, i: number, previous: string | undefined, clock: SendClock): Promise<string | null> => {
    const plan = lecture.plans.get(m)!;
    sent += 1;
    const label = `[${sent}/${pending}] ${lecture.slug} ${variantLabel(variant, m)} run${run} blocco ${i + 1}/${plan.chunks.length}`;
    const prompt = promptFor(variant, previous);
    const hash = requestHash(model, prompt, plan.chunks[i].sha256);
    const audio = await readFile(audioPath(dir, lecture.slug, m, i));
    const base = resultBase(dir, lecture.slug, m, variant, run, i);
    await mkdir(resolve(base, '..'), { recursive: true });
    const queued = Date.now();
    // The first answered send, for a failed record only.
    let started: number | undefined;
    // Each answered request's own time: the waits before a send (a regeneration's too) don't count.
    let responseMs = 0;
    let requests = 0;
    let regenerated: string | undefined;
    let record: ChunkRecord;
    let text!: string;
    try {
      for (;;) {
        requests += 1;
        const { result, mode, sentAt } = await send(label, prompt, audio, `bench-${lecture.slug}-M${m}-${i + 1}`, clock);
        started ??= sentAt;
        responseMs += Date.now() - sentAt;
        if (!result.text) throw new Error(`risposta vuota (${result.finishReason ?? 'nessun motivo'})`);
        // The app regenerates an invalid output once, then fails the chunk.
        const degenerate = detectDegenerateOutput(result.text);
        if (degenerate && !regenerated) {
          regenerated = degenerate;
          console.log(`${label}: output non valido (${degenerate}), rigenero`);
          continue;
        }
        if (degenerate) throw new Error(`output non valido due volte: ${degenerate}`);
        text = result.text;
        record = {
          status: result.finishReason === 'MAX_TOKENS' ? 'truncated' : 'ok',
          finishReason: result.finishReason,
          requestHash: hash,
          mode,
          outputChars: text.length,
          outputTokens: result.outputTokens,
          thoughtsTokens: result.thoughtsTokens,
          requests,
          regenerated,
          ms: responseMs,
          queuedMs: Date.now() - queued - responseMs,
          at: new Date().toISOString(),
        };
        break;
      }
    } catch (error) {
      if (error instanceof RunStopped) throw error;
      const message = error instanceof Error ? error.message : String(error);
      await writeFile(`${base}.json`, JSON.stringify({ status: 'failed', requestHash: hash, requests, error: message, ms: Date.now() - (started ?? queued), at: new Date().toISOString() } satisfies ChunkRecord, null, 2));
      const after = variant.tail ? 'I blocchi seguenti di questa trascrizione aspettano il prossimo "fase1-run".' : 'Lo rifà il prossimo "fase1-run".';
      console.log(`${label}: ✗ non riuscito (${message}). ${after}`);
      return null;
    }
    await writeFile(`${base}.md`, text);
    await writeFile(`${base}.json`, JSON.stringify(record!, null, 2));
    const minutesOfAudio = plan.chunks[i].durationSec / 60;
    console.log(`${label}: ${text.length} caratteri (${Math.round(text.length / minutesOfAudio)} al minuto) in ${Math.round(record!.ms! / 1000)} s${record!.status === 'ok' ? '' : ` ⚠ ${record!.finishReason}`}`);
    return text.trim();
  };

  try {
    // Run-major order: after a quota pause the first repetition is complete for every length.
    for (let run = 1; run <= settings.runs; run += 1) {
      for (const lecture of lectures) {
        for (const m of settings.minutes) {
          const plan = lecture.plans.get(m)!;
          const chain = await readChain(dir, lecture, m, run, variant);
          if (!chain.missing.length) continue;
          const whole = chain.missing.length === plan.chunks.length;
          // A time measured before some chunks were redone no longer describes this transcription.
          await rm(timingPath(dir, lecture.slug, m, variant, run), { force: true });
          // Started by the first send, not here: the pacer is shared by the whole run, so the first
          // send of a later transcription still waits out the --gap left by the previous one.
          const clock: SendClock = {};
          let failed = false;
          if (variant.tail) {
            for (const i of chain.missing) {
              const text = await transcribe(lecture, m, run, i, chain.texts[i - 1], clock);
              if (text === null) {
                failed = true;
                break;
              }
              chain.texts[i] = text;
            }
          } else {
            const queue = [...chain.missing];
            const worker = async () => {
              while (queue.length && !stopped) {
                if ((await transcribe(lecture, m, run, queue.shift()!, undefined, clock)) === null) failed = true;
              }
            };
            // Every worker finishes its request before a stop surfaces, so no answer is lost.
            const results = await Promise.allSettled(Array.from({ length: Math.min(settings.parallel, queue.length) }, worker));
            const rejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
            if (rejected) throw rejected.reason;
          }
          if (whole && !failed && clock.firstSentAt !== undefined) {
            const timing: Timing = { wallMs: Date.now() - clock.firstSentAt, parallel: settings.parallel, gapSec: settings.gapSec, at: new Date().toISOString() };
            await writeFile(timingPath(dir, lecture.slug, m, variant, run), JSON.stringify(timing, null, 2));
            console.log(`${lecture.slug} ${variantLabel(variant, m)} run${run}: completa in ${minutesText(timing.wallMs)}.`);
          }
        }
      }
    }
  } catch (error) {
    if (!(error instanceof QuotaExhausted)) throw error;
    console.log('\nQuota esaurita su tutte le chiavi. Le risposte salvate restano: rilancia "fase1-run" più tardi per continuare.');
    return;
  }
  console.log('\nFatto: esegui "fase1-report".');
}

// ------------------------------------------------------------------ report

interface Transcription {
  slug: string;
  minutes: number;
  variant: Variant;
  /** minutes + results folder: what tells two kinds of transcription apart. */
  key: string;
  label: string;
  run: number;
  plan: PlanFile;
  texts: string[];
  records: ChunkRecord[];
  text: string;
  wallMs?: number;
  /** The --parallel and --gap of the fase1-run that timed it (tempo.json). */
  parallel?: number;
  gapSec?: number;
}

interface Row {
  slug: string;
  key: string;
  label: string;
  minutes: number;
  model: string;
  tail: boolean;
  run: number;
  chunks: number;
  requests: number;
  chars: number;
  audioMinutes: number;
  truncated: number;
  regenerated: number;
  maxOutputTokens: number;
  repeated: number;
  wallMs?: number;
  parallel?: number;
  gapSec?: number;
  chunkMs: number[];
  kinds: Record<string, Recall>;
  thirds: Recall[];
  windows: Recall[];
  /** Details of this transcription missing from the reference: what the reference left out. */
  onlyHere: number;
}

const sumRecall = (items: Recall[]): Recall => ({
  total: items.reduce((t, r) => t + r.total, 0),
  kept: items.reduce((t, r) => t + r.kept, 0),
  lost: items.flatMap(r => r.lost),
});
const share = (r: Recall) => (r.total ? pct(ratio(r.kept, r.total)) : '–');
const variantKey = (minutes: number, variant: Variant) => `${minutes}|${variantFolder(variant)}`;
interface Timed {
  wallMs?: number;
  parallel?: number;
  gapSec?: number;
}
/**
 * Total wall-clock time of a group, only when every transcription in it has one, with the --parallel
 * and --gap it was measured with: "3.8 min (×5, 5 s)", "12.0 min (in ordine, 13 s)". A group timed
 * with different settings lists each of them.
 */
export function wallText(group: Timed[]): string {
  if (!group.length || group.some(t => t.wallMs === undefined)) return '–';
  const settings = [...new Set(group.map(t => `${(t.parallel ?? 1) > 1 ? `×${t.parallel}` : 'in ordine'}, ${t.gapSec ?? '?'} s`))];
  return `${minutesText(group.reduce((total, t) => total + t.wallMs!, 0))} (${settings.join('; ')})`;
}
/**
 * Request time of every chunk saved with the response timing (pacing and queueing excluded). An
 * older record has no `queuedMs` and its `ms` holds those waits too: it counts once re-run.
 */
export const chunkTimes = (records: ChunkRecord[]) => records.flatMap(r => (r.queuedMs === undefined || r.ms === undefined ? [] : [r.ms]));

/** Median of the chunks' request times, in seconds: what a chunk costs without the --gap waits. */
export function medianSecText(ms: number[]): string {
  if (!ms.length) return '–';
  const sorted = [...ms].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return `${(median / 1000).toFixed(1)} s`;
}

/**
 * What the summary pools: every lecture with a complete reference, and the kinds of transcription
 * whose first repetition is complete in all of them. `left` are the others, shown per lecture only.
 */
export function summaryScope(refSlugs: string[], keys: string[], refKey: string, rows: { slug: string; key: string; run: number }[]) {
  const complete = (key: string) => key === refKey || refSlugs.every(slug => rows.some(r => r.slug === slug && r.key === key && r.run === 1));
  return { slugs: new Set(refSlugs), keys: keys.filter(complete), left: keys.filter(key => !complete(key)) };
}

/** Every variant with saved answers for this lecture and length, with its repetition numbers. */
async function variantsOnDisk(dir: string, slug: string, minutes: number): Promise<{ variant: Variant; runs: number[] }[]> {
  const folder = minutesDir(dir, slug, minutes);
  const found: { variant: Variant; runs: number[] }[] = [];
  for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const variant = variantOfFolder(entry.name);
    if (!variant) continue;
    const runs = (await readdir(join(folder, entry.name)))
      .map(name => /^run(\d+)$/.exec(name))
      .filter((match): match is RegExpExecArray => match !== null)
      .map(match => Number(match[1]))
      .sort((a, b) => a - b);
    if (runs.length) found.push({ variant, runs });
  }
  return found;
}

async function commandReport(options: Options, dir: string) {
  // The report reads every model and repetition on disk: these options would be ignored, and
  // "--model" used to pick the reference, so a command that worked before would change meaning in silence.
  if (options.model !== undefined) throw new Error('fase1-report non usa --model: confronta tutte le trascrizioni salvate per le durate di --minutes. Scegli il riferimento con --ref-model <id> (e --ref <minuti>).');
  if (options.runs !== undefined) throw new Error('fase1-report non usa --runs: legge tutte le ripetizioni salvate per le durate di --minutes.');
  const minutes = [...new Set(minutesOf(options))];
  const refMinutes = Number(opt(options, 'ref', minutes.includes(15) ? '15' : String(minutes[0])));
  if (!minutes.includes(refMinutes)) throw new Error(`--ref ${refMinutes} non è tra le durate di --minutes`);
  // The reference is made the app's way, with the tail.
  const refVariant: Variant = { model: benchModel(modelOpt(options, 'ref-model', PROFILE_DEFAULT_MODEL)), tail: true };
  const refKey = variantKey(refMinutes, refVariant);
  const refLabel = variantLabel(refVariant, refMinutes);
  const lectures = await loadLectures(dir, typeof options.only === 'string' ? list(options.only) : [], minutes);

  const done: Transcription[] = [];
  const incomplete: string[] = [];
  for (const lecture of lectures) {
    for (const m of minutes) {
      const plan = lecture.plans.get(m)!;
      for (const { variant, runs } of await variantsOnDisk(dir, lecture.slug, m)) {
        const label = variantLabel(variant, m);
        for (const run of runs) {
          const chain = await readChain(dir, lecture, m, run, variant);
          if (chain.missing.length) {
            incomplete.push(`${lecture.slug} ${label} run${run}: ${plan.chunks.length - chain.missing.length}/${plan.chunks.length} blocchi`);
            continue;
          }
          const timing = await readTiming(timingPath(dir, lecture.slug, m, variant, run));
          done.push({
            slug: lecture.slug,
            minutes: m,
            variant,
            key: variantKey(m, variant),
            label,
            run,
            plan,
            texts: chain.texts,
            records: chain.records,
            text: joinChunkTexts(chain.texts).trim(),
            wallMs: timing?.wallMs,
            parallel: timing?.parallel,
            gapSec: timing?.gapSec,
          });
        }
      }
    }
  }

  const rows: Row[] = [];
  const lostByRow = new Map<Row, TimedItem[]>();
  for (const lecture of lectures) {
    const ref = done.find(t => t.slug === lecture.slug && t.key === refKey && t.run === 1);
    if (!ref) continue;
    const items = timedItems(ref.texts, ref.plan.chunks);
    const refHas = presenceIn(ref.text);
    for (const t of done.filter(d => d.slug === lecture.slug && d !== ref)) {
      const has = presenceIn(t.text);
      const own = timedItems(t.texts, t.plan.chunks);
      const row: Row = {
        slug: t.slug,
        key: t.key,
        label: t.label,
        minutes: t.minutes,
        model: t.variant.model.id,
        tail: t.variant.tail,
        run: t.run,
        chunks: t.plan.chunks.length,
        requests: t.records.reduce((n, r) => n + (r.requests ?? 1), 0),
        chars: t.text.length,
        audioMinutes: lecture.source.durationSec / 60,
        truncated: t.records.filter(r => r.status === 'truncated').length,
        regenerated: t.records.filter(r => r.regenerated).length,
        maxOutputTokens: Math.max(0, ...t.records.map(r => r.outputTokens ?? 0)),
        repeated: repeatedSentences(t.text).repeated,
        wallMs: t.wallMs,
        parallel: t.parallel,
        gapSec: t.gapSec,
        chunkMs: chunkTimes(t.records),
        kinds: recallByKind(items, has),
        thirds: recallByThird(items, t.plan.chunks, has),
        windows: recallByWindow(items, ref.plan.chunks, has),
        onlyHere: own.filter(item => !refHas(item)).length,
      };
      rows.push(row);
      lostByRow.set(row, items.filter(item => !has(item)));
    }
  }
  const refRows = done.filter(t => t.key === refKey && t.run === 1);
  // The reference's own repetitions first (the noise line), then by length and model.
  const keys = [...new Set(rows.map(r => r.key))].sort((a, b) => {
    if ((a === refKey) !== (b === refKey)) return a === refKey ? -1 : 1;
    const [ma, fa] = a.split('|');
    const [mb, fb] = b.split('|');
    return Number(ma) - Number(mb) || fa.localeCompare(fb);
  });
  const labelOf = (key: string) => rows.find(r => r.key === key)!.label;

  const lines: string[] = [];
  lines.push('# Banco della fase 1 (durata dei blocchi e modello)', '');
  lines.push(`${new Date().toLocaleString('it-IT')} · lezioni: ${lectures.length} · riferimento: ${refLabel}, ripetizione 1`, '');
  if (!refRows.length) lines.push(`Manca la trascrizione di riferimento (${refLabel}, ripetizione 1) completa: niente da confrontare. Fai prima "fase1-run" con quel modello e quella durata, o scegli un altro riferimento con --ref-model <id> e --ref <minuti>.`, '');

  const header = '| Trascrizione | Rip. | Richieste | Tempo | Risposta per blocco (mediana) | Caratteri al minuto | Troncati | Rigenerati | Numeri | Grassetti | Parole lunghe | Dettagli a inizio blocco | a metà | a fine | Solo qui | Frasi ripetute |';
  const rule = '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|';
  const refLine = (group: Transcription[]) => {
    const minutesTotal = group.reduce((t, g) => t + (lectures.find(l => l.slug === g.slug)!.source.durationSec / 60), 0);
    const chars = group.reduce((t, g) => t + g.text.length, 0);
    const requests = group.reduce((t, g) => t + g.records.reduce((n, r) => n + (r.requests ?? 1), 0), 0);
    const truncated = group.reduce((t, g) => t + g.records.filter(r => r.status === 'truncated').length, 0);
    const regenerated = group.reduce((t, g) => t + g.records.filter(r => r.regenerated).length, 0);
    const repeated = group.reduce((t, g) => t + repeatedSentences(g.text).repeated, 0);
    return `| **${refLabel} (riferimento)** | 1 | ${requests} | ${wallText(group)} | ${medianSecText(group.flatMap(g => chunkTimes(g.records)))} | ${Math.round(chars / minutesTotal)} | ${truncated} | ${regenerated} | 100% | 100% | 100% | 100% | 100% | 100% | – | ${repeated} |`;
  };
  const rowLine = (label: string, group: Row[]) => {
    const minutesTotal = group.reduce((t, r) => t + r.audioMinutes, 0);
    const kinds = DETAIL_KINDS.map(kind => share(sumRecall(group.map(r => r.kinds[kind]))));
    const thirds = THIRDS.map((_, k) => share(sumRecall(group.map(r => r.thirds[k]))));
    return `| ${label} | ${group[0].run} | ${group.reduce((t, r) => t + r.requests, 0)} | ${wallText(group)} | ${medianSecText(group.flatMap(r => r.chunkMs))} | ${Math.round(group.reduce((t, r) => t + r.chars, 0) / minutesTotal)} | ${group.reduce((t, r) => t + r.truncated, 0)} | ${group.reduce((t, r) => t + r.regenerated, 0)} | ${kinds.join(' | ')} | ${thirds.join(' | ')} | ${group.reduce((t, r) => t + r.onlyHere, 0)} | ${group.reduce((t, r) => t + r.repeated, 0)} |`;
  };
  const tableFor = (slugs: Set<string>, shown = keys) => {
    const out = [header, rule];
    const refs = refRows.filter(t => slugs.has(t.slug));
    if (refs.length) out.push(refLine(refs));
    for (const key of shown) {
      const runs = [...new Set(rows.filter(r => r.key === key).map(r => r.run))].sort((a, b) => a - b);
      for (const run of runs) {
        const group = rows.filter(r => slugs.has(r.slug) && r.key === key && r.run === run);
        if (group.length) out.push(rowLine(key === refKey ? `${labelOf(key)} (di nuovo)` : labelOf(key), group));
      }
    }
    return out;
  };

  // The summary pools every lecture with a complete reference, and only the kinds of transcription
  // whose first repetition is complete in all of them: one variant left unfinished somewhere (a run
  // stopped by the quota, a folder started and left empty) must not hide the lectures it lacks.
  // Further repetitions (often only the reference's, to measure the noise) join when present.
  const { slugs: summarySlugs, keys: summaryKeys, left: leftOut } = summaryScope(lectures.map(l => l.slug).filter(slug => refRows.some(t => t.slug === slug)), keys, refKey, rows);
  lines.push('## Riepilogo', '', `Lezioni con il riferimento completo: ${summarySlugs.size}. Percentuali: dettagli distinti del riferimento ancora presenti.`, '');
  if (leftOut.length) lines.push(`Fuori dal riepilogo perché la ripetizione 1 non è completa in tutte queste lezioni (le trovi nelle tabelle per lezione): ${leftOut.map(labelOf).join(', ')}.`, '');
  if (summarySlugs.size) lines.push(...tableFor(summarySlugs, summaryKeys), '');

  lines.push('## Come leggerlo', '');
  lines.push(
    `- **Riferimento**: ${refLabel}, ripetizione 1, fatta come l'app (ogni blocco riceve la coda del precedente). Ogni altra trascrizione dice quanti dei suoi dettagli distinti (numeri e codici, grassetti, parole di almeno 10 lettere) contiene ancora, in qualunque punto della lezione.`,
    `- **${refLabel} (di nuovo)**: il riferimento rifatto (--runs 2). Dà la variazione normale tra due trascrizioni uguali: un'altra trascrizione perde dettaglio solo se scende sotto questa riga.`,
    '- **senza coda**: ogni blocco trascritto da solo, senza il testo del precedente, come succederebbe mandando i blocchi in parallelo.',
    '- **Tempo**: dal primo invio all\'ultima risposta, quando la trascrizione è stata fatta tutta in un solo "fase1-run"; tra parentesi come è stata inviata: ×N con fino a N blocchi in contemporanea (--parallel N), "in ordine" un blocco alla volta, poi il --gap in secondi. Comprende le attese tra un invio e l\'altro: in ordine ogni blocco costa il più lungo tra la sua risposta e il --gap, in parallelo parte comunque un invio ogni --gap secondi. Quando la risposta di un blocco è più corta del --gap (Flash-Lite a 5 minuti), in ordine e in parallelo ci mettono quindi entrambi circa (blocchi − 1) × gap più una risposta e questa colonna non mostra cosa guadagna il parallelo (L16, 43 blocchi: 242 s in ordine, 227 s in parallelo, misurati con anche fino a 5 s di attesa lasciata dalla trascrizione precedente del giro; minimo 42 × 5 s = 210 s più una risposta). Quando la risposta è più lunga del --gap (3.6 Flash a 15 minuti: da 38 a 105 s contro 13 s), in ordine ci vuole circa la somma delle risposte, in parallelo circa (blocchi − 1) × gap più una risposta con abbastanza blocchi in contemporanea, e la colonna mostra il guadagno.',
    '- **Risposta per blocco (mediana)**: quanto ci mette Gemini a rispondere a un blocco, senza le attese del --gap e della coda; un blocco rigenerato conta entrambe le richieste. Con il parallelo e senza limite al minuto, la trascrizione durerebbe circa (blocchi / N) × questo tempo. I blocchi salvati prima di questa misura non hanno il tempo di risposta: la colonna li salta (– se non ce n\'è nessuno) finché non vengono rifatti.',
    '- **Dettagli a inizio / metà / fine blocco**: gli stessi dettagli divisi per dove cadono nei blocchi della trascrizione misurata (terzi della durata del blocco). Se un blocco è troppo lungo, il calo si vede soprattutto a fine blocco.',
    '- **Solo qui**: dettagli di questa trascrizione assenti dal riferimento. Molti, insieme a percentuali alte, vogliono dire che è il riferimento ad averli persi, non questa.',
    '- **Caratteri al minuto**: testo prodotto per minuto di audio. Un calo netto è il primo segno di riassunto.',
    '- **Troncati**: blocchi finiti per limite di token (MAX_TOKENS): manca la parte finale.',
    '- I tempi dei dettagli sono stimati dalla posizione nel testo del blocco di riferimento: bastano per distinguere l\'inizio dalla fine di un blocco, non per trovare il secondo esatto.',
    '',
  );

  lines.push('## Per lezione', '');
  for (const lecture of lectures) {
    const ref = refRows.find(t => t.slug === lecture.slug);
    lines.push(`### ${lecture.source.title} (${clock(lecture.source.durationSec)})`, '');
    if (!ref) {
      lines.push(`Riferimento (${refLabel}) non completo.`, '');
      continue;
    }
    lines.push(...tableFor(new Set([lecture.slug])), '');
    const mine = keys.flatMap(key => rows.filter(r => r.slug === lecture.slug && r.key === key));
    if (mine.length) {
      lines.push(`Dettagli tenuti per finestra della lezione (i blocchi del riferimento):`, '');
      lines.push(`| Finestra | Dettagli | ${mine.map(r => `${r.label} r${r.run}`).join(' | ')} |`, `|---|---|${mine.map(() => '---|').join('')}`);
      ref.plan.chunks.forEach((span, w) => {
        lines.push(`| ${clock(span.startSec)}–${clock(span.startSec + span.durationSec)} | ${mine[0].windows[w].total} | ${mine.map(r => share(r.windows[w])).join(' | ')} |`);
      });
      lines.push('');
    }
  }

  lines.push('## Numeri e grassetti persi (con il minuto stimato)', '');
  lines.push(`Esclusi quelli persi anche dalla ripetizione del riferimento, quando c'è: sono variazione normale. Da controllare a mano sull'audio.`, '');
  for (const row of rows.filter(r => r.key !== refKey)) {
    const noise = new Set(rows.filter(r => r.slug === row.slug && r.key === refKey).flatMap(r => lostByRow.get(r)!.map(i => `${i.kind}:${i.item}`)));
    const lost = lostByRow.get(row)!.filter(i => i.kind !== 'parola' && !noise.has(`${i.kind}:${i.item}`));
    if (!lost.length) continue;
    lines.push(`- **${row.slug}, ${row.label}, run ${row.run}** (${lost.length}): ${lost.slice(0, 40).map(i => `${i.item} (${clock(i.sec)})`).join(', ')}${lost.length > 40 ? ', …' : ''}`);
  }
  if (incomplete.length) lines.push('', '## Incompleti', '', ...incomplete.map(item => `- ${item}`));
  lines.push('');

  const markdown = lines.join('\n');
  await writeFile(join(dir, 'report.md'), markdown);
  const summary = { lectures: [...summarySlugs], leftOut: leftOut.map(labelOf) };
  await writeFile(join(dir, 'report.json'), JSON.stringify({ ref: { minutes: refMinutes, model: refVariant.model.id, tail: true }, minutes, summary, rows, incomplete }, null, 2));
  console.log(markdown.split('\n## Come leggerlo')[0]);
  if (incomplete.length) console.log(`Incompleti: ${incomplete.length} (vedi il report).`);
  console.log(`\nReport completo: ${join(dir, 'report.md')}`);
}

export async function phase1Main(command: string, options: Options, dir: string) {
  if (command === 'fase1-prepare') return commandPrepare(options, dir);
  if (command === 'fase1-plan') return commandPlan(options, dir);
  if (command === 'fase1-run') return commandRun(options, dir);
  if (command === 'fase1-report') return commandReport(options, dir);
}

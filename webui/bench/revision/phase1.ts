// Phase-1 bench (commands fase1-*, dispatched by bench.ts): how long the transcription chunks can
// be before detail drops. It cuts a lecture's audio with the app's own chunker (chunkAudio, 60 s
// overlap), encodes each chunk to Opus 24 kbps mono like the app (ffmpeg here, WebCodecs in the
// browser), transcribes the chunks in order with the app's phase-1 request (PROMPT_SISTEMA,
// buildChunkPrompt with the previous chunk's last 2000 characters, the model's temperature) and
// compares every chunk length with the 15-minute transcription. See README.md.

import { spawn } from 'node:child_process';
import { existsSync, openAsBlob } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { PROMPT_SISTEMA, buildChunkPrompt, profileModel, type ProfileModelOption as ModelOption } from '../../src/generationProfile';
import { chunkAudio } from '../../src/web/chunker';
import { OPUS_BITRATE, OPUS_MIME } from '../../src/web/chunker/opus';
import { GEMINI_BASE, GeminiClient, GeminiHttpError, type GenerateResult, type Part } from '../../src/web/pipeline/gemini';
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
/** 5 requests per minute on the free tier. */
const DEFAULT_GAP_SEC = '13';

export const PHASE1_HELP = `Banco della fase 1 (durata dei blocchi), cartella .bench/phase1

  fase1-prepare  taglia e codifica l'audio di una lezione (--audio <file> [--title "..."] [--ffmpeg <percorso>]); nessuna richiesta
  fase1-plan     blocchi, dimensioni e richieste per ogni durata (nessuna chiamata)
  fase1-run      trascrive i blocchi mancanti (--yes per inviarli davvero, --gap ${DEFAULT_GAP_SEC}, --base <url> per un finto Gemini)
  fase1-report   confronta le durate con quella di riferimento e scrive report.md

Opzioni comuni: --minutes ${DEFAULT_MINUTES}  --runs ${DEFAULT_RUNS}  --ref 15  --model <id>  --only slug,slug  --dir <cartella>`;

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
  ms?: number;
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
  model: ModelOption;
}

const minutesOf = (options: Options) => list(opt(options, 'minutes', DEFAULT_MINUTES)).map(item => {
  const n = Number(item);
  if (!Number.isInteger(n) || n < 2 || n > 60) throw new Error(`Durata non valida: ${item} (minuti interi da 2 a 60)`);
  return n;
}).sort((a, b) => a - b);

function settingsOf(options: Options): Settings {
  const runs = Number(opt(options, 'runs', DEFAULT_RUNS));
  if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs deve essere un intero >= 1');
  return { minutes: [...new Set(minutesOf(options))], runs, model: profileModel(opt(options, 'model', '')) };
}

const minutesDir = (dir: string, slug: string, minutes: number) => join(dir, slug, `M${minutes}`);
const audioPath = (dir: string, slug: string, minutes: number, index: number) => join(minutesDir(dir, slug, minutes), 'audio', `chunk_${pad3(index + 1)}.ogg`);
const resultBase = (dir: string, slug: string, minutes: number, model: string, run: number, index: number) =>
  join(minutesDir(dir, slug, minutes), model, `run${run}`, `chunk_${pad3(index + 1)}`);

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

/** The phase-1 prompt for chunk i, given the chunks before it (run.ts phase1 + transcribe). */
const promptAfter = (previous: string | undefined) => buildChunkPrompt(previous ? previous.slice(-PIPELINE_DEFAULTS.prevMemoryChars) : '');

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
  texts: string[];
  records: ChunkRecord[];
  /** First chunk without a valid answer; = chunk count when the transcription is complete. */
  next: number;
}

/**
 * The saved answers of one transcription that are still valid, in order. Each chunk's request
 * carries the previous chunk's tail, so a redone chunk makes every later one stale.
 */
async function readChain(dir: string, lecture: Lecture, minutes: number, run: number, model: ModelOption): Promise<Chain> {
  const plan = lecture.plans.get(minutes)!;
  const texts: string[] = [];
  const records: ChunkRecord[] = [];
  for (const [i, chunk] of plan.chunks.entries()) {
    const base = resultBase(dir, lecture.slug, minutes, model.id, run, i);
    const record = await readRecord(base);
    if (!record || record.status === 'failed' || record.requestHash !== requestHash(model, promptAfter(texts[i - 1]), chunk.sha256) || !existsSync(`${base}.md`)) {
      return { texts, records, next: i };
    }
    texts.push((await readFile(`${base}.md`, 'utf8')).trim());
    records.push(record);
  }
  return { texts, records, next: plan.chunks.length };
}

// ------------------------------------------------------------------ plan

async function commandPlan(options: Options, dir: string) {
  const settings = settingsOf(options);
  const lectures = await loadLectures(dir, typeof options.only === 'string' ? list(options.only) : [], settings.minutes);
  console.log(`Modello: ${settings.model.id} · ripetizioni: ${settings.runs}\n`);
  let pending = 0;
  let total = 0;
  for (const lecture of lectures) {
    console.log(`${lecture.slug} (${clock(lecture.source.durationSec)}, ${lecture.source.description})`);
    for (const m of settings.minutes) {
      const plan = lecture.plans.get(m)!;
      const largest = Math.max(...plan.chunks.map(c => c.bytes));
      const left: number[] = [];
      for (let run = 1; run <= settings.runs; run += 1) left.push(plan.chunks.length - (await readChain(dir, lecture, m, run, settings.model)).next);
      pending += left.reduce((a, b) => a + b, 0);
      total += plan.chunks.length * settings.runs;
      const mode = largest > PIPELINE_DEFAULTS.inlineMaxBytes ? 'caricamento' : 'invio diretto';
      console.log(`  ${String(m).padStart(2)} min: ${String(plan.chunks.length).padStart(2)} blocchi, Opus max ${mib(largest)} (${mode}); da inviare per ripetizione: ${left.join(', ')}`);
    }
  }
  console.log(`\nTotale: ${total} richieste, ${total - pending} già salvate, ${pending} da inviare (più una per ogni risposta non valida da rigenerare).`);
}

// ------------------------------------------------------------------ run

class KeyPool {
  index = 0;
  client: GeminiClient;
  constructor(private keys: string[], private base: string) {
    this.client = new GeminiClient(keys[0], base);
  }
  /** False when every key is used up. */
  next(): boolean {
    this.index += 1;
    if (this.index >= this.keys.length) return false;
    this.client = new GeminiClient(this.keys[this.index], this.base);
    return true;
  }
  get label() {
    return `${this.index + 1}/${this.keys.length}`;
  }
}

class QuotaExhausted extends Error {}

async function generateWithAudio(pool: KeyPool, model: ModelOption, prompt: string, audio: Buffer, name: string): Promise<{ result: GenerateResult; mode: 'inline' | 'upload' }> {
  const client = pool.client;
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

async function commandRun(options: Options, dir: string) {
  const settings = settingsOf(options);
  const { model } = settings;
  const lectures = await loadLectures(dir, typeof options.only === 'string' ? list(options.only) : [], settings.minutes);
  let pending = 0;
  for (let run = 1; run <= settings.runs; run += 1) {
    for (const lecture of lectures) {
      for (const m of settings.minutes) pending += lecture.plans.get(m)!.chunks.length - (await readChain(dir, lecture, m, run, model)).next;
    }
  }
  console.log(`Modello: ${model.id}: ${pending} blocchi da trascrivere.`);
  if (!pending) return console.log('Niente da fare: esegui "fase1-report".');
  if (!options.yes) return console.log('Nessuna richiesta inviata. Aggiungi --yes per inviarle (consumano la quota delle chiavi).');
  const pool = new KeyPool(apiKeys(), opt(options, 'base', GEMINI_BASE));
  const gap = Number(opt(options, 'gap', DEFAULT_GAP_SEC));
  let lastCall = 0;
  const pace = async () => {
    const wait = gap - (Date.now() - lastCall) / 1000;
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
  };
  let sent = 0;

  /** One request, with the per-minute waits and the key rotation of the phase-2 bench. */
  const send = async (label: string, prompt: string, audio: Buffer, name: string) => {
    let quotaHits = 0;
    let failures = 0;
    for (;;) {
      await pace();
      try {
        return await generateWithAudio(pool, model, prompt, audio, name);
      } catch (error) {
        if (error instanceof GeminiHttpError && error.status === 429) {
          quotaHits += 1;
          const wait = error.retryAfterSec ?? 60;
          if (quotaHits <= 2 && wait <= 120) {
            console.log(`${label}: limite al minuto, attendo ${Math.ceil(wait)} s`);
            await sleep(wait + 2);
            continue;
          }
          if (!pool.next()) throw new QuotaExhausted();
          console.log(`${label}: quota della chiave esaurita, passo alla chiave ${pool.label}`);
          quotaHits = 0;
          continue;
        }
        if (error instanceof GeminiHttpError && [400, 401, 403, 404].includes(error.status)) {
          throw new Error(`Gemini ha rifiutato la richiesta (${error.status} ${error.apiStatus}): controlla chiave e modello. ${error.apiMessage}`, { cause: error });
        }
        failures += 1;
        if (failures >= 3) throw error;
        console.log(`${label}: ${error instanceof Error ? error.message : String(error)}, riprovo tra ${PIPELINE_DEFAULTS.phase1RetrySleepSec} s`);
        await sleep(PIPELINE_DEFAULTS.phase1RetrySleepSec);
      }
    }
  };

  try {
    // Run-major order: after a quota pause the first repetition is complete for every length.
    for (let run = 1; run <= settings.runs; run += 1) {
      for (const lecture of lectures) {
        for (const m of settings.minutes) {
          const plan = lecture.plans.get(m)!;
          const chain = await readChain(dir, lecture, m, run, model);
          for (let i = chain.next; i < plan.chunks.length; i += 1) {
            sent += 1;
            const label = `[${sent}/${pending}] ${lecture.slug} ${m} min run${run} blocco ${i + 1}/${plan.chunks.length}`;
            const prompt = promptAfter(chain.texts[i - 1]);
            const audio = await readFile(audioPath(dir, lecture.slug, m, i));
            const base = resultBase(dir, lecture.slug, m, model.id, run, i);
            await mkdir(resolve(base, '..'), { recursive: true });
            const started = Date.now();
            let requests = 0;
            let regenerated: string | undefined;
            let record: ChunkRecord;
            let text = '';
            try {
              for (;;) {
                requests += 1;
                const { result, mode } = await send(label, prompt, audio, `bench-${lecture.slug}-M${m}-${i + 1}`);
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
                  requestHash: requestHash(model, prompt, plan.chunks[i].sha256),
                  mode,
                  outputChars: text.length,
                  outputTokens: result.outputTokens,
                  thoughtsTokens: result.thoughtsTokens,
                  requests,
                  regenerated,
                  ms: Date.now() - started,
                  at: new Date().toISOString(),
                };
                break;
              }
            } catch (error) {
              if (error instanceof QuotaExhausted) throw error;
              const message = error instanceof Error ? error.message : String(error);
              await writeFile(`${base}.json`, JSON.stringify({ status: 'failed', requestHash: requestHash(model, prompt, plan.chunks[i].sha256), requests, error: message, ms: Date.now() - started, at: new Date().toISOString() } satisfies ChunkRecord, null, 2));
              console.log(`${label}: ✗ non riuscito (${message}). I blocchi seguenti di questa durata aspettano il prossimo "fase1-run".`);
              break;
            }
            await writeFile(`${base}.md`, text);
            await writeFile(`${base}.json`, JSON.stringify(record!, null, 2));
            chain.texts[i] = text.trim();
            const minutesOfAudio = plan.chunks[i].durationSec / 60;
            console.log(`${label}: ${text.length} caratteri (${Math.round(text.length / minutesOfAudio)} al minuto) in ${Math.round(record!.ms! / 1000)} s${record!.status === 'ok' ? '' : ` ⚠ ${record!.finishReason}`}`);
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
  run: number;
  plan: PlanFile;
  texts: string[];
  records: ChunkRecord[];
  text: string;
}

interface Row {
  slug: string;
  minutes: number;
  run: number;
  chunks: number;
  requests: number;
  chars: number;
  audioMinutes: number;
  truncated: number;
  regenerated: number;
  maxOutputTokens: number;
  repeated: number;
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

async function commandReport(options: Options, dir: string) {
  const settings = settingsOf(options);
  const { model } = settings;
  const refMinutes = Number(opt(options, 'ref', String(settings.minutes[0])));
  if (!settings.minutes.includes(refMinutes)) throw new Error(`--ref ${refMinutes} non è tra le durate di --minutes`);
  const lectures = await loadLectures(dir, typeof options.only === 'string' ? list(options.only) : [], settings.minutes);

  const done: Transcription[] = [];
  const incomplete: string[] = [];
  for (const lecture of lectures) {
    for (const m of settings.minutes) {
      for (let run = 1; run <= settings.runs; run += 1) {
        const plan = lecture.plans.get(m)!;
        const chain = await readChain(dir, lecture, m, run, model);
        if (chain.next < plan.chunks.length) incomplete.push(`${lecture.slug} ${m} min run${run}: ${chain.next}/${plan.chunks.length} blocchi`);
        else done.push({ slug: lecture.slug, minutes: m, run, plan, texts: chain.texts, records: chain.records, text: joinChunkTexts(chain.texts).trim() });
      }
    }
  }

  const rows: Row[] = [];
  const lostByRow = new Map<Row, TimedItem[]>();
  for (const lecture of lectures) {
    const ref = done.find(t => t.slug === lecture.slug && t.minutes === refMinutes && t.run === 1);
    if (!ref) continue;
    const items = timedItems(ref.texts, ref.plan.chunks);
    const refHas = presenceIn(ref.text);
    for (const t of done.filter(d => d.slug === lecture.slug && d !== ref)) {
      const has = presenceIn(t.text);
      const own = timedItems(t.texts, t.plan.chunks);
      const row: Row = {
        slug: t.slug,
        minutes: t.minutes,
        run: t.run,
        chunks: t.plan.chunks.length,
        requests: t.records.reduce((n, r) => n + (r.requests ?? 1), 0),
        chars: t.text.length,
        audioMinutes: lecture.source.durationSec / 60,
        truncated: t.records.filter(r => r.status === 'truncated').length,
        regenerated: t.records.filter(r => r.regenerated).length,
        maxOutputTokens: Math.max(0, ...t.records.map(r => r.outputTokens ?? 0)),
        repeated: repeatedSentences(t.text).repeated,
        kinds: recallByKind(items, has),
        thirds: recallByThird(items, t.plan.chunks, has),
        windows: recallByWindow(items, ref.plan.chunks, has),
        onlyHere: own.filter(item => !refHas(item)).length,
      };
      rows.push(row);
      lostByRow.set(row, items.filter(item => !has(item)));
    }
  }
  const refRows = done.filter(t => t.minutes === refMinutes && t.run === 1);

  const lines: string[] = [];
  lines.push('# Banco della fase 1 (durata dei blocchi)', '');
  lines.push(`Modello: ${model.id} · ${new Date().toLocaleString('it-IT')} · lezioni: ${lectures.length} · riferimento: blocchi da ${refMinutes} min, ripetizione 1`, '');
  if (!refRows.length) lines.push(`Manca la trascrizione di riferimento (${refMinutes} min, ripetizione 1) completa: niente da confrontare.`, '');

  const header = '| Blocchi | Rip. | Richieste | Caratteri al minuto | Troncati | Rigenerati | Numeri | Grassetti | Parole lunghe | Dettagli a inizio blocco | a metà | a fine | Solo qui | Frasi ripetute |';
  const rule = '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|';
  const refLine = (group: Transcription[]) => {
    const minutesTotal = group.reduce((t, g) => t + (lectures.find(l => l.slug === g.slug)!.source.durationSec / 60), 0);
    const chars = group.reduce((t, g) => t + g.text.length, 0);
    const requests = group.reduce((t, g) => t + g.records.reduce((n, r) => n + (r.requests ?? 1), 0), 0);
    const truncated = group.reduce((t, g) => t + g.records.filter(r => r.status === 'truncated').length, 0);
    const regenerated = group.reduce((t, g) => t + g.records.filter(r => r.regenerated).length, 0);
    const repeated = group.reduce((t, g) => t + repeatedSentences(g.text).repeated, 0);
    return `| **${refMinutes} min (riferimento)** | 1 | ${requests} | ${Math.round(chars / minutesTotal)} | ${truncated} | ${regenerated} | 100% | 100% | 100% | 100% | 100% | 100% | – | ${repeated} |`;
  };
  const rowLine = (label: string, group: Row[]) => {
    const minutesTotal = group.reduce((t, r) => t + r.audioMinutes, 0);
    const kinds = DETAIL_KINDS.map(kind => share(sumRecall(group.map(r => r.kinds[kind]))));
    const thirds = THIRDS.map((_, k) => share(sumRecall(group.map(r => r.thirds[k]))));
    return `| ${label} | ${group[0].run} | ${group.reduce((t, r) => t + r.requests, 0)} | ${Math.round(group.reduce((t, r) => t + r.chars, 0) / minutesTotal)} | ${group.reduce((t, r) => t + r.truncated, 0)} | ${group.reduce((t, r) => t + r.regenerated, 0)} | ${kinds.join(' | ')} | ${thirds.join(' | ')} | ${group.reduce((t, r) => t + r.onlyHere, 0)} | ${group.reduce((t, r) => t + r.repeated, 0)} |`;
  };
  const tableFor = (slugs: Set<string>) => {
    const out = [header, rule];
    const refs = refRows.filter(t => slugs.has(t.slug));
    if (refs.length) out.push(refLine(refs));
    for (const m of settings.minutes) {
      for (let run = 1; run <= settings.runs; run += 1) {
        const group = rows.filter(r => slugs.has(r.slug) && r.minutes === m && r.run === run);
        if (group.length) out.push(rowLine(m === refMinutes ? `${m} min (di nuovo)` : `${m} min`, group));
      }
    }
    return out;
  };

  // The summary pools the lectures with the first repetition complete for every length; further
  // repetitions (often only the reference's, to measure the noise) join when present.
  const fullSlugs = new Set(lectures.map(l => l.slug).filter(slug =>
    refRows.some(t => t.slug === slug) && settings.minutes.every(m => m === refMinutes || rows.some(r => r.slug === slug && r.minutes === m && r.run === 1))));
  lines.push('## Riepilogo', '', `Lezioni con la ripetizione 1 completa per tutte le durate: ${fullSlugs.size}. Percentuali: dettagli distinti del riferimento ancora presenti.`, '');
  if (fullSlugs.size) lines.push(...tableFor(fullSlugs), '');

  lines.push('## Come leggerlo', '');
  lines.push(
    `- **Riferimento**: la trascrizione con blocchi da ${refMinutes} minuti, ripetizione 1. Ogni altra trascrizione dice quanti dei suoi dettagli distinti (numeri e codici, grassetti, parole di almeno 10 lettere) contiene ancora, in qualunque punto della lezione.`,
    `- **${refMinutes} min (di nuovo)**: la stessa durata rifatta (--runs 2). Dà la variazione normale tra due trascrizioni uguali: una durata più lunga perde dettaglio solo se scende sotto questa riga.`,
    '- **Dettagli a inizio / metà / fine blocco**: gli stessi dettagli divisi per dove cadono nei blocchi della trascrizione misurata (terzi della durata del blocco). Se un blocco è troppo lungo, il calo si vede soprattutto a fine blocco.',
    '- **Solo qui**: dettagli di questa trascrizione assenti dal riferimento. Molti, insieme a percentuali alte, vogliono dire che è il riferimento ad averli persi, non questa.',
    '- **Caratteri al minuto**: testo prodotto per minuto di audio. Un calo netto con i blocchi lunghi è il primo segno di riassunto.',
    '- **Troncati**: blocchi finiti per limite di token (MAX_TOKENS): manca la parte finale.',
    '- I tempi dei dettagli sono stimati dalla posizione nel testo del blocco di riferimento: bastano per distinguere l\'inizio dalla fine di un blocco, non per trovare il secondo esatto.',
    '',
  );

  lines.push('## Per lezione', '');
  for (const lecture of lectures) {
    const ref = refRows.find(t => t.slug === lecture.slug);
    lines.push(`### ${lecture.source.title} (${clock(lecture.source.durationSec)})`, '');
    if (!ref) {
      lines.push(`Riferimento da ${refMinutes} min non completo.`, '');
      continue;
    }
    lines.push(...tableFor(new Set([lecture.slug])), '');
    const mine = rows.filter(r => r.slug === lecture.slug);
    if (mine.length) {
      lines.push(`Dettagli tenuti per finestra della lezione (i blocchi da ${refMinutes} min del riferimento):`, '');
      lines.push(`| Finestra | Dettagli | ${mine.map(r => `${r.minutes} min r${r.run}`).join(' | ')} |`, `|---|---|${mine.map(() => '---|').join('')}`);
      ref.plan.chunks.forEach((span, w) => {
        lines.push(`| ${clock(span.startSec)}–${clock(span.startSec + span.durationSec)} | ${mine[0].windows[w].total} | ${mine.map(r => share(r.windows[w])).join(' | ')} |`);
      });
      lines.push('');
    }
  }

  lines.push('## Numeri e grassetti persi (con il minuto stimato)', '');
  lines.push(`Esclusi quelli persi anche dalla ripetizione di ${refMinutes} min, quando c'è: sono variazione normale. Da controllare a mano sull'audio.`, '');
  for (const row of rows.filter(r => r.minutes !== refMinutes)) {
    const noise = new Set(rows.filter(r => r.slug === row.slug && r.minutes === refMinutes).flatMap(r => lostByRow.get(r)!.map(i => `${i.kind}:${i.item}`)));
    const lost = lostByRow.get(row)!.filter(i => i.kind !== 'parola' && !noise.has(`${i.kind}:${i.item}`));
    if (!lost.length) continue;
    lines.push(`- **${row.slug}, ${row.minutes} min, run ${row.run}** (${lost.length}): ${lost.slice(0, 40).map(i => `${i.item} (${clock(i.sec)})`).join(', ')}${lost.length > 40 ? ', …' : ''}`);
  }
  if (incomplete.length) lines.push('', '## Incompleti', '', ...incomplete.map(item => `- ${item}`));
  lines.push('');

  const markdown = lines.join('\n');
  await writeFile(join(dir, 'report.md'), markdown);
  await writeFile(join(dir, 'report.json'), JSON.stringify({ model: model.id, ref: refMinutes, minutes: settings.minutes, runs: settings.runs, rows, incomplete }, null, 2));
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

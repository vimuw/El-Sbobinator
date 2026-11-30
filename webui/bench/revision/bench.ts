// Phase-2 revision bench (CLI, started by run.mjs). Sends saved phase-1 texts through the same
// revision request as the app (sections from buildRevisionSections, kept away from audio seams;
// localMacroCleanup, PROMPT_REVISIONE, phase2Temperature) at several section limits, caches every
// answer on disk and compares what each limit kept. --prompt swaps PROMPT_REVISIONE for a candidate prompt file, with its own
// results folder and report. Commands: list, prepare, plan, run, report. See README.md.

import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { PROMPT_REVISIONE, profileModel } from '../../src/generationProfile';
import { GEMINI_BASE, GeminiClient, GeminiHttpError, type GenerateResult } from '../../src/web/pipeline/gemini';
import { PIPELINE_DEFAULTS } from '../../src/web/pipeline/run';
import { localMacroCleanup } from '../../src/web/pipeline/text';
import { apiKeys, list, opt, pad3, pct, sha256, sleep, slugify, type Options } from './cli';
import { measure, phase2Input, ratio, sectionPlan, type DetailMeasure, type Recall } from './metrics';
import { PHASE1_COMMANDS, PHASE1_HELP, phase1Main } from './phase1';
import { styleStats } from './style';

/** A lecture that can go into the bench: a desktop session folder or a lecture exported from the web app. */
interface Candidate {
  id: string;
  source: 'desktop' | 'web';
  slug: string;
  title: string;
  stage: string;
  model: string;
  macroLimit: number;
  chunkCount: number;
  /** Phase-1 texts, LF line ends. */
  chunks(): Promise<string[]>;
  /** The revision the app made back then, only when it covers the whole lecture. */
  production(): Promise<string[] | null>;
}

/** Written by export-web.js from the web app's checkpoints. */
interface WebExport {
  format: string;
  lectures: Array<{
    id: string;
    title: string;
    model: string;
    macroCharLimit: number;
    stage: string;
    chunkTexts: string[];
    revised: Array<string | null> | null;
    failedBlocks?: number[];
  }>;
}

interface LectureMeta {
  title: string;
  sessionId: string;
  source: 'desktop' | 'web';
  /** Model of the run that wrote the phase-1 text and the production revision. */
  model: string;
  chunks: number;
  chars: number;
  productionSections: number;
  productionLimit: number;
}

interface Lecture {
  slug: string;
  meta: LectureMeta;
  chunks: string[];
  production: string[] | null;
}

interface SectionRecord {
  status: 'ok' | 'truncated' | 'failed';
  finishReason?: string;
  /** sha256 of the exact text sent: a changed split or cleanup makes the cached answer stale. */
  inputHash: string;
  /** sha256 of the system prompt (trimmed, LF): an answer counts only for the prompt it was made with. */
  promptHash?: string;
  inputChars: number;
  outputChars?: number;
  outputTokens?: number;
  thoughtsTokens?: number;
  ms?: number;
  error?: string;
  at: string;
}

const DEFAULT_LIMITS = '22000,35000,45000';
const DEFAULT_RUNS = '2';
const DEFAULT_COUNT = '6';
/** 5 requests per minute on the free tier. */
const DEFAULT_GAP_SEC = '13';

function parseArgs(argv: string[]): { command: string; options: Options } {
  const [command = 'help', ...rest] = argv;
  const options: Options = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith('--')) throw new Error(`Argomento non riconosciuto: ${arg}`);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) options[arg.slice(2)] = true;
    else {
      options[arg.slice(2)] = next;
      i += 1;
    }
  }
  return { command, options };
}

const numbers = (value: string) => list(value).map(item => {
  const n = Number(item);
  if (!Number.isInteger(n) || n < 2000) throw new Error(`Limite non valido: ${item}`);
  return n;
});

const subjectOf = (title: string) => title.split(',')[0].trim().toLowerCase();

// ------------------------------------------------------------------ inputs

// The desktop wrote CRLF on Windows and read it back as LF (Python text mode): the split on
// "\n\n" must see LF, as the app's text always is.
const toLf = (text: string) => text.replace(/\r\n?/g, '\n');
const readLf = async (path: string) => toLf(await readFile(path, 'utf8'));

async function scanSessions(root: string): Promise<Candidate[]> {
  if (!existsSync(root)) throw new Error(`Cartella delle sessioni non trovata: ${root} (usa --sessions)`);
  const out: Candidate[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const chunkDir = join(dir, 'phase1_chunks');
    if (!existsSync(join(dir, 'session.json')) || !existsSync(chunkDir)) continue;
    let session: Record<string, unknown>;
    try {
      session = JSON.parse(await readFile(join(dir, 'session.json'), 'utf8'));
    } catch {
      continue;
    }
    const chunkFiles = (await readdir(chunkDir)).filter(name => /^chunk_\d{3}_\d+_\d+\.md$/.test(name)).sort();
    if (!chunkFiles.length) continue;
    const revDir = join(dir, 'phase2_revised');
    const revFiles = existsSync(revDir) ? (await readdir(revDir)).filter(name => /^rev_\d{3}\.md$/.test(name)).sort() : [];
    const settings = (session.settings ?? {}) as Record<string, unknown>;
    const input = (session.input ?? {}) as Record<string, unknown>;
    const fallbackTitle = String(input.path ?? entry.name).split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '');
    const title = String(session.title ?? fallbackTitle);
    const stage = String(session.stage ?? '');
    out.push({
      id: entry.name,
      source: 'desktop',
      slug: slugify(title),
      title,
      stage,
      model: String(settings.effective_model ?? settings.model ?? ''),
      macroLimit: Number(settings.macro_char_limit ?? 0),
      chunkCount: chunkFiles.length,
      chunks: () => Promise.all(chunkFiles.map(async name => (await readLf(join(chunkDir, name))).trim())),
      production: async () => (stage === 'done' && revFiles.length ? Promise.all(revFiles.map(name => readLf(join(revDir, name)))) : null),
    });
  }
  return uniqueSlugs(out);
}

async function readWebExport(path: string): Promise<Candidate[]> {
  const data: WebExport = JSON.parse(await readFile(path, 'utf8'));
  if (data.format !== 'el-sbobinator-phase1' || !Array.isArray(data.lectures)) throw new Error(`${path} non è un export di export-web.js`);
  return uniqueSlugs(data.lectures.filter(l => Array.isArray(l.chunkTexts) && l.chunkTexts.length).map(l => {
    // Sections included unrevised are not a revision to compare with.
    const revised = l.revised ?? [];
    const complete = l.stage === 'done' && revised.length > 0 && revised.every(t => typeof t === 'string' && t.trim()) && !l.failedBlocks?.length;
    return {
      id: l.id,
      source: 'web' as const,
      slug: `${slugify(l.title)}-web`,
      title: l.title,
      stage: l.stage,
      model: l.model,
      macroLimit: l.macroCharLimit,
      chunkCount: l.chunkTexts.length,
      chunks: async () => l.chunkTexts.map(text => toLf(text).trim()),
      production: async () => (complete ? (revised as string[]).map(toLf) : null),
    };
  }));
}

/** Same title twice (a lecture redone): -2, -3 after the first. */
function uniqueSlugs(candidates: Candidate[]): Candidate[] {
  const seen = new Map<string, number>();
  const sorted = [...candidates].sort((a, b) => b.chunkCount - a.chunkCount);
  for (const c of sorted) {
    const n = (seen.get(c.slug) ?? 0) + 1;
    seen.set(c.slug, n);
    if (n > 1) c.slug = `${c.slug}-${n}`;
  }
  return sorted;
}

/** Up to `count` finished lectures of at least 6 chunks (1.5 h), alternating subjects. */
function defaultPick(candidates: Candidate[], count: number): Candidate[] {
  const bySubject = new Map<string, Candidate[]>();
  for (const c of candidates.filter(c => c.stage === 'done' && c.chunkCount >= 6)) {
    const subject = subjectOf(c.title);
    bySubject.set(subject, [...(bySubject.get(subject) ?? []), c]);
  }
  const queues = [...bySubject.values()];
  const picked: Candidate[] = [];
  while (picked.length < count && queues.some(queue => queue.length)) {
    for (const queue of queues) if (queue.length && picked.length < count) picked.push(queue.shift()!);
  }
  return picked;
}

/** --from <export.json>: the web lectures; otherwise the desktop sessions. */
const candidatesOf = (options: Options, sessionsRoot: string) =>
  typeof options.from === 'string' ? readWebExport(resolve(options.from)) : scanSessions(opt(options, 'sessions', sessionsRoot));

async function loadLectures(dir: string, only: string[]): Promise<Lecture[]> {
  const inputs = join(dir, 'inputs');
  if (!existsSync(inputs)) throw new Error('Nessuna lezione preparata: esegui prima "prepare".');
  const lectures: Lecture[] = [];
  for (const slug of (await readdir(inputs)).sort()) {
    if (only.length && !only.includes(slug)) continue;
    const folder = join(inputs, slug);
    if (!existsSync(join(folder, 'meta.json'))) continue;
    const meta: LectureMeta = JSON.parse(await readFile(join(folder, 'meta.json'), 'utf8'));
    const chunks: string[] = [];
    for (let i = 1; i <= meta.chunks; i += 1) chunks.push(await readFile(join(folder, `chunk_${pad3(i)}.md`), 'utf8'));
    let production: string[] | null = null;
    if (meta.productionSections) {
      production = [];
      for (let i = 1; i <= meta.productionSections; i += 1) production.push(await readFile(join(folder, 'production', `rev_${pad3(i)}.md`), 'utf8'));
    }
    lectures.push({ slug, meta, chunks, production });
  }
  if (!lectures.length) throw new Error('Nessuna lezione corrisponde a --only.');
  return lectures;
}

// ------------------------------------------------------------------ commands

async function commandList(options: Options, sessionsRoot: string) {
  const candidates = await candidatesOf(options, sessionsRoot);
  const picked = new Set(defaultPick(candidates, Number(opt(options, 'count', DEFAULT_COUNT))));
  console.log(`${typeof options.from === 'string' ? 'Lezioni esportate dal web' : 'Sessioni del desktop'} con testo di fase 1 (* = scelta predefinita di "prepare"):\n`);
  for (const c of candidates) {
    console.log(`${picked.has(c) ? '*' : ' '} ${c.slug.padEnd(44)} ${String(c.chunkCount).padStart(2)} blocchi  ${c.stage.padEnd(6)}  ${c.model.padEnd(18)}  id ${c.id.slice(0, 10)}`);
  }
}

async function commandPrepare(options: Options, dir: string, sessionsRoot: string) {
  const candidates = await candidatesOf(options, sessionsRoot);
  const pick = typeof options.pick === 'string' ? list(options.pick) : [];
  const chosen = pick.length
    ? pick.map(key => {
      const found = candidates.find(c => c.slug === key || c.id.startsWith(key));
      if (!found) throw new Error(`Lezione non trovata: ${key} (vedi "list")`);
      return found;
    })
    : defaultPick(candidates, Number(opt(options, 'count', DEFAULT_COUNT)));
  for (const c of chosen) {
    const folder = join(dir, 'inputs', c.slug);
    if (existsSync(join(folder, 'meta.json')) && !options.force) {
      console.log(`= ${c.slug} già preparata`);
      continue;
    }
    await mkdir(join(folder, 'production'), { recursive: true });
    const chunks = await c.chunks();
    for (const [i, text] of chunks.entries()) await writeFile(join(folder, `chunk_${pad3(i + 1)}.md`), text);
    const production = await c.production();
    for (const [i, text] of (production ?? []).entries()) await writeFile(join(folder, 'production', `rev_${pad3(i + 1)}.md`), text);
    const chars = chunks.reduce((total, text) => total + text.length, 0);
    const meta: LectureMeta = {
      title: c.title,
      sessionId: c.id,
      source: c.source,
      model: c.model,
      chunks: chunks.length,
      chars,
      productionSections: production?.length ?? 0,
      productionLimit: c.macroLimit,
    };
    await writeFile(join(folder, 'meta.json'), JSON.stringify(meta, null, 2));
    const sections = sectionPlan(chunks, c.macroLimit || 22000).sections.length;
    const check = production && sections !== production.length ? ` ⚠ il banco fa ${sections} sezioni, l'app ne aveva ${production.length}` : '';
    console.log(`+ ${c.slug}: ${meta.chunks} blocchi, ${chars.toLocaleString('it-IT')} caratteri, ${c.model}${check}`);
  }
  console.log(`\nLezioni in ${join(dir, 'inputs')}`);
}

function sectionPath(dir: string, settings: Settings, slug: string, limit: number, run: number, index: number) {
  // The app's prompt keeps the plain model folder, so answers saved before --prompt stay valid.
  const folder = settings.promptName ? `${settings.model}--${settings.promptName}` : settings.model;
  return join(dir, 'results', folder, slug, `L${limit}`, `run${run}`, `sec_${pad3(index + 1)}`);
}

/** A saved answer still valid for this exact request (same text sent, same prompt). */
const isCurrent = (record: SectionRecord | null, text: string, settings: Settings) =>
  !!record && record.status !== 'failed' && record.inputHash === sha256(text) && record.promptHash === sha256(settings.prompt);

/** The exact text the app sends for a section (run.ts revise()). */
function revisionInput(section: string): string {
  const source = section.trim();
  const [cleaned] = localMacroCleanup(source);
  return (cleaned || source).trim();
}

async function readRecord(base: string): Promise<SectionRecord | null> {
  try {
    return JSON.parse(await readFile(`${base}.json`, 'utf8'));
  } catch {
    return null;
  }
}

interface Settings {
  limits: number[];
  runs: number;
  model: string;
  /** System prompt of the revision: the app's, or the file given with --prompt. */
  prompt: string;
  /** '' for the app's prompt, otherwise the --prompt file name without extension. */
  promptName: string;
}

function settingsOf(options: Options): Settings {
  const runs = Number(opt(options, 'runs', DEFAULT_RUNS));
  if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs deve essere un intero >= 1');
  let prompt = PROMPT_REVISIONE.replace(/\r\n?/g, '\n').trim();
  let promptName = '';
  if (typeof options.prompt === 'string') {
    const path = resolve(options.prompt);
    if (!existsSync(path)) throw new Error(`Prompt non trovato: ${path}`);
    prompt = readFileSync(path, 'utf8').replace(/\r\n?/g, '\n').trim();
    promptName = basename(path, extname(path)).replace(/[^a-zA-Z0-9-]+/g, '-');
    if (!prompt || !promptName) throw new Error(`Prompt vuoto o nome non valido: ${path}`);
  }
  return { limits: numbers(opt(options, 'limits', DEFAULT_LIMITS)), runs, model: profileModel(opt(options, 'model', '')).id, prompt, promptName };
}

const describe = (settings: Settings) => `Modello: ${settings.model} · prompt: ${settings.promptName || "quello dell'app"}`;

interface Job {
  lecture: Lecture;
  limit: number;
  run: number;
  index: number;
  total: number;
  text: string;
  base: string;
}

async function pendingJobs(dir: string, lectures: Lecture[], settings: Settings): Promise<{ jobs: Job[]; cached: number }> {
  const jobs: Job[] = [];
  let cached = 0;
  // Run-major order: after a quota pause the first runs are complete for every limit.
  for (let run = 1; run <= settings.runs; run += 1) {
    for (const lecture of lectures) {
      for (const limit of settings.limits) {
        const { sections } = sectionPlan(lecture.chunks, limit);
        for (const [index, section] of sections.entries()) {
          const text = revisionInput(section);
          const base = sectionPath(dir, settings, lecture.slug, limit, run, index);
          if (isCurrent(await readRecord(base), text, settings) && existsSync(`${base}.md`)) cached += 1;
          else jobs.push({ lecture, limit, run, index, total: sections.length, text, base });
        }
      }
    }
  }
  return { jobs, cached };
}

async function commandPlan(options: Options, dir: string) {
  const settings = settingsOf(options);
  const lectures = await loadLectures(dir, typeof options.only === 'string' ? list(options.only) : []);
  console.log(`${describe(settings)} · ripetizioni: ${settings.runs}\n`);
  console.log(`${'lezione'.padEnd(40)} ${'caratteri'.padStart(9)}  ${settings.limits.map(l => `L${l}: sez. (giunz. spezzate)`.padEnd(28)).join('')}`);
  const perRun = new Map<number, number>(settings.limits.map(l => [l, 0]));
  for (const lecture of lectures) {
    const cells = settings.limits.map(limit => {
      const plan = sectionPlan(lecture.chunks, limit);
      perRun.set(limit, perRun.get(limit)! + plan.sections.length);
      const longest = Math.max(...plan.sections.map(s => s.length));
      return `${plan.sections.length} (${plan.splitSeams.length}/${plan.seams.length}) max ${Math.round(longest / 1000)}k`.padEnd(28);
    });
    console.log(`${lecture.slug.padEnd(40)} ${phase2Input(lecture.chunks).length.toLocaleString('it-IT').padStart(9)}  ${cells.join('')}`);
  }
  const { jobs, cached } = await pendingJobs(dir, lectures, settings);
  const oneRun = [...perRun.values()].reduce((a, b) => a + b, 0);
  console.log(`\nRichieste per ripetizione: ${settings.limits.map(l => `L${l} ${perRun.get(l)}`).join(', ')} = ${oneRun}`);
  console.log(`Totale: ${oneRun * settings.runs} richieste, ${cached} già salvate, ${jobs.length} da inviare.`);
}

async function revise(client: GeminiClient, settings: Settings, text: string): Promise<GenerateResult> {
  return client.generate({
    model: settings.model,
    systemInstruction: settings.prompt,
    parts: [{ text }],
    temperature: PIPELINE_DEFAULTS.phase2Temperature,
    signal: AbortSignal.timeout(PIPELINE_DEFAULTS.requestTimeoutSec * 1000),
  });
}

async function commandRun(options: Options, dir: string) {
  const settings = settingsOf(options);
  const lectures = await loadLectures(dir, typeof options.only === 'string' ? list(options.only) : []);
  const { jobs, cached } = await pendingJobs(dir, lectures, settings);
  console.log(`${describe(settings)}: ${jobs.length} richieste da inviare, ${cached} già salvate.`);
  if (!jobs.length) return console.log('Niente da fare: esegui "report".');
  if (!options.yes) return console.log('Nessuna richiesta inviata. Aggiungi --yes per inviarle (consumano la quota delle chiavi).');
  const keys = apiKeys();
  const gap = Number(opt(options, 'gap', DEFAULT_GAP_SEC));
  // --base: a local fake Gemini, to try the bench without spending quota.
  const base = opt(options, 'base', GEMINI_BASE);
  let keyIndex = 0;
  let client = new GeminiClient(keys[0], base);
  let lastCall = 0;
  const pace = async () => {
    const wait = gap - (Date.now() - lastCall) / 1000;
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
  };

  for (const [n, job] of jobs.entries()) {
    const label = `[${n + 1}/${jobs.length}] ${job.lecture.slug} L${job.limit} run${job.run} sezione ${job.index + 1}/${job.total}`;
    let failures = 0;
    let quotaHits = 0;
    for (;;) {
      await pace();
      const started = Date.now();
      try {
        const result = await revise(client, settings, job.text);
        if (!result.text) throw new Error(`risposta vuota (${result.finishReason ?? 'nessun motivo'})`);
        const status = result.finishReason === 'STOP' ? 'ok' : 'truncated';
        await mkdir(resolve(job.base, '..'), { recursive: true });
        await writeFile(`${job.base}.md`, result.text);
        const record: SectionRecord = {
          status,
          finishReason: result.finishReason,
          inputHash: sha256(job.text),
          promptHash: sha256(settings.prompt),
          inputChars: job.text.length,
          outputChars: result.text.length,
          outputTokens: result.outputTokens,
          thoughtsTokens: result.thoughtsTokens,
          ms: Date.now() - started,
          at: new Date().toISOString(),
        };
        await writeFile(`${job.base}.json`, JSON.stringify(record, null, 2));
        console.log(`${label}: ${job.text.length} → ${result.text.length} caratteri in ${Math.round(record.ms / 1000)} s${status === 'ok' ? '' : ` ⚠ ${result.finishReason}`}`);
        break;
      } catch (error) {
        if (error instanceof GeminiHttpError && error.status === 429) {
          quotaHits += 1;
          const wait = error.retryAfterSec ?? 60;
          if (quotaHits <= 2 && wait <= 120) {
            console.log(`${label}: limite al minuto, attendo ${Math.ceil(wait)} s`);
            await sleep(wait + 2);
            continue;
          }
          keyIndex += 1;
          if (keyIndex >= keys.length) {
            console.log(`\nQuota esaurita su tutte le chiavi. Le ${n} risposte salvate restano: rilancia "run" più tardi per continuare.`);
            return;
          }
          console.log(`${label}: quota della chiave ${keyIndex} esaurita, passo alla chiave ${keyIndex + 1}/${keys.length}`);
          client = new GeminiClient(keys[keyIndex], base);
          quotaHits = 0;
          continue;
        }
        if (error instanceof GeminiHttpError && [400, 401, 403, 404].includes(error.status)) {
          throw new Error(`Gemini ha rifiutato la richiesta (${error.status} ${error.apiStatus}): controlla chiave e modello. ${error.apiMessage}`, { cause: error });
        }
        failures += 1;
        const message = error instanceof Error ? error.message : String(error);
        if (failures < 3) {
          console.log(`${label}: ${message}, riprovo tra 20 s`);
          await sleep(20);
          continue;
        }
        await mkdir(resolve(job.base, '..'), { recursive: true });
        const record: SectionRecord = { status: 'failed', inputHash: sha256(job.text), promptHash: sha256(settings.prompt), inputChars: job.text.length, error: message, ms: Date.now() - started, at: new Date().toISOString() };
        await writeFile(`${job.base}.json`, JSON.stringify(record, null, 2));
        console.log(`${label}: ✗ non riuscita (${message}); la riprovo al prossimo "run"`);
        break;
      }
    }
  }
  console.log('\nFatto: esegui "report".');
}

// ------------------------------------------------------------------ report

interface RunResult {
  slug: string;
  limit: number;
  run: number;
  sections: number;
  truncated: number;
  measure: DetailMeasure;
}

interface Aggregate {
  lengthRatio: number;
  numbers: number;
  bold: number;
  headings: number;
  words: number;
  repeatedOut: number;
  repeatedShare: number;
  repeatedIn: number;
}

function aggregate(measures: DetailMeasure[]): Aggregate {
  const sum = (pick: (m: DetailMeasure) => number) => measures.reduce((total, m) => total + pick(m), 0);
  const recallOf = (pick: (m: DetailMeasure) => Recall) => ratio(sum(m => pick(m).kept), sum(m => pick(m).total));
  return {
    lengthRatio: sum(m => m.outputChars) / Math.max(1, sum(m => m.inputChars)),
    numbers: recallOf(m => m.numbers),
    bold: recallOf(m => m.bold),
    headings: recallOf(m => m.headings),
    words: recallOf(m => m.words),
    repeatedOut: sum(m => m.repeatedOut.repeated),
    repeatedShare: ratio(sum(m => m.repeatedOut.repeated), sum(m => m.repeatedOut.sentences)),
    repeatedIn: sum(m => m.repeatedIn.repeated),
  };
}

/** Mean over runs, with the min–max range when there is more than one run. */
function cell(values: number[], format: (v: number) => string): string {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (values.length < 2) return format(mean);
  return `${format(mean)} (${format(Math.min(...values))}–${format(Math.max(...values))})`;
}

async function commandReport(options: Options, dir: string) {
  const settings = settingsOf(options);
  const lectures = await loadLectures(dir, typeof options.only === 'string' ? list(options.only) : []);
  const results: RunResult[] = [];
  const incomplete: string[] = [];
  const production: Array<{ slug: string; label: string; measure: DetailMeasure }> = [];
  const seams = new Map<number, [split: number, total: number]>(settings.limits.map(l => [l, [0, 0]]));
  const sectionsPerLimit = new Map<number, number>(settings.limits.map(l => [l, 0]));

  for (const lecture of lectures) {
    const input = phase2Input(lecture.chunks).trim();
    if (lecture.production) production.push({ slug: lecture.slug, label: `${lecture.meta.source ?? 'desktop'}, ${lecture.meta.model}, ${lecture.meta.productionLimit || 22000}`, measure: measure(input, lecture.production.map(s => s.trim()).filter(Boolean).join('\n\n')) });
    for (const limit of settings.limits) {
      const plan = sectionPlan(lecture.chunks, limit);
      const [split, total] = seams.get(limit)!;
      seams.set(limit, [split + plan.splitSeams.length, total + plan.seams.length]);
      sectionsPerLimit.set(limit, sectionsPerLimit.get(limit)! + plan.sections.length);
      for (let run = 1; run <= settings.runs; run += 1) {
        const texts: string[] = [];
        let truncated = 0;
        let missing = 0;
        for (const [index, section] of plan.sections.entries()) {
          const base = sectionPath(dir, settings, lecture.slug, limit, run, index);
          const record = await readRecord(base);
          if (!isCurrent(record, revisionInput(section), settings) || !existsSync(`${base}.md`)) {
            missing += 1;
            continue;
          }
          if (record!.status === 'truncated') truncated += 1;
          texts.push((await readFile(`${base}.md`, 'utf8')).trim());
        }
        if (missing) incomplete.push(`${lecture.slug} L${limit} run${run}: ${missing}/${plan.sections.length} sezioni mancanti`);
        else results.push({ slug: lecture.slug, limit, run, sections: plan.sections.length, truncated, measure: measure(input, texts.filter(Boolean).join('\n\n')) });
      }
    }
  }

  // Paired comparison: a lecture's run counts only when every limit has it complete.
  const complete = (slug: string, run: number) => settings.limits.every(limit => results.some(r => r.slug === slug && r.run === run && r.limit === limit));
  const paired = results.filter(r => complete(r.slug, r.run));
  const pairs = new Set(paired.map(r => `${r.slug}#${r.run}`));
  const runsPresent = [...new Set(paired.map(r => r.run))].sort();
  const baseLimit = Math.min(...settings.limits);

  const lines: string[] = [];
  lines.push('# Banco della revisione (fase 2)', '');
  lines.push(`${describe(settings)} · ${new Date().toLocaleString('it-IT')} · lezioni: ${lectures.length} · confronti appaiati (lezione × ripetizione): ${pairs.size}`, '');
  if (incomplete.length) lines.push(`Incompleti, esclusi: ${incomplete.length} (vedi in fondo).`, '');

  const header = '| Limite | Sezioni per lezione | Giunzioni spezzate | Lunghezza | Numeri e codici | Grassetti | Titoli | Parole lunghe | Frasi ripetute | Troncate |';
  const rule = '|---|---|---|---|---|---|---|---|---|---|';
  lines.push('## Riepilogo', '', 'Media sulle ripetizioni, tra parentesi minimo e massimo. Percentuali: quanto della fase 1 è rimasto.', '', header, rule);
  if (paired.length) {
    const phase1 = aggregate(paired.filter(r => r.limit === baseLimit).map(r => r.measure));
    lines.push(`| fase 1 (senza revisione) | – | – | 100% | 100% | 100% | 100% | 100% | ${Math.round(phase1.repeatedIn / runsPresent.length)} | – |`);
  }
  const pairedSlugs = new Set(paired.map(r => r.slug));
  for (const label of [...new Set(production.map(p => p.label))]) {
    const group = production.filter(p => p.label === label && pairedSlugs.has(p.slug));
    if (!group.length) continue;
    const a = aggregate(group.map(p => p.measure));
    lines.push(`| revisione originale (${label}; ${group.length} lez.) | – | – | ${pct(a.lengthRatio)} | ${pct(a.numbers)} | ${pct(a.bold)} | ${pct(a.headings)} | ${pct(a.words)} | ${a.repeatedOut} (${pct(a.repeatedShare)}) | – |`);
  }
  for (const limit of settings.limits) {
    const perRun = runsPresent.map(run => aggregate(paired.filter(r => r.limit === limit && r.run === run).map(r => r.measure)));
    const [split, total] = seams.get(limit)!;
    const truncated = paired.filter(r => r.limit === limit).reduce((t, r) => t + r.truncated, 0);
    if (!perRun.length) {
      lines.push(`| ${limit} | ${(sectionsPerLimit.get(limit)! / lectures.length).toFixed(1)} | ${split}/${total} | – | – | – | – | – | – | – |`);
      continue;
    }
    lines.push(`| ${limit} | ${(sectionsPerLimit.get(limit)! / lectures.length).toFixed(1)} | ${split}/${total} | ${cell(perRun.map(a => a.lengthRatio), pct)} | ${cell(perRun.map(a => a.numbers), pct)} | ${cell(perRun.map(a => a.bold), pct)} | ${cell(perRun.map(a => a.headings), pct)} | ${cell(perRun.map(a => a.words), pct)} | ${cell(perRun.map(a => a.repeatedOut), v => String(Math.round(v)))} | ${truncated} |`);
  }
  lines.push('', '## Come leggerlo', '');
  lines.push(
    '- **Numeri e codici, Grassetti, Parole lunghe**: voci distinte della fase 1 ancora presenti nella lezione revisionata. Una ripetizione tolta non le abbassa (resta un\'occorrenza); un dettaglio perso sì.',
    '- **Titoli**: titoli della fase 1 ancora presenti come titoli. Un titolo doppio alla giunzione unito a quello vicino non conta come perso.',
    '- **Frasi ripetute**: frasi di almeno 10 parole che ripetono una frase precedente (stesse terne di parole per almeno il 60%). Le riformulazioni complete sfuggono: è un minimo.',
    '- **Giunzioni spezzate**: giunzioni tra blocchi audio con un confine di sezione a meno di 2000 caratteri; i loro doppioni finiscono in due revisioni separate.',
    '- Un limite più alto vale la pena solo se le colonne del dettaglio non scendono oltre la variazione tra una ripetizione e l\'altra e le frasi ripetute calano.',
    '',
  );

  lines.push('## Per lezione', '', `| Lezione | Limite | Lunghezza | Numeri | Grassetti | Titoli | Parole lunghe | Frasi ripetute (fase 1 → dopo) |`, '|---|---|---|---|---|---|---|---|');
  for (const lecture of lectures) {
    for (const limit of settings.limits) {
      const rows = paired.filter(r => r.slug === lecture.slug && r.limit === limit).map(r => aggregate([r.measure]));
      if (!rows.length) continue;
      const repeatedIn = paired.find(r => r.slug === lecture.slug)!.measure.repeatedIn.repeated;
      lines.push(`| ${lecture.slug} | ${limit} | ${cell(rows.map(a => a.lengthRatio), pct)} | ${cell(rows.map(a => a.numbers), pct)} | ${cell(rows.map(a => a.bold), pct)} | ${cell(rows.map(a => a.headings), pct)} | ${cell(rows.map(a => a.words), pct)} | ${repeatedIn} → ${cell(rows.map(a => a.repeatedOut), v => String(Math.round(v)))} |`);
    }
  }

  lines.push('', `## Dettagli persi solo con i limiti più alti (rispetto a ${baseLimit}, stessa ripetizione)`, '');
  for (const lecture of lectures) {
    for (const limit of settings.limits.filter(l => l !== baseLimit)) {
      for (const run of runsPresent) {
        const base = paired.find(r => r.slug === lecture.slug && r.limit === baseLimit && r.run === run);
        const other = paired.find(r => r.slug === lecture.slug && r.limit === limit && r.run === run);
        if (!base || !other) continue;
        const extra = (pick: (m: DetailMeasure) => Recall) => {
          const kept = new Set(pick(base.measure).lost);
          return pick(other.measure).lost.filter(item => !kept.has(item));
        };
        const lostNumbers = extra(m => m.numbers);
        const lostBold = extra(m => m.bold);
        if (!lostNumbers.length && !lostBold.length) continue;
        lines.push(`- **${lecture.slug}, ${limit}, run ${run}**: numeri ${lostNumbers.slice(0, 20).join(', ') || '–'}; grassetti ${lostBold.slice(0, 20).join(', ') || '–'}`);
      }
    }
  }

  lines.push('', '## Rispetto alla revisione originale (numeri e grassetti persi solo da una delle due)', '');
  for (const lecture of lectures) {
    const original = production.find(p => p.slug === lecture.slug);
    if (!original) continue;
    for (const result of paired.filter(r => r.slug === lecture.slug)) {
      const onlyIn = (a: DetailMeasure, b: DetailMeasure, pick: (m: DetailMeasure) => Recall) => {
        const lostInB = new Set(pick(b).lost);
        return pick(a).lost.filter(item => !lostInB.has(item));
      };
      const show = (items: string[]) => items.slice(0, 20).join(', ') || '–';
      lines.push(
        `- **${lecture.slug}, ${result.limit}, run ${result.run}**`,
        `  - persi qui, tenuti dall'originale: numeri ${show(onlyIn(result.measure, original.measure, m => m.numbers))}; grassetti ${show(onlyIn(result.measure, original.measure, m => m.bold))}`,
        `  - persi dall'originale, tenuti qui: numeri ${show(onlyIn(original.measure, result.measure, m => m.numbers))}; grassetti ${show(onlyIn(original.measure, result.measure, m => m.bold))}`,
      );
    }
  }

  lines.push('', '## Esempi di frasi ripetute rimaste', '');
  for (const limit of settings.limits) {
    const sample = paired.find(r => r.limit === limit && r.measure.repeatedOut.examples.length);
    if (!sample) continue;
    lines.push(`### ${limit} (${sample.slug}, run ${sample.run})`, '');
    for (const [earlier, later] of sample.measure.repeatedOut.examples.slice(0, 3)) lines.push(`- «${earlier.slice(0, 200)}»`, `  «${later.slice(0, 200)}»`);
    lines.push('');
  }
  if (incomplete.length) lines.push('## Incompleti', '', ...incomplete.map(item => `- ${item}`), '');

  const markdown = lines.join('\n');
  const name = settings.promptName ? `report-${settings.promptName}` : 'report';
  await writeFile(join(dir, `${name}.md`), markdown);
  await writeFile(join(dir, `${name}.json`), JSON.stringify({ model: settings.model, prompt: settings.promptName || 'app', limits: settings.limits, runs: settings.runs, results, production, incomplete }, null, 2));
  console.log(markdown.split('\n## Come leggerlo')[0]);
  console.log(`\nReport completo: ${join(dir, `${name}.md`)}`);
}

/** Language of the phase-1 text: the bench lectures, or the lectures of a web export with --from. */
async function commandStyle(options: Options, dir: string) {
  const rows: Array<{ name: string; model: string; text: string }> = [];
  if (typeof options.from === 'string') {
    for (const c of await readWebExport(resolve(options.from))) rows.push({ name: c.slug, model: c.model, text: (await c.chunks()).join('\n\n') });
  } else {
    for (const l of await loadLectures(dir, typeof options.only === 'string' ? list(options.only) : [])) rows.push({ name: l.slug, model: l.meta.model, text: l.chunks.join('\n\n') });
  }
  rows.sort((a, b) => a.model.localeCompare(b.model) || a.name.localeCompare(b.name));
  console.log('Linguaggio della fase 1 (frasi di prosa: titoli, elenchi e tabelle esclusi)\n');
  console.log('| Lezione | Modello | Parole | Parole per frase | Frasi > 35 parole | "-zione" ogni 1000 | Formule burocratiche ogni 1000 | Righe a elenco | Righe di tabella |');
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const row of rows) {
    const s = styleStats(row.text);
    console.log(`| ${row.name} | ${row.model} | ${s.words} | ${s.sentenceWords.toFixed(1)} | ${pct(s.longSentenceShare)} | ${s.nominalPer1k.toFixed(1)} | ${s.formulaPer1k.toFixed(1)} | ${pct(s.listShare)} | ${s.tableRows} |`);
  }
}

const HELP = `Banco della revisione (fase 2)

  list      sessioni del desktop con testo di fase 1
  prepare   copia le lezioni nel banco (--pick slug,slug | --count 6, --force, --from export.json)
  plan      sezioni, giunzioni spezzate e richieste per ogni limite (nessuna chiamata)
  run       invia le revisioni mancanti (--yes per inviarle davvero, --gap 13, --base <url> per un finto Gemini)
  report    confronta i limiti e scrive report.md
  style     misura il linguaggio della fase 1 (lunghezza delle frasi, stile nominale); --from export.json

Opzioni comuni: --limits ${DEFAULT_LIMITS}  --runs ${DEFAULT_RUNS}  --model <id>  --prompt <file.md>  --only slug,slug  --dir <cartella>
Chiavi: GEMINI_API_KEY oppure GEMINI_API_KEYS=chiave1,chiave2

${PHASE1_HELP}`;

export async function main(argv: string[], root: string) {
  const { command, options } = parseArgs(argv);
  if (PHASE1_COMMANDS.includes(command)) return phase1Main(command, options, resolve(opt(options, 'dir', join(root, '.bench', 'phase1'))));
  const dir = resolve(opt(options, 'dir', join(root, '.bench', 'revision')));
  const sessionsRoot = join(process.env.LOCALAPPDATA ?? '', 'El Sbobinator', 'sessions');
  if (command === 'list') return commandList(options, sessionsRoot);
  if (command === 'prepare') return commandPrepare(options, dir, sessionsRoot);
  if (command === 'plan') return commandPlan(options, dir);
  if (command === 'run') return commandRun(options, dir);
  if (command === 'report') return commandReport(options, dir);
  if (command === 'style') return commandStyle(options, dir);
  console.log(HELP);
}

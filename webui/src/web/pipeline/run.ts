// The browser pipeline: phase 1 transcription, phase 2 revision, export. Mirrors
// el_sbobinator/services/phase1_service.py, revision_service.py and export_service.py.
// Audio work (cut, Opus encode) lives behind AudioSource, in a worker in the browser.

import { PROMPT_REVISIONE, PROMPT_SISTEMA, buildChunkPrompt, profileModel } from '../../generationProfile';
import { PROGRESS_SPAN, phaseText } from '../../phaseLabels';
import { buildBody, buildFinalMarkdown } from './export';
import { GeminiClient, type GeminiFile, type GenerateResult, type GenerateUsage, type Part } from './gemini';
import {
  CancelledError,
  CircuitBreakerExhaustedError,
  DegenerateOutputError,
  QuotaDailyLimitError,
  errorCode,
  errorText,
  failureReason,
  isInvalidKey,
  isModelAccessError,
  isQuotaRelated,
  retryWithQuota,
  withKeyRotation,
  type KeyRing,
  type RetryEnv,
} from './retry';
import type { ChunkPlan, CheckpointStore, PipelineSettings, SessionState } from './session';
import { buildRevisionSections, detectDegenerateOutput, localMacroCleanup, safeOutputBasename } from './text';

/**
 * The per-minute 429 still on after Google's retry delay: retryWithQuota gives up with a
 * quota-related breaker. A pause, like the daily quota, not a busy server.
 */
const isMinuteLimitPause = (error: unknown): boolean =>
  error instanceof CircuitBreakerExhaustedError && isQuotaRelated(errorText(error), null);

// Desktop defaults for new sessions (pipeline_settings.build_default_pipeline_settings and the services).
export const PIPELINE_DEFAULTS = {
  overlapSeconds: 60,
  phase2Temperature: 0.1,
  /** inline_audio_max_mb: larger chunks go through the Files API. */
  inlineMaxBytes: 6 * 1024 * 1024,
  /** phase1_service: prev_memory = generated_text[-2000:]. */
  prevMemoryChars: 2000,
  /** sleep_with_cancel(cancelled, 5) between chunks and between sections. */
  pauseBetweenCallsSec: 5,
  phase1RetrySleepSec: 30,
  phase2RetrySleepSec: 20,
  requestTimeoutSec: 600,
};

export function defaultSettings(model: string): PipelineSettings {
  const option = profileModel(model);
  const chunkSec = option.default_chunk_minutes * 60;
  return { model: option.id, chunkSec, stepSec: Math.max(1, chunkSec - PIPELINE_DEFAULTS.overlapSeconds), macroCharLimit: option.default_macro_char_limit };
}

export interface PreparedAudio {
  blob: Blob;
  mimeType: string;
  /** opus: re-encoded for inline sending; original: the cut chunk, sent through the Files API. */
  codec: 'opus' | 'original';
  encodeMs: number;
  note?: string;
}

export interface CutResult {
  plan: ChunkPlan[];
  durationSec: number;
  cutMs: number;
  description: string;
}

export interface AudioSource {
  cut(chunkSec: number, stepSec: number): Promise<CutResult>;
  prepare(index: number): Promise<PreparedAudio>;
  toBase64(blob: Blob): Promise<string>;
}

export interface PipelineReporter {
  /** The step's phase text (updatePhase); retry notices replace it until restorePhase. */
  phase(text: string): void;
  notice(text: string): void;
  console(line: string): void;
  progress(fraction: number): void;
  /** `audioSec`: the lecture's length, once the audio is cut. */
  totals(chunks: number, macro: number | null, audioSec?: number): void;
  /** `audioSec` (chunks only): the seconds of lecture the finished chunks cover. */
  workDone(kind: 'chunks' | 'macro', done: number, total: number, audioSec?: number): void;
  /** A lasting problem shown in the processing banner until the file ends (null clears it). */
  warning?(code: string, message: string | null): void;
}

// Banner warning codes, shared with the desktop where it has the same warning (generation_service.py,
// revision_service.py).
export const RUN_WARNING = {
  fallbackKey: 'fallback_key_in_use',
  invalidFallbackKey: 'fallback_key_invalid',
  modelMissingFallbackKey: 'fallback_key_model_missing',
  truncated: 'truncated_output',
  unrevised: 'unrevised_blocks',
} as const;

const numberList = (numbers: number[]) => numbers.join(', ');

/** revision_service.unrevised_blocks_message, with 1-based section numbers. */
export function unrevisedBlocksMessage(sections: number[]): string {
  return sections.length === 1
    ? `1 sezione inclusa senza revisione (sezione ${sections[0]})`
    : `${sections.length} sezioni incluse senza revisione (sezioni ${numberList(sections)})`;
}

export function truncatedBlocksMessage(blocks: number[]): string {
  return blocks.length === 1
    ? `Gemini ha troncato il testo del blocco ${blocks[0]}: potrebbe mancarne la parte finale`
    : `Gemini ha troncato il testo dei blocchi ${numberList(blocks)}: potrebbe mancarne la parte finale`;
}

export interface PageState {
  isOffline(): boolean;
  waitOnline(signal: AbortSignal): Promise<void>;
  isHidden(): boolean;
  wasHiddenSince(since: number): boolean;
  waitVisible(signal: AbortSignal): Promise<void>;
}

export interface PipelineEnv {
  /** Main key first, then fallback keys. */
  keys: string[];
  store: CheckpointStore;
  audio: AudioSource;
  reporter: PipelineReporter;
  page: PageState;
  signal: AbortSignal;
  /** Rejects with CancelledError when the signal aborts. */
  sleep(seconds: number, signal: AbortSignal): Promise<void>;
  now(): number;
  /** "Inserisci una nuova chiave" when every key has run out; null when none was given. */
  requestNewKey?: () => Promise<string | null>;
  geminiBase?: string;
  /** Per-key availability shown in the settings (apiUsage.ts). */
  usage?: GenerateUsage;
}

const PHASE1_SPAN = PROGRESS_SPAN.transcription;
const PHASE2_SPAN = PROGRESS_SPAN.revision;
// The overall fraction once `done` of `total` steps have finished. It is sent again as each step
// ends, with its counter, so the percent and the bar never lag the block counter by a step.
const spanAt = ([from, to]: readonly [number, number], done: number, total: number) => from + (to - from) * (total > 0 ? done / total : 0);
const mib = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;
/** A console duration: "41 s" under a minute, "4 min 18 s" above. */
export function duration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total} s`;
  const rest = total % 60;
  return `${Math.floor(total / 60)} min${rest ? ` ${rest} s` : ''}`;
}
// ", 3120 token di ragionamento" when Gemini reports them.
const thoughts = (tokens: number | undefined) => (tokens === undefined ? '' : `, ${tokens} token di ragionamento`);

function withTimeout(timeoutSec: number, outer: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutSec * 1000);
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([outer, timeout]);
  // Safari before 17.4.
  const controller = new AbortController();
  for (const source of [outer, timeout]) source.addEventListener('abort', () => controller.abort(source.reason), { once: true });
  return controller.signal;
}

/** Thrown when a reselected file cuts into a different number of chunks than the checkpoint. */
export class FileMismatchError extends Error {
  name = 'FileMismatchError';
}

/** Runs (or resumes) the session to the end; the state is checkpointed after every step. */
export async function runPipeline(state: SessionState, env: PipelineEnv): Promise<SessionState> {
  return createPipeline(state, env).run();
}

export interface SectionRetryResult {
  /** 0-based sections revised by this retry. */
  retried: number[];
  /** 0-based sections still unrevised. */
  remaining: number[];
  cancelled: boolean;
  quotaExhausted: boolean;
  /** 1-based number of the key whose project lacks the model, when that is what failed the sections. */
  modelMissingKey?: number;
}

/**
 * Revises again the sections a finished session included unrevised (desktop
 * retry_failed_revision_blocks) and exports the body again when at least one succeeded.
 */
export async function retryFailedSections(state: SessionState, env: PipelineEnv): Promise<SectionRetryResult> {
  return createPipeline(state, env).retrySections();
}

function createPipeline(state: SessionState, env: PipelineEnv) {
  if (!env.keys.length) throw new Error('Nessuna chiave API');
  const { reporter, signal } = env;
  const ring: KeyRing = { keys: [...env.keys], index: 0 };
  let client = new GeminiClient(ring.keys[0], env.geminiBase, env.usage);
  const model = profileModel(state.settings.model);
  let currentPhase = '';

  const save = async () => {
    state.updatedAt = Date.now();
    await env.store.save(state);
  };
  const setPhase = (text: string) => {
    currentPhase = text;
    reporter.phase(text);
  };
  const throwIfCancelled = () => {
    if (signal.aborted) throw new CancelledError('annullato');
  };
  // Seconds of lecture the first `done` chunks cover: where the last of them ends (chunks overlap).
  const coveredSec = (done: number): number | undefined => {
    const last = done > 0 ? state.plan?.[done - 1] : undefined;
    if (!last) return state.durationSec === undefined ? undefined : 0;
    const end = last.startSec + last.durationSec;
    return state.durationSec === undefined ? end : Math.min(state.durationSec, end);
  };
  const retryEnv: RetryEnv = {
    sleep: secs => env.sleep(secs, signal),
    isOffline: () => env.page.isOffline(),
    waitOnline: () => env.page.waitOnline(signal),
    isHidden: () => env.page.isHidden(),
    wasHiddenSince: since => env.page.wasHiddenSince(since),
    waitVisible: () => env.page.waitVisible(signal),
    now: env.now,
    notice: text => reporter.phase(text),
    restorePhase: () => reporter.phase(currentPhase),
    log: line => reporter.console(line),
    signal,
  };
  const invalidKeys: number[] = [];
  const modelMissingKeys: number[] = [];
  // The last key a section failed on for lacking the model (1-based), for the retry's message.
  let modelMissingKey: number | undefined;
  const withKeys = <T>(run: () => Promise<T>) => withKeyRotation(ring, run, (from, to, why) => {
    client = new GeminiClient(ring.keys[to], env.geminiBase, env.usage);
    state.keyRotations += 1;
    const keyLabel = `la chiave ${to + 1} di ${ring.keys.length}`;
    if (why === 'quota') {
      reporter.console(`⚠ Quota giornaliera della chiave ${from + 1} esaurita: continuo con la chiave ${to + 1}/${ring.keys.length}.`);
      reporter.warning?.(RUN_WARNING.fallbackKey, `Quota giornaliera della chiave ${from + 1} esaurita: continuo con ${keyLabel}`);
    } else if (why === 'modello mancante') {
      reporter.console(`⚠ La chiave di riserva ${from + 1} non può usare ${model.label}: continuo con la chiave ${to + 1}/${ring.keys.length}.`);
      modelMissingKeys.push(from + 1);
      reporter.warning?.(RUN_WARNING.modelMissingFallbackKey, modelMissingKeys.length === 1
        ? `La chiave di riserva ${modelMissingKeys[0]} non può usare ${model.label}: l’ho saltata`
        : `Le chiavi di riserva ${numberList(modelMissingKeys)} non possono usare ${model.label}: le ho saltate`);
    } else {
      reporter.console(`⚠ Chiave di riserva ${from + 1} non valida: continuo con la chiave ${to + 1}/${ring.keys.length}.`);
      invalidKeys.push(from + 1);
      reporter.warning?.(RUN_WARNING.invalidFallbackKey, invalidKeys.length === 1
        ? `La chiave di riserva ${invalidKeys[0]} non è valida: l’ho saltata. Controllala nelle impostazioni`
        : `Le chiavi di riserva ${numberList(invalidKeys)} non sono valide: le ho saltate. Controllale nelle impostazioni`);
    }
  }, env.requestNewKey);

  return { run, retrySections };

  function reportTruncated() {
    const chunks = state.truncatedChunks ?? [];
    if (chunks.length) reporter.warning?.(RUN_WARNING.truncated, truncatedBlocksMessage(chunks.map(i => i + 1)));
  }

  async function run(): Promise<SessionState> {
    // A resumed run starts with a clean warning list: the blocks cut before the pause count too.
    reportTruncated();
    if (state.stage === 'phase1') await phase1();
    if (state.stage === 'phase2') await phase2();
    if (!state.body) await exportBody();
    return state;
  }

  async function retrySections(): Promise<SectionRetryResult> {
    const blocks = state.macroBlocks ?? [];
    const revised = (state.revised ??= blocks.map(() => null));
    const failed = new Set(state.failedBlocks ?? []);
    const targets = blocks.map((_, i) => i).filter(i => revised[i] === null || failed.has(i));
    const total = blocks.length;
    const retried: number[] = [];
    let cancelled = false;
    let quotaExhausted = false;
    const chunksTotal = state.plan?.length ?? state.chunkTexts.length;
    // The whole session's progress, as in phase 2: the banner shows transcription done and this
    // retry inside the revision segment, so the percent continues from the sections already revised.
    // A retry sets no current file, so the counters left by the run (every section done, the failed
    // ones in raw) are reset here: the bar starts where the percent does and only moves forward.
    const revisedBefore = total - targets.length;
    reporter.totals(chunksTotal, total, state.durationSec);
    reporter.workDone('chunks', state.chunkTexts.length, chunksTotal, coveredSec(state.chunkTexts.length));
    reporter.workDone('macro', revisedBefore, total);
    try {
      for (const [n, i] of targets.entries()) {
        throwIfCancelled();
        setPhase(phaseText.revisionRetryBlock(i + 1, total));
        reporter.progress(spanAt(PHASE2_SPAN, revisedBefore + n, total));
        if (await revise(i, total)) {
          failed.delete(i);
          retried.push(i);
        } else {
          revised[i] ??= blocks[i].trim();
          failed.add(i);
        }
        state.failedBlocks = [...failed].sort((a, b) => a - b);
        await save();
        // A section that fails again goes in raw, done as in phase 2: the bar keeps pace with the percent.
        reporter.workDone('macro', revisedBefore + n + 1, total);
        reporter.progress(spanAt(PHASE2_SPAN, revisedBefore + n + 1, total));
        if (n + 1 < targets.length) await env.sleep(PIPELINE_DEFAULTS.pauseBetweenCallsSec, signal);
      }
    } catch (error) {
      if (error instanceof CancelledError || signal.aborted) cancelled = true;
      else if (error instanceof QuotaDailyLimitError) quotaExhausted = true;
      // The per-minute limit is still on: the sections not tried yet stay unrevised, for a later retry.
      else if (isMinuteLimitPause(error)) reporter.console(`⚠ Revisione interrotta: ${failureReason(error)}. Riprova tra qualche minuto.`);
      else throw error;
    }
    for (const i of targets) {
      if (revised[i] === null) {
        revised[i] = blocks[i].trim();
        failed.add(i);
      }
    }
    state.failedBlocks = [...failed].sort((a, b) => a - b);
    if (retried.length) await exportBody();
    else await save();
    return { retried, remaining: state.failedBlocks, cancelled, quotaExhausted, modelMissingKey };
  }

  // ------------------------------------------------------------------ phase 1
  async function phase1() {
    setPhase(phaseText.preconversion());
    const cut = await env.audio.cut(state.settings.chunkSec, state.settings.stepSec);
    throwIfCancelled();
    state.phaseMs.cut += cut.cutMs;
    if (state.plan && state.plan.length !== cut.plan.length) {
      throw new FileMismatchError(`Il file ha prodotto ${cut.plan.length} blocchi invece di ${state.plan.length}: non è lo stesso audio.`);
    }
    state.plan = cut.plan;
    state.durationSec = cut.durationSec;
    await save();
    const total = cut.plan.length;
    reporter.console(`Audio: ${cut.description}, ${total} blocchi da ${Math.round(state.settings.chunkSec / 60)} min (taglio in ${duration(cut.cutMs)}).`);
    reporter.totals(total, null, cut.durationSec);
    reporter.workDone('chunks', state.chunkTexts.length, total, coveredSec(state.chunkTexts.length));
    if (state.chunkTexts.length) reporter.console(`Ripresa dal blocco ${state.chunkTexts.length + 1}/${total}.`);

    const prepared = new Map<number, Promise<PreparedAudio>>();
    const prepare = (index: number) => {
      if (index >= total || prepared.has(index)) return;
      const promise = env.audio.prepare(index).then(audio => {
        state.phaseMs.encode += audio.encodeMs;
        if (audio.note) reporter.console(`ℹ Blocco ${index + 1}: ${audio.note}.`);
        return audio;
      });
      promise.catch(() => undefined);
      prepared.set(index, promise);
    };

    const started = env.now();
    try {
      for (let i = state.chunkTexts.length; i < total; i += 1) {
        throwIfCancelled();
        setPhase(phaseText.transcriptionChunk(i + 1, total));
        reporter.progress(spanAt(PHASE1_SPAN, i, total));
        prepare(i);
        const audio = await prepared.get(i)!;
        prepared.delete(i);
        // Pipelining: the next chunk is encoded while Gemini works on this one.
        prepare(i + 1);
        let regenerated = false;
        for (;;) {
          try {
            const { text, finishReason } = await transcribe(i, total, audio);
            state.chunkTexts[i] = text;
            state.prevMemory = text.slice(-PIPELINE_DEFAULTS.prevMemoryChars);
            // Saved with the text it is about, so a resume still warns about it.
            const truncated = finishReason === 'MAX_TOKENS' && !state.truncatedChunks?.includes(i);
            if (truncated) state.truncatedChunks = [...(state.truncatedChunks ?? []), i];
            await save();
            if (truncated) reportTruncated();
            break;
          } catch (error) {
            if (error instanceof DegenerateOutputError && !regenerated) {
              regenerated = true;
              reporter.console(`⚠ Output non valido nel blocco ${i + 1} (${error.message}): rigenero il blocco.`);
              reporter.phase(phaseText.invalidOutput(i + 1));
              continue;
            }
            throw error;
          }
        }
        reporter.workDone('chunks', i + 1, total, coveredSec(i + 1));
        reporter.progress(spanAt(PHASE1_SPAN, i + 1, total));
        if (i + 1 < total) await env.sleep(PIPELINE_DEFAULTS.pauseBetweenCallsSec, signal);
      }
    } catch (error) {
      state.phaseMs.phase1 += env.now() - started;
      // After a stop or a failure too: the time already spent counts in the final "Tempi".
      await save().catch(() => undefined);
      throw error;
    }
    state.phaseMs.phase1 += env.now() - started;
    state.stage = 'phase2';
    await save();
  }

  async function transcribe(index: number, total: number, audio: PreparedAudio): Promise<GenerateResult> {
    const prompt = buildChunkPrompt(state.prevMemory);
    const label = `blocco ${index + 1}/${total}`;
    let mode: 'inline' | 'upload' = audio.codec === 'opus' && audio.blob.size <= PIPELINE_DEFAULTS.inlineMaxBytes ? 'inline' : 'upload';
    let triedUpload = mode === 'upload';
    let inlineData: string | null = null;
    let file: GeminiFile | null = null;
    // Uploaded files belong to the key's project: after a rotation, upload again.
    let fileClient: GeminiClient | null = null;
    // Uploaded but not yet ACTIVE (or abandoned by Stop): still has to be deleted.
    let pending: { name: string; client: GeminiClient } | null = null;

    const ensureUpload = async (): Promise<GeminiFile> => {
      if (file && fileClient === client) return file;
      if (file && fileClient) void fileClient.deleteFile(file.name).catch(() => undefined);
      file = null;
      fileClient = client;
      reporter.console(`Caricamento dell'audio del ${label} su Google (${mib(audio.blob.size)})…`);
      let uploaded = await client.uploadFile(audio.blob, audio.mimeType, `sbobina-blocco-${index + 1}`, withTimeout(PIPELINE_DEFAULTS.requestTimeoutSec, signal));
      pending = { name: uploaded.name, client };
      // Stop during the upload: the file is deleted in the finally below and no request is sent.
      throwIfCancelled();
      const deadline = env.now() + 15 * 60_000;
      while (uploaded.state && uploaded.state !== 'ACTIVE') {
        if (uploaded.state === 'FAILED') throw new Error(`Caricamento fallito (state=${uploaded.state}).`);
        if (env.now() > deadline) throw new Error("Timeout durante l'elaborazione del file audio sui server Google.");
        await env.sleep(3, signal);
        uploaded = await client.getFile(uploaded.name, withTimeout(60, signal));
      }
      file = uploaded;
      pending = null;
      return uploaded;
    };

    const call = async (): Promise<GenerateResult> => {
      for (;;) {
        try {
          const audioPart: Part = mode === 'inline'
            ? { inlineData: { mimeType: audio.mimeType, data: (inlineData ??= await env.audio.toBase64(audio.blob)) } }
            : { fileData: { mimeType: audio.mimeType, fileUri: (await ensureUpload()).uri } };
          const startedAt = env.now();
          const result = await client.generate({
            model: model.id,
            systemInstruction: PROMPT_SISTEMA,
            parts: [{ text: prompt }, audioPart],
            temperature: model.phase1_temperature,
            thinkingBudget: model.phase1_thinking_budget,
            signal: withTimeout(PIPELINE_DEFAULTS.requestTimeoutSec, signal),
          });
          // A request left running after Stop must not log or apply its late answer.
          throwIfCancelled();
          reporter.console(`Risposta Gemini per il ${label} in ${duration(env.now() - startedAt)}: ${result.text.length} caratteri${thoughts(result.thoughtsTokens)}.`);
          if (!result.text) throw new Error('Risposta vuota dal modello (text=None)');
          const degenerate = detectDegenerateOutput(result.text);
          if (degenerate) throw new DegenerateOutputError(degenerate);
          if (result.finishReason === 'MAX_TOKENS') reporter.console(`⚠ Risposta troncata per il ${label} (MAX_TOKENS).`);
          return result;
        } catch (error) {
          const text = errorText(error);
          const code = errorCode(error);
          const rejectedInline = code === 400 || ['invalid_argument', 'badrequest', 'payload', 'too large', 'size'].some(marker => text.includes(marker));
          if (mode === 'inline' && !triedUpload && rejectedInline && !isQuotaRelated(text, code) && !isInvalidKey(text, code)) {
            triedUpload = true;
            mode = 'upload';
            reporter.console(`ℹ Invio diretto non accettato per il ${label}: carico il file.`);
            continue;
          }
          throw error;
        }
      }
    };

    try {
      return await withKeys(() => retryWithQuota(call, retryEnv, PIPELINE_DEFAULTS.phase1RetrySleepSec, label));
    } finally {
      const uploaded = file as GeminiFile | null;
      if (uploaded && fileClient) void fileClient.deleteFile(uploaded.name).catch(() => undefined);
      const abandoned = pending as { name: string; client: GeminiClient } | null;
      if (abandoned) void abandoned.client.deleteFile(abandoned.name).catch(() => undefined);
    }
  }

  // ------------------------------------------------------------------ phase 2
  async function phase2() {
    if (!state.macroBlocks) {
      state.macroBlocks = buildRevisionSections(state.chunkTexts, state.settings.macroCharLimit);
      state.revised = state.macroBlocks.map(() => null);
      state.pendingRetry = [];
      state.failedBlocks = [];
      await save();
    }
    const blocks = state.macroBlocks;
    const revised = state.revised!;
    const total = blocks.length;
    const done = () => revised.filter(text => text !== null).length;
    reporter.totals(state.plan?.length ?? state.chunkTexts.length, total, state.durationSec);
    reporter.workDone('chunks', state.chunkTexts.length, state.plan?.length ?? state.chunkTexts.length, coveredSec(state.chunkTexts.length));
    reporter.workDone('macro', done(), total);
    setPhase(phaseText.revision());
    // A run resumed in phase 2 skips phase 1: the percent jumps to the revision step with the bar.
    reporter.progress(spanAt(PHASE2_SPAN, done(), total));
    reporter.console(`Revisione: ${total} sezioni (limite ${state.settings.macroCharLimit} caratteri).`);
    const started = env.now();
    try {
      for (let i = 0; i < total; i += 1) {
        if (revised[i] !== null || state.pendingRetry!.includes(i)) continue;
        throwIfCancelled();
        setPhase(phaseText.revisionBlock(i + 1, total));
        reporter.progress(spanAt(PHASE2_SPAN, done(), total));
        if (!await revise(i, total, true)) {
          state.pendingRetry!.push(i);
          await save();
        }
        reporter.workDone('macro', done(), total);
        reporter.progress(spanAt(PHASE2_SPAN, done(), total));
        if (i + 1 < total) await env.sleep(PIPELINE_DEFAULTS.pauseBetweenCallsSec, signal);
      }
      // Retry pass: a second attempt, then the section goes in unrevised.
      for (const i of [...state.pendingRetry!]) {
        throwIfCancelled();
        setPhase(phaseText.revisionRetryBlock(i + 1, total));
        if (!await revise(i, total)) {
          revised[i] = blocks[i].trim();
          state.failedBlocks!.push(i);
          reporter.console(`⚠ Sezione ${i + 1} inclusa senza revisione.`);
        }
        state.pendingRetry = state.pendingRetry!.filter(item => item !== i);
        await save();
        reporter.workDone('macro', done(), total);
        reporter.progress(spanAt(PHASE2_SPAN, done(), total));
      }
    } catch (error) {
      state.phaseMs.phase2 += env.now() - started;
      // After a stop or a failure too: the time already spent counts in the final "Tempi".
      await save().catch(() => undefined);
      throw error;
    }
    state.phaseMs.phase2 += env.now() - started;
    const unrevised = (state.failedBlocks ?? []).map(i => i + 1);
    if (unrevised.length) reporter.warning?.(RUN_WARNING.unrevised, unrevisedBlocksMessage(unrevised));
    state.stage = 'done';
    await save();
  }

  /**
   * False on a failure that is not quota or cancel. A daily quota, a per-minute limit still on after
   * Google's retry delay and a cancel are thrown: the run pauses with the section still unrevised,
   * so resuming revises it again. `retryLater`: the section goes to the retry pass after the
   * others, and the console says so.
   */
  async function revise(index: number, total: number, retryLater = false): Promise<boolean> {
    const source = state.macroBlocks![index].trim();
    const [cleaned, removedExact, removedAdjacent] = localMacroCleanup(source);
    if (removedExact + removedAdjacent) reporter.console(`Sezione ${index + 1}: ${removedExact + removedAdjacent} ripetizioni rimosse prima della revisione.`);
    const text = (cleaned || source).trim();
    const label = `sezione ${index + 1}/${total}`;
    try {
      const result = await withKeys(() => retryWithQuota(async () => {
        const startedAt = env.now();
        const response = await client.generate({
          model: model.id,
          systemInstruction: PROMPT_REVISIONE,
          parts: [{ text }],
          temperature: PIPELINE_DEFAULTS.phase2Temperature,
          signal: withTimeout(PIPELINE_DEFAULTS.requestTimeoutSec, signal),
        });
        // A request left running after Stop must not log its late answer.
        throwIfCancelled();
        reporter.console(`Revisione della ${label} in ${duration(env.now() - startedAt)}: ${response.text.length} caratteri${thoughts(response.thoughtsTokens)}.`);
        if (!response.text) throw new Error('Risposta vuota dal modello in revisione.');
        return response;
      }, retryEnv, PIPELINE_DEFAULTS.phase2RetrySleepSec, label));
      throwIfCancelled();
      state.revised![index] = result.text;
      await save();
      return true;
    } catch (error) {
      if (error instanceof QuotaDailyLimitError || error instanceof CancelledError || isMinuteLimitPause(error)) throw error;
      if (isModelAccessError(error)) modelMissingKey = (error.keyIndex ?? 0) + 1;
      reporter.console(`⚠ Revisione della ${label} non riuscita: ${failureReason(error)}.${retryLater ? ' La riprovo dopo le altre sezioni.' : ''}`);
      return false;
    }
  }

  // ------------------------------------------------------------------ export
  async function exportBody() {
    setPhase(phaseText.export());
    reporter.progress(0.97);
    const title = safeOutputBasename(state.file.name.replace(/\.[^.]+$/, ''));
    const markdown = buildFinalMarkdown(title, (state.revised ?? []).map(text => text ?? ''), state.chunkTexts.join('\n\n'));
    state.title = title;
    state.finalMarkdown = markdown;
    state.body = buildBody(markdown, (state.failedBlocks ?? []).length > 0);
    await save();
  }
}

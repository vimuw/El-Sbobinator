// Port of generation_service.retry_with_quota and the classifiers in services/gemini_errors.py,
// with the texts of phaseLabels.ts so the processing banner shows the same notices as the desktop.
//
//  - 408/500/502/503/504, timeouts, "overloaded": retry after 15/30/60 s (+ up to 10% jitter),
//    then CircuitBreakerExhaustedError.
//  - 429 per-minute / unknown: wait Retry-After or 65 s and probe once; a second 429 is final.
//  - 429 daily quota: QuotaDailyLimitError at once (withKeyRotation moves to the next key).
//  - 400 / 401 / 403: PermanentError or InvalidKeyError, no retry. 404: ModelNotFoundError.
//  - Offline: wait for the network without spending attempts.
//  - Browser only: a request that failed while the page was hidden (Safari suspends the page and
//    can kill its requests) is retried as soon as the page is visible again, without a pause.
//  - Anything else: wait `retrySleepSec` (30 s phase 1, 20 s phase 2), up to 4 attempts.

import { phaseText } from '../../phaseLabels';
import type { BreakerPauseCause } from '../../utils';
import { GeminiHttpError, NetworkError, isAbortError } from './gemini';

export class QuotaDailyLimitError extends Error {
  name = 'QuotaDailyLimitError';
}
export class PermanentError extends Error {
  name = 'PermanentError';
}
export class InvalidKeyError extends Error {
  name = 'InvalidKeyError';
}
export class ModelNotFoundError extends Error {
  name = 'ModelNotFoundError';
  /** Position in the run's key ring of the key that got the 404 (0 = main key), set by withKeyRotation. */
  keyIndex?: number;
}
/** A 404 about the model itself (not a missing uploaded file): this key's project lacks it. */
export const isModelAccessError = (error: unknown): error is ModelNotFoundError =>
  error instanceof ModelNotFoundError && error.message.includes('model');
export class CircuitBreakerExhaustedError extends Error {
  name = 'CircuitBreakerExhaustedError';
  readonly pauseCause: BreakerPauseCause;

  constructor(message: string, pauseCause?: BreakerPauseCause) {
    super(message);
    const text = message.toLowerCase();
    this.pauseCause = pauseCause ?? (isQuotaRelated(text, null) ? 'minute' : timedOut(text) ? 'timeout' : 'busy');
  }
}
export class CancelledError extends Error {
  name = 'CancelledError';
}
export class DegenerateOutputError extends Error {
  name = 'DegenerateOutputError';
}

export const MAX_RETRY_ATTEMPTS = 4;
export const MODEL_UNAVAILABLE_RETRY_DELAYS = [15, 30, 60];
export const RATE_LIMIT_SLEEP_SEC = 65;
// Free retries for requests the browser dropped while the page was in the background.
export const MAX_HIDDEN_PAGE_RETRIES = 3;

// The browser lost the audio file the user picked: it was moved, renamed or changed on disk after
// it was chosen. Every later read fails the same way, so no attempt is worth repeating.
const LOST_FILE_ERRORS = new Set(['NotFoundError', 'NotReadableError']);
export const isLostFileError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && LOST_FILE_ERRORS.has(String((error as { name?: unknown }).name));

export function errorText(error: unknown): string {
  if (error instanceof GeminiHttpError) return `${error.status} ${error.apiStatus} ${error.apiMessage} ${error.rawBody}`.toLowerCase();
  return (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).toLowerCase();
}

export const errorCode = (error: unknown): number | null => (error instanceof GeminiHttpError ? error.status : null);

const collapse = (text: string) => text.replace(/\s+/g, ' ');

export function isQuotaRelated(text: string, code: number | null): boolean {
  return code === 429 || ['resource_exhausted', 'quota', 'rate limit', 'too many requests'].some(marker => text.includes(marker));
}

// 'perminute' covers every per-minute quotaId (GenerateRequestsPerMinutePerProjectPerModel,
// GenerateContentInputTokensPerModelPerMinute…); no per-day quotaId contains it.
const MINUTE_ONLY = ['per minute', 'per-minute', 'per_minute', 'perminute', 'requests_per_minute', 'requests per minute', 'tokens_per_minute', 'tokens per minute', 'tpm', 'rpm'];
// Markers only a per-day quota carries. The free tier's per-minute 429 also says "exceeded your
// current quota" and names the generate_content_free_tier_requests metric, so those two mean a
// daily quota only when no per-minute marker (its quotaId, GenerateRequestsPerMinute…) is there.
const DAY_SCOPED = ['per day', 'per-day', 'per_day', 'perday', 'daily', 'generaterequestsperday', 'requests_per_day', 'requests per day'];
const DAILY_EXPLICIT = [...DAY_SCOPED, 'generate_content_free_tier_requests', 'exceeded your current quota'];
const HARD_LIMIT = [...DAILY_EXPLICIT, 'generatecontentfreetierrequests', 'requestsperday', 'check your plan and billing', 'plan and billing', 'insufficient_quota', 'insufficient quota', 'insufficient_balance', 'insufficient balance', 'billing', 'credit', 'balance'];

export function isDailyOrKeyExhausted(rawText: string, code: number | null): boolean {
  const text = collapse(rawText);
  if (MINUTE_ONLY.some(marker => text.includes(marker)) && !DAY_SCOPED.some(marker => text.includes(marker))) return false;
  if (HARD_LIMIT.some(marker => text.includes(marker))) return true;
  if (/\btokens?\b/.test(text) && ['exhaust', 'exceeded', 'finished', 'ended', 'insufficient', 'unavailable', 'depleted'].some(marker => text.includes(marker))) return true;
  return code === 503 && text.includes('resource_exhausted');
}

export function isMinuteScopedRateLimit(text: string, code: number | null): boolean {
  if (isDailyOrKeyExhausted(text, code)) return false;
  return [...MINUTE_ONLY, 'rate limit exceeded', 'rate_limit_exceeded'].some(marker => text.includes(marker));
}

export function isTransient(text: string, code: number | null, error: unknown): boolean {
  if (error instanceof NetworkError && /timeout/i.test(error.message)) return true;
  if (code !== null && [408, 500, 502, 503, 504].includes(code)) return true;
  return ['service unavailable', 'backend error', 'model is overloaded', 'overloaded', 'temporarily unavailable', 'internal server error', 'bad gateway', 'gateway timeout', 'request timeout', 'timed out', 'timeout', 'deadline exceeded', 'unavailable'].some(marker => text.includes(marker));
}

export function isInvalidKey(text: string, code: number | null): boolean {
  return code === 401 || ['api key not valid', 'api_key_invalid', 'invalid api key', 'invalid_api_key', 'malformed api key', 'unauthenticated'].some(marker => text.includes(marker));
}

export function isDeterministicClientError(text: string, code: number | null): boolean {
  if (code !== null && [400, 401, 403].includes(code)) return true;
  return ['invalid_argument', 'bad request', 'unauthenticated', 'permission_denied', 'permission denied', 'api key not valid', 'api_key_invalid', 'invalid api key', 'forbidden', 'access denied'].some(marker => text.includes(marker));
}

const timedOut = (text: string) => ['timeout', 'timed out', 'deadline exceeded'].some(marker => text.includes(marker));

/** A breaker that gave up because the requests timed out (ours or Gemini's deadline), not on a busy server or a quota. */
export function isTimeoutBreaker(error: unknown): boolean {
  return error instanceof CircuitBreakerExhaustedError && error.pauseCause === 'timeout';
}

/** Why a request failed in the end, in Italian for the console: no class name, no raw JSON body. */
export function failureReason(error: unknown): string {
  const text = errorText(error);
  const attempts = MODEL_UNAVAILABLE_RETRY_DELAYS.length + 1;
  if (error instanceof CircuitBreakerExhaustedError) {
    if (error.pauseCause === 'minute') return 'limite di richieste al minuto di Gemini ancora attivo dopo l’attesa';
    if (error.pauseCause === 'timeout') return `Gemini non ha risposto in tempo, anche dopo ${attempts} tentativi`;
    return `server Gemini occupato anche dopo ${attempts} tentativi`;
  }
  if (error instanceof NetworkError) return timedOut(text) ? 'Gemini non ha risposto in tempo' : 'connessione a Gemini non riuscita';
  if (error instanceof InvalidKeyError) return 'chiave API non valida';
  if (error instanceof ModelNotFoundError) return 'modello non disponibile per questa chiave';
  if (error instanceof PermanentError) {
    // Its message is errorText of the HTTP error, which starts with the status.
    const status = error.message.match(/^\d{3}\b/)?.[0];
    return status ? `richiesta rifiutata da Gemini (errore ${status})` : 'richiesta rifiutata da Gemini';
  }
  // The caller ends the sentence: no period of the message's own.
  const trimEnd = (message: string) => message.replace(/[.\s]+$/, '');
  if (error instanceof GeminiHttpError) {
    const message = trimEnd(error.apiMessage.slice(0, 160));
    return `errore ${error.status} di Gemini${message ? `: ${message}` : ''}`;
  }
  return trimEnd(error instanceof Error ? error.message : String(error)).slice(0, 200);
}

export interface RetryEnv {
  /** Resolves after `seconds`, or rejects with CancelledError when the run stops. */
  sleep(seconds: number): Promise<void>;
  isOffline(): boolean;
  waitOnline(): Promise<void>;
  isHidden(): boolean;
  /** Whether the page was hidden at any moment since `since` (env.now() time). */
  wasHiddenSince(since: number): boolean;
  waitVisible(): Promise<void>;
  now(): number;
  /** Retry notice for the banner; restorePhase puts the step's own phase text back. */
  notice(text: string): void;
  restorePhase(): void;
  log(line: string): void;
  /** Called once when a per-minute 429 triggers a wait (e.g., so parallel phase 2 can drop to 1). */
  onRateLimit?: (waitSeconds: number) => void;
  signal: AbortSignal;
}

const jitter = (base: number) => base * (1 + Math.random() * 0.1);

function throwIfCancelled(env: RetryEnv): void {
  if (env.signal.aborted) throw new CancelledError('annullato');
}

/** Runs `fn` with the desktop retry policy. */
export async function retryWithQuota<T>(fn: (call: number) => Promise<T>, env: RetryEnv, retrySleepSec: number, label: string): Promise<T> {
  let calls = 0;
  let attempts = 0;
  let busyRetries = 0;
  let hiddenRetries = 0;
  let rateLimitProbed = false;
  const pause = async (seconds: number, notice: string) => {
    env.notice(notice);
    await env.sleep(seconds);
    throwIfCancelled(env);
    env.restorePhase();
  };

  for (;;) {
    throwIfCancelled(env);
    if (env.isOffline()) {
      env.notice(phaseText.offline());
      env.log(`Rete assente (${label}): attendo la connessione.`);
      await env.waitOnline();
      throwIfCancelled(env);
      env.restorePhase();
    }
    const startedAt = env.now();
    try {
      return await fn(++calls);
    } catch (error) {
      if (env.signal.aborted || isAbortError(error)) throw new CancelledError('annullato');
      if (error instanceof DegenerateOutputError || error instanceof CancelledError || isLostFileError(error)) throw error;
      const text = errorText(error);
      const code = errorCode(error);

      if (error instanceof NetworkError && (env.isHidden() || env.wasHiddenSince(startedAt)) && hiddenRetries < MAX_HIDDEN_PAGE_RETRIES) {
        hiddenRetries += 1;
        // Our own request timeout fires whether or not the browser suspended the page: say which.
        env.log(timedOut(text)
          ? `Nessuna risposta da Gemini nel tempo massimo mentre la pagina era in background (${label}): riprovo appena torni sulla pagina.`
          : `Richiesta interrotta mentre la pagina era in background (${label}): riprovo appena torni sulla pagina.`);
        await env.waitVisible();
        continue;
      }
      if (code === 404) throw new ModelNotFoundError(text);
      if (!isQuotaRelated(text, code) && isDeterministicClientError(text, code)) {
        throw isInvalidKey(text, code) ? new InvalidKeyError(text) : new PermanentError(text);
      }
      if (error instanceof NetworkError && env.isOffline()) continue;

      if (!isQuotaRelated(text, code) && isTransient(text, code, error)) {
        if (busyRetries >= MODEL_UNAVAILABLE_RETRY_DELAYS.length) {
          throw new CircuitBreakerExhaustedError(text, timedOut(text) ? 'timeout' : 'busy');
        }
        const wait = jitter(MODEL_UNAVAILABLE_RETRY_DELAYS[busyRetries]);
        busyRetries += 1;
        await pause(wait, phaseText.serverBusy(Math.floor(wait), busyRetries + 1, MODEL_UNAVAILABLE_RETRY_DELAYS.length + 1));
        continue;
      }

      if (isQuotaRelated(text, code)) {
        if (isDailyOrKeyExhausted(text, code)) throw new QuotaDailyLimitError(text);
        if (rateLimitProbed) {
          if (isMinuteScopedRateLimit(text, code)) throw new CircuitBreakerExhaustedError(text, 'minute');
          throw new QuotaDailyLimitError(text);
        }
        rateLimitProbed = true;
        const wait = error instanceof GeminiHttpError && error.retryAfterSec ? error.retryAfterSec : RATE_LIMIT_SLEEP_SEC;
        env.onRateLimit?.(wait);
        await pause(wait, phaseText.rateLimit(Math.floor(wait)));
        continue;
      }

      attempts += 1;
      if (attempts >= MAX_RETRY_ATTEMPTS) throw error;
      await pause(retrySleepSec, phaseText.genericRetry(text.includes('risposta vuota'), retrySleepSec, attempts + 1, MAX_RETRY_ATTEMPTS));
    }
  }
}

/** The keys of a run and the one in use. Only the position is ever shown ("chiave 2/3"), never the key. */
export interface KeyRing {
  keys: string[];
  index: number;
}

export type RotationReason = 'quota' | 'chiave non valida' | 'modello mancante';

/**
 * Port of the rotation in retry_with_quota / try_rotate_key: when a key's daily quota is gone,
 * move to the next key and run the same unit again (same chunk, same section). A fallback key that
 * turns out invalid, or whose project lacks the model, is skipped the same way. When every key is
 * used up, `requestNewKey` (the "Inserisci una nuova chiave" dialog) may add one; otherwise the
 * error surfaces.
 */
// Serializes concurrent key rotations sharing one KeyRing: if two parallel requests fail on the
// same exhausted key, only the first rotates (or prompts for a new key) while the others wait and
// retry on the new key — or rethrow the same terminal error when no key is left. Once a quota
// prompt ends without a new key, the terminal error stays remembered for that exhausted position
// so late concurrent callers cannot re-open the prompt.
type RotationState = {
  lock?: Promise<{ error: unknown } | undefined>;
  terminalPrompt?: { index: number; keysLength: number; error: unknown };
};
const rotationStates = new WeakMap<KeyRing, RotationState>();

function getRotationState(ring: KeyRing): RotationState {
  let state = rotationStates.get(ring);
  if (!state) {
    state = {};
    rotationStates.set(ring, state);
  }
  return state;
}

export async function withKeyRotation<T>(
  ring: KeyRing,
  run: (keyIndex: number) => Promise<T>,
  onRotate: (from: number, to: number, why: RotationReason) => void,
  requestNewKey?: (signal?: AbortSignal) => Promise<string | null>,
  promptSignal?: AbortSignal,
  shouldSkipKey?: (keyIndex: number) => boolean,
): Promise<T> {
  const state = getRotationState(ring);
  const activeTerminalPrompt = () => {
    const terminal = state.terminalPrompt;
    if (!terminal) return undefined;
    if (ring.index === terminal.index && ring.keys.length === terminal.keysLength) return terminal;
    state.terminalPrompt = undefined;
    return undefined;
  };

  for (;;) {
    while (state.lock) {
      const outcome = await state.lock;
      if (outcome) throw outcome.error;
    }
    const terminalAtEntry = activeTerminalPrompt();
    if (terminalAtEntry) throw terminalAtEntry.error;

    const usedIndex = ring.index;
    try {
      return await run(usedIndex);
    } catch (error) {
      const quota = error instanceof QuotaDailyLimitError;
      // An invalid main key is the user's mistake to fix; an invalid fallback key is skipped.
      const invalidFallback = error instanceof InvalidKeyError && usedIndex > 0;
      // A main key without the model is webRun's to handle (it switches model and remembers it);
      // a fallback key without it is skipped while another key remains.
      const modelMissingFallback = isModelAccessError(error) && usedIndex > 0;
      if (error instanceof ModelNotFoundError) error.keyIndex ??= usedIndex;
      if (!quota && !invalidFallback && !modelMissingFallback) throw error;
      if (promptSignal?.aborted) throw new CancelledError('annullato');

      const pending = state.lock;
      if (pending) {
        const outcome = await pending;
        if (outcome) throw outcome.error;
        if (promptSignal?.aborted) throw new CancelledError('annullato');
        if (ring.index !== usedIndex) continue;
        throw error;
      }
      if (quota) {
        const terminal = activeTerminalPrompt();
        if (terminal) throw terminal.error;
      }
      if (ring.index !== usedIndex) continue;

      let release!: (outcome?: { error: unknown }) => void;
      const lock = new Promise<{ error: unknown } | undefined>(resolve => { release = resolve; });
      state.lock = lock;
      let terminalOutcome: { error: unknown } | undefined;
      let prompted = false;
      const promptIndex = ring.index;
      const promptKeysLength = ring.keys.length;
      try {
        let nextIndex = ring.index + 1;
        while (nextIndex < ring.keys.length && shouldSkipKey?.(nextIndex)) nextIndex += 1;
        if (nextIndex >= ring.keys.length) {
          if (quota && requestNewKey) {
            if (promptSignal?.aborted) throw new CancelledError('annullato');
            prompted = true;
            const added = (await requestNewKey(promptSignal))?.trim();
            if (promptSignal?.aborted) throw new CancelledError('annullato');
            if (!added) {
              terminalOutcome = { error };
              state.terminalPrompt = { index: promptIndex, keysLength: promptKeysLength, error };
              throw error;
            }
            state.terminalPrompt = undefined;
            ring.keys.push(added);
            nextIndex = ring.keys.length - 1;
          } else {
            terminalOutcome = { error };
            throw error;
          }
        }
        const from = ring.index;
        ring.index = nextIndex;
        state.terminalPrompt = undefined;
        onRotate(from, ring.index, quota ? 'quota' : invalidFallback ? 'chiave non valida' : 'modello mancante');
      } catch (caught) {
        terminalOutcome ??= { error: caught };
        if (prompted && !promptSignal?.aborted && ring.index === promptIndex && ring.keys.length === promptKeysLength) {
          state.terminalPrompt = { index: promptIndex, keysLength: promptKeysLength, error: caught };
        }
        throw caught;
      } finally {
        if (state.lock === lock) state.lock = undefined;
        release(terminalOutcome);
      }
    }
  }
}

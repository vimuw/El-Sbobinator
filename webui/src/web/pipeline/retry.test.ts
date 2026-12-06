import { describe, expect, it, vi } from 'vitest';
import { getPhaseStage, NOTICE_PREFIX, parseAttempt, parseWaitSecs } from '../../phaseLabels';
import { GeminiHttpError, NetworkError } from './gemini';
import {
  CancelledError,
  CircuitBreakerExhaustedError,
  DegenerateOutputError,
  InvalidKeyError,
  ModelNotFoundError,
  PermanentError,
  QuotaDailyLimitError,
  RATE_LIMIT_SLEEP_SEC,
  errorText,
  failureReason,
  isDailyOrKeyExhausted,
  isMinuteScopedRateLimit,
  isTimeoutBreaker,
  retryWithQuota,
  withKeyRotation,
  type KeyRing,
  type RetryEnv,
} from './retry';

const http = (status: number, message = '', apiStatus = '', retryAfter: number | null = null) =>
  new GeminiHttpError(status, apiStatus, message, retryAfter, JSON.stringify({ error: { message } }));
const DAILY_429 = () => http(429, 'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20', 'RESOURCE_EXHAUSTED');
const MINUTE_429 = () => http(429, 'Quota exceeded for metric: generate_content_requests_per_minute', 'RESOURCE_EXHAUSTED');

function fakeEnv(overrides: Partial<RetryEnv> = {}) {
  const sleeps: number[] = [];
  const phases: string[] = [];
  const logs: string[] = [];
  const controller = new AbortController();
  const env: RetryEnv = {
    sleep: async secs => { sleeps.push(secs); },
    isOffline: () => false,
    waitOnline: async () => {},
    isHidden: () => false,
    wasHiddenSince: () => false,
    waitVisible: async () => {},
    now: () => 0,
    notice: text => phases.push(text),
    restorePhase: () => phases.push('<restore>'),
    log: line => logs.push(line),
    signal: controller.signal,
    ...overrides,
  };
  return { env, sleeps, phases, logs, controller };
}

function failing<T = string>(...steps: Array<Error | T>) {
  let call = 0;
  return vi.fn(async () => {
    const step = steps[Math.min(call, steps.length - 1)];
    call += 1;
    if (step instanceof Error) throw step;
    return step;
  });
}

describe('retryWithQuota', () => {
  it('retries 503s after 15/30/60 s with the desktop banner notice', async () => {
    const { env, sleeps, phases } = fakeEnv();
    const fn = failing<string>(http(503, 'The model is overloaded.'), http(503), 'ok');
    await expect(retryWithQuota(fn, env, 30, 'blocco 1/3')).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleeps).toHaveLength(2);
    expect(sleeps[0]).toBeGreaterThanOrEqual(15);
    expect(sleeps[0]).toBeLessThanOrEqual(16.5);
    expect(sleeps[1]).toBeGreaterThanOrEqual(30);
    expect(phases[0].startsWith(NOTICE_PREFIX.serverBusy)).toBe(true);
    expect(parseAttempt(phases[0])).toEqual({ current: 2, total: 4 });
    expect(parseWaitSecs(phases[0])).toBe(Math.floor(sleeps[0]));
    expect(phases[1]).toBe('<restore>');
  });

  it('stops with CircuitBreakerExhaustedError after the third busy retry', async () => {
    const { env, sleeps } = fakeEnv();
    const fn = failing(http(503));
    await expect(retryWithQuota(fn, env, 30, 'x')).rejects.toBeInstanceOf(CircuitBreakerExhaustedError);
    expect(fn).toHaveBeenCalledTimes(4);
    expect(sleeps).toHaveLength(3);
  });

  it('waits once on a per-minute 429 and probes, then gives up on a second one', async () => {
    const { env, sleeps, phases } = fakeEnv();
    await expect(retryWithQuota(failing<string>(http(429, 'rate limit exceeded', '', 7), 'ok'), env, 30, 'x')).resolves.toBe('ok');
    expect(sleeps).toEqual([7]);
    expect(phases[0].includes(`${NOTICE_PREFIX.rateLimit}: attesa 7s`)).toBe(true);

    const second = fakeEnv();
    await expect(retryWithQuota(failing(MINUTE_429()), second.env, 30, 'x')).rejects.toBeInstanceOf(CircuitBreakerExhaustedError);
    expect(second.sleeps).toEqual([65]);
  });

  it('calls onRateLimit once with the computed wait on per-minute 429s, and never on daily quota 429s', async () => {
    const withRetryAfter = vi.fn();
    const explicit = fakeEnv({ onRateLimit: withRetryAfter });
    await expect(retryWithQuota(failing<string>(http(429, 'rate limit exceeded', '', 7), 'ok'), explicit.env, 30, 'x')).resolves.toBe('ok');
    expect(withRetryAfter).toHaveBeenCalledTimes(1);
    expect(withRetryAfter).toHaveBeenCalledWith(7);

    const onDefaultAndSecond = vi.fn();
    const repeated = fakeEnv({ onRateLimit: onDefaultAndSecond });
    await expect(retryWithQuota(failing(MINUTE_429()), repeated.env, 30, 'x')).rejects.toBeInstanceOf(CircuitBreakerExhaustedError);
    expect(onDefaultAndSecond).toHaveBeenCalledTimes(1);
    expect(onDefaultAndSecond).toHaveBeenCalledWith(RATE_LIMIT_SLEEP_SEC);

    const onDaily = vi.fn();
    const daily = fakeEnv({ onRateLimit: onDaily });
    await expect(retryWithQuota(failing(DAILY_429()), daily.env, 30, 'x')).rejects.toBeInstanceOf(QuotaDailyLimitError);
    expect(onDaily).not.toHaveBeenCalled();
  });

  it('classifies the free-tier daily quota as final', async () => {
    const { env, sleeps } = fakeEnv();
    await expect(retryWithQuota(failing(DAILY_429()), env, 30, 'x')).rejects.toBeInstanceOf(QuotaDailyLimitError);
    expect(sleeps).toEqual([]);
    expect(isDailyOrKeyExhausted('quota exceeded generate_content_free_tier_requests', 429)).toBe(true);
    expect(isMinuteScopedRateLimit('requests per minute', 429)).toBe(true);
  });

  it('tells the free tier per-minute 429 from the daily one by its quotaId', async () => {
    // Google's real bodies: both name the free-tier metric and "exceeded your current quota".
    const freeTier429 = (quotaId: string, retryAfter: number | null) => {
      const message = 'You exceeded your current quota, please check your plan and billing details. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 10, model: gemini-3.6-flash';
      const body = { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message, details: [
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId }] },
        ...(retryAfter ? [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: `${retryAfter}s` }] : []),
      ] } };
      return new GeminiHttpError(429, 'RESOURCE_EXHAUSTED', message, retryAfter, JSON.stringify(body));
    };
    const minute = () => freeTier429('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', 13);
    const day = () => freeTier429('GenerateRequestsPerDayPerProjectPerModel-FreeTier', null);

    const waited = fakeEnv();
    await expect(retryWithQuota(failing<string>(minute(), 'ok'), waited.env, 30, 'x')).resolves.toBe('ok');
    expect(waited.sleeps).toEqual([13]);
    await expect(retryWithQuota(failing(minute()), fakeEnv().env, 30, 'x')).rejects.toBeInstanceOf(CircuitBreakerExhaustedError);

    const daily = fakeEnv();
    await expect(retryWithQuota(failing(day()), daily.env, 30, 'x')).rejects.toBeInstanceOf(QuotaDailyLimitError);
    expect(daily.sleeps).toEqual([]);
  });

  it('treats the free tier per-minute input-token 429 as per-minute, not daily', async () => {
    // Google's body for a long block: the input-token quota, with its own metric and quotaId.
    const message = 'You exceeded your current quota, please check your plan and billing details. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 250000, model: gemini-3.6-flash';
    const quotaBody = (quotaId: string, retryAfter: number | null) => new GeminiHttpError(429, 'RESOURCE_EXHAUSTED', message, retryAfter, JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message, details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_input_token_count', quotaId }] },
      ...(retryAfter ? [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: `${retryAfter}s` }] : []),
    ] } }));
    const tokens = quotaBody('GenerateContentInputTokensPerModelPerMinute-FreeTier', 21);
    expect(isDailyOrKeyExhausted(errorText(tokens), 429)).toBe(false);
    expect(isMinuteScopedRateLimit(errorText(tokens), 429)).toBe(true);
    const waited = fakeEnv();
    await expect(retryWithQuota(failing<string>(tokens, 'ok'), waited.env, 30, 'x')).resolves.toBe('ok');
    expect(waited.sleeps).toEqual([21]);

    // The daily quotaId with the same message stays a daily limit.
    expect(isDailyOrKeyExhausted(errorText(quotaBody('GenerateRequestsPerDayPerProjectPerModel-FreeTier', null)), 429)).toBe(true);
  });

  it('tells a breaker that gave up on timeouts from a busy server or a per-minute quota', () => {
    expect(isTimeoutBreaker(new CircuitBreakerExhaustedError('networkerror: timeout: signal timed out'))).toBe(true);
    expect(isTimeoutBreaker(new CircuitBreakerExhaustedError('504 deadline_exceeded deadline exceeded'))).toBe(true);
    expect(isTimeoutBreaker(new CircuitBreakerExhaustedError('503 unavailable the model is overloaded'))).toBe(false);
    expect(isTimeoutBreaker(new CircuitBreakerExhaustedError('429 resource_exhausted requests per minute, timed out'))).toBe(false);
    expect(isTimeoutBreaker(new NetworkError('timeout: signal timed out'))).toBe(false);
  });

  it('names the final reason of a failure without class names or the raw body', () => {
    expect(failureReason(new CircuitBreakerExhaustedError('503 unavailable this model is currently experiencing high demand {"error": {}}'))).toBe('server Gemini occupato anche dopo 4 tentativi');
    expect(failureReason(new CircuitBreakerExhaustedError('networkerror: timeout: signal timed out'))).toBe('Gemini non ha risposto in tempo, anche dopo 4 tentativi');
    expect(failureReason(new CircuitBreakerExhaustedError('429 resource_exhausted requests per minute'))).toBe('limite di richieste al minuto di Gemini ancora attivo dopo l’attesa');
    expect(failureReason(new PermanentError('400 invalid_argument bad {"error": {}}'))).toBe('richiesta rifiutata da Gemini (errore 400)');
    expect(failureReason(new InvalidKeyError('401'))).toBe('chiave API non valida');
    expect(failureReason(new Error('Risposta vuota dal modello in revisione.'))).toBe('Risposta vuota dal modello in revisione');
    // The caller adds the period: the API message's own goes, so the console never shows "..".
    expect(failureReason(http(413, 'Request payload size exceeds the limit: 20971520 bytes. ', 'INVALID_ARGUMENT')))
      .toBe('errore 413 di Gemini: Request payload size exceeds the limit: 20971520 bytes');
    expect(failureReason(http(500, '', 'INTERNAL'))).toBe('errore 500 di Gemini');
  });

  it('fails at once on client errors and a missing model', async () => {
    await expect(retryWithQuota(failing(http(400, 'API key not valid. Please pass a valid API key.', 'INVALID_ARGUMENT')), fakeEnv().env, 30, 'x')).rejects.toBeInstanceOf(InvalidKeyError);
    await expect(retryWithQuota(failing(http(403, 'Permission denied', 'PERMISSION_DENIED')), fakeEnv().env, 30, 'x')).rejects.toBeInstanceOf(PermanentError);
    await expect(retryWithQuota(failing(http(404, 'models/x is not found')), fakeEnv().env, 30, 'x')).rejects.toBeInstanceOf(ModelNotFoundError);
    await expect(retryWithQuota(failing(new DegenerateOutputError('ripetuto')), fakeEnv().env, 30, 'x')).rejects.toBeInstanceOf(DegenerateOutputError);
  });

  it('fails at once when the browser can no longer read the picked file', async () => {
    for (const name of ['NotFoundError', 'NotReadableError']) {
      const { env, sleeps } = fakeEnv();
      const fn = failing(new DOMException('A requested file or directory could not be found', name));
      await expect(retryWithQuota(fn, env, 30, 'x')).rejects.toMatchObject({ name });
      expect(fn).toHaveBeenCalledTimes(1);
      expect(sleeps).toEqual([]);
    }
  });

  it('retries other errors after retrySleepSec, up to 4 attempts', async () => {
    const { env, sleeps, phases } = fakeEnv();
    const fn = failing(new Error('Risposta vuota dal modello (text=None)'));
    await expect(retryWithQuota(fn, env, 20, 'x')).rejects.toThrow(/Risposta vuota/);
    expect(fn).toHaveBeenCalledTimes(4);
    expect(sleeps).toEqual([20, 20, 20]);
    expect(phases[0].startsWith(NOTICE_PREFIX.emptyResponse)).toBe(true);
    expect(parseAttempt(phases[0])).toEqual({ current: 2, total: 4 });
  });

  it('waits for the network without spending attempts when offline', async () => {
    let offline = true;
    const waitOnline = vi.fn(async () => { offline = false; });
    const { env, phases, sleeps } = fakeEnv({ isOffline: () => offline, waitOnline });
    await expect(retryWithQuota(failing('ok'), env, 30, 'x')).resolves.toBe('ok');
    expect(waitOnline).toHaveBeenCalledOnce();
    expect(phases[0].startsWith(NOTICE_PREFIX.offline)).toBe(true);
    expect(sleeps).toEqual([]);
  });

  it('retries a request dropped while the page was hidden as soon as it is visible, without a pause', async () => {
    const waitVisible = vi.fn(async () => {});
    const { env, sleeps, logs } = fakeEnv({ wasHiddenSince: () => true, waitVisible });
    const fn = failing(new NetworkError('TypeError: Load failed'), 'ok');
    await expect(retryWithQuota(fn, env, 30, 'blocco 2/4')).resolves.toBe('ok');
    expect(waitVisible).toHaveBeenCalledOnce();
    expect(sleeps).toEqual([]);
    expect(logs[0]).toMatch(/background/);
  });

  it('blames our own timeout, not the background, for a request that timed out on a hidden page', async () => {
    const { env, sleeps, logs } = fakeEnv({ wasHiddenSince: () => true });
    const fn = failing(new NetworkError('timeout: signal timed out'), 'ok');
    await expect(retryWithQuota(fn, env, 20, 'sezione 4/7')).resolves.toBe('ok');
    expect(sleeps).toEqual([]);
    expect(logs).toEqual(['Nessuna risposta da Gemini nel tempo massimo mentre la pagina era in background (sezione 4/7): riprovo appena torni sulla pagina.']);
  });

  it('treats a network error on a visible page as an ordinary retry', async () => {
    const { env, sleeps } = fakeEnv();
    await expect(retryWithQuota(failing(new NetworkError('TypeError: Failed to fetch'), 'ok'), env, 30, 'x')).resolves.toBe('ok');
    expect(sleeps).toEqual([30]);
  });

  it('caps the free hidden-page retries', async () => {
    const { env, sleeps } = fakeEnv({ isHidden: () => true });
    const fn = failing(new NetworkError('Load failed'), new NetworkError('Load failed'), new NetworkError('Load failed'), new NetworkError('Load failed'), 'ok');
    await expect(retryWithQuota(fn, env, 30, 'x')).resolves.toBe('ok');
    expect(sleeps).toEqual([30]);
  });

  it('stops when the run is cancelled', async () => {
    const { env, controller } = fakeEnv();
    const fn = vi.fn(async () => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    });
    await expect(retryWithQuota(fn, env, 30, 'x')).rejects.toBeInstanceOf(CancelledError);
  });

  it('keeps the banner stage after a notice', () => {
    expect(getPhaseStage('Fase 1/2: trascrizione (chunk 1/2)')).toBe('transcription');
  });
});

describe('withKeyRotation', () => {
  it('moves to the next key on a daily quota and runs the same unit again', async () => {
    const ring: KeyRing = { keys: ['k1', 'k2', 'k3'], index: 0 };
    const used: string[] = [];
    const rotations: string[] = [];
    const result = await withKeyRotation(ring, async () => {
      used.push(ring.keys[ring.index]);
      if (ring.index < 2) throw new QuotaDailyLimitError('quota');
      return 'done';
    }, (from, to, why) => rotations.push(`${from}->${to} ${why}`));
    expect(result).toBe('done');
    expect(used).toEqual(['k1', 'k2', 'k3']);
    expect(rotations).toEqual(['0->1 quota', '1->2 quota']);
  });

  it('skips an invalid fallback key but not an invalid main key', async () => {
    const ring: KeyRing = { keys: ['k1', 'k2', 'k3'], index: 1 };
    await expect(withKeyRotation(ring, async () => {
      if (ring.index === 1) throw new InvalidKeyError('bad');
      return 'ok';
    }, () => {})).resolves.toBe('ok');
    const main: KeyRing = { keys: ['k1', 'k2'], index: 0 };
    await expect(withKeyRotation(main, async () => { throw new InvalidKeyError('bad'); }, () => {})).rejects.toBeInstanceOf(InvalidKeyError);
    expect(main.index).toBe(0);
  });

  it('skips a fallback key whose project lacks the model, and surfaces it on the last key', async () => {
    const missing = () => new ModelNotFoundError('404 not_found models/gemini-2.5-flash is not found for api version v1beta.');
    const ring: KeyRing = { keys: ['k1', 'k2', 'k3'], index: 1 };
    const rotations: string[] = [];
    await expect(withKeyRotation(ring, async () => {
      if (ring.index === 1) throw missing();
      return 'ok';
    }, (from, to, why) => rotations.push(`${from}->${to} ${why}`))).resolves.toBe('ok');
    expect(rotations).toEqual(['1->2 modello mancante']);

    // No key after it: the 404 surfaces with the key that got it, without asking for a new key.
    const last: KeyRing = { keys: ['k1', 'k2'], index: 1 };
    const requestNewKey = vi.fn(async () => 'k3');
    const error = await withKeyRotation(last, async () => { throw missing(); }, () => {}, requestNewKey).catch(caught => caught);
    expect(error).toBeInstanceOf(ModelNotFoundError);
    expect(error.keyIndex).toBe(1);
    expect(requestNewKey).not.toHaveBeenCalled();

    // The main key's missing model stays webRun's to handle, and a missing uploaded file is no model.
    const main: KeyRing = { keys: ['k1', 'k2'], index: 0 };
    await expect(withKeyRotation(main, async () => { throw missing(); }, () => {})).rejects.toBeInstanceOf(ModelNotFoundError);
    expect(main.index).toBe(0);
    const file: KeyRing = { keys: ['k1', 'k2', 'k3'], index: 1 };
    await expect(withKeyRotation(file, async () => { throw new ModelNotFoundError('404 not_found file files/abc not found'); }, () => {})).rejects.toBeInstanceOf(ModelNotFoundError);
    expect(file.index).toBe(1);
  });

  it('asks for a new key when every key has run out', async () => {
    const ring: KeyRing = { keys: ['k1'], index: 0 };
    const requestNewKey = vi.fn(async () => ' k2 ');
    await expect(withKeyRotation(ring, async () => {
      if (ring.keys[ring.index] === 'k1') throw new QuotaDailyLimitError('quota');
      return 'ok';
    }, () => {}, requestNewKey)).resolves.toBe('ok');
    expect(ring.keys).toEqual(['k1', 'k2']);

    const none: KeyRing = { keys: ['k1'], index: 0 };
    await expect(withKeyRotation(none, async () => { throw new QuotaDailyLimitError('quota'); }, () => {}, async () => null)).rejects.toBeInstanceOf(QuotaDailyLimitError);
  });

  it('skips keys matching shouldSkipKey during rotation and prompts when all remaining are skipped', async () => {
    const ring: KeyRing = { keys: ['k1', 'k2', 'k3', 'k4'], index: 0 };
    const tried: number[] = [];
    const rotations: string[] = [];
    const skipped = new Set([1, 2]);

    await expect(withKeyRotation(
      ring,
      async index => {
        tried.push(index);
        if (index === 0) throw new QuotaDailyLimitError('quota');
        return `ok-${index}`;
      },
      (from, to, why) => rotations.push(`${from}->${to} ${why}`),
      undefined,
      undefined,
      index => skipped.has(index),
    )).resolves.toBe('ok-3');
    expect(tried).toEqual([0, 3]);
    expect(rotations).toEqual(['0->3 quota']);

    // When every remaining key is skipped, rotation goes straight to requestNewKey.
    const exhaustedTail: KeyRing = { keys: ['k1', 'k2'], index: 0 };
    const requestNewKey = vi.fn(async () => 'k3');
    await expect(withKeyRotation(
      exhaustedTail,
      async index => {
        if (index === 0) throw new QuotaDailyLimitError('quota');
        return `ok-${index}`;
      },
      () => {},
      requestNewKey,
      undefined,
      index => index === 1,
    )).resolves.toBe('ok-2');
    expect(requestNewKey).toHaveBeenCalledTimes(1);
    expect(exhaustedTail.keys).toEqual(['k1', 'k2', 'k3']);
  });

  it('serializes concurrent callers when requestNewKey succeeds and retries all on the new key', async () => {
    const ring: KeyRing = { keys: ['k1'], index: 0 };
    const rotations: string[] = [];
    let releasePrompt!: (key: string | null) => void;
    const requestNewKey = vi.fn(() => new Promise<string | null>(resolve => { releasePrompt = resolve; }));

    const seenA: number[] = [];
    const seenB: number[] = [];
    const seenC: number[] = [];
    const failOnce = (seen: number[]) => async (index: number) => {
      seen.push(index);
      if (index === 0) throw new QuotaDailyLimitError('quota');
      return `ok-${index}`;
    };

    const pA = withKeyRotation(ring, failOnce(seenA), (f, t, w) => rotations.push(`${f}->${t} ${w}`), requestNewKey);
    const pB = withKeyRotation(ring, failOnce(seenB), (f, t, w) => rotations.push(`${f}->${t} ${w}`), requestNewKey);
    await vi.waitFor(() => expect(requestNewKey).toHaveBeenCalledTimes(1));

    // Caller C enters while requestNewKey is pending: it must wait and run directly on key 1.
    const pC = withKeyRotation(ring, failOnce(seenC), (f, t, w) => rotations.push(`${f}->${t} ${w}`), requestNewKey);
    await Promise.resolve();
    expect(seenC).toEqual([]);

    releasePrompt('k2');
    await expect(Promise.all([pA, pB, pC])).resolves.toEqual(['ok-1', 'ok-1', 'ok-1']);
    expect(requestNewKey).toHaveBeenCalledTimes(1);
    expect(rotations).toEqual(['0->1 quota']);
    expect(seenA).toEqual([0, 1]);
    expect(seenB).toEqual([0, 1]);
    expect(seenC).toEqual([1]);
  });

  it('propagates terminalError to same-index, earlier-index and newly entering callers when requestNewKey returns null', async () => {
    const ring: KeyRing = { keys: ['k1', 'k2'], index: 0 };
    let releaseEarlier!: () => void;
    const earlierHeld = new Promise<void>(resolve => { releaseEarlier = resolve; });
    let releaseSameIndex!: () => void;
    const sameIndexHeld = new Promise<void>(resolve => { releaseSameIndex = resolve; });
    let startIndex1Failure!: () => void;
    const index1Ready = new Promise<void>(resolve => { startIndex1Failure = resolve; });
    let releasePrompt!: (key: string | null) => void;
    const requestNewKey = vi.fn(() => new Promise<string | null>(resolve => { releasePrompt = resolve; }));

    const seenEarlier: number[] = [];
    const seenHolder: number[] = [];
    const seenSameIndex: number[] = [];
    const seenNewEntrant: number[] = [];

    // Earlier caller starts on index 0 and pauses before failing.
    const pEarlier = withKeyRotation(ring, async index => {
      seenEarlier.push(index);
      await earlierHeld;
      throw new QuotaDailyLimitError('quota-earlier');
    }, () => {}, requestNewKey);

    // Holder fails on index 0 -> rotates to 1 -> waits until same-index caller also enters on index 1.
    const pHolder = withKeyRotation(ring, async index => {
      seenHolder.push(index);
      if (index === 0) throw new QuotaDailyLimitError('quota-holder-0');
      await index1Ready;
      throw new QuotaDailyLimitError('quota-holder-1');
    }, () => {}, requestNewKey);
    await vi.waitFor(() => expect(ring.index).toBe(1));

    // Same-index caller starts on index 1 before the lock is acquired.
    const pSameIndex = withKeyRotation(ring, async index => {
      seenSameIndex.push(index);
      await sameIndexHeld;
      throw new QuotaDailyLimitError('quota-same');
    }, () => {}, requestNewKey);
    await vi.waitFor(() => expect(seenSameIndex).toEqual([1]));

    // Now holder fails on index 1 and acquires the lock for requestNewKey().
    startIndex1Failure();
    await vi.waitFor(() => expect(requestNewKey).toHaveBeenCalledTimes(1));

    // Newly entering caller arrives while requestNewKey is pending.
    const pNewEntrant = withKeyRotation(ring, async index => {
      seenNewEntrant.push(index);
      return 'should-not-run';
    }, () => {}, requestNewKey);

    // Both earlier-index (0) and same-index (1) callers fail and wait on the pending lock.
    releaseEarlier();
    releaseSameIndex();
    await Promise.resolve();
    await Promise.resolve();

    releasePrompt(null);

    const results = await Promise.allSettled([pHolder, pEarlier, pSameIndex, pNewEntrant]);
    for (const res of results) {
      expect(res.status).toBe('rejected');
      if (res.status === 'rejected') expect(res.reason).toBeInstanceOf(QuotaDailyLimitError);
    }
    expect(requestNewKey).toHaveBeenCalledTimes(1);
    expect(seenEarlier).toEqual([0]);
    expect(seenHolder).toEqual([0, 1]);
    expect(seenSameIndex).toEqual([1]);
    expect(seenNewEntrant).toEqual([]);
  });

  it('propagates requestNewKey rejection to same-index, earlier-index and newly entering callers without retrying', async () => {
    const ring: KeyRing = { keys: ['k1', 'k2'], index: 0 };
    let releaseEarlier!: () => void;
    const earlierHeld = new Promise<void>(resolve => { releaseEarlier = resolve; });
    let releaseSameIndex!: () => void;
    const sameIndexHeld = new Promise<void>(resolve => { releaseSameIndex = resolve; });
    let rejectPrompt!: (reason: unknown) => void;
    const requestNewKey = vi.fn(() => new Promise<string | null>((_resolve, reject) => { rejectPrompt = reject; }));

    const seenEarlier: number[] = [];
    const seenSameIndex: number[] = [];
    const seenNewEntrant: number[] = [];

    // Earlier caller starts on index 0 before rotation.
    const pEarlier = withKeyRotation(ring, async index => {
      seenEarlier.push(index);
      await earlierHeld;
      throw new QuotaDailyLimitError('quota-earlier');
    }, () => {}, requestNewKey);

    // First rotate ring from 0 -> 1 cleanly, then let two callers run concurrently on index 1.
    let startIndex1Failure!: () => void;
    const index1Ready = new Promise<void>(resolve => { startIndex1Failure = resolve; });
    const pHolder = withKeyRotation(ring, async index => {
      if (index === 0) throw new QuotaDailyLimitError('quota-0');
      await index1Ready;
      throw new QuotaDailyLimitError('quota-1');
    }, () => {}, requestNewKey);
    await vi.waitFor(() => expect(ring.index).toBe(1));

    // Same-index caller starts on index 1 before lock is acquired.
    const pSameIndex = withKeyRotation(ring, async index => {
      seenSameIndex.push(index);
      await sameIndexHeld;
      throw new QuotaDailyLimitError('quota-same-1');
    }, () => {}, requestNewKey);
    await vi.waitFor(() => expect(seenSameIndex).toEqual([1]));

    // Now holder fails on index 1 and acquires the lock for requestNewKey.
    startIndex1Failure();
    await vi.waitFor(() => expect(requestNewKey).toHaveBeenCalledTimes(1));

    // Newly entering caller waits at loop entry while requestNewKey is pending.
    const pNewEntrant = withKeyRotation(ring, async index => {
      seenNewEntrant.push(index);
      return 'should-not-run';
    }, () => {}, requestNewKey);

    // Both earlier-index (0) and same-index (1) callers fail and wait on the pending lock.
    releaseEarlier();
    releaseSameIndex();
    await Promise.resolve();
    await Promise.resolve();

    const promptError = new CancelledError('annullato');
    rejectPrompt(promptError);

    const results = await Promise.allSettled([pHolder, pEarlier, pSameIndex, pNewEntrant]);
    for (const res of results) {
      expect(res.status).toBe('rejected');
      if (res.status === 'rejected') expect(res.reason).toBe(promptError);
    }
    expect(requestNewKey).toHaveBeenCalledTimes(1);
    expect(seenEarlier).toEqual([0]);
    expect(seenSameIndex).toEqual([1]);
    expect(seenNewEntrant).toEqual([]);
  });

  it('does not re-invoke requestNewKey when a late concurrent caller fails after requestNewKey returned null', async () => {
    const ring: KeyRing = { keys: ['k1'], index: 0 };
    let releaseLate!: () => void;
    const lateHeld = new Promise<void>(resolve => { releaseLate = resolve; });
    const requestNewKey = vi.fn(async () => null);
    const holderError = new QuotaDailyLimitError('quota-holder');

    const pHolder = withKeyRotation(ring, async () => { throw holderError; }, () => {}, requestNewKey);
    const pLate = withKeyRotation(ring, async () => {
      await lateHeld;
      throw new QuotaDailyLimitError('quota-late');
    }, () => {}, requestNewKey);

    await expect(pHolder).rejects.toBe(holderError);
    expect(requestNewKey).toHaveBeenCalledTimes(1);

    // Late caller fails only after the lock has already been released.
    releaseLate();
    await expect(pLate).rejects.toBe(holderError);

    // A brand-new caller entering while the key is still exhausted also gets the terminal error.
    const lateRun = vi.fn(async () => 'should-not-run');
    await expect(withKeyRotation(ring, lateRun, () => {}, requestNewKey)).rejects.toBe(holderError);
    expect(lateRun).not.toHaveBeenCalled();
    expect(requestNewKey).toHaveBeenCalledTimes(1);

    // Manually adding a key to the ring clears the terminal prompt state and allows rotation.
    ring.keys.push('k2');
    await expect(withKeyRotation(ring, async index => {
      if (index === 0) throw new QuotaDailyLimitError('quota-old');
      return `ok-${index}`;
    }, () => {}, requestNewKey)).resolves.toBe('ok-1');
    expect(ring.index).toBe(1);
  });

  it('does not re-invoke requestNewKey when a late concurrent caller fails after requestNewKey rejected', async () => {
    const ring: KeyRing = { keys: ['k1'], index: 0 };
    let releaseLate!: () => void;
    const lateHeld = new Promise<void>(resolve => { releaseLate = resolve; });
    const promptError = new QuotaDailyLimitError('api_key_prompt_timeout');
    const requestNewKey = vi.fn(async () => { throw promptError; });

    const pHolder = withKeyRotation(ring, async () => { throw new QuotaDailyLimitError('quota-holder'); }, () => {}, requestNewKey);
    const pLate = withKeyRotation(ring, async () => {
      await lateHeld;
      throw new QuotaDailyLimitError('quota-late');
    }, () => {}, requestNewKey);

    await expect(pHolder).rejects.toBe(promptError);
    expect(requestNewKey).toHaveBeenCalledTimes(1);

    releaseLate();
    await expect(pLate).rejects.toBe(promptError);
    expect(requestNewKey).toHaveBeenCalledTimes(1);
  });

  it('leaves non-quota fallback failures unpoisoned on the last key', async () => {
    const ring: KeyRing = { keys: ['k1', 'k2'], index: 1 };
    const missing = () => new ModelNotFoundError('404 not_found models/gemini-3.6-flash is not found');
    const requestNewKey = vi.fn(async () => 'k3');

    await expect(withKeyRotation(ring, async () => { throw missing(); }, () => {}, requestNewKey)).rejects.toBeInstanceOf(ModelNotFoundError);
    const secondRun = vi.fn(async () => 'ok');
    await expect(withKeyRotation(ring, secondRun, () => {}, requestNewKey)).resolves.toBe('ok');
    expect(secondRun).toHaveBeenCalledTimes(1);
    expect(requestNewKey).not.toHaveBeenCalled();
  });

  it('cancels without prompting or rotating when promptSignal is aborted', async () => {
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const ring1: KeyRing = { keys: ['k1'], index: 0 };
    const requestNewKey1 = vi.fn(async () => 'k2');
    await expect(withKeyRotation(
      ring1,
      async () => { throw new QuotaDailyLimitError('quota'); },
      () => {},
      requestNewKey1,
      alreadyAborted.signal,
    )).rejects.toBeInstanceOf(CancelledError);
    expect(requestNewKey1).not.toHaveBeenCalled();
    expect(ring1.keys).toEqual(['k1']);

    const controller = new AbortController();
    const ring2: KeyRing = { keys: ['k1'], index: 0 };
    const onRotate = vi.fn();
    let resolvePrompt!: (key: string | null) => void;
    let receivedSignal: AbortSignal | undefined;
    const requestNewKey2 = vi.fn((signal?: AbortSignal) => {
      receivedSignal = signal;
      return new Promise<string | null>(resolve => { resolvePrompt = resolve; });
    });
    const pending = withKeyRotation(
      ring2,
      async () => { throw new QuotaDailyLimitError('quota'); },
      onRotate,
      requestNewKey2,
      controller.signal,
    );
    await vi.waitFor(() => expect(requestNewKey2).toHaveBeenCalledTimes(1));
    expect(receivedSignal).toBe(controller.signal);

    controller.abort();
    resolvePrompt('k2');
    await expect(pending).rejects.toBeInstanceOf(CancelledError);
    expect(onRotate).not.toHaveBeenCalled();
    expect(ring2.keys).toEqual(['k1']);
  });
});

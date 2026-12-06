import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileDescriptor } from '../appState';
import { CancelledError, CircuitBreakerExhaustedError, DegenerateOutputError, InvalidKeyError, PermanentError, QuotaDailyLimitError } from './pipeline/retry';
import { GeminiHttpError } from './pipeline/gemini';
import { FileMismatchError, defaultSettings, type AudioSource } from './pipeline/run';
import { fileIdentity, newSession, sameFile, type CheckpointStore, type SessionState } from './pipeline/session';
import { LOST_FILE_MESSAGE, UNSUPPORTED_FORMAT_MESSAGE, consoleFailureLine, failurePayload, runWebFile, type WebRunOptions } from './webRun';
import { errorLabel } from '../utils';

type Reply = { status?: number; json: unknown };
const okText = (text: string): Reply => ({ json: { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] } });
const chunkText = (i: number) => `## Argomento ${i}\n\n` + `Il blocco ${i} spiega la fisiologia del nefrone con molti dettagli unici numero ${i}. `.repeat(4).trim();
const quota: Reply = { status: 429, json: { error: { status: 'RESOURCE_EXHAUSTED', message: 'exceeded your current quota' } } };

function mockGemini(replies: Reply[], onCall?: () => void) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (!url.includes(':generateContent')) throw new Error(`unexpected request ${url}`);
    onCall?.();
    const next = replies.shift();
    if (!next) throw new Error('unexpected Gemini call');
    return new Response(JSON.stringify(next.json), { status: next.status ?? 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function memoryStore(initial: SessionState[]) {
  const records = new Map(initial.map(state => [state.id, structuredClone(state)]));
  const store: CheckpointStore = {
    findByFile: async file => [...records.values()].find(state => sameFile(state.file, file)) ?? null,
    findByArchive: async dir => [...records.values()].find(state => state.archiveSessionDir === dir) ?? null,
    get: async id => records.get(id) ?? null,
    save: async state => { records.set(state.id, structuredClone(state)); },
    delete: async id => { records.delete(id); },
  };
  return { store, records };
}

function fakeAudio(chunks = 1) {
  const audio = {
    disposed: 0,
    dispose() { audio.disposed += 1; },
    cut: async (chunkSec: number, stepSec: number) => ({
      plan: Array.from({ length: chunks }, (_, index) => ({ index, startSec: index * stepSec, durationSec: chunkSec })),
      durationSec: chunks * stepSec,
      cutMs: 3,
      description: 'MP3',
    }),
    prepare: async (index: number) => ({ blob: new Blob([`audio ${index}`]), mimeType: 'audio/ogg', codec: 'opus' as const, encodeMs: 5 }),
    toBase64: async (blob: Blob) => btoa(await blob.text()),
  } satisfies AudioSource & { dispose(): void; disposed: number };
  return audio;
}

const descriptor: FileDescriptor = { id: 'f1', name: 'Lezione.mp3', path: 'web-file://f1', size: 20, duration: 60 };
const file = new Blob(['x'.repeat(20)]);

function setup(overrides: Partial<WebRunOptions> = {}, initial: SessionState[] = []) {
  const events: Array<[string, unknown]> = [];
  const { store, records } = memoryStore(initial);
  const audio = fakeAudio();
  const controller = new AbortController();
  const archived: Array<Record<string, unknown>> = [];
  const options: WebRunOptions = {
    descriptor,
    file,
    keys: ['KEY-1'],
    model: 'gemini-3.6-flash',
    emit: (name, ...args) => { events.push([name, args[0]]); },
    controller,
    store,
    createAudio: () => audio,
    page: { isOffline: () => false, waitOnline: async () => {}, isHidden: () => false, wasHiddenSince: () => false, waitVisible: async () => {} },
    askRegenerate: async () => false,
    askNewKey: async () => null,
    saveArchive: async (session, body) => {
      archived.push({ ...session, body });
      return { ...session, session_dir: 'web-session://s1', html_path: 'web-session://s1/sbobina.html' };
    },
    archivedName: async () => 'Lezione',
    sleep: async (_secs, signal) => { if (signal.aborted) throw new CancelledError('annullato'); },
    now: () => 0,
    wakeLock: { supported: false, start: async () => {}, stop: async () => {} },
    ...overrides,
  };
  const named = (name: string) => events.filter(([event]) => event === name).map(([, payload]) => payload);
  return { options, events, named, records, archived, audio, controller };
}

async function checkpoint(stage: SessionState['stage'], extra: Partial<SessionState> = {}): Promise<SessionState> {
  const state = newSession('old', await fileIdentity(file, descriptor.name), defaultSettings('gemini-3.6-flash'));
  state.stage = stage;
  state.plan = [{ index: 0, startSec: 0, durationSec: 900 }, { index: 1, startSec: 840, durationSec: 900 }];
  state.chunkTexts = [chunkText(1)];
  return Object.assign(state, extra);
}

beforeEach(() => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('failurePayload', () => {
  const base = { index: 0, id: 'f1' };
  const state = (stage: SessionState['stage'], chunks = 0) => ({ stage, chunkTexts: Array(chunks).fill('t') }) as SessionState;

  it('maps quota errors to the desktop keys by phase', () => {
    expect(failurePayload(new QuotaDailyLimitError('x'), state('phase1'), base).error).toBe('quota_daily_limit_phase1');
    expect(failurePayload(new QuotaDailyLimitError('x'), state('phase2'), base).error).toBe('quota_daily_limit_phase2');
    expect(failurePayload(new QuotaDailyLimitError('api_key_prompt_timeout'), null, base).error_detail).toBe('api_key_prompt_timeout');
  });

  it('numbers the failed chunk and marks a circuit breaker pause as retryable with structured cause and progress', () => {
    const payload = failurePayload(new CircuitBreakerExhaustedError('503'), state('phase1', 2), base, Date.UTC(2026, 0, 1));
    expect(payload).toMatchObject({
      error: 'phase1_chunk_failed_3',
      retryable: true,
      retry_reason: 'circuit_breaker_paused',
      pause_cause: 'busy',
      has_progress: true,
      recommended_retry_at: '2026-01-01T00:30:00.000Z',
    });
    expect(failurePayload(new CircuitBreakerExhaustedError('503'), state('phase1'), base)).toMatchObject({
      pause_cause: 'busy',
      has_progress: false,
    });
    expect(failurePayload(new CircuitBreakerExhaustedError('503'), state('phase2'), base)).toMatchObject({
      error: 'processing_failed',
      pause_cause: 'busy',
      has_progress: true,
    });
  });

  it('keeps the busy wording for a server that never answers, and the saved progress after block 1', () => {
    const busy = failurePayload(new CircuitBreakerExhaustedError('503 unavailable the model is overloaded'), state('phase1', 2), base);
    expect(busy.error_detail).toBe('CircuitBreakerExhaustedError: Gemini non risponde dopo vari tentativi (server occupato). Progressi salvati.');
    expect(busy.pause_cause).toBe('busy');
    const minute = failurePayload(new CircuitBreakerExhaustedError('429 resource_exhausted requests per minute'), state('phase2'), base);
    expect(minute.error_detail).toBe('CircuitBreakerExhaustedError: Limite di richieste al minuto di Gemini ancora attivo dopo l’attesa. Progressi salvati.');
    expect(minute.pause_cause).toBe('minute');
  });

  it('says Gemini did not answer in time for a breaker that gave up on timeouts, not a busy server', () => {
    // Regression: every attempt timing out was worded "server occupato", while the console said "non ha risposto in tempo".
    const timeout = new CircuitBreakerExhaustedError('networkerror: timeout: signal timed out');
    const phase1 = failurePayload(timeout, state('phase1', 2), base);
    expect(phase1).toMatchObject({ error: 'phase1_chunk_failed_3', retryable: true, retry_reason: 'circuit_breaker_paused', pause_cause: 'timeout', has_progress: true });
    expect(phase1.error_detail).toBe('CircuitBreakerExhaustedError: Gemini non ha risposto in tempo, anche dopo vari tentativi. Progressi salvati.');
    expect(failurePayload(timeout, state('phase1'), base)).toMatchObject({
      pause_cause: 'timeout',
      has_progress: false,
      error_detail: 'CircuitBreakerExhaustedError: Gemini non ha risposto in tempo, anche dopo vari tentativi.',
    });
    expect(failurePayload(new CircuitBreakerExhaustedError('504 deadline_exceeded deadline exceeded'), state('phase2'), base))
      .toMatchObject({ error: 'processing_failed', pause_cause: 'timeout', has_progress: true, error_detail: 'CircuitBreakerExhaustedError: Gemini non ha risposto in tempo, anche dopo vari tentativi. Progressi salvati.' });
  });

  it('gives structured codes and readable labels for key, degenerate, mismatch and storage errors', () => {
    expect(failurePayload(new InvalidKeyError('bad'), null, base).error).toContain('Chiave API non valida');
    expect(failurePayload(new DegenerateOutputError('loop'), state('phase1'), base).error).toBe('phase1_degenerate_output');
    const mismatch = failurePayload(new FileMismatchError('Non è lo stesso audio.'), state('phase1'), base);
    expect(mismatch).toEqual({ ...base, error: 'file_mismatch', error_detail: 'Non è lo stesso audio.' });
    expect(errorLabel(mismatch.error, mismatch.error_detail)).toBe('Non è lo stesso audio.');
    const storageFull = failurePayload(new DOMException('full', 'QuotaExceededError'), state('phase1'), base);
    expect(storageFull).toEqual({ ...base, error: 'storage_full' });
    expect(errorLabel(storageFull.error)).toContain('Spazio del browser esaurito');
    const lost = failurePayload(new DOMException('gone', 'NotFoundError'), state('phase1', 1), base);
    expect(lost).toEqual({ ...base, error: 'lost_file' });
    expect(errorLabel(lost.error)).toBe(LOST_FILE_MESSAGE);
    // Not a block failure: the cut rejects the file before any request, and resuming cannot help.
    const unsupported = Object.assign(new Error('Formato non riconosciuto'), { name: 'UnsupportedFormatError' });
    const unsupportedPayload = failurePayload(unsupported, state('phase1'), base);
    expect(unsupportedPayload).toEqual({ ...base, error: 'unsupported_format', error_detail: 'UnsupportedFormatError: Formato non riconosciuto' });
    expect(errorLabel(unsupportedPayload.error, unsupportedPayload.error_detail)).toBe(UNSUPPORTED_FORMAT_MESSAGE);
    // Regression: an interrupted M4A (no moov) was told its content is "non è audio MP3 né AAC" and to
    // convert it, which a damaged file does not survive. The text must name that case too.
    const damaged = Object.assign(new Error('Nessuna traccia audio nel file'), { name: 'UnsupportedFormatError' });
    const damagedPayload = failurePayload(damaged, state('phase1'), base);
    expect(damagedPayload).toEqual({ ...base, error: 'unsupported_format', error_detail: 'UnsupportedFormatError: Nessuna traccia audio nel file' });
    const damagedLabel = errorLabel(damagedPayload.error, damagedPayload.error_detail);
    expect(damagedLabel).toMatch(/^Audio non leggibile: /);
    expect(damagedLabel).toMatch(/incompleta o danneggiata/);
    expect(damagedLabel).not.toMatch(/non è audio/);
    expect(failurePayload(new Error('boom'), state('phase2'), base)).toMatchObject({ error: 'processing_failed', error_detail: 'Error: boom' });
    expect(failurePayload(new Error('boom'), state('phase1', 1), base).error).toBe('phase1_chunk_failed_2');
  });
});

describe('runWebFile', () => {
  it('runs a file to the end and reports it like the desktop', async () => {
    mockGemini([okText(chunkText(1)), okText('## Rivisto\n\nTesto rivisto della lezione.')]);
    const { options, named, archived, audio, events, records } = setup();

    await expect(runWebFile(options)).resolves.toBe('completed');

    expect(named('setCurrentFile')).toEqual([{ index: 0, id: 'f1', total: 1 }]);
    expect(named('processingWarning')).toEqual([
      expect.objectContaining({ code: 'web_keep_page_open', message: expect.stringContaining('Tieni questa pagina aperta') }),
      { code: 'web_keep_page_open', message: null },
    ]);
    expect(named('fileDone')).toEqual([expect.objectContaining({
      id: 'f1',
      session_dir: 'web-session://s1',
      html_path: 'web-session://s1/sbobina.html',
      // The archive's name, so Recenti and the editor show no audio extension.
      title: 'Lezione',
      completion_status: 'completed',
      revision_failed_blocks: [],
    })]);
    // Made by this run, so no audio is kept yet: the completion notification says so.
    expect(named('fileDone')[0]).not.toHaveProperty('reused_existing');
    expect(archived[0]).toMatchObject({ input_name: 'Lezione.mp3', completion_status: 'completed', body: expect.stringContaining('<h1>Lezione</h1>') });
    expect([...records.values()][0].archiveSessionDir).toBe('web-session://s1');
    expect(named('processDone')).toEqual([expect.objectContaining({ cancelled: false, completed: 1, failed: 0, total: 1 })]);
    // Phase times in minutes and seconds (the test clock never moves).
    expect(named('appendConsole')).toContain('Tempi: totale 0 s (taglio 0 s, trascrizione 0 s, revisione 0 s; codifica audio in parallelo: 0 s).');
    expect(events.at(-1)![0]).toBe('processDone');
    expect(audio.disposed).toBe(1);
  });

  it('asks to resume a partial session and continues from the saved chunk', async () => {
    const fetchMock = mockGemini([okText(chunkText(2)), okText('## R\n\nTesto rivisto.')]);
    const asked: string[] = [];
    const { options, records } = setup({
      askRegenerate: async mode => { asked.push(mode); return false; },
      createAudio: () => fakeAudio(2),
    }, [await checkpoint('phase1')]);

    await expect(runWebFile(options)).resolves.toBe('completed');

    expect(asked).toEqual(['resume']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(records.get('old')!.resumes).toBe(1);
  });

  it('applies the model chosen now to a session that has no chunk yet', async () => {
    const fetchMock = mockGemini([okText(chunkText(1)), okText('## R\n\nTesto rivisto.')]);
    // Stopped after the cut with 3.8 Flash: two planned chunks, none transcribed, plus stale timings.
    const stale = await checkpoint('phase1', {
      chunkTexts: [],
      settings: defaultSettings('gemini-3.8-flash'),
      phaseMs: { cut: 2_000, encode: 45_000, phase1: 74_000, phase2: 0 },
      resumes: 2,
      keyRotations: 1,
    });
    const askRegenerate = vi.fn(async () => false);
    const { options, named, records } = setup({ model: 'gemini-3.6-flash', askRegenerate }, [stale]);

    await expect(runWebFile(options)).resolves.toBe('completed');

    expect(askRegenerate).not.toHaveBeenCalled();
    expect(named('updateModel')).toEqual(['gemini-3.6-flash']);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/models/gemini-3.6-flash:generateContent');
    const saved = records.get('old')!;
    expect(saved.settings).toEqual(defaultSettings('gemini-3.6-flash'));
    // Planned again with the new chunk length, not refused as a different file.
    expect(saved.plan).toHaveLength(1);
    // Stale timings and counters from the abandoned first-chunk attempt are cleared (only this run's fakeAudio cutMs=3 / encodeMs=5 remain).
    expect(saved.phaseMs).toEqual({ cut: 3, encode: 5, phase1: 0, phase2: 0 });
    expect(saved.resumes).toBe(0);
    expect(saved.keyRotations).toBe(0);
  });

  it('keeps the session model once a chunk is transcribed', async () => {
    const fetchMock = mockGemini([okText(chunkText(2)), okText('## R\n\nTesto rivisto.')]);
    const started = await checkpoint('phase1', { settings: defaultSettings('gemini-3.8-flash') });
    const { options, named, records } = setup({ model: 'gemini-3.6-flash', createAudio: () => fakeAudio(2) }, [started]);

    await expect(runWebFile(options)).resolves.toBe('completed');

    expect(named('updateModel')).toEqual(['gemini-3.8-flash']);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/models/gemini-3.8-flash:generateContent');
    expect(records.get('old')!.settings).toEqual(defaultSettings('gemini-3.8-flash'));
  });

  it('goes on with 3.6 Flash, and records it, for a session started with the retired 2.5 Flash', async () => {
    const fetchMock = mockGemini([okText(chunkText(2)), okText('## R\n\nTesto rivisto.')]);
    const started = await checkpoint('phase1', { settings: { ...defaultSettings('gemini-3.6-flash'), model: 'gemini-2.5-flash' } });
    const { options, named, records, archived } = setup({ model: 'gemini-3.8-flash', createAudio: () => fakeAudio(2) }, [started]);

    await expect(runWebFile(options)).resolves.toBe('completed');

    expect(named('appendConsole')).toContain('ℹ Gemini 2.5 Flash non è più disponibile: continuo con Gemini 3.6 Flash.');
    expect(named('updateModel')).toEqual(['gemini-3.6-flash']);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/models/gemini-3.6-flash:generateContent');
    // The blocks already written stay: only the rest is transcribed.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(records.get('old')!.settings.model).toBe('gemini-3.6-flash');
    expect(archived[0]).toMatchObject({ effective_model: 'gemini-3.6-flash' });
  });

  it('reuses an archived completed session without calling Gemini', async () => {
    const fetchMock = mockGemini([]);
    const done = await checkpoint('done', { archiveSessionDir: 'web-session://s1', body: '<h1>x</h1>' });
    const asked: string[] = [];
    const { options, named } = setup({ askRegenerate: async mode => { asked.push(mode); return false; }, archivedName: async () => 'Lezione rinominata' }, [done]);

    await expect(runWebFile(options)).resolves.toBe('completed');

    expect(asked).toEqual(['completed']);
    expect(fetchMock).not.toHaveBeenCalled();
    // The name it has in the archive now, renamed or not.
    expect(named('fileDone')).toEqual([expect.objectContaining({ session_dir: 'web-session://s1', html_path: 'web-session://s1/sbobina.html', title: 'Lezione rinominata', reused_existing: true })]);
  });

  it('starts over on "rigenera": the old checkpoint is deleted', async () => {
    mockGemini([okText(chunkText(1)), okText('## R\n\nTesto rivisto.')]);
    const { options, records } = setup({ askRegenerate: async () => true }, [await checkpoint('phase1')]);
    await expect(runWebFile(options)).resolves.toBe('completed');
    expect(records.has('old')).toBe(false);
    expect(records.size).toBe(1);
  });

  it('starts over without asking when the queue says not to resume', async () => {
    mockGemini([okText(chunkText(1)), okText('## R\n\nTesto rivisto.')]);
    const askRegenerate = vi.fn(async () => false);
    const { options, records } = setup({ descriptor: { ...descriptor, resume_session: false }, askRegenerate }, [await checkpoint('phase1')]);
    await runWebFile(options);
    expect(askRegenerate).not.toHaveBeenCalled();
    expect(records.has('old')).toBe(false);
  });

  it('cancels when the dialog is dismissed', async () => {
    const fetchMock = mockGemini([]);
    const { options, named } = setup({ askRegenerate: async () => null }, [await checkpoint('phase1')]);
    await expect(runWebFile(options)).resolves.toBe('cancelled');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(named('fileFailed')).toEqual([]);
    expect(named('processDone')).toEqual([expect.objectContaining({ cancelled: true, completed: 0 })]);
  });

  it('pauses with fileFailed when the dialog times out', async () => {
    mockGemini([]);
    const { options, named } = setup({ askRegenerate: async () => 'timeout' }, [await checkpoint('phase1')]);
    await expect(runWebFile(options)).resolves.toBe('failed');
    expect(named('fileFailed')).toEqual([{ index: 0, id: 'f1', error: 'regenerate_prompt_timeout' }]);
  });

  it('pauses on the daily quota when no new key comes in time, progress kept', async () => {
    mockGemini([okText(chunkText(1)), quota]);
    const { options, named, records } = setup({ askNewKey: async () => 'timeout', createAudio: () => fakeAudio(2) });
    await expect(runWebFile(options)).resolves.toBe('failed');
    expect(named('fileFailed')).toEqual([expect.objectContaining({ error: 'quota_daily_limit_phase1', error_detail: 'api_key_prompt_timeout' })]);
    expect(named('processDone')).toEqual([expect.objectContaining({ failed: 1, quota_exhausted: true })]);
    expect([...records.values()][0].chunkTexts).toEqual([chunkText(1)]);
  });

  it('continues with the key typed in the new key dialog, without saving it', async () => {
    const fetchMock = mockGemini([quota, okText(chunkText(1)), okText('## R\n\nTesto rivisto.')]);
    const { options } = setup({ askNewKey: async () => 'KEY-NEW' });
    await expect(runWebFile(options)).resolves.toBe('completed');
    const keys = fetchMock.mock.calls.map(([, init]) => (init!.headers as Record<string, string>)['x-goog-api-key']);
    expect(keys).toEqual(['KEY-1', 'KEY-NEW', 'KEY-NEW']);
    expect(options.keys).toEqual(['KEY-1']);
  });

  it('cancels when the new key dialog is closed', async () => {
    mockGemini([quota]);
    const closed = setup({ askNewKey: async () => null });
    await expect(runWebFile(closed.options)).resolves.toBe('cancelled');
    expect(closed.named('fileFailed')).toEqual([]);
  });

  it('cancels on Stop with the progress saved and no failure shown', async () => {
    const run = setup();
    mockGemini([okText(chunkText(1))], () => run.controller.abort());
    await expect(runWebFile(run.options)).resolves.toBe('cancelled');
    expect(run.named('fileFailed')).toEqual([]);
    expect(run.named('processDone')).toEqual([expect.objectContaining({ cancelled: true })]);
    expect(run.records.size).toBe(1);
  });

  it('pauses on a circuit breaker error', async () => {
    const overloaded: Reply = { status: 503, json: { error: { status: 'UNAVAILABLE', message: 'The model is overloaded.' } } };
    mockGemini(Array(40).fill(overloaded));
    const { options, named } = setup();
    await expect(runWebFile(options)).resolves.toBe('paused');
    expect(named('fileFailed')).toEqual([expect.objectContaining({ error: 'phase1_chunk_failed_1', retry_reason: 'circuit_breaker_paused' })]);
    expect(named('processDone')).toEqual([expect.objectContaining({ paused: 1, failed: 0 })]);
    // The console words it like the queue card: no bridge code or class name, and nothing
    // transcribed means no "Progressi salvati".
    expect(named('appendConsole')).toContain('❌ Errore al blocco 1 dopo 4 tentativi. Dettaglio: Gemini non risponde dopo vari tentativi (server occupato). Clicca Riprendi per continuare dal blocco 1.');
  });

  it('pauses on requests that keep timing out, worded as no answer in time rather than a busy server', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!url.includes(':generateContent')) throw new Error(`unexpected request ${url}`);
      throw new DOMException('signal timed out', 'TimeoutError');
    }));
    const { options, named } = setup();
    await expect(runWebFile(options)).resolves.toBe('paused');
    const [payload] = named('fileFailed') as Array<{ error_detail?: string }>;
    expect(payload).toMatchObject({ error: 'phase1_chunk_failed_1', retry_reason: 'circuit_breaker_paused' });
    expect(payload.error_detail).toBe('CircuitBreakerExhaustedError: Gemini non ha risposto in tempo, anche dopo vari tentativi.');
    const line = (named('appendConsole') as string[]).find(text => text.startsWith('❌'));
    expect(line).toBe('❌ Errore al blocco 1 dopo 4 tentativi. Dettaglio: Gemini non ha risposto in tempo, anche dopo vari tentativi. Clicca Riprendi per continuare dal blocco 1.');
    expect(line).not.toContain('server occupato');
  });

  // Google's free-tier per-minute body: it also says "exceeded your current quota".
  const minuteMessage = 'You exceeded your current quota, please check your plan and billing details. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 10, model: gemini-3.6-flash';
  const minute: Reply = { status: 429, json: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: minuteMessage, details: [
    { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] },
    { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '13s' },
  ] } } };

  it('pauses the revision too on a per-minute quota that outlasts the wait', async () => {
    // Regression: phase 2 swallowed this breaker and ended the run with the section unrevised.
    mockGemini([okText(chunkText(1)), minute, minute]);
    const { options, named, records } = setup();
    await expect(runWebFile(options)).resolves.toBe('paused');
    const [payload] = named('fileFailed') as Array<{ error_detail?: string }>;
    expect(payload).toMatchObject({ error: 'processing_failed', retry_reason: 'circuit_breaker_paused', retryable: true });
    expect(payload.error_detail).toBe('CircuitBreakerExhaustedError: Limite di richieste al minuto di Gemini ancora attivo dopo l’attesa. Progressi salvati.');
    expect(named('fileDone')).toEqual([]);
    // The section is still to revise when the run resumes.
    expect([...records.values()][0]).toMatchObject({ stage: 'phase2', revised: [null], failedBlocks: [] });
  });

  it('cancels a pending askNewKey prompt without aborting the run when a sibling phase-2 section hits a per-minute pause', async () => {
    const phase2State = await checkpoint('phase2', {
      macroBlocks: ['## Sezione 1\n\nContenuto 1.', '## Sezione 2\n\nContenuto 2.'],
      revised: [null, null],
      pendingRetry: [],
      failedBlocks: [],
    });
    let sec1Calls = 0;
    let promptOpened!: () => void;
    const promptReady = new Promise<void>(resolve => { promptOpened = resolve; });
    let receivedSignal: AbortSignal | undefined;

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { contents: Array<{ parts: Array<{ text?: string }> }> };
      const text = body.contents[0].parts[0].text ?? '';
      if (text.includes('Sezione 1')) {
        sec1Calls += 1;
        if (sec1Calls === 2) await promptReady;
        return new Response(JSON.stringify(minute.json), { status: 429 });
      }
      return new Response(JSON.stringify(quota.json), { status: 429 });
    }));

    const askNewKey = vi.fn((promptSignal?: AbortSignal) => {
      receivedSignal = promptSignal;
      promptOpened();
      return new Promise<string | null | 'timeout'>(resolve => {
        if (promptSignal?.aborted) {
          resolve(null);
          return;
        }
        promptSignal?.addEventListener('abort', () => resolve(null), { once: true });
      });
    });

    const { options, named, controller } = setup({ askNewKey }, [phase2State]);
    await expect(runWebFile(options)).resolves.toBe('paused');

    expect(askNewKey).toHaveBeenCalledTimes(1);
    expect(receivedSignal?.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
    expect(named('fileFailed')).toEqual([expect.objectContaining({ error: 'processing_failed', retry_reason: 'circuit_breaker_paused' })]);
    expect(named('processDone')).toEqual([expect.objectContaining({ paused: 1, cancelled: false })]);
  });

  it('pauses on a per-minute quota that outlasts the wait, without calling Gemini busy', async () => {
    mockGemini([minute, minute]);
    const { options, named } = setup();
    await expect(runWebFile(options)).resolves.toBe('paused');
    const [payload] = named('fileFailed') as Array<{ error_detail?: string }>;
    expect(payload).toMatchObject({ error: 'phase1_chunk_failed_1', retry_reason: 'circuit_breaker_paused' });
    expect(payload.error_detail).toBe('CircuitBreakerExhaustedError: Limite di richieste al minuto di Gemini ancora attivo dopo l’attesa.');
    const line = (named('appendConsole') as string[]).find(text => text.startsWith('❌'));
    // Two requests (one after Google's retry delay), not 4 attempts: worded as a pause.
    expect(line).toBe('❌ Blocco 1 in pausa. Limite di richieste al minuto di Gemini ancora attivo dopo l’attesa. Clicca Riprendi per continuare dal blocco 1.');
    expect(line).not.toContain('server occupato');
  });

  it('writes Gemini’s raw JSON body to the bug-report detail only, not to the console', async () => {
    // A 403 fails at once (a 400 first retries the block by upload).
    const rejected: Reply = { status: 403, json: { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Permission denied on resource project demo.' } } };
    mockGemini([rejected]);
    const { options, named } = setup();
    await expect(runWebFile(options)).resolves.toBe('failed');
    const [payload] = named('fileFailed') as Array<{ error: string; error_detail?: string }>;
    expect(payload.error).toBe('bad_request_phase1');
    expect(payload.error_detail).toContain('{"error"');
    const line = (named('appendConsole') as string[]).find(text => text.startsWith('❌'));
    // The label names the real status, so no "Dettaglio" repeats it with another code.
    expect(line).toBe('❌ Richiesta non valida durante la trascrizione (errore 403).');

    // When the label already names the status, no "Dettaglio" repeats it.
    const badRequest = new PermanentError('400 invalid_argument request contains an invalid argument. {"error": {"code": 400}}');
    expect(consoleFailureLine(failurePayload(badRequest, { stage: 'phase1', chunkTexts: [] } as unknown as SessionState, { index: 0, id: 'f1' }), badRequest))
      .toBe('❌ Richiesta non valida durante la trascrizione (errore 400).');

    // In phase 2 the same rejection is a processing_failed whose detail is the raw body too.
    const revision = failurePayload(badRequest, { stage: 'phase2', chunkTexts: ['t'] } as unknown as SessionState, { index: 0, id: 'f1' });
    expect(revision.error_detail).toContain('{"error"');
    expect(consoleFailureLine(revision, badRequest)).toBe('❌ Elaborazione non completata. Dettaglio: Richiesta rifiutata da Gemini (errore 400).');

    // A phase-1 fallback puts the detail inside the label: there too, the short reason, no class name.
    const error = new GeminiHttpError(418, 'TEAPOT', 'I am a teapot.', null, '{"error": {"code": 418, "message": "I am a teapot."}}');
    const fallback = failurePayload(error, { stage: 'phase1', chunkTexts: ['t'] } as unknown as SessionState, { index: 0, id: 'f1' });
    expect(fallback.error_detail).toBe('GeminiHttpError: 418 TEAPOT. I am a teapot.');
    expect(consoleFailureLine(fallback, error)).toBe('❌ Errore al blocco 2 dopo 4 tentativi. Dettaglio: Errore 418 di Gemini: I am a teapot. Clicca Riprendi per continuare dal blocco 2.');
  });

  it('writes a failure in the console in words, with the detail the label leaves out', () => {
    expect(consoleFailureLine({ index: 0, id: 'f1', error: 'processing_failed', error_detail: 'CircuitBreakerExhaustedError: Gemini non risponde dopo vari tentativi (server occupato). Progressi salvati.' }))
      .toBe('❌ Elaborazione non completata. Dettaglio: Gemini non risponde dopo vari tentativi (server occupato). Progressi salvati.');
    expect(consoleFailureLine({ index: 0, id: 'f1', error: 'quota_daily_limit_phase1', error_detail: 'api_key_prompt_timeout' }))
      .toBe('❌ Attesa chiave API scaduta. Sessione salvata — riprendi quando vuoi.');
    expect(consoleFailureLine({ index: 0, id: 'f1', error: 'phase1_chunk_failed_3', error_detail: 'CircuitBreakerExhaustedError: Gemini non risponde dopo vari tentativi (server occupato). Progressi salvati.' }))
      .not.toContain('phase1_chunk_failed');
  });

  describe('no model switch when the first block fails', () => {
    const overloaded: Reply = { status: 503, json: { error: { status: 'UNAVAILABLE', message: 'The model is overloaded.' } } };
    const notFoundFor = (model: string): Reply => ({ status: 404, json: { error: { status: 'NOT_FOUND', message: `models/${model} is not found for API version v1beta.` } } });
    // One call plus the three busy retries of retryWithQuota.
    const busyFirstBlock = () => Array<Reply>(4).fill(overloaded);
    const calledModels = (fetchMock: ReturnType<typeof mockGemini>) =>
      fetchMock.mock.calls.map(([url]) => /models\/([^:]+):/.exec(String(url))![1]);
    const models = [
      ['gemini-3.6-flash', 'Gemini 3.6 Flash'],
      ['gemini-3.8-flash', 'Gemini 3.8 Flash'],
      ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
    ] as const;

    it.each(models)('pauses on a busy first block with %s, without trying another model', async model => {
      const fetchMock = mockGemini(busyFirstBlock());
      const { options, named, records } = setup({ model });

      await expect(runWebFile(options)).resolves.toBe('paused');

      expect(new Set(calledModels(fetchMock))).toEqual(new Set([model]));
      expect(named('updateModel')).toEqual([model]);
      expect(named('fileFailed')).toEqual([expect.objectContaining({ error: 'phase1_chunk_failed_1', retry_reason: 'circuit_breaker_paused' })]);
      expect(named('processingWarning')).not.toContainEqual(expect.objectContaining({ code: 'web_model_switched' }));
      expect([...records.values()][0].settings).toEqual(defaultSettings(model));
    });

    it.each(models)('stops when the key lacks %s, naming only that model', async (model, label) => {
      const fetchMock = mockGemini([notFoundFor(model)]);
      const { options, named } = setup({ model });

      await expect(runWebFile(options)).resolves.toBe('failed');

      expect(calledModels(fetchMock)).toEqual([model]);
      expect(named('fileFailed')).toEqual([{
        index: 0,
        id: 'f1',
        error: `${label} non è disponibile per questa chiave API: scegli un altro modello nelle impostazioni o usa un’altra chiave.`,
      }]);
    });
  });
});

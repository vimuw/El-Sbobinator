import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROMPT_REVISIONE, PROMPT_SISTEMA } from '../../generationProfile';
import { NOTICE_PREFIX } from '../../phaseLabels';
import { createApiUsageStore } from '../apiUsage';
import { CancelledError, CircuitBreakerExhaustedError, QuotaDailyLimitError } from './retry';
import { FileMismatchError, defaultSettings, duration, retryFailedSections, runPipeline, type AudioSource, type PipelineEnv, type PreparedAudio } from './run';
import { newSession, type CheckpointStore, type SessionState } from './session';

type GeminiBody = {
  systemInstruction: { parts: Array<{ text: string }> };
  contents: Array<{ parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string }; fileData?: { fileUri: string } }> }>;
  generationConfig: { temperature: number; thinkingConfig?: { thinkingBudget: number } };
};
type Reply = { status?: number; json?: unknown; text?: string } | ((body: GeminiBody, key: string) => { status?: number; json?: unknown; text?: string });

const okText = (text: string) => ({ json: { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] } });
const chunkText = (i: number) => `## Argomento ${i}\n\n` + `Il blocco ${i} spiega la fisiologia del nefrone con molti dettagli unici numero ${i}. `.repeat(4).trim();

// Google's free-tier per-minute 429: it also says "exceeded your current quota", and names its retry delay.
const minuteMessage = 'You exceeded your current quota, please check your plan and billing details. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 10, model: gemini-3.6-flash';
const minuteQuota = { status: 429, json: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: minuteMessage, details: [
  { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] },
  { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '13s' },
] } } };
const busyServer = { status: 503, json: { error: { code: 503, status: 'UNAVAILABLE', message: 'The model is overloaded.' } } };

// A scripted Gemini: each generateContent call takes the next reply; uploads are answered too.
function mockGemini(replies: Reply[]) {
  const calls: Array<{ body: GeminiBody; key: string }> = [];
  const other: string[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const key = (init.headers as Record<string, string>)['x-goog-api-key'] ?? '';
    if (url.includes(':generateContent')) {
      const body = JSON.parse(String(init.body)) as GeminiBody;
      calls.push({ body, key });
      const next = replies.shift();
      if (!next) throw new Error('unexpected Gemini call');
      const reply = typeof next === 'function' ? next(body, key) : next;
      return new Response(reply.text ?? JSON.stringify(reply.json ?? {}), { status: reply.status ?? 200 });
    }
    other.push(`${init.method ?? 'GET'} ${url.replace(/^https:\/\/[^/]+/, '')}`);
    if (url.endsWith('/upload/v1beta/files')) return new Response('{}', { headers: { 'x-goog-upload-url': 'https://upload.example/session-1' } });
    if (url === 'https://upload.example/session-1') return new Response(JSON.stringify({ file: { name: 'files/abc', uri: 'https://files/abc', mimeType: 'audio/aac', state: 'ACTIVE' } }));
    if (init.method === 'DELETE') return new Response('{}');
    throw new Error(`unexpected request ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, other };
}

function memoryStore() {
  const saved: SessionState[] = [];
  const store: CheckpointStore = {
    findByFile: async () => null,
    findByArchive: async () => null,
    get: async () => null,
    save: async state => { saved.push(structuredClone(state)); },
    delete: async () => {},
  };
  return { store, saved };
}

function fakeAudio(chunks: number, codec: PreparedAudio['codec'] = 'opus'): AudioSource & { prepared: number[] } {
  const prepared: number[] = [];
  return {
    prepared,
    cut: async (chunkSec, stepSec) => ({
      plan: Array.from({ length: chunks }, (_, index) => ({ index, startSec: index * stepSec, durationSec: chunkSec })),
      durationSec: chunks * stepSec,
      cutMs: 3,
      description: 'M4A AAC 48000 Hz mono',
    }),
    prepare: async index => {
      prepared.push(index);
      return { blob: new Blob([`audio ${index}`]), mimeType: codec === 'opus' ? 'audio/ogg' : 'audio/aac', codec, encodeMs: 5 };
    },
    toBase64: async blob => btoa(await blob.text()),
  };
}

function makeEnv(audio: AudioSource, overrides: Partial<PipelineEnv> = {}) {
  const { store, saved } = memoryStore();
  const phases: string[] = [];
  const consoleLines: string[] = [];
  const workDone: string[] = [];
  const warnings: Array<[string, string | null]> = [];
  const controller = new AbortController();
  const env: PipelineEnv = {
    keys: ['KEY-1'],
    store,
    audio,
    reporter: {
      phase: text => phases.push(text),
      notice: text => phases.push(text),
      console: line => consoleLines.push(line),
      progress: () => {},
      totals: () => {},
      workDone: (kind, done, total) => workDone.push(`${kind} ${done}/${total}`),
      warning: (code, message) => warnings.push([code, message]),
    },
    page: { isOffline: () => false, waitOnline: async () => {}, isHidden: () => false, wasHiddenSince: () => false, waitVisible: async () => {} },
    signal: controller.signal,
    sleep: async (_secs, signal) => {
      if (signal.aborted) throw new CancelledError('annullato');
    },
    now: () => 0,
    ...overrides,
  };
  return { env, saved, phases, consoleLines, workDone, warnings, controller };
}

function session(model = 'gemini-3.6-flash', macroCharLimit = 400): SessionState {
  const state = newSession('s1', { name: 'Fisiologia L1.m4a', size: 10, headHash: 'h' }, { ...defaultSettings(model), macroCharLimit });
  return state;
}

beforeEach(() => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('runPipeline', () => {
  it('uses the desktop settings for a new session', () => {
    expect(defaultSettings('gemini-3.6-flash')).toEqual({ model: 'gemini-3.6-flash', chunkSec: 900, stepSec: 840, macroCharLimit: 22000 });
  });

  it('writes console durations in seconds under a minute, minutes and seconds above', () => {
    expect(duration(400)).toBe('0 s');
    expect(duration(41_000)).toBe('41 s');
    expect(duration(59_600)).toBe('1 min');
    expect(duration(258_000)).toBe('4 min 18 s');
  });

  it('logs the time and thinking tokens of every transcription block and revision section', async () => {
    let clock = 0;
    const answer = (text: string, elapsedMs: number, thoughts?: number): Reply => () => {
      clock += elapsedMs;
      return { json: { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }], ...(thoughts === undefined ? {} : { usageMetadata: { thoughtsTokenCount: thoughts } }) } };
    };
    mockGemini([answer(chunkText(1), 41_000, 3120), answer('## R\n\nTesto rivisto.', 65_000)]);
    const { env, consoleLines } = makeEnv(fakeAudio(1), { now: () => clock });

    await runPipeline(session('gemini-3.6-flash', 22000), env);

    expect(consoleLines).toContainEqual(expect.stringMatching(/^Risposta Gemini per il blocco 1\/1 in 41 s: \d+ caratteri, 3120 token di ragionamento\.$/));
    // No usage reported: the line just leaves the tokens out.
    expect(consoleLines).toContainEqual(expect.stringMatching(/^Revisione della sezione 1\/1 in 1 min 5 s: \d+ caratteri\.$/));
  });

  it('transcribes every chunk, revises the sections and exports the body', async () => {
    const replies: Reply[] = [okText(chunkText(1)), okText(chunkText(2)), okText(chunkText(3))];
    for (let i = 0; i < 4; i += 1) replies.push(body => okText(`## Rivisto\n\n${body.contents[0].parts[0].text!.slice(0, 40)}`));
    const { calls } = mockGemini(replies);
    const audio = fakeAudio(3);
    const { env, saved, phases, workDone } = makeEnv(audio);

    const state = await runPipeline(session(), env);

    // Phase 1: system prompt, chunk prompt with the previous tail, inline Opus, no thinking budget.
    const first = calls[0].body;
    expect(first.systemInstruction.parts[0].text).toBe(PROMPT_SISTEMA);
    expect(first.generationConfig).toEqual({ temperature: 0.35 });
    expect(first.contents[0].parts[1].inlineData).toEqual({ mimeType: 'audio/ogg', data: btoa('audio 0') });
    expect(first.contents[0].parts[0].text).not.toContain('ATTENZIONE');
    expect(calls[1].body.contents[0].parts[0].text).toContain(`"...${chunkText(1).trim().slice(-2000)}"`);
    // Phase 2 at temperature 0.1 with the revision prompt.
    const revision = calls[3].body;
    expect(revision.systemInstruction.parts[0].text).toBe(PROMPT_REVISIONE);
    expect(revision.generationConfig).toEqual({ temperature: 0.1 });

    expect(state.stage).toBe('done');
    expect(state.chunkTexts).toHaveLength(3);
    expect(state.revised!.every(text => text?.startsWith('## Rivisto'))).toBe(true);
    expect(state.body).toMatch(/^<h1>Fisiologia L1<\/h1>/);
    expect(state.body).not.toContain('revision-warning-banner');
    // A checkpoint after the cut, after each chunk and after each section.
    expect(saved.filter(entry => entry.stage === 'phase1').map(entry => entry.chunkTexts.length)).toEqual([0, 1, 2, 3]);
    expect(phases).toContain('Fase 1/2: trascrizione (blocco 3/3)');
    expect(phases).toContain(`Fase 2/2: revisione (0/${state.macroBlocks!.length} completate)`);
    expect(phases).not.toContain('Fase 2/2: revisione');
    expect(phases.at(-1)).toBe('Fase: esportazione HTML');
    expect(workDone).toContain('chunks 3/3');
    expect(audio.prepared).toEqual([0, 1, 2]);
  });

  it('moves the percent with each finished chunk and section, not one step behind the step bar', async () => {
    const replies: Reply[] = [okText(chunkText(1)), okText(chunkText(2)), okText(chunkText(3))];
    for (let i = 0; i < 4; i += 1) replies.push(okText('## Rivisto\n\nTesto rivisto.'));
    mockGemini(replies);
    const events: string[] = [];
    const { env } = makeEnv(fakeAudio(3));
    env.reporter = {
      ...env.reporter,
      progress: value => events.push(`progress ${Math.round(value * 100)}`),
      workDone: (kind, done, total) => events.push(`${kind} ${done}/${total}`),
    };
    const sleep = env.sleep;
    env.sleep = async (secs, signal) => { events.push('pause'); await sleep(secs, signal); };

    const state = await runPipeline(session(), env);

    // Every counter is followed, before the pause between calls, by the percent it implies:
    // 0-70% for chunks, 70-100% for sections (no fake preconversion or export share).
    const after = (event: string) => events[events.indexOf(event) + 1];
    expect(after('chunks 0/3')).toBe('progress 0');
    expect(after('chunks 1/3')).toBe('progress 23');
    expect(after('chunks 2/3')).toBe('progress 47');
    expect(after('chunks 3/3')).toBe('progress 70');
    const sections = state.macroBlocks!.length;
    expect(after(`macro ${sections}/${sections}`)).toBe('progress 100');
    expect(events.at(-1)).toBe('progress 100');
  });

  it('reports the lecture length and the minutes each finished chunk covers', async () => {
    const replies: Reply[] = [okText(chunkText(1)), okText(chunkText(2)), okText(chunkText(3))];
    for (let i = 0; i < 4; i += 1) replies.push(okText('## Rivisto\n\nTesto rivisto.'));
    mockGemini(replies);
    const totals: Array<number | undefined> = [];
    const covered: Array<number | undefined> = [];
    const { env } = makeEnv(fakeAudio(3));
    env.reporter = {
      ...env.reporter,
      totals: (_chunks, _macro, audioSec) => totals.push(audioSec),
      workDone: (kind, _done, _total, audioSec) => { if (kind === 'chunks') covered.push(audioSec); },
    };
    const state = session();
    const { chunkSec, stepSec } = state.settings;

    await runPipeline(state, env);

    // Chunks overlap: each one covers up to its end, the last one up to the end of the file.
    expect(totals).toEqual([3 * stepSec, 3 * stepSec]);
    expect(covered).toEqual([0, chunkSec, stepSec + chunkSec, 3 * stepSec, 3 * stepSec]);
  });

  it('shows the revision percent as soon as a run resumes in phase 2', async () => {
    mockGemini([okText('## Rivisto\n\nTesto rivisto.')]);
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    const events: string[] = [];
    const { env } = makeEnv(fakeAudio(1));
    env.reporter = { ...env.reporter, progress: value => events.push(`progress ${Math.round(value * 100)}`) };

    await runPipeline(state, env);

    // The banner already shows transcription done: the percent starts at the revision step, not near 0.
    expect(events[0]).toBe('progress 70');
  });

  it('resumes from the first chunk without text', async () => {
    const state = session();
    state.plan = [0, 1, 2].map(index => ({ index, startSec: index * 840, durationSec: 900 }));
    state.chunkTexts = [chunkText(1)];
    state.prevMemory = chunkText(1).slice(-2000);
    const { calls } = mockGemini([okText(chunkText(2)), okText(chunkText(3)), ...Array(4).fill(okText('## R\n\nTesto rivisto.'))]);
    const audio = fakeAudio(3);
    await runPipeline(state, makeEnv(audio).env);
    expect(audio.prepared).toEqual([1, 2]);
    expect(calls[0].body.contents[0].parts[0].text).toContain('ATTENZIONE');
    expect(state.chunkTexts[1]).toBe(chunkText(2));
  });

  it('refuses a reselected file that cuts differently', async () => {
    const state = session();
    state.plan = [0, 1].map(index => ({ index, startSec: index * 840, durationSec: 900 }));
    mockGemini([]);
    await expect(runPipeline(state, makeEnv(fakeAudio(3)).env)).rejects.toBeInstanceOf(FileMismatchError);
  });

  it('regenerates a chunk once when the output is degenerate', async () => {
    const looping = Array(5).fill(`Questa frase si ripete troppo spesso nel testo generato dal modello in esame, sempre uguale.`).join('\n\n');
    mockGemini([okText(looping), okText(chunkText(1)), okText('## R\n\nTesto rivisto.')]);
    const { env, phases } = makeEnv(fakeAudio(1));
    const state = await runPipeline(session(), env);
    expect(state.chunkTexts[0]).toBe(chunkText(1));
    expect(phases.some(text => text.startsWith(NOTICE_PREFIX.invalidOutput))).toBe(true);
  });

  it('uploads the original chunk through the Files API when Opus is not available', async () => {
    const { calls, other } = mockGemini([okText(chunkText(1)), okText('## R\n\nTesto rivisto.')]);
    await runPipeline(session('gemini-3.6-flash'), makeEnv(fakeAudio(1, 'original')).env);
    expect(calls[0].body.contents[0].parts[1].fileData).toEqual({ mimeType: 'audio/aac', fileUri: 'https://files/abc' });
    expect(calls[0].body.generationConfig).toEqual({ temperature: 0.35 });
    expect(other).toEqual(['POST /upload/v1beta/files', 'POST /session-1', 'DELETE /v1beta/files/abc']);
  });

  it('moves to the next key on the daily quota and redoes the same chunk', async () => {
    const quota = { status: 429, json: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 20' } } };
    const { calls } = mockGemini([quota, okText(chunkText(1)), okText('## R\n\nTesto rivisto.')]);
    const usage = { recordAttempt: vi.fn(), recordSuccess: vi.fn(), recordFailure: vi.fn() };
    const { env, consoleLines, warnings } = makeEnv(fakeAudio(1), { keys: ['KEY-1', 'KEY-2'], usage });
    const state = await runPipeline(session(), env);
    expect(warnings).toEqual([['fallback_key_in_use', 'Quota giornaliera della chiave 1 esaurita: continuo con la chiave 2 di 2']]);
    expect(calls.map(call => call.key)).toEqual(['KEY-1', 'KEY-2', 'KEY-2']);
    expect(state.keyRotations).toBe(1);
    // The settings learn which key ran out, on the session's model, and that the next one works.
    expect(usage.recordFailure).toHaveBeenCalledTimes(1);
    expect(usage.recordFailure.mock.calls[0].slice(0, 2)).toEqual(['KEY-1', 'gemini-3.6-flash']);
    expect(usage.recordSuccess.mock.calls.map(call => call[0])).toEqual(['KEY-2', 'KEY-2']);
    expect(consoleLines.join('\n')).toContain('continuo con la chiave 2/2');
    expect(consoleLines.join('\n')).not.toContain('KEY-');
  });

  it('warns in the banner about every block Gemini cut short, and about skipped fallback keys', async () => {
    const truncated = (i: number) => ({ json: { candidates: [{ content: { parts: [{ text: chunkText(i) }] }, finishReason: 'MAX_TOKENS' }] } });
    const invalid = { status: 400, json: { error: { status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } } };
    const quota = { status: 429, json: { error: { status: 'RESOURCE_EXHAUSTED', message: 'exceeded your current quota' } } };
    mockGemini([truncated(1), okText(chunkText(2)), quota, invalid, truncated(3), okText('## R\n\nTesto rivisto.')]);
    const { env, warnings } = makeEnv(fakeAudio(3), { keys: ['KEY-1', 'KEY-2', 'KEY-3'] });
    await runPipeline(session('gemini-3.6-flash', 22000), env);
    expect(warnings).toEqual([
      ['truncated_output', 'Gemini ha troncato il testo del blocco 1: potrebbe mancarne la parte finale'],
      ['fallback_key_in_use', 'Quota giornaliera della chiave 1 esaurita: continuo con la chiave 2 di 3'],
      ['fallback_key_invalid', 'La chiave di riserva 2 non è valida: l’ho saltata. Controllala nelle impostazioni'],
      ['truncated_output', 'Gemini ha troncato il testo dei blocchi 1, 3: potrebbe mancarne la parte finale'],
    ]);
  });

  it('still warns about a block cut short before a pause once the sbobina is resumed', async () => {
    const truncated = { json: { candidates: [{ content: { parts: [{ text: chunkText(1) }] }, finishReason: 'MAX_TOKENS' }] } };
    const quota = { status: 429, json: { error: { status: 'RESOURCE_EXHAUSTED', message: 'exceeded your current quota' } } };
    mockGemini([truncated, quota]);
    const first = makeEnv(fakeAudio(2));
    await expect(runPipeline(session('gemini-3.6-flash', 22000), first.env)).rejects.toBeInstanceOf(QuotaDailyLimitError);
    const paused = first.saved.at(-1)!;
    expect(paused.truncatedChunks).toEqual([0]);

    // The resumed run starts with an empty warning list: block 1 is still cut, and the finished
    // sbobina has to say so.
    mockGemini([okText(chunkText(2)), okText('## R\n\nTesto rivisto.')]);
    const resumed = makeEnv(fakeAudio(2));
    await runPipeline(structuredClone(paused), resumed.env);
    expect(resumed.warnings).toEqual([['truncated_output', 'Gemini ha troncato il testo del blocco 1: potrebbe mancarne la parte finale']]);
  });

  it('stops with the quota error, progress saved, when every key is exhausted', async () => {
    const quota = { status: 429, json: { error: { status: 'RESOURCE_EXHAUSTED', message: 'exceeded your current quota' } } };
    mockGemini([okText(chunkText(1)), quota]);
    const { env, saved } = makeEnv(fakeAudio(2));
    await expect(runPipeline(session(), env)).rejects.toBeInstanceOf(QuotaDailyLimitError);
    expect(saved.at(-1)!.chunkTexts).toEqual([chunkText(1)]);
  });

  it('says in plain Italian why a section failed and that it comes back after the others', async () => {
    const busy = { status: 503, json: { error: { code: 503, status: 'UNAVAILABLE', message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.' } } };
    mockGemini([okText(chunkText(1)), busy, busy, busy, busy, okText('## Rivisto\n\nTesto rivisto.')]);
    const { env, consoleLines } = makeEnv(fakeAudio(1));
    const state = await runPipeline(session('gemini-3.6-flash', 22000), env);
    expect(consoleLines).toContain('⚠ Revisione della sezione 1/1 non riuscita: server Gemini occupato anche dopo 4 tentativi. La riprovo dopo le altre sezioni.');
    expect(consoleLines.filter(line => line.includes('non riuscita'))).toHaveLength(1);
    expect(consoleLines.some(line => line.includes('{') || line.includes('high demand'))).toBe(false);
    expect(state.failedBlocks).toEqual([]);
  });

  it('keeps the transcription time spent before a stop, for the final "Tempi" of the resumed run', async () => {
    let clock = 0;
    const { env, saved, controller } = makeEnv(fakeAudio(2), { now: () => clock });
    mockGemini([() => {
      clock += 9 * 60_000;
      return okText(chunkText(1));
    }, () => {
      clock += 4 * 60_000;
      controller.abort();
      return okText(chunkText(2));
    }]);
    await expect(runPipeline(session(), env)).rejects.toBeInstanceOf(CancelledError);
    // Block 1 is kept and the stop lands in phase 1: its 13 minutes are saved, not only at its end.
    expect(saved.at(-1)!.stage).toBe('phase1');
    expect(saved.at(-1)!.chunkTexts).toEqual([chunkText(1)]);
    expect(saved.at(-1)!.phaseMs.phase1).toBe(13 * 60_000);
  });

  it('keeps the revision time spent before a stop, for the final "Tempi" of the resumed run', async () => {
    let clock = 0;
    const { env, saved, controller } = makeEnv(fakeAudio(1), { now: () => clock });
    mockGemini([okText(chunkText(1)), () => {
      clock += 26 * 60_000;
      controller.abort();
      return okText('## Rivisto\n\nTesto rivisto.');
    }]);
    await expect(runPipeline(session('gemini-3.6-flash', 22000), env)).rejects.toBeInstanceOf(CancelledError);
    expect(saved.at(-1)!.stage).toBe('phase2');
    expect(saved.at(-1)!.phaseMs.phase2).toBe(26 * 60_000);
  });

  it('pauses on a per-minute limit still on after the wait, and revises that section on resume', async () => {
    // Regression: the quota-related breaker was swallowed like a busy server, so the section went
    // to the retry pass and, failing again, the run ended with it unrevised instead of pausing.
    mockGemini([okText(chunkText(1)), minuteQuota, minuteQuota]);
    const { env, saved, consoleLines } = makeEnv(fakeAudio(1));
    const error = await runPipeline(session('gemini-3.6-flash', 22000), env).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CircuitBreakerExhaustedError);
    const paused = saved.at(-1)!;
    expect(paused).toMatchObject({ stage: 'phase2', pendingRetry: [], failedBlocks: [] });
    expect(paused.revised).toEqual([null]);
    expect(consoleLines.some(line => line.includes('non riuscita'))).toBe(false);

    mockGemini([okText('## Rivisto\n\nTesto rivisto.')]);
    const resumed = await runPipeline(paused, makeEnv(fakeAudio(1)).env);
    expect(resumed.stage).toBe('done');
    expect(resumed.revised).toEqual(['## Rivisto\n\nTesto rivisto.']);
    expect(resumed.failedBlocks).toEqual([]);
  });

  it('pauses on a per-minute limit in the retry pass too, with the section kept for it', async () => {
    // A busy server still sends the section to the retry pass, where the per-minute limit pauses.
    mockGemini([okText(chunkText(1)), busyServer, busyServer, busyServer, busyServer, minuteQuota, minuteQuota]);
    const { env, saved, consoleLines } = makeEnv(fakeAudio(1));
    await expect(runPipeline(session('gemini-3.6-flash', 22000), env)).rejects.toBeInstanceOf(CircuitBreakerExhaustedError);
    expect(consoleLines).toContain('⚠ Revisione della sezione 1/1 non riuscita: server Gemini occupato anche dopo 4 tentativi. La riprovo dopo le altre sezioni.');
    expect(consoleLines).not.toContain('⚠ Sezione 1 inclusa senza revisione.');
    const paused = saved.at(-1)!;
    expect(paused).toMatchObject({ stage: 'phase2', pendingRetry: [0], failedBlocks: [] });
    expect(paused.revised).toEqual([null]);

    mockGemini([okText('## Rivisto\n\nTesto rivisto.')]);
    const resumed = await runPipeline(paused, makeEnv(fakeAudio(1)).env);
    expect(resumed).toMatchObject({ stage: 'done', pendingRetry: [], failedBlocks: [], revised: ['## Rivisto\n\nTesto rivisto.'] });
  });

  it('still includes a section unrevised when the server stays busy in the retry pass', async () => {
    mockGemini([okText(chunkText(1)), ...Array<Reply>(8).fill(busyServer)]);
    const { env, warnings } = makeEnv(fakeAudio(1));
    const state = await runPipeline(session('gemini-3.6-flash', 22000), env);
    expect(state.failedBlocks).toEqual([0]);
    expect(warnings).toEqual([['unrevised_blocks', '1 sezione inclusa senza revisione (sezione 1)']]);
  });

  it('includes a section unrevised after the retry pass and adds the warning', async () => {
    const bad = { status: 400, json: { error: { status: 'INVALID_ARGUMENT', message: 'bad' } } };
    mockGemini([okText(chunkText(1)), bad, bad]);
    const { env, phases, warnings } = makeEnv(fakeAudio(1), {});
    const state = await runPipeline(session('gemini-3.6-flash', 22000), env);
    expect(warnings).toEqual([['unrevised_blocks', '1 sezione inclusa senza revisione (sezione 1)']]);
    expect(state.failedBlocks).toEqual([0]);
    expect(state.revised![0]).toBe(state.macroBlocks![0].trim());
    expect(state.body).toContain('revision-warning-banner');
    expect(phases).toContain('Fase 2/2: retry revisione (sezione 1/1)');
  });

  it('stops when cancelled', async () => {
    const { env, controller } = makeEnv(fakeAudio(2));
    mockGemini([() => {
      controller.abort();
      return okText(chunkText(1));
    }]);
    await expect(runPipeline(session(), env)).rejects.toBeInstanceOf(CancelledError);
  });

  it('reports the saved chunk count after each chunk', async () => {
    mockGemini([okText(chunkText(1)), okText(chunkText(2)), okText('## R\n\nTesto rivisto.')]);
    const { env, workDone } = makeEnv(fakeAudio(2));
    await runPipeline(session(), env);
    expect(workDone.filter(entry => entry.startsWith('chunks'))).toEqual(expect.arrayContaining(['chunks 0/2', 'chunks 1/2', 'chunks 2/2']));
    expect(workDone.indexOf('chunks 1/2')).toBeLessThan(workDone.indexOf('chunks 2/2'));
  });

  it('ignores a late answer after Stop: nothing logged, chunk not saved', async () => {
    const { env, controller, consoleLines, saved } = makeEnv(fakeAudio(2));
    mockGemini([() => {
      controller.abort();
      return okText(chunkText(1));
    }]);
    await expect(runPipeline(session(), env)).rejects.toBeInstanceOf(CancelledError);
    expect(consoleLines.some(line => line.startsWith('Risposta Gemini'))).toBe(false);
    expect(saved.every(entry => entry.chunkTexts.length === 0)).toBe(true);
  });

  it('deletes the uploaded file and sends no request when Stop comes during the upload', async () => {
    const { env, controller } = makeEnv(fakeAudio(1, 'original'));
    const { calls, other } = mockGemini([]);
    const base = globalThis.fetch as unknown as (url: string, init: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const response = await base(url, init);
      if (url === 'https://upload.example/session-1') controller.abort();
      return response;
    }));
    await expect(runPipeline(session('gemini-3.6-flash'), env)).rejects.toBeInstanceOf(CancelledError);
    expect(calls).toHaveLength(0);
    expect(other).toContain('DELETE /v1beta/files/abc');
  });

  it('revises up to 3 sections concurrently by default', async () => {
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    state.macroBlocks = Array.from({ length: 6 }, (_, i) => `## Sezione ${i + 1}\n\nContenuto ${i + 1}.`);
    state.revised = state.macroBlocks.map(() => null);
    state.pendingRetry = [];
    state.failedBlocks = [];

    let active = 0;
    let peak = 0;
    const pending: Array<() => void> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as GeminiBody;
      const text = body.contents[0].parts[0].text!;
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>(resolve => {
        pending.push(() => { active -= 1; resolve(); });
        if (pending.length === 3) {
          // Release the first wave once all 3 concurrent slots are filled.
          while (pending.length) pending.shift()!();
        }
      });
      return new Response(JSON.stringify(okText(`## Rivisto\n\n${text}`).json), { status: 200 });
    }));

    const { env, consoleLines } = makeEnv(fakeAudio(1));
    const finished = await runPipeline(state, env);

    expect(peak).toBe(3);
    expect(finished.stage).toBe('done');
    expect(finished.revised!.every(entry => entry?.startsWith('## Rivisto'))).toBe(true);
    expect(consoleLines.some(line => line.includes('fino a 3 in parallelo'))).toBe(true);
  });

  it('drops phase-2 concurrency to 1 after a per-minute 429 and finishes remaining sections sequentially', async () => {
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    state.macroBlocks = Array.from({ length: 5 }, (_, i) => `## Sezione ${i + 1}\n\nContenuto ${i + 1}.`);
    state.revised = state.macroBlocks.map(() => null);
    state.pendingRetry = [];
    state.failedBlocks = [];

    let callCount = 0;
    let activeAfter429 = 0;
    let peakAfter429 = 0;
    let saw429 = false;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      callCount += 1;
      const body = JSON.parse(String(init.body)) as GeminiBody;
      const text = body.contents[0].parts[0].text!;
      if (callCount === 1) {
        saw429 = true;
        return new Response(JSON.stringify(minuteQuota.json), { status: 429 });
      }
      if (saw429 && callCount > 3) {
        activeAfter429 += 1;
        peakAfter429 = Math.max(peakAfter429, activeAfter429);
        await Promise.resolve();
        activeAfter429 -= 1;
      }
      return new Response(JSON.stringify(okText(`## Rivisto\n\n${text}`).json), { status: 200 });
    }));

    const { env, consoleLines } = makeEnv(fakeAudio(1));
    const finished = await runPipeline(state, env);

    expect(finished.stage).toBe('done');
    expect(finished.revised!.every(entry => entry?.startsWith('## Rivisto'))).toBe(true);
    expect(peakAfter429).toBeLessThanOrEqual(1);
    expect(consoleLines.filter(line => line.includes('passo a 1 sezione alla volta'))).toHaveLength(1);
  });

  it('rotates keys only once when concurrent phase-2 sections hit daily quota on the same key', async () => {
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    state.macroBlocks = Array.from({ length: 3 }, (_, i) => `## Sezione ${i + 1}\n\nContenuto ${i + 1}.`);
    state.revised = state.macroBlocks.map(() => null);
    state.pendingRetry = [];
    state.failedBlocks = [];

    const quota = { status: 429, json: { error: { status: 'RESOURCE_EXHAUSTED', message: 'exceeded your current quota' } } };
    const seenKeys: string[] = [];
    const gate: Array<() => void> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const key = (init.headers as Record<string, string>)['x-goog-api-key'] ?? '';
      seenKeys.push(key);
      if (key === 'KEY-1') {
        // Hold all 3 requests on KEY-1 so they fail concurrently on the same exhausted key.
        await new Promise<void>(resolve => {
          gate.push(resolve);
          if (gate.length === 3) {
            while (gate.length) gate.shift()!();
          }
        });
        return new Response(JSON.stringify(quota.json), { status: 429 });
      }
      const body = JSON.parse(String(init.body)) as GeminiBody;
      return new Response(JSON.stringify(okText(`## Rivisto\n\n${body.contents[0].parts[0].text!}`).json), { status: 200 });
    }));

    const { env } = makeEnv(fakeAudio(1), { keys: ['KEY-1', 'KEY-2', 'KEY-3'] });
    const finished = await runPipeline(state, env);

    expect(finished.stage).toBe('done');
    expect(finished.keyRotations).toBe(1);
    // KEY-2 must be used for all 3 retries (KEY-3 must never be touched by a double-rotation).
    expect(seenKeys.filter(key => key === 'KEY-2')).toHaveLength(3);
    expect(seenKeys).not.toContain('KEY-3');
  });

  it('lets already in-flight sections finish and save when a sibling pauses on a second 429, without launching new ones', async () => {
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    state.macroBlocks = Array.from({ length: 4 }, (_, i) => `## Sezione ${i + 1}\n\nContenuto ${i + 1}.`);
    state.revised = state.macroBlocks.map(() => null);
    state.pendingRetry = [];
    state.failedBlocks = [];

    const seenSections: string[] = [];
    let releaseSiblings!: () => void;
    const siblingsHeld = new Promise<void>(resolve => { releaseSiblings = resolve; });
    let sec1Calls = 0;
    let siblingsStarted = 0;

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as GeminiBody;
      const text = body.contents[0].parts[0].text!;
      seenSections.push(text);
      if (text.includes('Sezione 1')) {
        sec1Calls += 1;
        // Wait until sections 2 and 3 are both in flight before returning the second 429.
        if (sec1Calls === 2) {
          while (siblingsStarted < 2) await Promise.resolve();
          // Release siblings right after section 1 fails, proving their fetch was NOT aborted.
          setTimeout(() => releaseSiblings(), 0);
        }
        return new Response(JSON.stringify(minuteQuota.json), { status: 429 });
      }
      siblingsStarted += 1;
      await siblingsHeld;
      expect(init.signal?.aborted).toBe(false);
      return new Response(JSON.stringify(okText(`## Rivisto\n\n${text}`).json), { status: 200 });
    }));

    const { env, saved } = makeEnv(fakeAudio(1));
    await expect(runPipeline(state, env)).rejects.toBeInstanceOf(CircuitBreakerExhaustedError);

    const paused = saved.at(-1)!;
    // Section 1 failed (null), sections 2 & 3 finished and were saved, section 4 never started.
    expect(paused.revised![0]).toBeNull();
    expect(paused.revised![1]).toContain('Sezione 2');
    expect(paused.revised![2]).toContain('Sezione 3');
    expect(paused.revised![3]).toBeNull();
    expect(seenSections.some(text => text.includes('Sezione 4'))).toBe(false);
  });

  it('serializes retry probes when two parallel sections hit 429 together so they never probe at once', async () => {
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    state.macroBlocks = ['## Sezione 1\n\nContenuto 1.', '## Sezione 2\n\nContenuto 2.'];
    state.revised = [null, null];
    state.pendingRetry = [];
    state.failedBlocks = [];

    const initialGate: Array<() => void> = [];
    const perSectionCalls = new Map<string, number>();
    let activeProbes = 0;
    let peakProbes = 0;
    const probeOrder: string[] = [];

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as GeminiBody;
      const text = body.contents[0].parts[0].text!;
      const count = (perSectionCalls.get(text) ?? 0) + 1;
      perSectionCalls.set(text, count);
      if (count === 1) {
        // Hold both initial calls so they hit 429 simultaneously.
        await new Promise<void>(resolve => {
          initialGate.push(resolve);
          if (initialGate.length === 2) {
            while (initialGate.length) initialGate.shift()!();
          }
        });
        return new Response(JSON.stringify(minuteQuota.json), { status: 429 });
      }
      activeProbes += 1;
      peakProbes = Math.max(peakProbes, activeProbes);
      probeOrder.push(`start:${text.slice(0, 12)}`);
      await new Promise<void>(resolve => setTimeout(resolve, 10));
      probeOrder.push(`end:${text.slice(0, 12)}`);
      activeProbes -= 1;
      return new Response(JSON.stringify(okText(`## Rivisto\n\n${text}`).json), { status: 200 });
    }));

    const { env } = makeEnv(fakeAudio(1));
    const finished = await runPipeline(state, env);

    expect(finished.stage).toBe('done');
    expect(peakProbes).toBe(1);
    expect(probeOrder[0]).toMatch(/^start:/);
    expect(probeOrder[1]).toBe(probeOrder[0].replace('start:', 'end:'));
  });

  it('keeps an active retry notice visible while a sibling section finishes, then restores the updated counter', async () => {
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    state.macroBlocks = ['## Sezione 1\n\nContenuto 1.', '## Sezione 2\n\nContenuto 2.'];
    state.revised = [null, null];
    state.pendingRetry = [];
    state.failedBlocks = [];

    let releaseRetrySleep!: () => void;
    let releaseSec2!: () => void;
    const sec2Ready = new Promise<void>(resolve => { releaseSec2 = resolve; });
    let sec1Attempts = 0;

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as GeminiBody;
      const text = body.contents[0].parts[0].text!;
      if (text.includes('Sezione 1')) {
        sec1Attempts += 1;
        if (sec1Attempts === 1) return new Response(JSON.stringify(busyServer.json), { status: 503 });
        return new Response(JSON.stringify(okText('## Rivisto 1\n\nOK').json), { status: 200 });
      }
      await sec2Ready;
      return new Response(JSON.stringify(okText('## Rivisto 2\n\nOK').json), { status: 200 });
    }));

    const { env, phases } = makeEnv(fakeAudio(1), {
      sleep: async (secs, sig) => {
        if (sig.aborted) throw new CancelledError('annullato');
        if (secs >= 10) {
          // Section 1 is now showing the serverBusy notice: let section 2 finish while it waits.
          releaseSec2();
          await new Promise<void>(resolve => { releaseRetrySleep = resolve; });
        }
      },
    });

    const runPromise = runPipeline(state, env);
    // Wait until section 2 completes while section 1 is still sleeping in its retry notice.
    await vi.waitFor(() => expect(state.revised![1]).toBe('## Rivisto 2\n\nOK'));
    // The visible notice must still be the serverBusy warning (not overwritten by revisione 2/2).
    expect(phases.at(-1)).toMatch(/^Server Gemini occupato/);

    releaseRetrySleep();
    await runPromise;

    const noticeIdx = phases.findIndex(p => p.startsWith(NOTICE_PREFIX.serverBusy));
    expect(noticeIdx).toBeGreaterThan(-1);
    expect(phases[noticeIdx + 1]).toBe('Fase 2/2: revisione (1/2 completate)');
  });

  it('drains in-flight phase-2 sections before settling when Stop fires during scheduler sleep', async () => {
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    state.macroBlocks = ['## Sezione 1\n\nContenuto 1.', '## Sezione 2\n\nContenuto 2.', '## Sezione 3\n\nContenuto 3.'];
    state.revised = [null, null, null];
    state.pendingRetry = [];
    state.failedBlocks = [];

    let releaseSec1!: () => void;
    let sec1Started = false;
    vi.stubGlobal('fetch', vi.fn(async () => {
      sec1Started = true;
      await new Promise<void>(resolve => { releaseSec1 = resolve; });
      return new Response(JSON.stringify(okText('## Rivisto 1\n\nOK').json), { status: 200 });
    }));

    const { env, controller, saved, consoleLines } = makeEnv(fakeAudio(1), {
      sleep: async () => {
        // Section 1 is already in flight when Stop interrupts the stagger sleep before Section 2.
        controller.abort();
        throw new CancelledError('annullato');
      },
    });

    let settled = false;
    const runPromise = runPipeline(state, env).then(
      () => { settled = true; return 'resolved'; },
      error => { settled = true; return error; },
    );

    await vi.waitFor(() => expect(sec1Started).toBe(true));
    await new Promise<void>(resolve => setTimeout(resolve, 10));
    expect(settled).toBe(false);

    releaseSec1();
    const outcome = await runPromise;
    expect(outcome).toBeInstanceOf(CancelledError);
    expect(saved.at(-1)!.revised).toEqual([null, null, null]);
    expect(consoleLines.some(line => line.startsWith('Revisione della sezione'))).toBe(false);
  });

  it('drains all 3 in-flight phase-2 sections before settling when Stop fires with all slots busy', async () => {
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    state.macroBlocks = Array.from({ length: 4 }, (_, i) => `## Sezione ${i + 1}\n\nContenuto ${i + 1}.`);
    state.revised = state.macroBlocks.map(() => null);
    state.pendingRetry = [];
    state.failedBlocks = [];

    const releases: Array<() => void> = [];
    const seenSections: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as GeminiBody;
      seenSections.push(body.contents[0].parts[0].text!);
      await new Promise<void>(resolve => { releases.push(resolve); });
      return new Response(JSON.stringify(okText('## Rivisto\n\nOK').json), { status: 200 });
    }));

    const { env, controller } = makeEnv(fakeAudio(1));
    let settled = false;
    const runPromise = runPipeline(state, env).then(
      () => { settled = true; return 'resolved'; },
      error => { settled = true; return error; },
    );

    await vi.waitFor(() => expect(releases).toHaveLength(3));
    controller.abort();

    // Finishing the first in-flight worker must NOT let runPipeline settle while workers 2 and 3 remain active.
    releases[0]();
    await new Promise<void>(resolve => setTimeout(resolve, 10));
    expect(settled).toBe(false);

    releases[1]();
    await new Promise<void>(resolve => setTimeout(resolve, 10));
    expect(settled).toBe(false);

    releases[2]();
    const outcome = await runPromise;
    expect(outcome).toBeInstanceOf(CancelledError);
    expect(seenSections).toHaveLength(3);
    expect(seenSections.some(text => text.includes('Sezione 4'))).toBe(false);
  });

  it('waits once (5s, not 10s) between sections after a per-minute 429 downgrade and skips extra wait after a 503 retry', async () => {
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    state.macroBlocks = Array.from({ length: 5 }, (_, i) => `## Sezione ${i + 1}\n\nContenuto ${i + 1}.`);
    state.revised = state.macroBlocks.map(() => null);
    state.pendingRetry = [];
    state.failedBlocks = [];

    const waveGate: Array<() => void> = [];
    const attempts = new Map<string, number>();
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as GeminiBody;
      const text = body.contents[0].parts[0].text!;
      const count = (attempts.get(text) ?? 0) + 1;
      attempts.set(text, count);
      if (count === 1 && (text.includes('Sezione 1') || text.includes('Sezione 2') || text.includes('Sezione 3'))) {
        // Hold wave 1 until all 3 slots are active so the sleep sequence is deterministic.
        await new Promise<void>(resolve => {
          waveGate.push(resolve);
          if (waveGate.length === 3) {
            while (waveGate.length) waveGate.shift()!();
          }
        });
        if (text.includes('Sezione 1')) return new Response(JSON.stringify(minuteQuota.json), { status: 429 });
      }
      if (text.includes('Sezione 4') && count === 1) {
        return new Response(JSON.stringify(busyServer.json), { status: 503 });
      }
      return new Response(JSON.stringify(okText(`## Rivisto\n\n${text}`).json), { status: 200 });
    }));

    let clock = 0;
    const sleeps: number[] = [];
    const { env } = makeEnv(fakeAudio(1), {
      now: () => clock,
      sleep: async (secs, sig) => {
        if (sig.aborted) throw new CancelledError('annullato');
        sleeps.push(secs);
        clock += secs * 1000;
      },
    });

    const finished = await runPipeline(state, env);
    expect(finished.stage).toBe('done');
    // Wave 1 stagger (0.2, 0.2), Section 1 429 wait (13), single 5s gap before Section 4,
    // Section 4 503 retry wait (15, no extra 5s after it), single 5s gap before Section 5.
    expect(sleeps).toEqual([0.2, 0.2, 13, 5, 15, 5]);
  });

  it('does not log parallel execution or downgrade to 1 section when only 1 section is pending', async () => {
    // Case 1: single-section lecture hits a per-minute 429.
    mockGemini([okText(chunkText(1)), minuteQuota, okText('## Rivisto\n\nOK')]);
    const single = makeEnv(fakeAudio(1));
    await runPipeline(session('gemini-3.6-flash', 22000), single.env);
    expect(single.consoleLines.some(line => line.includes('in parallelo'))).toBe(false);
    expect(single.consoleLines.some(line => line.includes('passo a 1 sezione alla volta'))).toBe(false);

    // Case 2: resumed phase-2 session with 3 total sections but only 1 still pending.
    const resumedState = session('gemini-3.6-flash', 22000);
    resumedState.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    resumedState.chunkTexts = [chunkText(1)];
    resumedState.stage = 'phase2';
    resumedState.macroBlocks = ['## S1\n\nUno.', '## S2\n\nDue.', '## S3\n\nTre.'];
    resumedState.revised = ['## R1\n\nUno.', '## R2\n\nDue.', null];
    resumedState.pendingRetry = [];
    resumedState.failedBlocks = [];

    mockGemini([minuteQuota, okText('## R3\n\nTre.')]);
    const resumed = makeEnv(fakeAudio(1));
    await runPipeline(resumedState, resumed.env);
    expect(resumed.consoleLines.some(line => line.includes('in parallelo'))).toBe(false);
    expect(resumed.consoleLines.some(line => line.includes('passo a 1 sezione alla volta'))).toBe(false);
  });

  it('restores the remaining active retry notice when a shorter overlapping retry finishes first', async () => {
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    state.macroBlocks = ['## Sezione 1\n\nContenuto 1.', '## Sezione 2\n\nContenuto 2.'];
    state.revised = [null, null];
    state.pendingRetry = [];
    state.failedBlocks = [];

    let releaseSec1Sleep!: () => void;
    let releaseSec2Sleep!: () => void;
    let sec1Sleeping = false;
    let sec2Sleeping = false;
    let sec1EnteredFetch!: () => void;
    const sec1Ready = new Promise<void>(resolve => { sec1EnteredFetch = resolve; });
    const attempts = new Map<string, number>();

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as GeminiBody;
      const text = body.contents[0].parts[0].text!;
      const count = (attempts.get(text) ?? 0) + 1;
      attempts.set(text, count);
      if (text.includes('Sezione 1') && count === 1) {
        sec1EnteredFetch();
        return new Response(JSON.stringify(minuteQuota.json), { status: 429 });
      }
      if (text.includes('Sezione 2') && count === 1) {
        // Ensure Section 1's rate-limit notice lands before Section 2's busy notice overwrites it.
        await sec1Ready;
        await vi.waitFor(() => expect(sec1Sleeping).toBe(true));
        return new Response(JSON.stringify(busyServer.json), { status: 503 });
      }
      return new Response(JSON.stringify(okText(`## Rivisto\n\n${text}`).json), { status: 200 });
    }));

    const { env, phases } = makeEnv(fakeAudio(1), {
      sleep: async (secs, sig) => {
        if (sig.aborted) throw new CancelledError('annullato');
        if (secs === 13) {
          sec1Sleeping = true;
          await new Promise<void>(resolve => { releaseSec1Sleep = resolve; });
        } else if (secs >= 15) {
          sec2Sleeping = true;
          await new Promise<void>(resolve => { releaseSec2Sleep = resolve; });
        }
      },
    });

    const runPromise = runPipeline(state, env);
    await vi.waitFor(() => expect(sec2Sleeping).toBe(true));
    // Section 2's notice is currently on top.
    expect(phases.at(-1)).toMatch(new RegExp(`^${NOTICE_PREFIX.serverBusy}`));

    // Section 2 resumes while Section 1 is still waiting: the banner must restore Section 1's notice.
    releaseSec2Sleep();
    await vi.waitFor(() => expect(state.revised![1]).toContain('Sezione 2'));
    expect(phases.at(-1)).toContain(NOTICE_PREFIX.rateLimit);

    // Once Section 1 also resumes, the banner restores the updated revision phase counter.
    releaseSec1Sleep();
    await runPromise;
    const lastRateLimitIdx = phases.reduce((last, p, i) => (p.includes(NOTICE_PREFIX.rateLimit) ? i : last), -1);
    expect(lastRateLimitIdx).toBeGreaterThan(-1);
    expect(phases[lastRateLimitIdx + 1]).toBe('Fase 2/2: revisione (1/2 completate)');
  });

  it('aborts a pending requestNewKey prompt and settles immediately when a sibling phase-2 section hits a fatal error', async () => {
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    state.macroBlocks = ['## Sezione 1\n\nContenuto 1.', '## Sezione 2\n\nContenuto 2.'];
    state.revised = [null, null];
    state.pendingRetry = [];
    state.failedBlocks = [];

    const dailyQuota = { status: 429, json: { error: { status: 'RESOURCE_EXHAUSTED', message: 'exceeded your current quota' } } };
    let sec1Calls = 0;
    let promptOpened!: () => void;
    const promptReady = new Promise<void>(resolve => { promptOpened = resolve; });
    let receivedSignal: AbortSignal | undefined;

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as GeminiBody;
      const text = body.contents[0].parts[0].text!;
      if (text.includes('Sezione 1')) {
        sec1Calls += 1;
        // Return the second per-minute 429 only after Section 2 has opened the key prompt.
        if (sec1Calls === 2) await promptReady;
        return new Response(JSON.stringify(minuteQuota.json), { status: 429 });
      }
      return new Response(JSON.stringify(dailyQuota.json), { status: 429 });
    }));

    const requestNewKey = vi.fn((promptSignal?: AbortSignal) => {
      receivedSignal = promptSignal;
      promptOpened();
      return new Promise<string | null>(resolve => {
        if (promptSignal?.aborted) {
          resolve(null);
          return;
        }
        promptSignal?.addEventListener('abort', () => resolve(null), { once: true });
      });
    });

    const { env, controller, warnings } = makeEnv(fakeAudio(1), { requestNewKey });
    await expect(runPipeline(state, env)).rejects.toBeInstanceOf(CircuitBreakerExhaustedError);

    expect(requestNewKey).toHaveBeenCalledTimes(1);
    expect(receivedSignal).toBeDefined();
    expect(receivedSignal?.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
    expect(warnings).toEqual([]);
  });

  it('keeps key 1 marked exhausted in apiUsage when an earlier in-flight phase-2 request completes 200 OK after a sibling 429', async () => {
    const dailyQuota = { status: 429, json: { error: { status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 20' } } };
    const makeMemoryUsage = () => {
      const values = new Map<string, string>();
      return createApiUsageStore({ getItem: key => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) });
    };

    // Case 1: multi-key rotation (Key 1 -> Key 2).
    const multiState = session('gemini-3.6-flash', 22000);
    multiState.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    multiState.chunkTexts = [chunkText(1)];
    multiState.stage = 'phase2';
    multiState.macroBlocks = ['## Sezione 1\n\nContenuto 1.', '## Sezione 2\n\nContenuto 2.'];
    multiState.revised = [null, null];
    multiState.pendingRetry = [];
    multiState.failedBlocks = [];

    let releaseSec1!: () => void;
    let sec2Rotated!: () => void;
    const sec2OnKey2 = new Promise<void>(resolve => { sec2Rotated = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const key = (init.headers as Record<string, string>)['x-goog-api-key'] ?? '';
      const body = JSON.parse(String(init.body)) as GeminiBody;
      const text = body.contents[0].parts[0].text!;
      if (text.includes('Sezione 1') && key === 'KEY-1') {
        await new Promise<void>(resolve => { releaseSec1 = resolve; });
        return new Response(JSON.stringify(okText('## Rivisto 1\n\nOK').json), { status: 200 });
      }
      if (text.includes('Sezione 2') && key === 'KEY-1') {
        return new Response(JSON.stringify(dailyQuota.json), { status: 429 });
      }
      sec2Rotated();
      return new Response(JSON.stringify(okText('## Rivisto 2\n\nOK').json), { status: 200 });
    }));

    const multiUsage = makeMemoryUsage();
    const multiRun = runPipeline(multiState, makeEnv(fakeAudio(1), { keys: ['KEY-1', 'KEY-2'], usage: multiUsage }).env);
    await sec2OnKey2;
    releaseSec1();
    const finished = await multiRun;
    expect(finished.stage).toBe('done');
    expect(finished.keyRotations).toBe(1);

    const multiReport = multiUsage.getDailyUsage('KEY-1', ['KEY-2'], 'gemini-3.6-flash');
    expect(multiReport.primary_status).toBe('degraded');
    expect(multiReport.credentials?.[0]).toMatchObject({ operational_status: 'temporarily_failing', exhausted_models: ['gemini-3.6-flash'] });
    expect(multiReport.credentials?.[1]).toMatchObject({ operational_status: 'active', exhausted_models: [] });

    // Case 2: single-key exhaustion (Section 1 completes 200 OK while draining after Section 2 hits 429).
    const singleState = session('gemini-3.6-flash', 22000);
    singleState.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    singleState.chunkTexts = [chunkText(1)];
    singleState.stage = 'phase2';
    singleState.macroBlocks = ['## Sezione 1\n\nContenuto 1.', '## Sezione 2\n\nContenuto 2.'];
    singleState.revised = [null, null];
    singleState.pendingRetry = [];
    singleState.failedBlocks = [];

    let releaseSingleSec1!: () => void;
    let sec2Failed!: () => void;
    const sec2Hit429 = new Promise<void>(resolve => { sec2Failed = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as GeminiBody;
      const text = body.contents[0].parts[0].text!;
      if (text.includes('Sezione 1')) {
        await new Promise<void>(resolve => { releaseSingleSec1 = resolve; });
        return new Response(JSON.stringify(okText('## Rivisto 1\n\nOK').json), { status: 200 });
      }
      sec2Failed();
      return new Response(JSON.stringify(dailyQuota.json), { status: 429 });
    }));

    const singleUsage = makeMemoryUsage();
    const singleRun = runPipeline(singleState, makeEnv(fakeAudio(1), { keys: ['KEY-1'], usage: singleUsage }).env);
    await sec2Hit429;
    await vi.waitFor(() => expect(singleUsage.getDailyUsage('KEY-1', [], 'gemini-3.6-flash').primary_status).toBe('quota_exhausted'));
    releaseSingleSec1();
    await expect(singleRun).rejects.toBeInstanceOf(QuotaDailyLimitError);
    expect(singleState.revised?.[0]).toBe('## Rivisto 1\n\nOK');

    const singleReport = singleUsage.getDailyUsage('KEY-1', [], 'gemini-3.6-flash');
    expect(singleReport.primary_status).toBe('quota_exhausted');
    expect(singleReport.project_limits?.['gemini-3.6-flash'].quota_state).toBe('rpd_exhausted');
    expect(singleReport.credentials?.[0]).toMatchObject({ operational_status: 'temporarily_failing', exhausted_models: ['gemini-3.6-flash'] });
  });

  it('does not emit a spurious sequential revision phase when the last pending section finishes with pendingRetry non-empty', async () => {
    const state = session('gemini-3.6-flash', 22000);
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = [chunkText(1)];
    state.stage = 'phase2';
    state.macroBlocks = ['## Sezione 1\n\nContenuto 1.', '## Sezione 2\n\nContenuto 2.', '## Sezione 3\n\nContenuto 3.'];
    state.revised = [null, null, '## Rivisto 3\n\nGia rivista.'];
    state.pendingRetry = [0];
    state.failedBlocks = [];

    mockGemini([okText('## Rivisto 2\n\nOK'), okText('## Rivisto 1\n\nOK')]);
    const { env, phases } = makeEnv(fakeAudio(1));
    const finished = await runPipeline(state, env);

    expect(finished.stage).toBe('done');
    expect(finished.failedBlocks).toEqual([]);
    expect(phases).not.toContain('Fase 2/2: revisione (sezione 3/3)');
    expect(phases).toEqual([
      'Fase 2/2: revisione (sezione 2/3)',
      'Fase 2/2: retry revisione (sezione 1/3)',
      'Fase: esportazione HTML',
    ]);
  });

  it('starts directly on the first non-exhausted key when earlier keys already hit daily quota today', async () => {
    const { calls } = mockGemini([okText(chunkText(1)), okText('## Rivisto\n\nOk.')]);
    const exhausted = new Set(['KEY-1', 'KEY-3']);
    const { env, consoleLines, warnings } = makeEnv(fakeAudio(1), {
      keys: ['KEY-1', 'KEY-2', 'KEY-3', 'KEY-4'],
      usage: {
        recordAttempt: () => {},
        recordSuccess: () => {},
        recordFailure: () => {},
        isQuotaExhausted: key => exhausted.has(key),
      },
    });

    await runPipeline(session(), env);

    expect(calls.map(c => c.key)).toEqual(['KEY-2', 'KEY-2']);
    expect(consoleLines).toContain('⚠ Chiave 1 già esaurita oggi: parto dalla chiave 2/4.');
    expect(warnings).toContainEqual(['fallback_key_in_use', 'Chiave 1 già esaurita oggi: uso la chiave 2 di 4']);
  });

  it('skips already-exhausted keys mid-run and still tries key 1 if all keys are marked exhausted', async () => {
    const quota = { status: 429, json: { error: { status: 'RESOURCE_EXHAUSTED', message: 'exceeded your current quota' } } };
    const exhausted = new Set(['KEY-1', 'KEY-3']);
    const { calls } = mockGemini([quota, okText(chunkText(1)), okText('## Rivisto\n\nOk.')]);
    const { env } = makeEnv(fakeAudio(1), {
      keys: ['KEY-1', 'KEY-2', 'KEY-3', 'KEY-4'],
      usage: {
        recordAttempt: () => {},
        recordSuccess: () => {},
        recordFailure: () => {},
        isQuotaExhausted: key => exhausted.has(key),
      },
    });

    await runPipeline(session(), env);
    // Started at KEY-2, hit quota, jumped directly over exhausted KEY-3 to KEY-4.
    expect(calls.map(c => c.key)).toEqual(['KEY-2', 'KEY-4', 'KEY-4']);

    // When every key is marked exhausted, the run still probes from KEY-1 rather than locking out.
    const allCalls = mockGemini([okText(chunkText(1)), okText('## Rivisto\n\nOk.')]).calls;
    const allEnv = makeEnv(fakeAudio(1), {
      keys: ['KEY-1', 'KEY-2'],
      usage: {
        recordAttempt: () => {},
        recordSuccess: () => {},
        recordFailure: () => {},
        isQuotaExhausted: () => true,
      },
    }).env;
    await runPipeline(session(), allEnv);
    expect(allCalls.map(c => c.key)).toEqual(['KEY-1', 'KEY-1']);
  });

  it('does not count encodeMs of an abandoned pre-encoded next chunk when cancelled', async () => {
    const audio: AudioSource = {
      cut: async () => ({
        plan: [
          { index: 0, startSec: 0, durationSec: 900 },
          { index: 1, startSec: 840, durationSec: 900 },
        ],
        durationSec: 1740,
        cutMs: 100,
        description: 'MP3 48000 Hz mono ~128 kbps',
      }),
      prepare: async () => ({ blob: new Blob(['audio']), mimeType: 'audio/ogg', codec: 'opus', encodeMs: 5_000 }),
      toBase64: async () => btoa('audio'),
    };
    const { env, controller } = makeEnv(audio);
    mockGemini([okText(chunkText(1))]);
    env.sleep = async () => {
      controller.abort();
      throw new CancelledError('annullato');
    };
    const state = session();

    await expect(runPipeline(state, env)).rejects.toBeInstanceOf(CancelledError);
    // Chunk 1 was pre-encoded in parallel during chunk 0, but only completed chunk 0 counts in encodeMs.
    expect(state.chunkTexts).toHaveLength(1);
    expect(state.phaseMs.encode).toBe(5_000);
  });
});

describe('retryFailedSections', () => {
  function finished(): SessionState {
    const state = session();
    state.stage = 'done';
    state.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    state.chunkTexts = ['testo'];
    state.macroBlocks = ['## A\n\nPrima sezione.', '## B\n\nSeconda sezione.', '## C\n\nTerza sezione.'];
    state.revised = ['## A\n\nPrima rivista.', '## B\n\nSeconda sezione.', '## C\n\nTerza sezione.'];
    state.failedBlocks = [1, 2];
    state.body = '<h1>vecchio</h1>';
    return state;
  }
  const bad = { status: 400, json: { error: { status: 'INVALID_ARGUMENT', message: 'bad' } } };
  const quota = { status: 429, json: { error: { status: 'RESOURCE_EXHAUSTED', message: 'exceeded your current quota' } } };

  it('revises only the failed sections and exports the body again', async () => {
    const { calls } = mockGemini([okText('## B\n\nSeconda rivista.'), bad]);
    const state = finished();
    const result = await retryFailedSections(state, makeEnv(fakeAudio(1)).env);
    expect(calls.map(call => call.body.contents[0].parts[0].text)).toEqual(['## B\n\nSeconda sezione.', '## C\n\nTerza sezione.']);
    expect(result).toEqual({ retried: [1], remaining: [2], cancelled: false, quotaExhausted: false });
    expect(state.failedBlocks).toEqual([2]);
    expect(state.body).toContain('Seconda rivista');
    expect(state.body).toContain('revision-warning-banner');
  });

  it('reports the whole session percent, continuing from the sections already revised', async () => {
    mockGemini([okText('## B\n\nSeconda rivista.'), okText('## C\n\nTerza rivista.')]);
    const events: string[] = [];
    const { env } = makeEnv(fakeAudio(1));
    env.reporter = { ...env.reporter, progress: value => events.push(`progress ${Math.round(value * 100)}`) };

    await retryFailedSections(finished(), env);

    // 1 of 3 sections was revised: 70 + 30/3, then each retried section up to 100.
    expect(events).toEqual(['progress 80', 'progress 90', 'progress 90', 'progress 100']);
  });

  // The run leaves every section counted as done (the failed ones in raw) and a retry sets no
  // current file: without a reset the revision bar starts full and then moves backwards.
  it('resets the work counters so the bar starts with the percent and only moves forward', async () => {
    mockGemini([okText('## B\n\nSeconda rivista.'), bad]);
    const events: string[] = [];
    const { env } = makeEnv(fakeAudio(1));
    env.reporter = {
      ...env.reporter,
      progress: value => events.push(`progress ${Math.round(value * 100)}`),
      workDone: (kind, done, total) => events.push(`${kind} ${done}/${total}`),
    };

    await retryFailedSections(finished(), env);

    expect(events.slice(0, 3)).toEqual(['chunks 1/1', 'macro 1/3', 'progress 80']);
    expect(events.filter(event => event.startsWith('macro'))).toEqual(['macro 1/3', 'macro 2/3', 'macro 3/3']);
  });

  it('keeps the body when nothing was revised and reports the quota', async () => {
    mockGemini([quota]);
    const state = finished();
    const result = await retryFailedSections(state, makeEnv(fakeAudio(1)).env);
    expect(result).toEqual({ retried: [], remaining: [1, 2], cancelled: false, quotaExhausted: true });
    expect(state.body).toBe('<h1>vecchio</h1>');
  });

  it('stops at a per-minute limit still on after the wait: the sections left stay failed', async () => {
    const { calls } = mockGemini([minuteQuota, minuteQuota]);
    const state = finished();
    const { env, consoleLines } = makeEnv(fakeAudio(1));
    const result = await retryFailedSections(state, env);
    // Section C is not tried while the limit is on.
    expect(calls).toHaveLength(2);
    expect(result).toEqual({ retried: [], remaining: [1, 2], cancelled: false, quotaExhausted: false });
    expect(state.body).toBe('<h1>vecchio</h1>');
    expect(consoleLines).toContain('⚠ Revisione interrotta: limite di richieste al minuto di Gemini ancora attivo dopo l’attesa. Riprova tra qualche minuto.');
  });

  const notFound = { status: 404, json: { error: { status: 'NOT_FOUND', message: 'models/gemini-3.6-flash is not found for API version v1beta.' } } };

  it('skips a reserve key that lacks the model and revises with the next one', async () => {
    const { calls } = mockGemini([quota, notFound, okText('## B\n\nSeconda rivista.'), okText('## C\n\nTerza rivista.')]);
    const { env, warnings } = makeEnv(fakeAudio(1), { keys: ['KEY-1', 'KEY-2', 'KEY-3'] });
    const result = await retryFailedSections(finished(), env);
    expect(calls.map(call => call.key)).toEqual(['KEY-1', 'KEY-2', 'KEY-3', 'KEY-3']);
    expect(result).toEqual({ retried: [1, 2], remaining: [], cancelled: false, quotaExhausted: false });
    expect(warnings).toContainEqual(['fallback_key_model_missing', 'La chiave di riserva 2 non può usare Gemini 3.6 Flash: l’ho saltata']);
  });

  it('names every skipped reserve key in one warning', async () => {
    mockGemini([quota, notFound, notFound, okText('## B\n\nSeconda rivista.'), okText('## C\n\nTerza rivista.')]);
    const { env, warnings } = makeEnv(fakeAudio(1), { keys: ['KEY-1', 'KEY-2', 'KEY-3', 'KEY-4'] });
    expect(await retryFailedSections(finished(), env)).toEqual({ retried: [1, 2], remaining: [], cancelled: false, quotaExhausted: false });
    expect(warnings).toContainEqual(['fallback_key_model_missing', 'Le chiavi di riserva 2, 3 non possono usare Gemini 3.6 Flash: le ho saltate']);
  });

  // Sentry ELSBOBINATOR-WEB-4: main key out of quota, the only reserve key without the model.
  it('names the reserve key that lacks the model when no key can revise', async () => {
    mockGemini([quota, notFound, notFound]);
    const state = finished();
    const result = await retryFailedSections(state, makeEnv(fakeAudio(1), { keys: ['KEY-1', 'KEY-2'] }).env);
    expect(result).toEqual({ retried: [], remaining: [1, 2], cancelled: false, quotaExhausted: false, modelMissingKey: 2 });
    expect(state.body).toBe('<h1>vecchio</h1>');
  });

  it('stops on cancel and keeps what was already revised', async () => {
    const { env, controller } = makeEnv(fakeAudio(1));
    mockGemini([() => okText('## B\n\nSeconda rivista.')]);
    env.sleep = async () => {
      controller.abort();
      throw new CancelledError('annullato');
    };
    const state = finished();
    const result = await retryFailedSections(state, env);
    expect(result).toEqual({ retried: [1], remaining: [2], cancelled: true, quotaExhausted: false });
    expect(state.body).toContain('Seconda rivista');
  });

  it('starts on the first non-exhausted key and announces the skipped key only when there are targets to retry', async () => {
    const exhausted = new Set(['KEY-1']);
    const usage = {
      recordAttempt: () => {},
      recordSuccess: () => {},
      recordFailure: () => {},
      isQuotaExhausted: (key: string) => exhausted.has(key),
    };

    const { calls } = mockGemini([okText('## B\n\nSeconda rivista.'), okText('## C\n\nTerza rivista.')]);
    const withTargets = makeEnv(fakeAudio(1), { keys: ['KEY-1', 'KEY-2', 'KEY-3'], usage });
    const result = await retryFailedSections(finished(), withTargets.env);

    expect(calls.map(call => call.key)).toEqual(['KEY-2', 'KEY-2']);
    expect(result).toEqual({ retried: [1, 2], remaining: [], cancelled: false, quotaExhausted: false });
    expect(withTargets.consoleLines).toContain('⚠ Chiave 1 già esaurita oggi: parto dalla chiave 2/3.');
    expect(withTargets.warnings).toContainEqual(['fallback_key_in_use', 'Chiave 1 già esaurita oggi: uso la chiave 2 di 3']);

    // When no sections need retry, the skipped key must not be announced.
    const noTargetState = finished();
    noTargetState.failedBlocks = [];
    const noTargetCalls = mockGemini([]).calls;
    const withoutTargets = makeEnv(fakeAudio(1), { keys: ['KEY-1', 'KEY-2', 'KEY-3'], usage });
    const emptyResult = await retryFailedSections(noTargetState, withoutTargets.env);

    expect(noTargetCalls).toEqual([]);
    expect(emptyResult).toEqual({ retried: [], remaining: [], cancelled: false, quotaExhausted: false });
    expect(withoutTargets.consoleLines).toEqual([]);
    expect(withoutTargets.warnings).toEqual([]);
  });
});

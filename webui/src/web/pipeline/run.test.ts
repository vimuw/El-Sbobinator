import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROMPT_REVISIONE, PROMPT_SISTEMA } from '../../generationProfile';
import { NOTICE_PREFIX } from '../../phaseLabels';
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
    expect(phases).toContain('Fase 1/3: trascrizione (chunk 3/3)');
    expect(phases).toContain(`Fase 2/3: revisione (1/${state.macroBlocks!.length})`);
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
    expect(phases).toContain('Fase 2/3: retry revisione (blocco 1/1)');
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
});

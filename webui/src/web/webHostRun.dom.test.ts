import { IDBFactory } from 'fake-indexeddb';
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileDescriptor } from '../appState';
import { DEFAULT_CAPABILITIES, setHostCapabilities } from '../hostCapabilities';
import { STORAGE_KEYS } from '../storageKeys';
import { createCheckpointStore } from './checkpointStore';
import { createDriveApi } from './drive/driveApi';
import { createFakeDrive } from './drive/fakeDrive';
import { syncOnce } from './drive/sync';
import { toSessionFile } from './drive/syncFormat';
import type { BridgeEventName } from './fakePipeline';
import { CancelledError } from './pipeline/retry';
import { defaultSettings, type AudioSource } from './pipeline/run';
import { fileIdentity, newSession, type CheckpointStore } from './pipeline/session';
import { createWebPywebviewApi, initWebHost } from './webHost';
import { BUG_REPORT_URL } from '../branding';
import { openReportEmail } from '../feedback/reportEmail';
import { createWebArchive } from './webSessions';

// The web host with the real pipeline: Gemini is a scripted fetch, audio work a fake source.

type Reply = { status?: number; json: unknown };
const okText = (text: string): Reply => ({ json: { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] } });
const chunkText = (i: number) => `## Argomento ${i}\n\n` + `Il blocco ${i} spiega la fisiologia del nefrone con molti dettagli unici numero ${i}. `.repeat(4).trim();
const quota: Reply = { status: 429, json: { error: { status: 'RESOURCE_EXHAUSTED', message: 'exceeded your current quota' } } };
const KEY = 'AIzaSyMain12345678901234567';

function mockGemini(replies: Reply[]) {
  const keys: string[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.includes(':generateContent')) throw new Error(`unexpected request ${url}`);
    keys.push((init?.headers as Record<string, string>)['x-goog-api-key']);
    const next = replies.shift();
    if (!next) throw new Error('unexpected Gemini call');
    return new Response(JSON.stringify(next.json), { status: next.status ?? 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, keys, replies };
}

function fakeAudio(chunks: number): AudioSource & { dispose(): void } {
  return {
    dispose: () => {},
    cut: async (chunkSec, stepSec) => ({
      plan: Array.from({ length: chunks }, (_, index) => ({ index, startSec: index * stepSec, durationSec: chunkSec })),
      durationSec: chunks * stepSec,
      cutMs: 3,
      description: 'MP3',
    }),
    prepare: async index => ({ blob: new Blob([`audio ${index}`]), mimeType: 'audio/ogg', codec: 'opus', encodeMs: 5 }),
    toBase64: async blob => btoa(await blob.text()),
  };
}

const page = () => ({ isOffline: () => false, waitOnline: async () => {}, isHidden: () => false, wasHiddenSince: () => false, waitVisible: async () => {}, dispose: () => {} });
const noSleep = async (_secs: number, signal: AbortSignal) => {
  if (signal.aborted) throw new CancelledError('annullato');
};

function host(chunks = 2) {
  const events: Array<{ name: BridgeEventName; payload: unknown }> = [];
  const api = createWebPywebviewApi((name, ...args) => { events.push({ name, payload: args[0] }); }, {
    database,
    createAudio: () => fakeAudio(chunks),
    createPage: page,
    sleep: noSleep,
  });
  const named = (name: BridgeEventName) => events.filter(event => event.name === name).map(event => event.payload);
  const finished = () => vi.waitFor(() => expect(named('processDone')).toHaveLength(1));
  return { api, events, named, finished };
}

/** Answers the next file picker the way the user would: input.click() → change with the chosen file. */
function pickNextFile(file: File) {
  const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementationOnce(function (this: HTMLInputElement) {
    Object.defineProperty(this, 'files', { configurable: true, value: [file] });
    this.dispatchEvent(new Event('change'));
  });
  return click;
}

let store: CheckpointStore;
let database: IDBFactory;

beforeEach(() => {
  // The host copies picked files into fake-indexeddb, whose structuredClone keeps Node files, not jsdom's.
  vi.stubGlobal('File', NodeFile);
  vi.stubGlobal('Blob', NodeBlob);
  localStorage.clear();
  database = new IDBFactory();
  store = createCheckpointStore(database);
  vi.spyOn(Math, 'random').mockReturnValue(0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setHostCapabilities(DEFAULT_CAPABILITIES);
  delete window.pywebview;
  window.elSbobinatorBridge = null;
  window.history.replaceState(null, '', '/');
});

describe('web host with the real pipeline', () => {
  it('declares the real pipeline; ?simulazione=1 keeps the simulated run', async () => {
    const { fetchMock } = mockGemini([]);
    vi.stubGlobal('indexedDB', database);
    window.elSbobinatorBridge = {} as Window['elSbobinatorBridge'];
    await initWebHost();

    window.history.replaceState(null, '', '/?simulazione=1');
    await initWebHost();
    window.elSbobinatorBridge = { processDone: vi.fn() } as unknown as Window['elSbobinatorBridge'];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const [file] = await window.pywebview!.api.upload_browser_files!([new File(['a'], 'Demo.mp3')]);
    expect(await window.pywebview!.api.start_processing!([file], KEY, true, 'gemini-4-hydrogen')).toEqual({ ok: true });
    await vi.runAllTimersAsync();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await window.pywebview!.api.get_completed_sessions!()).toMatchObject({ total: 1 });
    // The run ends after the archive (its audio copy is removed last): no event may arrive after this test.
    await vi.waitFor(() => expect(window.elSbobinatorBridge?.processDone).toHaveBeenCalledTimes(1));
  });

  it('?simulazione=rapida runs the simulated steps without their pauses; ?simulazione=1 keeps them', async () => {
    const { fetchMock } = mockGemini([]);
    vi.stubGlobal('indexedDB', database);
    const processDone = vi.fn();
    window.elSbobinatorBridge = { processDone } as unknown as Window['elSbobinatorBridge'];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const runFor = async (search: string, name: string, ms: number) => {
      window.history.replaceState(null, '', search);
      await initWebHost();
      const [file] = await window.pywebview!.api.upload_browser_files!([new File(['a'], name)]);
      expect(await window.pywebview!.api.start_processing!([file], KEY, true, 'gemini-4-hydrogen')).toEqual({ ok: true });
      await vi.advanceTimersByTimeAsync(ms);
    };

    await runFor('/?simulazione=1', 'Lenta.mp3', 100);
    expect(await window.pywebview!.api.get_completed_sessions!()).toMatchObject({ total: 0 });
    await vi.runAllTimersAsync();
    await vi.waitFor(() => expect(processDone).toHaveBeenCalledTimes(1));
    expect(await window.pywebview!.api.get_completed_sessions!()).toMatchObject({ total: 1 });

    await runFor('/?simulazione=rapida', 'Rapida.mp3', 100);
    await vi.waitFor(() => expect(processDone).toHaveBeenCalledTimes(2));
    expect(await window.pywebview!.api.get_completed_sessions!()).toMatchObject({ total: 2 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('runs a file with the main key and the saved keys, archives it and opens it in the editor', async () => {
    localStorage.setItem(STORAGE_KEYS.WEB_GEMINI_KEYS_V1, `${KEY}\nAIzaSyBackup1234567890123456`);
    const { keys } = mockGemini([quota, okText(chunkText(1)), okText(chunkText(2)), okText('## Rivisto\n\nTesto rivisto della lezione.')]);
    const { api, named, finished } = host();
    const [file] = await api.upload_browser_files!([new File(['audio-a'], 'Fisiologia.mp3')]);

    expect(await api.start_processing!([file], KEY, true, 'gemini-4-hydrogen')).toEqual({ ok: true });
    expect(await api.start_processing!([file], KEY, true, 'gemini-4-hydrogen')).toMatchObject({ ok: false });
    await finished();

    expect(keys).toEqual([KEY, 'AIzaSyBackup1234567890123456', 'AIzaSyBackup1234567890123456', 'AIzaSyBackup1234567890123456']);
    const [done] = named('fileDone') as Array<{ html_path: string; session_dir: string; completion_status: string }>;
    expect(done.completion_status).toBe('completed');
    expect((await api.read_html_content!(done.html_path)).content).toContain('<h1>Fisiologia</h1>');
    expect(named('updateWorkDone')).toContainEqual({ kind: 'chunks', done: 2, total: 2, audio_sec: expect.any(Number) });
  });

  it('keeps the edited sbobina, its folders and its last opening across a reload, and deletes it with its checkpoint', async () => {
    mockGemini([okText(chunkText(1)), okText('## Rivisto\n\nTesto rivisto della lezione.')]);
    const first = host(1);
    const [file] = await first.api.upload_browser_files!([new File(['audio-a'], 'Istologia.mp3')]);
    await first.api.start_processing!([file], KEY, true, 'gemini-4-hydrogen');
    await first.finished();
    const [done] = first.named('fileDone') as Array<{ html_path: string; session_dir: string }>;
    expect(await first.api.save_html_content!(done.html_path, '<h1>Istologia</h1><p>Appunto aggiunto a mano.</p>', 1)).toEqual({ ok: true, saved: true });
    expect(await first.api.save_archive_folders!([{ id: 'f', name: 'Primo anno', color: '', session_dirs: [done.session_dir] }])).toEqual({ ok: true });
    const opened = await first.api.touch_session_opened!(done.session_dir);
    expect(opened.ok).toBe(true);

    // Reload: a new page with the same browser database.
    const second = host(1);
    const { sessions, total } = await second.api.get_completed_sessions!();
    expect(total).toBe(1);
    expect(sessions![0]).toMatchObject({ name: 'Istologia', session_dir: done.session_dir, last_opened_at_iso: opened.last_opened_at_iso });
    // The lecture's identity, to check a file picked later for the editor's player.
    expect(sessions![0].input_identity).toEqual(await fileIdentity(new File(['audio-a'], 'Istologia.mp3'), 'Istologia.mp3'));
    expect((await second.api.read_html_content!(done.html_path)).content).toContain('<p>Appunto aggiunto a mano.</p>');
    expect((await second.api.get_archive_folders!()).folders).toEqual([{ id: 'f', name: 'Primo anno', color: '', session_dirs: [done.session_dir] }]);
    expect((await second.api.search_sessions!('aggiunto a mano')).total).toBe(1);
    // The editor saved it: retrying the sections would overwrite the edits.
    expect(await second.api.retry_failed_revision_blocks!(done.session_dir)).toMatchObject({ ok: false, conflict: true });

    expect(await store.findByArchive(done.session_dir)).not.toBeNull();
    expect(await second.api.delete_session!(done.session_dir)).toEqual({ ok: true });
    expect(await store.findByArchive(done.session_dir)).toBeNull();
    expect((await second.api.get_completed_sessions!()).sessions).toEqual([]);
    expect(await second.api.read_html_content!(done.html_path)).toMatchObject({ ok: false });
  });

  it('after a browser restart, shows and uses the model from the settings for a checkpoint with no chunk', async () => {
    // A run stopped with 3.6 Flash before its first chunk, then the model was set to Gemini 4 Hydrogen.
    const audio = new File(['audio della lezione'], 'Lezione.mp3');
    const stale = newSession('stale', await fileIdentity(audio, audio.name), defaultSettings('gemini-3.6-flash'));
    stale.plan = [{ index: 0, startSec: 0, durationSec: 900 }, { index: 1, startSec: 840, durationSec: 900 }];
    await store.save(stale);
    const { fetchMock } = mockGemini([okText(chunkText(1)), okText('## R\n\nTesto rivisto.')]);
    const { api, named, finished } = host(1);
    const [file] = await api.upload_browser_files!([audio]);

    await api.start_processing!([file], KEY, true, 'gemini-4-hydrogen');
    await finished();

    expect(named('updateModel')).toEqual(['gemini-4-hydrogen']);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/models/gemini-4-hydrogen:');
    expect(named('fileDone')).toEqual([expect.objectContaining({ effective_model: 'gemini-4-hydrogen' })]);
  });

  it('asks before leaving the page only while a run is active', async () => {
    const leaveBlocked = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    mockGemini([quota, okText(chunkText(1)), okText('## R\n\nTesto rivisto.')]);
    const { api, named, finished } = host(1);
    const [file] = await api.upload_browser_files!([new File(['a'], 'a.mp3')]);
    expect(leaveBlocked()).toBe(false);

    // A path the page no longer holds never starts a run.
    await api.start_processing!([{ ...file, path: 'local://gone/a.mp3' }], KEY, true, 'gemini-4-hydrogen');
    expect(leaveBlocked()).toBe(false);

    await api.start_processing!([file], KEY, true, 'gemini-4-hydrogen');
    await vi.waitFor(() => expect(named('askNewKey')).toHaveLength(1));
    expect(leaveBlocked()).toBe(true);
    await api.answer_new_key!('AIzaSyNuova123456789012345678');
    await finished();
    expect(leaveBlocked()).toBe(false);

    // Stop and the simulated run release it too.
    mockGemini([quota]);
    const stopped = host(1);
    const [other] = await stopped.api.upload_browser_files!([new File(['b'], 'b.mp3')]);
    await stopped.api.start_processing!([other], KEY, true, 'gemini-4-hydrogen');
    await vi.waitFor(() => expect(stopped.named('askNewKey')).toHaveLength(1));
    expect(leaveBlocked()).toBe(true);
    await stopped.api.stop_processing!();
    await stopped.finished();
    expect(leaveBlocked()).toBe(false);

    vi.useFakeTimers();
    const demo = createWebPywebviewApi(() => {}, { simulation: true });
    const [sample] = await demo.upload_browser_files!([new File(['c'], 'c.mp3')]);
    await demo.start_processing!([sample], KEY, true, 'gemini-4-hydrogen');
    expect(leaveBlocked()).toBe(true);
    await vi.runAllTimersAsync();
    expect(leaveBlocked()).toBe(false);
  });

  it('opens the report email in a new tab during a run: the run goes on and nothing asks to leave', async () => {
    // Regression: the email opened in place (location.href = mailto:): Chromium fired beforeunload,
    // so mid-run the browser asked "Leave site?", and with a web mail handler (Gmail, Outlook) this
    // tab became the mail site and the run stopped.
    const leaveBlocked = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    mockGemini([quota, okText(chunkText(1)), okText('## R\n\nTesto rivisto.')]);
    const { api, named, finished } = host(1);
    const [file] = await api.upload_browser_files!([new File(['a'], 'a.mp3')]);
    await api.start_processing!([file], KEY, true, 'gemini-4-hydrogen');
    await vi.waitFor(() => expect(named('askNewKey')).toHaveLength(1));

    const opened: Array<{ href: string; target: string }> = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      opened.push({ href: this.getAttribute('href') ?? '', target: this.target });
    });
    let unloads = 0;
    const countUnload = () => { unloads += 1; };
    window.addEventListener('beforeunload', countUnload);
    const address = window.location.href;
    try {
      openReportEmail();
      expect(opened).toEqual([{ href: BUG_REPORT_URL, target: '_blank' }]);
      expect(unloads).toBe(0);
      expect(window.location.href).toBe(address);
    } finally {
      window.removeEventListener('beforeunload', countUnload);
      click.mockRestore();
    }
    // The run is still guarded: a real reload asks.
    expect(leaveBlocked()).toBe(true);
    await api.answer_new_key!('AIzaSyNuova123456789012345678');
    await finished();
    expect(named('fileDone')).toHaveLength(1);
  });

  it('refuses a queued path the page no longer holds', async () => {
    mockGemini([]);
    const { api } = host();
    const gone: FileDescriptor = { id: 'x', name: 'a.mp3', path: 'local://gone/a.mp3', size: 1 };
    expect(await api.start_processing!([gone], KEY, true, 'gemini-4-hydrogen')).toMatchObject({ ok: false, error: expect.stringContaining('selezionalo di nuovo') });
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);
  });

  it('after a reload, the same file picked again resumes from the checkpoint', async () => {
    // First page: chunk 1 saved, then the daily quota and no new key in time.
    const audio = new File(['stesso audio della lezione'], 'Lezione.mp3');
    mockGemini([okText(chunkText(1)), quota]);
    const first = host();
    const [queued] = await first.api.upload_browser_files!([audio]);
    await first.api.start_processing!([queued], KEY, true, 'gemini-4-hydrogen');
    await vi.waitFor(() => expect(first.named('askNewKey')).toHaveLength(1));
    await first.api.answer_new_key!('');
    await first.finished();
    expect(first.named('fileFailed')).toEqual([]);

    // Reloaded page: the restored queue path is gone, the user picks the same file again.
    const second = host();
    expect(await second.api.check_path_exists!('local://old-page/Lezione.mp3')).toEqual({ ok: true, exists: false });
    pickNextFile(new File(['stesso audio della lezione'], 'Lezione.mp3'));
    const relinked = await second.api.ask_media_file!();
    expect(relinked).toMatchObject({ name: 'Lezione.mp3' });

    const { fetchMock } = mockGemini([okText(chunkText(2)), okText('## R\n\nTesto rivisto.')]);
    await second.api.start_processing!([{ ...relinked!, id: queued.id }], KEY, true, 'gemini-4-hydrogen');
    await vi.waitFor(() => expect(second.named('askRegenerate')).toEqual([{ filename: 'Lezione.mp3', mode: 'resume', sessionDir: '' }]));
    await second.api.answer_regenerate!(false);
    await second.finished();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(second.named('appendConsole')).toContain('Ripresa dal blocco 2/2.');
    expect(second.named('fileDone')).toEqual([expect.objectContaining({ id: queued.id, completion_status: 'completed' })]);
  });

  it('a different file picked again starts a new session without asking', async () => {
    mockGemini([okText(chunkText(1)), quota]);
    const first = host();
    const [queued] = await first.api.upload_browser_files!([new File(['audio uno'], 'Lezione.mp3')]);
    await first.api.start_processing!([queued], KEY, true, 'gemini-4-hydrogen');
    await vi.waitFor(() => expect(first.named('askNewKey')).toHaveLength(1));
    await first.api.answer_new_key!('');
    await first.finished();

    const second = host();
    pickNextFile(new File(['un altro audio diverso'], 'Lezione.mp3'));
    const relinked = await second.api.ask_media_file!();
    const { fetchMock } = mockGemini([okText(chunkText(1)), okText(chunkText(2)), okText('## R\n\nTesto rivisto.')]);
    await second.api.start_processing!([relinked!], KEY, true, 'gemini-4-hydrogen');
    await second.finished();

    expect(second.named('askRegenerate')).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('continues with a key typed in the new key dialog', async () => {
    const { keys } = mockGemini([quota, okText(chunkText(1)), okText('## R\n\nTesto rivisto.')]);
    const { api, named, finished } = host(1);
    const [file] = await api.upload_browser_files!([new File(['a'], 'a.mp3')]);
    await api.start_processing!([file], KEY, true, 'gemini-4-hydrogen');
    await vi.waitFor(() => expect(named('askNewKey')).toHaveLength(1));
    await api.answer_new_key!(' AIzaSyNuova123456789012345678 ');
    await finished();
    expect(keys).toEqual([KEY, 'AIzaSyNuova123456789012345678', 'AIzaSyNuova123456789012345678']);
    expect(localStorage.getItem(STORAGE_KEYS.WEB_GEMINI_KEYS_V1)).toBeNull();
  });

  it('closes a pending dialog on Stop', async () => {
    mockGemini([okText(chunkText(1)), quota]);
    const { api, named, finished } = host();
    const [file] = await api.upload_browser_files!([new File(['a'], 'a.mp3')]);
    await api.start_processing!([file], KEY, true, 'gemini-4-hydrogen');
    await vi.waitFor(() => expect(named('askNewKey')).toHaveLength(1));
    await api.stop_processing!();
    await finished();
    expect(named('dismissNewKey')).toHaveLength(1);
    expect(named('processDone')).toEqual([expect.objectContaining({ cancelled: true })]);
  });

  it('dismisses an open new-key modal and pauses without cancelling when a sibling phase-2 section hits a per-minute limit', async () => {
    const audio = new File(['audio per fase 2'], 'Lezione.mp3');
    const phase2State = newSession('phase2-abort-prompt', await fileIdentity(audio, audio.name), defaultSettings('gemini-4-hydrogen'));
    phase2State.stage = 'phase2';
    phase2State.plan = [{ index: 0, startSec: 0, durationSec: 900 }];
    phase2State.chunkTexts = [chunkText(1)];
    phase2State.macroBlocks = ['## Sezione 1\n\nContenuto 1.', '## Sezione 2\n\nContenuto 2.'];
    phase2State.revised = [null, null];
    phase2State.pendingRetry = [];
    phase2State.failedBlocks = [];
    await store.save(phase2State);

    const minuteMessage = 'You exceeded your current quota, please check your plan and billing details. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 10, model: gemini-4-hydrogen';
    const minuteQuota: Reply = { status: 429, json: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: minuteMessage, details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] },
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '13s' },
    ] } } };

    let sec1Calls = 0;
    const { api, named, finished } = host(1);
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { contents: Array<{ parts: Array<{ text?: string }> }> };
      const text = body.contents[0].parts[0].text ?? '';
      if (text.includes('Sezione 1')) {
        sec1Calls += 1;
        if (sec1Calls === 2) {
          await vi.waitFor(() => expect(named('askNewKey')).toHaveLength(1));
        }
        return new Response(JSON.stringify(minuteQuota.json), { status: 429 });
      }
      return new Response(JSON.stringify(quota.json), { status: 429 });
    }));

    const [queued] = await api.upload_browser_files!([audio]);
    await api.start_processing!([queued], KEY, true, 'gemini-4-hydrogen');
    await vi.waitFor(() => expect(named('askRegenerate')).toHaveLength(1));
    await api.answer_regenerate!(false);

    await finished();
    expect(named('askNewKey')).toHaveLength(1);
    expect(named('dismissNewKey')).toHaveLength(1);
    expect(named('fileFailed')).toEqual([expect.objectContaining({ error: 'processing_failed', retry_reason: 'circuit_breaker_paused' })]);
    expect(named('processDone')).toEqual([expect.objectContaining({ paused: 1, cancelled: false })]);
  });

  describe('retry_failed_revision_blocks', () => {
    const bad: Reply = { status: 400, json: { error: { status: 'INVALID_ARGUMENT', message: 'bad' } } };

    async function finishedWithWarnings() {
      localStorage.setItem(STORAGE_KEYS.WEB_GEMINI_KEYS_V1, KEY);
      mockGemini([okText(chunkText(1)), bad, bad]);
      const run = host(1);
      const [file] = await run.api.upload_browser_files!([new File(['a'], 'Lezione.mp3')]);
      await run.api.start_processing!([file], KEY, true, 'gemini-4-hydrogen');
      await run.finished();
      const [done] = run.named('fileDone') as Array<{ session_dir: string; html_path: string; revision_failed_blocks: number[] }>;
      expect(done.revision_failed_blocks).toEqual([1]);
      return { ...run, done };
    }

    it('asks before leaving the page while a retry is in flight and releases the guard once it settles', async () => {
      const dispatchLeave = () => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      };
      const { api, done } = await finishedWithWarnings();
      expect(dispatchLeave()).toBe(false);

      let releaseFetch!: () => void;
      const fetchGate = new Promise<void>(resolve => { releaseFetch = resolve; });
      let calls = 0;
      vi.stubGlobal('fetch', vi.fn(async () => {
        calls += 1;
        await fetchGate;
        return new Response(JSON.stringify(okText('## Rivisto\n\nOra rivisto.').json));
      }));

      const pending = api.retry_failed_revision_blocks!(done.session_dir);
      await vi.waitFor(() => expect(calls).toBe(1));
      expect(dispatchLeave()).toBe(true);

      releaseFetch();
      expect(await pending).toMatchObject({ ok: true, retried_blocks: [1], remaining_failed_blocks: [] });
      expect(dispatchLeave()).toBe(false);
    });

    it('revises the failed section again and updates the archive', async () => {
      const { api, done } = await finishedWithWarnings();
      mockGemini([okText('## Rivisto\n\nOra rivisto.')]);
      expect(await api.retry_failed_revision_blocks!(done.session_dir)).toMatchObject({
        ok: true, retried_blocks: [1], remaining_failed_blocks: [], completion_status: 'completed', html_path: done.html_path,
      });
      const content = (await api.read_html_content!(done.html_path)).content!;
      expect(content).toContain('Ora rivisto.');
      expect(content).not.toContain('revision-warning-banner');
      expect((await api.get_completed_sessions!()).sessions![0]).toMatchObject({ completion_status: 'completed', revision_failed_blocks: [] });
    });

    it('refuses to overwrite a document edited in the editor', async () => {
      const { api, done } = await finishedWithWarnings();
      const { fetchMock } = mockGemini([]);
      await api.save_html_content!(done.html_path, '<p>Mio testo</p>', 1);
      expect(await api.retry_failed_revision_blocks!(done.session_dir)).toMatchObject({ ok: false, conflict: true });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('refuses to overwrite a text edited on another device and synced from Drive', async () => {
      // Regression: the text from Drive keeps this device's generation (0), and the retry took it for
      // never edited, wrote the checkpoint over the phone's edits and sent that to Drive.
      const { api, done } = await finishedWithWarnings();
      const drive = createFakeDrive();
      const driveApi = (token: string) => createDriveApi({ getToken: () => token, fetchImpl: drive.fetch, sleep: async () => {} });
      await syncOnce({ factory: database, api: driveApi('pc') });
      const [file] = drive.files();
      const session = (await createWebArchive(database).get(done.session_dir))!;
      const editedAt = Date.now();
      await driveApi('phone').updateJson(file.id, toSessionFile(session, '<p>Appunti presi sul telefono</p>', editedAt, { updated_at: new Date(editedAt + 60_000).toISOString(), device_id: 'phone' }));
      expect(await syncOnce({ factory: database, api: driveApi('pc') })).toMatchObject({ downloaded: 1, conflicts: 0 });

      const { fetchMock } = mockGemini([]);
      expect(await api.retry_failed_revision_blocks!(done.session_dir)).toMatchObject({ ok: false, conflict: true });
      expect(fetchMock).not.toHaveBeenCalled();
      expect((await api.read_html_content!(done.html_path)).content).toContain('<p>Appunti presi sul telefono</p>');
    });

    it('keeps a correction saved while the retry runs', async () => {
      // Regression: the retry checked for edits only before calling Gemini and then wrote its text
      // over a correction saved during the call, with no "(conflitto)" copy.
      const { api, done } = await finishedWithWarnings();
      let answer: () => void = () => {};
      const answered = new Promise<void>(resolve => { answer = resolve; });
      let calls = 0;
      vi.stubGlobal('fetch', vi.fn(async () => {
        calls += 1;
        await answered;
        return new Response(JSON.stringify(okText('## Rivisto\n\nOra rivisto.').json));
      }));
      const pending = api.retry_failed_revision_blocks!(done.session_dir);
      await vi.waitFor(() => expect(calls).toBe(1));
      await api.save_html_content!(done.html_path, '<p>Correzione</p>', Date.now());
      answer();
      expect(await pending).toMatchObject({ ok: false, conflict: true });
      const content = (await api.read_html_content!(done.html_path)).content!;
      expect(content).toContain('<p>Correzione</p>');
      expect(content).not.toContain('Ora rivisto.');
      expect((await api.get_completed_sessions!()).sessions![0]).toMatchObject({ revision_failed_blocks: [1] });
    });

    it('stops without touching the document when the quota runs out and no key is given', async () => {
      const { api, done, named } = await finishedWithWarnings();
      const before = (await api.read_html_content!(done.html_path)).content;
      mockGemini([quota]);
      const pending = api.retry_failed_revision_blocks!(done.session_dir);
      await vi.waitFor(() => expect(named('askNewKey')).toHaveLength(1));
      await api.answer_new_key!('');
      expect(await pending).toMatchObject({ ok: false, cancelled: true, remaining_failed_blocks: [1] });
      expect((await api.read_html_content!(done.html_path)).content).toBe(before);
    });

    // Sentry ELSBOBINATOR-WEB-4: "Nessun blocco recuperato. Riprova più tardi." when the main key was
    // out of quota and the reserve key's project lacked the model, which no later retry could fix.
    it('names the reserve key that lacks the model instead of asking to retry later', async () => {
      const { api, done } = await finishedWithWarnings();
      localStorage.setItem(STORAGE_KEYS.WEB_GEMINI_KEYS_V1, `${KEY}\nAIzaSyBackup1234567890123456`);
      const notFound: Reply = { status: 404, json: { error: { status: 'NOT_FOUND', message: 'models/gemini-4-hydrogen is not found for API version v1beta.' } } };
      mockGemini([quota, notFound]);
      expect(await api.retry_failed_revision_blocks!(done.session_dir)).toMatchObject({
        ok: false,
        remaining_failed_blocks: [1],
        error: 'La chiave di riserva 2 non può usare Gemini 4 Hydrogen e la quota della chiave principale è esaurita: riprova domani o sostituisci la chiave di riserva nelle impostazioni.',
      });
    });

    // A retry always uses the session's model, so the run-level advice to pick another model in
    // Settings changed nothing: the user got the same 404 and the same text on every retry.
    it('tells to replace the main key when it lacks the session model', async () => {
      const { api, done } = await finishedWithWarnings();
      const notFound: Reply = { status: 404, json: { error: { status: 'NOT_FOUND', message: 'models/gemini-4-hydrogen is not found for API version v1beta.' } } };
      mockGemini([notFound]);
      expect(await api.retry_failed_revision_blocks!(done.session_dir)).toMatchObject({
        ok: false,
        remaining_failed_blocks: [1],
        error: 'La chiave principale non può usare Gemini 4 Hydrogen, il modello di questa sbobina: sostituiscila nelle impostazioni con una chiave che possa usarlo.',
      });
    });

    it('tells that nothing was recovered when the failure is neither quota nor a missing model', async () => {
      const { api, done } = await finishedWithWarnings();
      mockGemini([bad, bad]);
      expect(await api.retry_failed_revision_blocks!(done.session_dir)).toMatchObject({
        ok: false, quota_exhausted: false, remaining_failed_blocks: [1], error: 'Nessun blocco recuperato. Riprova più tardi.',
      });
    });

    it('answers for an unknown session', async () => {
      mockGemini([]);
      const { api } = host();
      expect(await api.retry_failed_revision_blocks!('web-session://nessuna')).toMatchObject({ ok: false, error: 'Sessione non completata.' });
    });
  });
});

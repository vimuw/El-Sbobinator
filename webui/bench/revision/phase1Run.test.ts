// fase1-run and fase1-report end to end on a temp folder, against a local fake Gemini: no quota.
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROFILE_DEFAULT_MODEL } from '../../src/generationProfile';
import { pad3, sha256 } from './cli';
import { chunkTimes, medianSecText, phase1Main, summaryScope, wallText } from './phase1';

const LITE = 'gemini-3.5-flash-lite';

interface Call {
  key: string;
  model: string;
  /** "<slug>|M<minutes>|<index>", read back from the chunk's fake audio. */
  chunk: string;
}

type Reply = (call: Call) => { status: number; body?: unknown };

const answer = (call: Call) => {
  const n = sha256(call.chunk).replace(/\D/g, '').slice(0, 3);
  return { status: 200, body: { candidates: [{ content: { parts: [{ text: `Nel blocco ${call.chunk} il valore è ${n} e il **termine${n}** è importantissimo.` }] }, finishReason: 'STOP' }] } };
};

const quotaOut = { status: 429, body: { error: { status: 'RESOURCE_EXHAUSTED', message: 'quota', details: [{ retryDelay: '600s' }] } } };

const refused = (status: number) => ({ status, body: { error: { status: 'REFUSED', message: 'finto rifiuto' } } });

/** What Gemini answers a wrong or revoked key (the app's run.test.ts uses the same body). */
const invalidKey = { status: 400, body: { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } } };
/** Gemini on a good key, on a bad one the invalid-key 400. */
const badKey = (call: Call) => (call.key === 'bad' ? invalidKey : answer(call));

let dir: string;
let server: Server | null = null;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sbobinator-phase1-'));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.stubEnv('GEMINI_API_KEYS', 'k1');
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await new Promise(done => (server ? server.close(done) : done(undefined)));
  server = null;
  await rm(dir, { recursive: true, force: true });
});

/** A fake Gemini that answers after `delayMs` (or the delay of that call, the first being 0), counting the requests in flight. */
async function fakeGemini(reply: Reply = answer, delayMs: number | ((index: number) => number) = 0) {
  const calls: Call[] = [];
  const state = { inFlight: 0, maxInFlight: 0 };
  server = createServer((req, res) => {
    let body = '';
    req.on('data', data => {
      body += String(data);
    });
    req.on('end', () => {
      state.inFlight += 1;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      const parts: { inlineData?: { data: string } }[] = JSON.parse(body).contents[0].parts;
      const call: Call = {
        key: String(req.headers['x-goog-api-key']),
        model: decodeURIComponent(/\/models\/([^/:]+):/.exec(req.url ?? '')?.[1] ?? ''),
        chunk: Buffer.from(parts.find(p => p.inlineData)!.inlineData!.data, 'base64').toString(),
      };
      calls.push(call);
      const delay = typeof delayMs === 'number' ? delayMs : delayMs(calls.length - 1);
      setTimeout(() => {
        const { status, body: out } = reply(call);
        state.inFlight -= 1;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out ?? {}));
      }, delay);
    });
  });
  await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
  return { base: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, calls, state };
}

/** A prepared lecture like fase1-prepare leaves it: plans and chunk audio, here a few bytes naming the chunk. */
async function lecture(slug: string, chunks: Record<number, number>) {
  let durationSec = 0;
  for (const [minutes, count] of Object.entries(chunks).map(([m, c]) => [Number(m), c])) {
    const chunkSec = minutes * 60;
    const stepSec = chunkSec - 60;
    const folder = join(dir, slug, `M${minutes}`);
    await mkdir(join(folder, 'audio'), { recursive: true });
    const entries = [];
    for (let i = 0; i < count; i += 1) {
      const bytes = Buffer.from(`${slug}|M${minutes}|${i}`);
      await writeFile(join(folder, 'audio', `chunk_${pad3(i + 1)}.ogg`), bytes);
      entries.push({ startSec: i * stepSec, durationSec: chunkSec, bytes: bytes.length, sha256: sha256(bytes) });
    }
    durationSec = Math.max(durationSec, (count - 1) * stepSec + chunkSec);
    await writeFile(join(folder, 'plan.json'), JSON.stringify({ minutes, chunkSec, stepSec, source: { bytes: 1, mtimeMs: 1 }, chunks: entries }));
  }
  await writeFile(join(dir, slug, 'source.json'), JSON.stringify({ title: slug, audio: 'x', bytes: 1, mtimeMs: 1, durationSec, description: 'finto' }));
}

const runDir = (slug: string, minutes: number, folder: string) => join(dir, slug, `M${minutes}`, folder, 'run1');
const records = async (path: string) => {
  if (!existsSync(path)) return [];
  const names = (await readdir(path)).filter(name => /^chunk_\d+\.json$/.test(name)).sort();
  return Promise.all(names.map(async name => ({ name, ...JSON.parse(await readFile(join(path, name), 'utf8')) as { status: string } })));
};

const noTail = (base: string, parallel: number) => ({ yes: true as const, base, minutes: '5', model: LITE, 'no-tail': true as const, parallel: String(parallel), gap: '0' });

describe('fase1-run without the tail', () => {
  it('sends at most N chunks at once and saves the time of a whole transcription', async () => {
    await lecture('l1', { 5: 5 });
    const fake = await fakeGemini(answer, 40);
    await phase1Main('fase1-run', noTail(fake.base, 2), dir);
    expect(fake.calls).toHaveLength(5);
    expect(fake.state.maxInFlight).toBe(2);
    const saved = await records(runDir('l1', 5, `${LITE}--senza-coda`));
    expect(saved.map(r => r.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    const timing = JSON.parse(await readFile(join(runDir('l1', 5, `${LITE}--senza-coda`), 'tempo.json'), 'utf8'));
    expect(timing).toMatchObject({ parallel: 2, gapSec: 0 });
    expect(timing.wallMs).toBeGreaterThan(0);
  });

  it('goes on after a chunk refused with 400, and drops a time that no longer describes the transcription', async () => {
    await lecture('l1', { 5: 5 });
    const folder = runDir('l1', 5, `${LITE}--senza-coda`);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'tempo.json'), JSON.stringify({ wallMs: 1, parallel: 1, gapSec: 0, at: 'prima' }));
    const fake = await fakeGemini(call => (call.chunk === 'l1|M5|1' ? refused(400) : answer(call)));
    await phase1Main('fase1-run', noTail(fake.base, 2), dir);
    expect(fake.calls).toHaveLength(5);
    expect((await records(folder)).map(r => r.status)).toEqual(['ok', 'failed', 'ok', 'ok', 'ok']);
    expect(existsSync(join(folder, 'tempo.json'))).toBe(false);
  });

  it.each([401, 403, 404])('stops the whole run on a refused key or model (%i), with no record for chunks not sent', async status => {
    await lecture('l1', { 5: 6 });
    await lecture('l2', { 5: 6 });
    const fake = await fakeGemini(() => refused(status));
    await expect(phase1Main('fase1-run', noTail(fake.base, 2), dir)).rejects.toThrow(/controlla chiave e modello/);
    // Only the requests already in flight when the first refusal came back.
    expect(fake.calls.length).toBeLessThanOrEqual(2);
    expect(await records(runDir('l1', 5, `${LITE}--senza-coda`))).toEqual([]);
    expect(existsSync(join(dir, 'l2', 'M5', `${LITE}--senza-coda`))).toBe(false);
  });

  it('moves to the next key when Gemini says the key is not valid (400), re-sending the chunks with no failed record', async () => {
    vi.stubEnv('GEMINI_API_KEYS', 'bad,good');
    await lecture('l1', { 5: 4 });
    await lecture('l2', { 5: 4 });
    const fake = await fakeGemini(badKey, 20);
    await phase1Main('fase1-run', noTail(fake.base, 2), dir);
    // Only the requests already sent on the bad key before its first 400 came back.
    expect(fake.calls.filter(c => c.key === 'bad').length).toBeLessThanOrEqual(2);
    expect(fake.calls.filter(c => c.key === 'good')).toHaveLength(8);
    for (const slug of ['l1', 'l2']) expect((await records(runDir(slug, 5, `${LITE}--senza-coda`))).map(r => r.status)).toEqual(['ok', 'ok', 'ok', 'ok']);
  });

  it('stops the run when Gemini says the last key is not valid (400), with no failed record', async () => {
    vi.stubEnv('GEMINI_API_KEYS', 'bad');
    await lecture('l1', { 5: 4 });
    await lecture('l2', { 5: 4 });
    const fake = await fakeGemini(badKey);
    await expect(phase1Main('fase1-run', noTail(fake.base, 2), dir)).rejects.toThrow(/Chiave API non valida.*API key not valid/);
    expect(fake.calls.length).toBeLessThanOrEqual(2);
    expect(await records(runDir('l1', 5, `${LITE}--senza-coda`))).toEqual([]);
    expect(existsSync(join(dir, 'l2', 'M5', `${LITE}--senza-coda`))).toBe(false);
  });

  it('stops when the quota is out on every key, keeping no failed record', async () => {
    vi.stubEnv('GEMINI_API_KEYS', 'k1,k2');
    await lecture('l1', { 5: 6 });
    const fake = await fakeGemini(() => quotaOut);
    await phase1Main('fase1-run', noTail(fake.base, 2), dir);
    expect(new Set(fake.calls.map(c => c.key))).toEqual(new Set(['k1', 'k2']));
    expect(fake.calls.length).toBeLessThanOrEqual(4);
    expect(await records(runDir('l1', 5, `${LITE}--senza-coda`))).toEqual([]);
  });

  it('does not announce a key past the last one when a request in flight hits the quota after the run stopped', async () => {
    vi.stubEnv('GEMINI_API_KEYS', 'k1,k2');
    await lecture('l1', { 5: 4 });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // Both workers send on k1. The second answer comes first: that worker moves to k2, finds it used up
    // too and stops the run; only then the first request's 429 comes back, on a key already left.
    const fake = await fakeGemini(() => quotaOut, index => (index === 0 ? 300 : 0));
    await phase1Main('fase1-run', noTail(fake.base, 2), dir);
    expect(fake.calls.map(c => c.key)).toEqual(['k1', 'k1', 'k2']);
    const switches = log.mock.calls.map(args => String(args[0])).filter(line => line.includes('passo alla chiave'));
    expect(switches).toHaveLength(1);
    expect(switches[0]).toMatch(/passo alla chiave 2\/2$/);
    expect(await records(runDir('l1', 5, `${LITE}--senza-coda`))).toEqual([]);
  });
});

describe('fase1-run with the tail', () => {
  it('times a regenerated chunk by its two requests, without the --gap wait between them', async () => {
    await lecture('l1', { 5: 1 });
    const looping = 'Questa frase torna identica in ogni paragrafo perché il modello si è bloccato in un ciclo.';
    // The first answer is degenerate (one paragraph four times), so the chunk is sent again after --gap.
    const fake = await fakeGemini(call => (fake.calls.length === 1 ? { status: 200, body: { candidates: [{ content: { parts: [{ text: Array(4).fill(looping).join('\n\n') }] }, finishReason: 'STOP' }] } } : answer(call)), 50);
    await phase1Main('fase1-run', { yes: true, base: fake.base, minutes: '5', model: LITE, gap: '1' }, dir);
    expect(fake.calls).toHaveLength(2);
    const [saved] = await records(runDir('l1', 5, LITE)) as unknown as { status: string; requests: number; regenerated?: string; ms: number; queuedMs: number }[];
    expect(saved).toMatchObject({ status: 'ok', requests: 2 });
    expect(saved.regenerated).toMatch(/paragrafo ripetuto/);
    // Two 50 ms answers: the 1 s pacing before the second send goes to queuedMs, not to the response
    // time. The two together cover at least that second (the pacer starts from the first send), and
    // however slow the first answer, the wait left after it outweighs both answers.
    expect(saved.ms).toBeGreaterThanOrEqual(100);
    expect(saved.ms + saved.queuedMs).toBeGreaterThanOrEqual(990);
    expect(saved.queuedMs).toBeGreaterThan(saved.ms);
  });

  it('re-sends a chunk on the next key after an invalid-key 400, keeping the chain', async () => {
    vi.stubEnv('GEMINI_API_KEYS', 'bad,good');
    await lecture('l1', { 5: 3 });
    const fake = await fakeGemini(badKey);
    await phase1Main('fase1-run', { yes: true, base: fake.base, minutes: '5', model: LITE, gap: '0' }, dir);
    expect(fake.calls.map(c => c.key)).toEqual(['bad', 'good', 'good', 'good']);
    expect((await records(runDir('l1', 5, LITE))).map(r => r.status)).toEqual(['ok', 'ok', 'ok']);
  });

  it('stops on a refused key instead of moving to the next length', async () => {
    await lecture('l1', { 5: 3, 15: 2 });
    const fake = await fakeGemini(() => refused(401));
    await expect(phase1Main('fase1-run', { yes: true, base: fake.base, minutes: '5,15', model: LITE, gap: '0' }, dir)).rejects.toThrow(/401/);
    expect(fake.calls).toHaveLength(1);
    expect(await records(runDir('l1', 5, LITE))).toEqual([]);
  });
});

describe('fase1-run Tempo', () => {
  it.each([
    ['with the tail', {}, LITE],
    ['without the tail, in parallel', { 'no-tail': true as const, parallel: '2' }, `${LITE}--senza-coda`],
  ])('times a transcription from its own first send, wherever it falls in the run (%s)', async (_name, mode, folder) => {
    await lecture('l1', { 5: 2 });
    await lecture('l2', { 5: 2 });
    // Two chunks each, 2 s apart: about 2 s per transcription. The pacer is shared by the run, so
    // l2's first send still waits out the 2 s gap left after l1's last send.
    const fake = await fakeGemini(answer, 50);
    await phase1Main('fase1-run', { yes: true, base: fake.base, minutes: '5', model: LITE, gap: '2', ...mode }, dir);
    expect(fake.calls).toHaveLength(4);
    const wall = async (slug: string) => (JSON.parse(await readFile(join(runDir(slug, 5, folder), 'tempo.json'), 'utf8')) as { wallMs: number }).wallMs;
    const [first, second] = [await wall('l1'), await wall('l2')];
    // Each covers the gap between its two sends. Timed from before l2's first turn, l2 would also hold
    // nearly the whole 2 s left by l1: the slack stays well below that, for a loaded machine.
    for (const ms of [first, second]) expect(ms).toBeGreaterThanOrEqual(1900);
    expect(Math.abs(second - first)).toBeLessThan(1000);
  }, 20_000);
});

describe('fase1-report summary', () => {
  it('keeps every lecture when one kind of transcription is unfinished in one of them, and names it', async () => {
    await lecture('l1', { 5: 3, 15: 2 });
    await lecture('l2', { 5: 3, 15: 2 });
    const fake = await fakeGemini(call => (call.chunk === 'l2|M5|1' && call.model === LITE && fake.calls.filter(c => c.chunk === call.chunk).length > 1 ? refused(400) : answer(call)));
    const base = { yes: true as const, base: fake.base, gap: '0' };
    await phase1Main('fase1-run', { ...base, minutes: '15', model: PROFILE_DEFAULT_MODEL }, dir);
    await phase1Main('fase1-run', { ...base, minutes: '5', model: LITE }, dir);
    // The no-tail variant misses one chunk of l2 (the second request for that chunk is refused).
    await phase1Main('fase1-run', { ...base, minutes: '5', model: LITE, 'no-tail': true }, dir);
    await phase1Main('fase1-report', { minutes: '5,15' }, dir);

    const markdown = await readFile(join(dir, 'report.md'), 'utf8');
    const summary = markdown.slice(markdown.indexOf('## Riepilogo'), markdown.indexOf('## Come leggerlo'));
    // The with-tail row pools both lectures: 3 requests each.
    expect(summary).toMatch(/\| 5 min 3\.5-flash-lite \| 1 \| 6 \|/);
    expect(summary).not.toMatch(/\| 5 min 3\.5-flash-lite senza coda \|/);
    expect(summary).toContain('Fuori dal riepilogo');
    // The left-out variant still has its own row where it is complete.
    const perLecture = markdown.slice(markdown.indexOf('## Per lezione'));
    expect(perLecture).toMatch(/\| 5 min 3\.5-flash-lite senza coda \| 1 \| 3 \|/);
    const report = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'));
    expect(report.summary).toEqual({ lectures: ['l1', 'l2'], leftOut: ['5 min 3.5-flash-lite senza coda'] });
  });
});

describe('fase1-report Tempo', () => {
  it('says which --parallel and --gap each time was measured with', async () => {
    await lecture('l1', { 5: 3 });
    const fake = await fakeGemini();
    await phase1Main('fase1-run', { yes: true, base: fake.base, minutes: '5', model: LITE, gap: '0' }, dir);
    await phase1Main('fase1-run', noTail(fake.base, 2), dir);
    await phase1Main('fase1-report', { minutes: '5', 'ref-model': LITE }, dir);
    const markdown = await readFile(join(dir, 'report.md'), 'utf8');
    expect(markdown).toMatch(/\| \*\*5 min 3\.5-flash-lite \(riferimento\)\*\* \| 1 \| 3 \| \d+\.\d min \(in ordine, 0 s\) \|/);
    expect(markdown).toMatch(/\| 5 min 3\.5-flash-lite senza coda \| 1 \| 3 \| \d+\.\d min \(×2, 0 s\) \|/);
    const report = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'));
    expect(report.rows[0]).toMatchObject({ tail: false, parallel: 2, gapSec: 0 });
  });
});

describe('fase1-report options', () => {
  it('refuses --model and --runs instead of ignoring them, pointing to --ref-model', async () => {
    await lecture('l1', { 15: 2 });
    await expect(phase1Main('fase1-report', { minutes: '15', model: LITE }, dir)).rejects.toThrow(/fase1-report non usa --model.*--ref-model/);
    await expect(phase1Main('fase1-report', { minutes: '15', runs: '2' }, dir)).rejects.toThrow(/fase1-report non usa --runs/);
    expect(existsSync(join(dir, 'report.md'))).toBe(false);
  });

  it('refuses --ref-model with no id instead of comparing with the default model', async () => {
    await lecture('l1', { 5: 2 });
    const fake = await fakeGemini();
    await phase1Main('fase1-run', { yes: true, base: fake.base, minutes: '5', model: LITE, gap: '0' }, dir);
    await expect(phase1Main('fase1-report', { minutes: '5', 'ref-model': true }, dir)).rejects.toThrow(/--ref-model vuole l'id di un modello/);
    expect(existsSync(join(dir, 'report.md'))).toBe(false);
  });

  it('names --ref-model when the reference is missing', async () => {
    await lecture('l1', { 5: 2 });
    const fake = await fakeGemini();
    await phase1Main('fase1-run', { yes: true, base: fake.base, minutes: '5', model: LITE, gap: '0' }, dir);
    await phase1Main('fase1-report', { minutes: '5' }, dir);
    const markdown = await readFile(join(dir, 'report.md'), 'utf8');
    // The default reference (the app's model) was never run: the report says how to pick another.
    expect(markdown).toContain(`Manca la trascrizione di riferimento (5 min ${PROFILE_DEFAULT_MODEL.replace(/^gemini-/, '')}, ripetizione 1)`);
    expect(markdown).toMatch(/Manca la trascrizione di riferimento.*--ref-model <id>/);
    await phase1Main('fase1-report', { minutes: '5', 'ref-model': LITE }, dir);
    expect(await readFile(join(dir, 'report.md'), 'utf8')).not.toContain('Manca la trascrizione di riferimento');
  });
});

describe('report helpers', () => {
  it('pools every lecture with a reference and leaves out only the unfinished kinds', () => {
    const rows = [
      { slug: 'a', key: '5|lite', run: 1 },
      { slug: 'b', key: '5|lite', run: 1 },
      { slug: 'a', key: '5|lite--senza-coda', run: 1 },
      { slug: 'a', key: '15|ref', run: 2 },
    ];
    const scope = summaryScope(['a', 'b'], ['15|ref', '5|lite', '5|lite--senza-coda'], '15|ref', rows);
    expect([...scope.slugs]).toEqual(['a', 'b']);
    expect(scope.keys).toEqual(['15|ref', '5|lite']);
    expect(scope.left).toEqual(['5|lite--senza-coda']);
  });

  it('counts only the chunks saved with the response timing, not older records whose time held the waits', () => {
    const saved = { status: 'ok' as const, requestHash: 'h', at: 'x' };
    // Saved before queuedMs existed: 401 s, mostly a per-minute wait.
    const old = { ...saved, ms: 401_000 };
    const timed = { ...saved, ms: 5_000, queuedMs: 12_000 };
    expect(chunkTimes([old, timed])).toEqual([5_000]);
    expect(medianSecText(chunkTimes([old]))).toBe('–');
  });

  it('gives a total time only when every transcription has one, with each setting it was measured with', () => {
    expect(wallText([])).toBe('–');
    expect(wallText([{ wallMs: 60_000, parallel: 1, gapSec: 13 }, {}])).toBe('–');
    expect(wallText([{ wallMs: 120_000, parallel: 5, gapSec: 5 }, { wallMs: 108_000, parallel: 5, gapSec: 5 }])).toBe('3.8 min (×5, 5 s)');
    expect(wallText([{ wallMs: 60_000, parallel: 1, gapSec: 13 }, { wallMs: 60_000, parallel: 3, gapSec: 5 }])).toBe('2.0 min (in ordine, 13 s; ×3, 5 s)');
  });

  it('gives the median request time in seconds', () => {
    expect(medianSecText([])).toBe('–');
    expect(medianSecText([9000, 1000, 5000])).toBe('5.0 s');
    expect(medianSecText([1000, 2000, 4000, 9000])).toBe('3.0 s');
  });
});

import { describe, expect, it } from 'vitest';
import { PROFILE_DEFAULT_MODEL, buildChunkPrompt, profileModel } from '../../src/generationProfile';
import { KeyPool, benchModel, defaultGapSec, pacer, promptFor, settingsOf, variantFolder, variantLabel, variantOfFolder } from './phase1';

const LITE = 'gemini-3.5-flash-lite';

describe('benchModel', () => {
  it('sends exactly the model asked for, a bench-only one with the default settings', () => {
    const lite = benchModel(LITE);
    const app = profileModel('');
    expect(lite.id).toBe(LITE);
    expect(lite.phase1_temperature).toBe(app.phase1_temperature);
    expect(lite.phase1_thinking_budget).toBe(app.phase1_thinking_budget);
    expect(benchModel('').id).toBe(PROFILE_DEFAULT_MODEL);
    expect(benchModel('gemini-4-hydrogen').id).toBe('gemini-4-hydrogen');
  });

  it('refuses an unknown id instead of quietly sending the default model', () => {
    expect(() => benchModel('gemini-9-flash')).toThrow(/Modello sconosciuto/);
  });
});

describe('variants', () => {
  it('keeps the app-like results where they were and puts the no-tail ones apart', () => {
    const app = { model: benchModel(PROFILE_DEFAULT_MODEL), tail: true };
    const parallel = { model: benchModel(LITE), tail: false };
    expect(variantFolder(app)).toBe(PROFILE_DEFAULT_MODEL);
    expect(variantFolder(parallel)).toBe(`${LITE}--senza-coda`);
    expect(variantOfFolder(variantFolder(parallel))).toMatchObject({ model: { id: LITE }, tail: false });
    expect(variantOfFolder(variantFolder(app))).toMatchObject({ model: { id: PROFILE_DEFAULT_MODEL }, tail: true });
    expect(variantOfFolder('audio')).toBeNull();
    expect(variantLabel(parallel, 5)).toBe('5 min 3.5-flash-lite senza coda');
  });

  it('gives a no-tail chunk the first chunk prompt, whatever came before', () => {
    const previous = 'Testo del blocco precedente.';
    expect(promptFor({ model: benchModel(LITE), tail: false }, previous)).toBe(buildChunkPrompt(''));
    expect(promptFor({ model: benchModel(LITE), tail: true }, previous)).toBe(buildChunkPrompt(previous));
  });
});

describe('settingsOf', () => {
  it('paces each model by its own per-minute limit', () => {
    expect(defaultGapSec(benchModel(LITE))).toBe(5); // 15 per minute
    expect(defaultGapSec(benchModel(''))).toBe(13); // 5 per minute
    expect(settingsOf({ model: LITE, 'no-tail': true, parallel: '4' })).toMatchObject({ gapSec: 5, parallel: 4, variant: { tail: false } });
    expect(settingsOf({ model: LITE, gap: '8' }).gapSec).toBe(8);
  });

  it('allows parallel chunks only without the tail', () => {
    expect(() => settingsOf({ model: LITE, parallel: '4' })).toThrow(/--no-tail/);
    expect(() => settingsOf({ 'no-tail': true, parallel: '0' })).toThrow(/--parallel/);
  });

  it('refuses --model with no id instead of sending the default model', () => {
    // What the parser stores for "--model" last or followed by another flag.
    expect(() => settingsOf({ model: true })).toThrow(/--model vuole l'id di un modello/);
    expect(() => settingsOf({ model: true, 'no-tail': true })).toThrow(/--model vuole l'id di un modello/);
  });
});

describe('pacer', () => {
  it('spaces parallel callers by the gap, one at a time', async () => {
    let clock = 0;
    const waits: number[] = [];
    const pace = pacer(5, async sec => {
      waits.push(sec);
      clock += sec * 1000;
    }, () => clock);
    const starts: number[] = [];
    await Promise.all([1, 2, 3].map(async () => {
      await pace();
      starts.push(clock);
    }));
    expect(starts).toEqual([0, 5000, 10000]);
    expect(waits).toEqual([5, 5]);
  });
});

describe('KeyPool', () => {
  it('stays on the last key once every key is used up, so its label never goes past N/N', () => {
    const pool = new KeyPool(['k1', 'k2'], 'http://127.0.0.1:1');
    expect(pool.label).toBe('1/2');
    expect(pool.next()).toBe(true);
    const last = pool.client;
    expect(pool.label).toBe('2/2');
    expect(pool.next()).toBe(false);
    expect(pool.next()).toBe(false);
    expect(pool.label).toBe('2/2');
    expect(pool.client).toBe(last);
  });
});

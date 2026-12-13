import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../storageKeys';
import {
  SPIKE_KEYS_STORAGE_KEY,
  WEB_MODEL_OPTIONS,
  adoptSpikeKeys,
  loadWebKeys,
  loadWebModel,
  parseKeyLines,
  saveWebModel,
} from './webSettings';

function stubStorage(initial: Record<string, string>) {
  const values = new Map(Object.entries(initial));
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
  return values;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('web settings', () => {
  it('parses one key per line, dropping blanks and repeats', () => {
    expect(parseKeyLines(' a \r\n\nb\na\n')).toEqual(['a', 'b']);
  });

  it('offers the models of the generation profile', () => {
    const profile = JSON.parse(readFileSync(new URL('../profiles/generation_profile.json', import.meta.url), 'utf8')) as {
      models: { default: string; options: Array<{ id: string }> };
    };
    expect(WEB_MODEL_OPTIONS.map(option => option.id)).toEqual(profile.models.options.map(option => option.id));
    expect(WEB_MODEL_OPTIONS.filter(option => option.is_default).map(option => option.id)).toEqual([profile.models.default]);
    // The Settings menu gets the profile's longer line under each model.
    expect(WEB_MODEL_OPTIONS.find(option => option.id === 'gemini-4-hydrogen')?.description).toBe('Qualità migliore, più veloce');
    expect(WEB_MODEL_OPTIONS.find(option => option.id === 'gemini-3.6-flash')?.description).toBe('Alternativa se Hydrogen è occupato');
  });

  it("takes over the spike's keys once on the same origin", () => {
    const values = stubStorage({ [SPIKE_KEYS_STORAGE_KEY]: 'AIzaSySpikeOne1234567890123\nAIzaSySpikeTwo1234567890123\n' });
    adoptSpikeKeys();
    expect(loadWebKeys()).toEqual(['AIzaSySpikeOne1234567890123', 'AIzaSySpikeTwo1234567890123']);
    // The spike's copy goes: a key removed later in the app must not come back.
    expect(values.has(SPIKE_KEYS_STORAGE_KEY)).toBe(false);
  });

  it('keeps the keys already saved in the app and drops the spike copy', () => {
    const values = stubStorage({ [STORAGE_KEYS.WEB_GEMINI_KEYS_V1]: 'AIzaSyAppKey12345678901234', [SPIKE_KEYS_STORAGE_KEY]: 'AIzaSySpikeOne1234567890123' });
    adoptSpikeKeys();
    expect(loadWebKeys()).toEqual(['AIzaSyAppKey12345678901234']);
    expect(values.has(SPIKE_KEYS_STORAGE_KEY)).toBe(false);
  });

  it('gives a fresh browser the default model, 4 Hydrogen', () => {
    stubStorage({});
    expect(loadWebModel()).toBe('gemini-4-hydrogen');
  });

  it('keeps a model saved since Hydrogen became the default, 3.6 Flash included', () => {
    stubStorage({});
    expect(saveWebModel('gemini-3.6-flash')).toBe(true);
    expect(loadWebModel()).toBe('gemini-3.6-flash');
    expect(loadWebModel()).toBe('gemini-3.6-flash');
  });

  it('moves the 3.6 Flash older builds saved to Hydrogen once, then keeps a new choice', () => {
    const values = stubStorage({ [STORAGE_KEYS.WEB_MODEL_V2]: 'gemini-3.6-flash' });
    expect(loadWebModel()).toBe('gemini-4-hydrogen');
    expect(values.get(STORAGE_KEYS.WEB_MODEL_V3)).toBe('gemini-4-hydrogen');
    expect(values.has(STORAGE_KEYS.WEB_MODEL_V2)).toBe(false);
    // Choosing 3.6 Flash again in Settings sticks: the move happens only once.
    saveWebModel('gemini-3.6-flash');
    expect(loadWebModel()).toBe('gemini-3.6-flash');
  });

  it('keeps a saved Hydrogen when moving it to v3', () => {
    const values = stubStorage({ [STORAGE_KEYS.WEB_MODEL_V2]: 'gemini-4-hydrogen' });
    expect(loadWebModel()).toBe('gemini-4-hydrogen');
    expect(values.get(STORAGE_KEYS.WEB_MODEL_V3)).toBe('gemini-4-hydrogen');
  });

  it('moves a saved 2.5 or 3.8 Flash, which left the menu, to the default', () => {
    stubStorage({ [STORAGE_KEYS.WEB_MODEL_V2]: 'gemini-2.5-flash' });
    expect(loadWebModel()).toBe('gemini-4-hydrogen');
    stubStorage({ [STORAGE_KEYS.WEB_MODEL_V2]: 'gemini-3.8-flash' });
    expect(loadWebModel()).toBe('gemini-4-hydrogen');
  });

  it('resolves a retired model saved in v3 to its successor', () => {
    stubStorage({ [STORAGE_KEYS.WEB_MODEL_V3]: 'gemini-2.5-flash' });
    expect(loadWebModel()).toBe('gemini-3.6-flash');
    expect(saveWebModel('gemini-2.5-flash')).toBe(true);
    expect(loadWebModel()).toBe('gemini-3.6-flash');
  });

  it('moves the v1 model to v3 once and removes v1', () => {
    const values = stubStorage({ [STORAGE_KEYS.WEB_MODEL_V1]: 'gemini-2.5-flash' });
    expect(loadWebModel()).toBe('gemini-4-hydrogen');
    expect(values.get(STORAGE_KEYS.WEB_MODEL_V3)).toBe('gemini-4-hydrogen');
    expect(values.has(STORAGE_KEYS.WEB_MODEL_V1)).toBe(false);
  });

  it('keeps a model chosen before the first read', () => {
    const values = stubStorage({ [STORAGE_KEYS.WEB_MODEL_V2]: 'gemini-4-hydrogen', [STORAGE_KEYS.WEB_MODEL_V1]: 'gemini-2.5-flash' });
    saveWebModel('gemini-3.6-flash');
    expect(loadWebModel()).toBe('gemini-3.6-flash');
    expect(values.has(STORAGE_KEYS.WEB_MODEL_V2)).toBe(false);
    expect(values.has(STORAGE_KEYS.WEB_MODEL_V1)).toBe(false);
  });

  it('ignores the unavailable-models entry older builds left', () => {
    stubStorage({ [STORAGE_KEYS.WEB_MODEL_V3]: 'gemini-3.6-flash', [STORAGE_KEYS.WEB_UNAVAILABLE_MODELS_V1]: '{"key":"x","models":["gemini-3.6-flash"]}' });
    expect(loadWebModel()).toBe('gemini-3.6-flash');
  });
});

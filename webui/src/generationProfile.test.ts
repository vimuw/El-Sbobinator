import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  PROFILE_DEFAULT_MODEL,
  PROFILE_MODEL_OPTIONS,
  PROMPT_REVISIONE,
  PROMPT_SISTEMA,
  buildChunkPrompt,
  profileModel,
  sanitizeModelName,
} from './generationProfile';
import { DEFAULT_MODEL } from './utils';

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('generation profile', () => {
  // The desktop's prompt (7dcacaae…, kept in bench/revision/prompts/fase1-originale.md) with two
  // changes (2026-11-28), because Gemini 3.6 read "manuale formale" more literally than 2.5 did:
  // long, bureaucratic sentences, the teacher's caveats dropped, details the teacher never said.
  // The opening asks for a sbobina faithful to the teacher instead of a print-ready manual, and
  // REGOLA 2.5 "LINGUAGGIO SCIOLTO" asks for plain sentences. Rules 1-4 are unchanged.
  it('sends the desktop phase-1 rules under the sbobina opening', () => {
    expect(PROMPT_SISTEMA).toHaveLength(3660);
    expect(sha256(PROMPT_SISTEMA)).toBe('62b1badfe66f283d933ae25574dbc509b1039acdc7b48462c18e33a980fbc252');
    expect(PROMPT_SISTEMA).toMatch(/^Il tuo compito è scrivere la \*\*sbobina\*\*/);
    expect(PROMPT_SISTEMA).toContain('senza aggiungere informazioni che non ha detto.');
    expect(PROMPT_SISTEMA).not.toContain('MANUALE DI STUDIO formale');
    expect(PROMPT_SISTEMA).toContain('5. LINGUAGGIO SCIOLTO:');
  });

  // The conservative revision (2026-11-28) replaced the desktop's (70fd33be…, kept in
  // bench/revision/prompts/originale.md): measured on the revision bench, it keeps the
  // details the desktop prompt condensed away. Change it only with a new bench run.
  it('sends the conservative revision prompt measured on the bench', () => {
    expect(PROMPT_REVISIONE).toHaveLength(1831);
    expect(sha256(PROMPT_REVISIONE)).toBe('21da2a615be7606aad5b32980a679f635a68d082ac326a296596288eca7145d2');
    expect(PROMPT_REVISIONE).toContain('NON RIASSUMERE MAI');
    expect(PROMPT_REVISIONE).toContain('SOLO DOPPIONI VERI');
  });

  it('builds the chunk prompt like generation_service.build_chunk_prompt', () => {
    const base = 'Trascrivi TUTTO il contenuto di questo blocco audio seguendo rigorosamente le istruzioni di sistema. '
      + 'Non omettere nessun concetto, esempio, cifra o termine tecnico. '
      + "Non riassumere: la lunghezza dell'output deve essere proporzionale a quella dell'audio. "
      + 'Ogni paragrafo generato deve essere unico: non ripetere mai lo stesso paragrafo o frase.';
    // `$&` and braces must reach the prompt as written, not as replacement patterns.
    const tail = 'coda {x} "citata" $& fine';
    expect(buildChunkPrompt('')).toBe(base);
    expect(buildChunkPrompt(tail)).toBe(
      base
      + "\n\nATTENZIONE: Stai continuando una stesura. Questo è l'ultimo paragrafo che hai generato nel blocco precedente:\n"
      + `"...${tail}"\n\n`
      + 'Riprendi il discorso da qui IN MODO FLUIDO. Usa la stessa grandezza per i titoli. '
      + "Se all'inizio di questo blocco c'è sovrapposizione, NON ripetere testualmente le frasi già dette, "
      + 'ma se compare anche solo un dettaglio nuovo includilo.',
    );
  });

  it('keeps the model defaults of the desktop registry', () => {
    // 2026-12-13: Hydrogen is the default (better sbobine, 2-4x faster; at peak either model can stall on
    // 503s: Hydrogen on 12-11, 3.6 Flash on 12-13). The menu stays in version order.
    expect(PROFILE_MODEL_OPTIONS.map(option => option.id)).toEqual(['gemini-3.6-flash', 'gemini-4-hydrogen']);
    expect(PROFILE_DEFAULT_MODEL).toBe('gemini-4-hydrogen');
    expect(DEFAULT_MODEL).toBe(PROFILE_DEFAULT_MODEL);
    expect(PROFILE_MODEL_OPTIONS.filter(option => option.is_default).map(option => option.id)).toEqual(['gemini-4-hydrogen']);
    // Every model keeps its own thinking: no budget is sent.
    expect(PROFILE_MODEL_OPTIONS.filter(option => option.phase1_thinking_budget !== undefined)).toEqual([]);
    expect(profileModel('gemini-4-hydrogen').label).toBe('Gemini 4 Hydrogen');
    // No short note next to a chosen model: Settings show only the name once the menu is closed.
    expect(Object.fromEntries(PROFILE_MODEL_OPTIONS.map(option => [option.id, option.summary]))).toEqual({
      'gemini-3.6-flash': '',
      'gemini-4-hydrogen': '',
    });
    // While choosing, each model says when to pick it.
    expect(Object.fromEntries(PROFILE_MODEL_OPTIONS.map(option => [option.id, option.description]))).toEqual({
      'gemini-3.6-flash': 'Alternativa se Hydrogen è occupato',
      'gemini-4-hydrogen': 'Qualità migliore, più veloce',
    });
    for (const option of PROFILE_MODEL_OPTIONS) {
      expect(option.default_chunk_minutes).toBe(15);
      expect(option.default_macro_char_limit).toBe(22000);
      expect(option.phase1_temperature).toBe(0.35);
    }
    // 3.8 Flash left the menu on 2026-12-10 (no gain over 3.6 in the bench): saved settings and paused
    // sessions with it, or with 3.7 Flash before it, go on with 3.6 Flash.
    expect(sanitizeModelName('gemini-3.8-flash')).toBe('gemini-3.6-flash');
    expect(sanitizeModelName('gemini-3.7-flash')).toBe('gemini-3.6-flash');
    expect(sanitizeModelName(' gemini-3.6-flash ')).toBe('gemini-3.6-flash');
    // Saved settings and paused sessions with the retired 2.5 Flash go on with 3.6 Flash.
    expect(sanitizeModelName('gemini-2.5-flash')).toBe('gemini-3.6-flash');
    expect(sanitizeModelName('gemini-1.5-pro')).toBe(PROFILE_DEFAULT_MODEL);
  });
});

import { describe, expect, it } from 'vitest';
import { styleStats } from './style';

describe('styleStats', () => {
  it('tells a plain sentence from a bureaucratic one', () => {
    const plain = "L'esame è scritto. Ha sei domande aperte su un foglio A4. Le risposte devono essere brevi e chiare.";
    const formal = "La verifica del profitto si articola in una prova scritta finalizzata alla valutazione dell'acquisizione delle competenze, mediante sei quesiti a risposta aperta distribuiti su un singolo foglio in formato A4 secondo una suddivisione di tre quesiti per facciata.";
    const a = styleStats(plain);
    const b = styleStats(formal);
    expect(a.sentenceWords).toBeLessThan(10);
    expect(b.sentenceWords).toBeGreaterThan(35);
    expect(b.longSentenceShare).toBe(1);
    expect(b.formulaPer1k).toBeGreaterThan(a.formulaPer1k);
    expect(b.nominalPer1k).toBeGreaterThan(a.nominalPer1k);
  });

  it('leaves headings, list items and tables out of the sentences', () => {
    const md = '## Un titolo molto lungo che non è una frase da contare qui\n\n- **Voce:** una voce di elenco con tante parole che non va contata come frase.\n\n| a | b |\n|---|---|\n\nUna frase vera di prosa con cinque parole.';
    const stats = styleStats(md);
    expect(stats.sentenceWords).toBe(8);
    expect(stats.tableRows).toBe(2);
    expect(stats.listShare).toBeCloseTo(1 / 5);
  });
});

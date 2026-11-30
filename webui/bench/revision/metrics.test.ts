import { describe, expect, it } from 'vitest';
import { boldTerms, headings, longWords, measure, numberTokens, phase2Input, repeatedSentences, sectionPlan } from './metrics';

const SENTENCE = 'Il perossinitrito danneggia direttamente le proteine contenenti cluster ferro-zolfo nelle cellule.';

describe('detail extraction', () => {
  it('reads numbers and codes with a digit, with comma decimals as dots', () => {
    const tokens = numberTokens('Il pH vale 7,4 a 37 °C; **CD4** e IL-6 aumentano del 10%. O2*- reagisce.');
    expect([...tokens].sort()).toEqual(['10', '37', '7.4', 'cd4', 'il-6', 'o2'].sort());
  });

  it('reads a formula the same in plain, Unicode subscript and LaTeX notation', () => {
    const input = 'Il CCl4 libera CCl3* e il NaN3 blocca; H2O2 reagisce.';
    const output = 'Il CCl₄ libera CCl₃* e il $NaN_3$ blocca; $H_2O_2$ reagisce.';
    expect(measure(input, output).numbers.lost).toEqual([]);
  });

  it('collects bold terms and headings normalized', () => {
    const md = '## La Lipoperossidazione\n\nIl **perossinitrito** (ONOO-) e il **Termine chiave:** spiegazione.\n\n### Fasi #';
    expect([...boldTerms(md)]).toEqual(['perossinitrito', 'termine chiave']);
    expect([...headings(md)]).toEqual(['la lipoperossidazione', 'fasi']);
  });

  it('keeps only long letter-only words', () => {
    expect([...longWords('La lipoperossidazione e le membrane, CD40ligando, infiammazione.')]).toEqual(['lipoperossidazione', 'infiammazione']);
  });
});

describe('measure', () => {
  it('counts a bold term as kept when its words stay, even unbolded', () => {
    const result = measure('## Titolo\n\nIl **perossinitrito** vale 7,4.', '## Titolo\n\nIl perossinitrito vale 7.4.');
    expect(result.bold).toEqual({ total: 1, kept: 1, lost: [] });
    expect(result.numbers).toEqual({ total: 1, kept: 1, lost: [] });
    expect(result.headings.kept).toBe(1);
  });

  it('lists what the revision lost', () => {
    const result = measure('## Danno\n\nIl **perossinitrito** e la lipoperossidazione a 37 gradi.', '## Altro\n\nTesto riassunto.');
    expect(result.numbers.lost).toEqual(['37']);
    expect(result.bold.lost).toEqual(['perossinitrito']);
    expect(result.headings.lost).toEqual(['danno']);
    expect(result.words.lost).toEqual(['perossinitrito', 'lipoperossidazione']);
  });
});

describe('repeatedSentences', () => {
  it('flags a seam copy and a light rewording, not distinct sentences', () => {
    const reworded = SENTENCE.replace('direttamente', 'in modo diretto');
    const other = 'La lipoperossidazione degrada i fosfolipidi del doppio strato delle membrane cellulari e intracellulari.';
    const result = repeatedSentences(`${SENTENCE} ${other}\n\n${SENTENCE}\n\n${reworded}`);
    expect(result.sentences).toBe(4);
    expect(result.repeated).toBe(2);
    expect(result.examples[0]).toEqual([SENTENCE, SENTENCE]);
  });

  it('ignores short sentences', () => {
    expect(repeatedSentences('Frase breve. Frase breve.').sentences).toBe(0);
  });
});

describe('sectionPlan', () => {
  const paragraph = (n: number) => `Paragrafo ${n} `.repeat(40).trim();
  const chunk = (from: number) => Array.from({ length: 10 }, (_, i) => paragraph(from + i)).join('\n\n');

  it('splits like phase 2 and maps seams and boundaries onto the same text', () => {
    const chunks = [chunk(0), chunk(10), chunk(20)];
    const plan = sectionPlan(chunks, 9000);
    const full = phase2Input(chunks);
    expect(plan.sections.join('')).toBe(`${full}\n\n`);
    expect(plan.seams).toEqual([chunks[0].length + 4, chunks[0].length + chunks[1].length + 8]);
    expect(plan.seams.map(seam => full.slice(seam + 2, seam + 14))).toEqual(['Paragrafo 10', 'Paragrafo 20']);
    expect(plan.boundaries).toHaveLength(plan.sections.length - 1);
  });

  it('reports seams that fall next to a section boundary', () => {
    const chunks = [chunk(0), chunk(10)];
    const atSeam = sectionPlan(chunks, chunks[0].length + 10);
    expect(atSeam.splitSeams).toEqual(atSeam.seams);
    const far = sectionPlan(chunks, 100_000);
    expect(far.splitSeams).toEqual([]);
  });
});

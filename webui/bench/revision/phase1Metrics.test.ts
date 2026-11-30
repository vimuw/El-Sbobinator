import { describe, expect, it } from 'vitest';
import { chunkPosition, clock, presenceIn, recallByKind, recallByThird, recallByWindow, timedItems, type PlanChunk } from './phase1Metrics';

// Three 15-minute chunks with the app's 60 s overlap (step 14 min).
const plan15: PlanChunk[] = [
  { startSec: 0, durationSec: 900 },
  { startSec: 840, durationSec: 900 },
  { startSec: 1680, durationSec: 600 },
];

describe('timedItems', () => {
  it('times each distinct detail by its first line, as a share of the chunk', () => {
    const chunks = [
      'La **glicemia** a digiuno è 100 mg/dL.\nSegue un paragrafo lungo senza dettagli numerici qui.',
      'La glicemia torna a 100 mg/dL; il **glucagone** sale dopo 30 minuti.',
    ];
    const items = timedItems(chunks, plan15);
    const glicemia = items.find(i => i.kind === 'grassetto' && i.item === 'glicemia')!;
    expect(glicemia.sec).toBeLessThan(450);
    // 100 appears again in chunk 2: it keeps the time of chunk 1.
    expect(items.filter(i => i.item === '100')).toHaveLength(1);
    const glucagone = items.find(i => i.item === 'glucagone' && i.kind === 'grassetto')!;
    expect(glucagone.sec).toBeGreaterThanOrEqual(840);
    expect(items.some(i => i.kind === 'parola' && i.item === 'glucagone')).toBe(false); // 9 letters
    expect(items.some(i => i.kind === 'parola' && i.item === 'paragrafo')).toBe(false);
    expect(items.some(i => i.kind === 'numero' && i.item === '30')).toBe(true);
  });
});

describe('chunkPosition', () => {
  it('places a time in the overlap at the start of the later chunk', () => {
    expect(chunkPosition(100, plan15)).toEqual({ chunk: 0, rel: 100 / 900 });
    expect(chunkPosition(870, plan15)).toEqual({ chunk: 1, rel: 30 / 900 });
    expect(chunkPosition(2280, plan15)).toEqual({ chunk: 2, rel: 1 });
  });
});

describe('recall by position', () => {
  const items = [
    { kind: 'numero' as const, item: '1', sec: 60 },
    { kind: 'numero' as const, item: '2', sec: 450 },
    { kind: 'numero' as const, item: '3', sec: 800 },
    { kind: 'parola' as const, item: 'interleuchine', sec: 1000 },
  ];
  const has = presenceIn('Valori 1 e 2 e interleuchine qui.');

  it('splits the reference details into thirds of the measured chunks', () => {
    const thirds = recallByThird(items, plan15, has);
    expect(thirds.map(r => [r.kept, r.total])).toEqual([[2, 2], [1, 1], [0, 1]]);
    expect(thirds[2].lost).toEqual(['numero:3']);
  });

  it('splits them by window of the reference cut', () => {
    expect(recallByWindow(items, plan15, has).map(r => [r.kept, r.total])).toEqual([[2, 3], [1, 1], [0, 0]]);
  });

  it('counts each kind on its own', () => {
    const kinds = recallByKind(items, has);
    expect([kinds.numero.kept, kinds.numero.total]).toEqual([2, 3]);
    expect([kinds.parola.kept, kinds.parola.total]).toEqual([1, 1]);
    expect(kinds.grassetto.total).toBe(0);
  });
});

describe('presenceIn', () => {
  it('finds a bold term as plain words and numbers as tokens', () => {
    const has = presenceIn('Il **fattore tissutale** vale 7,4 e CD4.');
    expect(has({ kind: 'grassetto', item: 'fattore tissutale', sec: 0 })).toBe(true);
    expect(has({ kind: 'numero', item: '7.4', sec: 0 })).toBe(true);
    expect(has({ kind: 'numero', item: 'cd4', sec: 0 })).toBe(true);
    expect(has({ kind: 'numero', item: '7', sec: 0 })).toBe(false);
  });
});

describe('clock', () => {
  it('formats minutes and hours', () => {
    expect(clock(65)).toBe('1:05');
    expect(clock(3725)).toBe('1:02:05');
  });
});

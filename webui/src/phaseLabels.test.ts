import { describe, expect, it } from 'vitest';
import {
  NOTICE_PREFIX,
  getPhaseStage,
  isRevisionRetryPhase,
  parseAttempt,
  parseChunkIndex,
  parseRevisionIndex,
  parseWaitSecs,
  phaseText,
} from './phaseLabels';

describe('phaseLabels', () => {
  it('recognizes every stage the builders produce', () => {
    expect(phaseText.preconversion()).toBe('Fase: divisione audio in blocchi');
    expect(phaseText.transcriptionChunk(2, 6)).toBe('Fase 1/2: trascrizione (blocco 2/6)');
    expect(phaseText.revisionBlock(1, 3)).toBe('Fase 2/2: revisione (sezione 1/3)');
    expect(phaseText.revisionParallel(1, 3)).toBe('Fase 2/2: revisione (1/3 completate)');
    expect(phaseText.revisionRetryBlock(2, 3)).toBe('Fase 2/2: retry revisione (sezione 2/3)');
    expect(phaseText.revisionRetryMissing(2)).toBe('Fase 2/2: retry sezioni mancanti (1/2)');

    expect(getPhaseStage(phaseText.analysis())).toBe('analysis');
    expect(getPhaseStage(phaseText.preconversion())).toBe('preconversion');
    expect(getPhaseStage(phaseText.transcriptionChunk(2, 6))).toBe('transcription');
    expect(getPhaseStage(phaseText.revisionBlock(1, 3))).toBe('revision');
    expect(getPhaseStage(phaseText.revisionParallel(0, 3))).toBe('revision');
    expect(getPhaseStage(phaseText.revisionRetryMissing(2))).toBe('revision');
    expect(getPhaseStage(phaseText.export())).toBe('export');
    expect(getPhaseStage('Fase:esportazione HTML')).toBe('export');
    expect(getPhaseStage(phaseText.completed())).toBeNull();
    expect(getPhaseStage('  ')).toBeNull();
  });

  it('parses counters from chunk and revision phases', () => {
    expect(parseChunkIndex(phaseText.transcriptionChunk(3, 7))).toEqual({ current: 3, total: 7 });
    expect(parseChunkIndex('Fase 1/2: trascrizione (chunk 3/7)')).toEqual({ current: 3, total: 7 });
    expect(parseChunkIndex('Fase 2/2: revisione (blocco 1/3)')).toBeNull();
    expect(parseRevisionIndex(phaseText.revisionBlock(2, 5))).toEqual({ current: 2, total: 5 });
    expect(parseRevisionIndex(phaseText.revisionParallel(0, 3))).toEqual({ current: 1, total: 3 });
    expect(parseRevisionIndex(phaseText.revisionParallel(2, 3))).toEqual({ current: 3, total: 3 });
    expect(parseRevisionIndex(phaseText.revisionRetryBlock(1, 2))).toEqual({ current: 1, total: 2 });
    expect(parseRevisionIndex(phaseText.revisionRetryMissing(2))).toEqual({ current: 1, total: 2 });
    expect(parseRevisionIndex(phaseText.transcriptionChunk(1, 2))).toBeNull();
    expect(isRevisionRetryPhase(phaseText.revisionRetryBlock(1, 2))).toBe(true);
    expect(isRevisionRetryPhase(phaseText.revisionBlock(1, 2))).toBe(false);
  });

  it('parses wait and attempt from retry notices', () => {
    const busy = phaseText.serverBusy(30, 2, 5);
    expect(busy.startsWith(NOTICE_PREFIX.serverBusy)).toBe(true);
    expect(parseWaitSecs(busy)).toBe(30);
    expect(parseAttempt(busy)).toEqual({ current: 2, total: 5 });
    expect(parseWaitSecs(phaseText.rateLimit(12))).toBe(12);
    expect(phaseText.genericRetry(true, 5, 1, 3).startsWith(NOTICE_PREFIX.emptyResponse)).toBe(true);
    expect(phaseText.genericRetry(false, 5, 1, 3).startsWith(NOTICE_PREFIX.temporaryError)).toBe(true);
    expect(phaseText.invalidOutput(4).startsWith(NOTICE_PREFIX.invalidOutput)).toBe(true);
  });
});

// Phase messages are a text contract: the pipeline reports progress through `updatePhase(text)` and
// the processing banner recognizes the stage, counters and retry notices from these words.

export const PHASE_PREFIX = {
  analysis: 'Fase: analisi',
  preconversion: 'Fase: divisione audio',
  transcription: 'Fase 1/2',
  revision: 'Fase 2/2',
  export: 'Fase: esportazione',
} as const;

// Older backends wrote the export phase without the space.
const LEGACY_EXPORT_PREFIX = 'Fase:esportazione';

export const COMPLETED_PHASE = '__completed__';

// Overall progress (0..1) of each visible step. The banner's single bar fills along these spans, so
// the filled bar and the percent say the same thing; cutting and export are sub-second on the web
// and carry no share of their own.
export const PROGRESS_SPAN = {
  transcription: [0, 0.7],
  revision: [0.7, 1],
} as const satisfies Record<string, readonly [number, number]>;

export const NOTICE_PREFIX = {
  serverBusy: 'Server Gemini occupato',
  rateLimit: 'Rate limit',
  offline: 'Connessione assente',
  emptyResponse: 'Risposta vuota da Gemini',
  temporaryError: 'Errore temporaneo di Gemini',
  invalidOutput: 'Output non valido',
} as const;

export type PhaseStage = 'analysis' | 'preconversion' | 'transcription' | 'revision' | 'export';

export function getPhaseStage(phase: string): PhaseStage | null {
  const text = phase.trim();
  if (text.startsWith(PHASE_PREFIX.analysis)) return 'analysis';
  if (text.startsWith(PHASE_PREFIX.preconversion)) return 'preconversion';
  if (text.startsWith(PHASE_PREFIX.transcription)) return 'transcription';
  if (text.startsWith(PHASE_PREFIX.revision)) return 'revision';
  if (text.startsWith(PHASE_PREFIX.export) || text.startsWith(LEGACY_EXPORT_PREFIX)) return 'export';
  return null;
}

export function isRevisionRetryPhase(phase: string): boolean {
  return getPhaseStage(phase) === 'revision' && phase.includes('retry');
}

export function parseWaitSecs(phase: string): number | null {
  const match = phase.match(/(?:tra|attesa)\s+(\d+)\s*s\b/i);
  return match ? Number(match[1]) : null;
}

export function parseAttempt(phase: string): { current: number; total: number } | null {
  const match = phase.match(/tentativo\s+(\d+)\s*\/\s*(\d+)/i);
  return match ? { current: Number(match[1]), total: Number(match[2]) } : null;
}

export function parseChunkIndex(phase: string): { current: number; total: number } | null {
  if (getPhaseStage(phase) === 'revision') return null;
  const match = phase.match(/(?:blocco|chunk)\s+(\d+)\s*\/\s*(\d+)/i);
  return match ? { current: Number(match[1]), total: Number(match[2]) } : null;
}

export function parseRevisionIndex(phase: string): { current: number; total: number } | null {
  if (getPhaseStage(phase) !== 'revision') return null;
  const completed = phase.match(/\((\d+)\s*\/\s*(\d+)\s+completate\)/i);
  if (completed) {
    const total = Number(completed[2]);
    return { current: Math.min(Number(completed[1]) + 1, total), total };
  }
  const match = phase.match(/\((?:(?:sezione|blocco)\s+)?(\d+)\s*\/\s*(\d+)\)/i);
  return match ? { current: Number(match[1]), total: Number(match[2]) } : null;
}

export const phaseText = {
  analysis: () => `${PHASE_PREFIX.analysis} file`,
  preconversion: () => `${PHASE_PREFIX.preconversion} in blocchi`,
  transcription: () => `${PHASE_PREFIX.transcription}: trascrizione (blocchi)`,
  transcriptionChunk: (index: number, total: number) => `${PHASE_PREFIX.transcription}: trascrizione (blocco ${index}/${total})`,
  revision: () => `${PHASE_PREFIX.revision}: revisione`,
  revisionBlock: (index: number, total: number) => `${PHASE_PREFIX.revision}: revisione (sezione ${index}/${total})`,
  revisionParallel: (completed: number, total: number) => `${PHASE_PREFIX.revision}: revisione (${completed}/${total} completate)`,
  revisionRetryBlock: (index: number, total: number) => `${PHASE_PREFIX.revision}: retry revisione (sezione ${index}/${total})`,
  revisionRetryMissing: (total: number) => `${PHASE_PREFIX.revision}: retry sezioni mancanti (1/${total})`,
  export: () => `${PHASE_PREFIX.export} HTML`,
  completed: () => 'Fase: completato',
  serverBusy: (waitSeconds: number, attempt: number, maxAttempts: number) =>
    `${NOTICE_PREFIX.serverBusy} — riprovo tra ${waitSeconds}s (tentativo ${attempt}/${maxAttempts})`,
  rateLimit: (waitSeconds: number) => `⏳ ${NOTICE_PREFIX.rateLimit}: attesa ${waitSeconds}s prima della sonda...`,
  offline: () => `${NOTICE_PREFIX.offline} — verifica rete in corso (riprovo ogni 10s)...`,
  genericRetry: (empty: boolean, waitSeconds: number, attempt: number, maxAttempts: number) =>
    `${empty ? NOTICE_PREFIX.emptyResponse : NOTICE_PREFIX.temporaryError} — riprovo tra ${waitSeconds}s (tentativo ${attempt}/${maxAttempts})`,
  invalidOutput: (chunkIndex: number) => `${NOTICE_PREFIX.invalidOutput} nel blocco ${chunkIndex} — rigenero il blocco`,
};

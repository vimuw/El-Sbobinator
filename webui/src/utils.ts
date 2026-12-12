import { PROFILE_DEFAULT_MODEL, PROFILE_MODEL_OPTIONS } from './generationProfile';

export const GEMINI_KEY_PATTERN = /^(AIza[0-9A-Za-z_-]{20,}|AQ\.[0-9A-Za-z_-]{20,})$/;

/** Normalise a session directory path so that Windows backslashes, trailing
 * slashes and letter-case differences are ignored when comparing paths.
 *
 * NOTE: `.toLowerCase()` is applied unconditionally on every platform.
 * This is safe for the current Windows-only target (NTFS is case-insensitive),
 * but would need revisiting if the app is ported to a case-sensitive filesystem
 * (Linux/macOS) where two paths that differ only in case are distinct. */
export function normalizeSessionPath(path?: string): string {
  return String(path || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
export const LOST_FILE_MESSAGE = 'Il browser non riesce più a leggere il file audio: è stato spostato, rinominato o modificato dopo averlo scelto. Rimuovilo dalla coda e aggiungilo di nuovo.';
// Also covers a damaged or incomplete file (an interrupted recording: M4A without its index): the
// chunker cannot tell it from another format, so the text names both ways out.
export const UNSUPPORTED_FORMAT_MESSAGE = 'Audio non leggibile: in questo file non c’è audio MP3 o AAC (anche dentro un M4A o MP4) che la versione web riesca a leggere, qualunque sia l’estensione. Se il file si ascolta con un altro programma, convertilo in MP3 o M4A e aggiungilo di nuovo alla coda; se non si apre nemmeno lì, la registrazione è probabilmente incompleta o danneggiata.';
export const STORAGE_FULL_MESSAGE = 'Spazio del browser esaurito: libera spazio (o elimina sbobine vecchie) e riprendi.';

const _ERROR_MAP: Record<string, string> = {
  phase1_all_models_unavailable: 'Nessun modello disponibile durante la trascrizione. Sessione salvata: clicca Riprendi per continuare.',
  phase1_degenerate_output: 'Trascrizione interrotta: testo non valido anche dopo il retry automatico.',
  quota_daily_limit_phase1: 'Quota API giornaliera esaurita — riprova domani, oppure aggiungi una chiave di riserva nelle impostazioni.',
  quota_daily_limit_phase2: 'Quota API esaurita durante la revisione — riprova domani, oppure aggiungi una chiave di riserva nelle impostazioni.',
  bad_request_phase1: 'Richiesta non valida durante la trascrizione (errore 400).',
  autosave_failed: 'Errore critico: salvataggio sessione fallito ripetutamente. Disco pieno o directory non scrivibile?',
  session_collision: 'Questo file sembra corrispondere a una sbobina già completata ma con contenuto diverso. Apri Impostazioni → Sessioni per risolvere.',
  regenerate_prompt_timeout: 'Nessuna scelta ricevuta sulla ripresa entro 120 secondi. Sessione salvata: clicca Riprendi per continuare.',
  html_export_failed: 'Errore durante il salvataggio del file di output.',
  html_export_missing: 'File di output non trovato dopo il salvataggio.',
  processing_failed: 'Elaborazione non completata.',
  api_key_mancante: 'API key mancante o non valida.',
  revision_failed_blocks: 'Alcuni blocchi sono stati inclusi non revisionati.',
  lost_file: LOST_FILE_MESSAGE,
  unsupported_format: UNSUPPORTED_FORMAT_MESSAGE,
  storage_full: STORAGE_FULL_MESSAGE,
  file_mismatch: 'Questo file non corrisponde alla sessione salvata: rimuovilo dalla coda e aggiungilo di nuovo.',
};

const _RESUMABLE_ERRORS = new Set([
  'quota_daily_limit_phase1',
  'quota_daily_limit_phase2',
  'regenerate_prompt_timeout',
  'phase1_all_models_unavailable',
]);

function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

export function isQuotaError(raw: string | undefined): boolean {
  if (!raw) return false;
  const r = raw.trim();
  return r === 'quota_daily_limit_phase1' || r === 'quota_daily_limit_phase2';
}

export function isResumableError(raw: string | undefined): boolean {
  if (!raw) return false;
  const r = raw.trim();
  return _RESUMABLE_ERRORS.has(r);
}

export function isPausedError(raw: string | undefined, detail?: string): boolean {
  if (!raw) return false;
  const r = raw.trim();
  const d = String(detail || '').trim();
  return r === 'regenerate_prompt_timeout' || d === 'api_key_prompt_timeout';
}

const _NETWORK_ERROR_PATTERNS = [
  'getaddrinfo',
  'connecterror',
  'connection refused',
  'connection reset',
  'connection aborted',
  'network is unreachable',
  'network unreachable',
  'connessione assente',
  'connessione di rete non disponibile',
  'nessuna connessione a internet',
  'name or service not known',
  'temporary failure in name resolution',
  'enotfound',
  'econnrefused',
  'errno 11001',
  'errno 10051',
  'errno 10054',
  'errno 10060',
  'errno 10061',
];

export function isNetworkError(detail?: string): boolean {
  if (!detail) return false;
  const d = detail.toLowerCase();
  return _NETWORK_ERROR_PATTERNS.some(marker => d.includes(marker));
}

// A per-minute quota that outlasted the wait for Google's retry delay: the web host's pause detail
// (webRun's failurePayload), matched by errorLabel and RunOutcomeBanner.
export const MINUTE_QUOTA_PAUSE_DETAIL = 'Limite di richieste al minuto di Gemini ancora attivo dopo l’attesa.';
// Every attempt timed out (our request timeout or Gemini's deadline): the pause detail for a
// breaker that is not a busy server, matched by RunOutcomeBanner.
export const TIMEOUT_PAUSE_DETAIL = 'Gemini non ha risposto in tempo, anche dopo vari tentativi.';

// Why a circuit_breaker_paused run stopped, read from the pause detail above (anything else is a
// busy server): the banner and the pause notification word it the same way.
export type BreakerPauseCause = 'minute' | 'timeout' | 'busy';

export function breakerPauseCause(detail?: string): BreakerPauseCause {
  const d = detail ?? '';
  if (d.includes(MINUTE_QUOTA_PAUSE_DETAIL)) return 'minute';
  if (d.includes(TIMEOUT_PAUSE_DETAIL)) return 'timeout';
  return 'busy';
}

export const BREAKER_PAUSE_REASON: Record<BreakerPauseCause, string> = {
  minute: 'Gemini rifiuta altre richieste per il limite al minuto della chiave, anche dopo l’attesa.',
  timeout: 'Gemini non ha risposto in tempo dopo 4 tentativi.',
  busy: 'I server di Google non hanno risposto dopo 4 tentativi.',
};

// When to resume, with no clock time: nothing tells when Google recovers from an overload,
// while the per-minute limit clears in a minute.
export const BREAKER_RETRY_WHEN: Record<BreakerPauseCause, string> = {
  minute: 'tra un minuto',
  timeout: 'tra qualche minuto',
  busy: 'più tardi',
};

export function errorLabel(raw: string | undefined, detail?: string): string {
  if (!raw) return 'Elaborazione non completata.';
  const r = raw.trim();
  const d = String(detail || '').trim();
  if (r === 'offline' || (r === 'processing_failed' && isNetworkError(d))) {
    return 'Nessuna connessione a Internet rilevata. Verifica la tua connessione di rete e riprova.';
  }
  if ((r === 'quota_daily_limit_phase1' || r === 'quota_daily_limit_phase2') && d === 'api_key_prompt_timeout') {
    return 'Attesa chiave API scaduta. Sessione salvata — riprendi quando vuoi.';
  }
  if (r === 'bad_request_phase1') {
    // Any permanent HTTP error (400, 403…): its detail starts with the status, or the console's
    // short reason names it ("errore 403").
    const status = /^(?:\w*Error:\s*)?(\d{3})\b/.exec(d)?.[1] ?? /\berrore (\d{3})\b/.exec(d)?.[1];
    if (status) return `Richiesta non valida durante la trascrizione (errore ${status}).`;
  }
  if (r === 'file_mismatch' && d) {
    return d.replace(/^FileMismatchError:\s*/i, '').trim() || _ERROR_MAP.file_mismatch;
  }
  if (r in _ERROR_MAP) return _ERROR_MAP[r];
  if (r.startsWith('phase1_chunk_failed_')) {
    const chunkNum = r.replace('phase1_chunk_failed_', '');
    if (isNetworkError(d)) {
      return `Errore di connessione al blocco ${chunkNum}: impossibile raggiungere i server Google. Verifica la connessione a Internet e clicca Riprendi.`;
    }
    const cleanD = d.replace(/CircuitBreakerExhaustedError:\s*/gi, '').replace(/RuntimeError:\s*/gi, '').trim();
    // One request and one more after Google's retry delay, not 4 attempts: a pause, not an error.
    if (cleanD.includes(MINUTE_QUOTA_PAUSE_DETAIL)) {
      return `Blocco ${chunkNum} in pausa. ${sentence(cleanD)} Clicca Riprendi per continuare dal blocco ${chunkNum}.`;
    }
    const detailText = cleanD ? ` Dettaglio: ${sentence(cleanD)}` : '';
    return `Errore al blocco ${chunkNum} dopo 4 tentativi.${detailText} Clicca Riprendi per continuare dal blocco ${chunkNum}.`;
  }
  return r;
}

// Italian decimal comma: "2,5 MB".
export const formatSize = (bytes: number): string => {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1).replace('.', ',')} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
};

export const formatRelativeTime = (timestampMs: number): string => {
  const diffMs = Date.now() - timestampMs;
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return 'adesso';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} minut${diffMin === 1 ? 'o' : 'i'} fa`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `${diffH} or${diffH === 1 ? 'a' : 'e'} fa`;
  const diffDays = Math.floor(diffH / 24);
  if (diffDays === 1) return 'ieri';
  if (diffDays < 7) return `${diffDays} giorni fa`;
  return new Date(timestampMs).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });
};

export function shortModelName(model: string): string {
  if (!model) return '';
  return model.replace(/^models\//, '').replace(/^gemini-/, '').trim() || model;
}

export const formatDuration = (seconds: number, fallback = ''): string => {
  if (!seconds) return fallback;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s.toString().padStart(2, '0')}s`;
  return `${s}s`;
};

/**
 * A stretch of lecture in whole minutes, for the processing banner: "45 min", "1h", "2h 10m".
 * Anything started counts as a minute, so a short file is not "0 min".
 */
export function formatLectureMinutes(seconds: number): string {
  const minutes = seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : 0;
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem === 0 ? `${hours}h` : `${hours}h ${rem}m`;
}

export function calculateOptimalDimensions(
  width: number,
  height: number,
  maxWidth = 1600,
  maxHeight = 1600
): { width: number; height: number } {
  if (width <= 0 || height <= 0) {
    return { width: Math.max(1, width), height: Math.max(1, height) };
  }
  if (width <= maxWidth && height <= maxHeight) {
    return { width, height };
  }
  const ratio = Math.min(maxWidth / width, maxHeight / height);
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  };
}

export const DEFAULT_MODEL = PROFILE_DEFAULT_MODEL;

export const MODEL_ORDER: string[] = PROFILE_MODEL_OPTIONS.map(option => option.id);

const LEGACY_MODEL_DISPLAY_NAMES: Record<string, string> = {
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'gemini-3.5-flash': 'Gemini 3.5 Flash',
  'gemini-3.7-flash': 'Gemini 3.7 Flash',
  'gemini-3.8-flash': 'Gemini 3.8 Flash',
};

export const MODEL_DISPLAY_NAMES: Record<string, string> = {
  ...LEGACY_MODEL_DISPLAY_NAMES,
  ...Object.fromEntries(PROFILE_MODEL_OPTIONS.map(option => [option.id, option.label])),
};

export function getModelDisplayName(modelId: string): string {
  const cleaned = (modelId || '').trim();
  return MODEL_DISPLAY_NAMES[cleaned] || cleaned;
}

export function sortModelsByVersion<T extends { id?: string } | string>(models: T[]): T[] {
  const getVersionKey = (item: T): string => {
    const id = typeof item === 'string' ? item : item.id || '';
    return id.toLowerCase().trim();
  };

  return [...models].sort((a, b) => {
    const keyA = getVersionKey(a);
    const keyB = getVersionKey(b);
    const idxA = MODEL_ORDER.indexOf(keyA);
    const idxB = MODEL_ORDER.indexOf(keyB);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return keyA.localeCompare(keyB, undefined, { numeric: true });
  });
}

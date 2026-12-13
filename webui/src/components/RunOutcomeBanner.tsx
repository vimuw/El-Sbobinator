import type React from 'react';
import { CircleAlert, FileX, HardDrive, KeyRound, Pause, ServerCrash, TimerOff, TriangleAlert, WifiOff, X } from 'lucide-react';
import type { RunOutcome } from '../appState';
import { isKeyProblemMessage } from '../keyProblemMessages';
import { BREAKER_PAUSE_REASON, BREAKER_RETRY_WHEN, breakerPauseCause, errorLabel, isNetworkError, isQuotaError } from '../utils';
import { MascotSvg, type MascotMood } from './MascotSvg';

// What the last batch left for the user to do, in the place the processing banner had: a file
// stopped (paused or failed) or finished with warnings. Notifications keep the history; this says
// what is true now. The banner is text only: an action that solves it is a link inside the
// sentence that names it, and resuming is the queue's own button, just under the banner.

export interface RunOutcomeActions {
  onRemove: (fileId: string) => void;
  onOpenSettings: () => void;
  onOpenStorage: () => void;
  onOpenSbobina: (htmlPath: string, title: string, sessionDir?: string) => void;
  onReviseSections: (sessionDir: string, fileId: string) => void;
  onDismiss: () => void;
}

interface OutcomeView {
  tone: 'warning' | 'error';
  mascotMood: MascotMood;
  icon: React.ReactElement;
  title: string;
  message: React.ReactNode;
  /** A sentence under the warnings. */
  footer?: React.ReactNode;
}

const ICON = 'h-3.5 w-3.5';

// Kept in sync with the error texts of webRun.failurePayload (key problems: keyProblemMessages).
const LOST_FILE = /^Il browser non riesce più a leggere il file audio/;
const OTHER_FILE = /non è lo stesso audio/;
const UNSUPPORTED_FORMAT = /^Audio non leggibile/;
const STORAGE_FULL = /^Spazio del browser esaurito/;

function InlineAction({ label, run }: { label: string; run: () => void }) {
  return <button type="button" className="run-outcome-link" onClick={run}>{label}</button>;
}

/**
 * The text with the first of `phrases` it contains turned into a link to `run`. A text that names
 * none of them (a host's own wording) gets the link as a sentence of its own, `fallback`.
 */
function withAction(text: string, phrases: readonly string[], run: () => void, fallback: string): React.ReactNode {
  for (const phrase of phrases) {
    const at = text.indexOf(phrase);
    if (at >= 0) return <>{text.slice(0, at)}<InlineAction label={phrase} run={run} />{text.slice(at + phrase.length)}</>;
  }
  return <>{text} <InlineAction label={fallback} run={run} />.</>;
}

function failedChunk(error?: string): string | null {
  return error?.match(/^phase1_chunk_failed_(\d+)$/)?.[1] ?? null;
}

function describeOutcome(outcome: RunOutcome, actions: RunOutcomeActions, canRevise: boolean): OutcomeView {
  if (outcome.kind === 'warning') {
    const blocks = outcome.revisionFailedBlocks ?? [];
    const { htmlPath, sessionDir } = outcome;
    const sections = blocks.length === 1 ? `la sezione ${blocks[0]}` : `le ${blocks.length} sezioni`;
    return {
      tone: 'warning',
      mascotMood: 'alert-warning',
      icon: <TriangleAlert className={ICON} />,
      title: 'Sbobina pronta, con avvisi',
      message: htmlPath
        ? withAction(
          'Il testo è salvato: apri la sbobina e, prima di studiarla, controlla questi punti:',
          ['apri la sbobina'], () => actions.onOpenSbobina(htmlPath, outcome.fileName, sessionDir), 'Apri la sbobina',
        )
        : 'Il testo è salvato. Prima di studiarlo controlla questi punti:',
      // A new request to Gemini on the key's quota, so the link says who does the revision.
      footer: blocks.length && sessionDir && canRevise
        ? <>Se vuoi, <InlineAction label={`rivedi con Gemini ${sections}`} run={() => actions.onReviseSections(sessionDir, outcome.fileId)} /> senza revisione.</>
        : undefined,
    };
  }

  const label = errorLabel(outcome.error, outcome.errorDetail);
  if (outcome.retryReason === 'circuit_breaker_paused') {
    const cause = outcome.pauseCause ?? breakerPauseCause(outcome.errorDetail);
    const hasProgress = outcome.hasProgress ?? Boolean(outcome.errorDetail?.includes('Progressi salvati'));
    // Stopped on block 1 of phase 1 nothing was transcribed yet.
    const retry = `${hasProgress ? 'I blocchi già fatti sono salvati: riprova' : 'Riprova'} ${BREAKER_RETRY_WHEN[cause]}.`;
    const message = `${BREAKER_PAUSE_REASON[cause]} ${retry}`;
    // The free tier's per-minute limit, still on after the wait Google asked for: not an overload.
    if (cause === 'minute') {
      return { tone: 'warning', mascotMood: 'waiting', icon: <Pause className={ICON} />, title: 'Sbobina in pausa: limite di richieste al minuto', message };
    }
    // Every attempt timed out: Gemini did not answer in time, which is not an overloaded server.
    if (cause === 'timeout') {
      return { tone: 'warning', mascotMood: 'waiting', icon: <TimerOff className={ICON} />, title: 'Sbobina in pausa: Gemini non risponde in tempo', message };
    }
    return { tone: 'warning', mascotMood: 'waiting', icon: <ServerCrash className={ICON} />, title: 'Sbobina in pausa: Gemini è sovraccarico', message };
  }
  // Before the generic pause: with no new key typed in time the run pauses ("Attesa chiave API
  // scaduta"), but what the user has to know is that every key ran out for today.
  if (isQuotaError(outcome.error)) {
    return {
      tone: 'warning',
      mascotMood: 'waiting',
      icon: <KeyRound className={ICON} />,
      title: 'Quota giornaliera esaurita',
      message: withAction(
        'La quota di oggi è esaurita su tutte le chiavi. I progressi sono salvati: riprendi domani dopo le 09:00, oppure aggiungi una chiave di riserva.',
        ['aggiungi una chiave di riserva'], actions.onOpenSettings, 'Aggiungi una chiave di riserva',
      ),
    };
  }
  if (outcome.kind === 'paused') {
    return { tone: 'warning', mascotMood: 'waiting', icon: <Pause className={ICON} />, title: 'Sbobina in pausa', message: label };
  }
  const error = outcome.error ?? '';
  if (isKeyProblemMessage(error)) {
    return {
      tone: 'error',
      mascotMood: 'alert-error',
      icon: <KeyRound className={ICON} />,
      title: 'Chiave API da controllare',
      message: withAction(label, ['Impostazioni → Chiave API', 'impostazioni'], actions.onOpenSettings, 'Apri le impostazioni'),
    };
  }
  // Retrying cannot help: the queue holds a file the browser cannot read or cut, or a different audio.
  const isLostFile = error === 'lost_file' || LOST_FILE.test(error);
  const isUnsupportedFormat = error === 'unsupported_format' || UNSUPPORTED_FORMAT.test(error);
  const isFileMismatch = error === 'file_mismatch' || OTHER_FILE.test(error);
  if (isLostFile || isFileMismatch || isUnsupportedFormat) {
    return {
      tone: 'error',
      mascotMood: 'alert-error',
      icon: <FileX className={ICON} />,
      title: isLostFile ? 'File audio non più leggibile' : isUnsupportedFormat ? 'Audio non leggibile' : 'Non è lo stesso file audio',
      message: withAction(label, ['Rimuovilo dalla coda'], () => actions.onRemove(outcome.fileId), 'Rimuovilo dalla coda'),
    };
  }
  if (error === 'storage_full' || STORAGE_FULL.test(error)) {
    return {
      tone: 'error',
      mascotMood: 'alert-error',
      icon: <HardDrive className={ICON} />,
      title: 'Spazio del browser esaurito',
      message: withAction(
        'Il browser non ha più spazio per salvare la sbobina. Libera spazio in Archiviazione, eliminando le sbobine che non ti servono o facendo un backup, poi riprendi: i blocchi già fatti sono salvati.',
        ['Archiviazione'], actions.onOpenStorage, 'Apri Archiviazione',
      ),
    };
  }
  if (error === 'processing_failed' && isNetworkError(outcome.errorDetail)) {
    return { tone: 'warning', mascotMood: 'waiting', icon: <WifiOff className={ICON} />, title: 'Connessione persa', message: label };
  }
  const chunk = failedChunk(outcome.error);
  if (chunk) {
    return { tone: 'error', mascotMood: 'alert-error', icon: <CircleAlert className={ICON} />, title: `Sbobina interrotta al blocco ${chunk}`, message: label };
  }
  if (error === 'phase1_degenerate_output') {
    return { tone: 'error', mascotMood: 'alert-error', icon: <CircleAlert className={ICON} />, title: 'Testo non valido da Gemini', message: label };
  }
  if (error === 'bad_request_phase1') {
    return { tone: 'error', mascotMood: 'alert-error', icon: <CircleAlert className={ICON} />, title: 'Richiesta rifiutata da Gemini', message: label };
  }
  return { tone: 'error', mascotMood: 'alert-error', icon: <CircleAlert className={ICON} />, title: 'Sbobina non completata', message: label };
}

export function RunOutcomeBanner({ outcome, actions, canRevise }: { outcome: RunOutcome; actions: RunOutcomeActions; canRevise: boolean }) {
  const view = describeOutcome(outcome, actions, canRevise);
  const warnings = outcome.warnings.map(warning => warning.message);
  const blocks = outcome.revisionFailedBlocks ?? [];
  // Older hosts send unrevised sections only in fileDone, without the banner warning.
  if (outcome.kind === 'warning' && blocks.length && !outcome.warnings.some(warning => warning.code === 'unrevised_blocks')) {
    warnings.push(blocks.length === 1 ? `1 sezione inclusa senza revisione (sezione ${blocks[0]})` : `${blocks.length} sezioni incluse senza revisione (sezioni ${blocks.join(', ')})`);
  }
  return (
    <section
      role={view.tone === 'error' ? 'alert' : 'status'}
      aria-labelledby="run-outcome-title"
      data-testid="run-outcome-banner"
      data-kind={outcome.kind}
      className={`run-outcome is-${view.tone}`}
    >
      <span className="run-outcome-mascot" data-testid="run-outcome-mascot" data-mood={view.mascotMood} aria-hidden="true">
        <span className="run-outcome-mascot-disc">
          <MascotSvg mood={view.mascotMood} ariaHidden />
        </span>
        <span className="run-outcome-icon">{view.icon}</span>
      </span>
      <div className="run-outcome-body">
        <h2 id="run-outcome-title" className="run-outcome-title">{view.title}</h2>
        {outcome.fileName && <p className="run-outcome-file" title={outcome.fileName}>{outcome.fileName}</p>}
        <p className="run-outcome-message">{view.message}</p>
        {warnings.length > 0 && (
          <ul className="run-outcome-warnings" aria-label="Avvisi">
            {warnings.map(message => <li key={message}>{message}</li>)}
          </ul>
        )}
        {view.footer && <p className="run-outcome-message">{view.footer}</p>}
      </div>
      <button
        type="button"
        aria-label="Chiudi avviso"
        title="Chiudi avviso"
        className="icon-button compact-icon-button touch-hit run-outcome-close"
        onClick={actions.onDismiss}
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </section>
  );
}

import { memo, useEffect, useId, useRef, useState } from 'react';
import type React from 'react';
import { AnimatePresence, motion, useSpring, useTransform } from 'motion/react';
import { DURATION, EASE_OUT, enterTransition, exitTransition, staggerContainer, staggerItem } from '../motion';
import {
  AudioLines,
  Bot,
  CircleCheck,
  Files,
  Hourglass,
  Layers,
  Loader,
  MessageSquareOff,
  Pause,
  RefreshCw,
  ServerCrash,
  Square,
  Timer,
  TriangleAlert,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { formatLectureMinutes, shortModelName } from '../utils';
import type { AppStatus, ProcessingWarning, WorkCounts } from '../appState';
import { MascotSvg, type MascotMood, type MascotProp } from './MascotSvg';
import { TooltipGroupProvider, useTooltipGroup } from './TooltipGroup';
import {
  COMPLETED_PHASE,
  NOTICE_PREFIX,
  PHASE_PREFIX,
  PROGRESS_SPAN,
  getPhaseStage,
  isRevisionRetryPhase,
  parseAttempt,
  parseChunkIndex,
  parseRevisionIndex,
  parseWaitSecs,
  phaseText,
} from '../phaseLabels';

interface ProcessingStatusBannerProps {
  appState: AppStatus;
  currentPhase: string;
  currentModel: string;
  activeProgress: number;
  workDone: WorkCounts;
  workTotals: WorkCounts;
  currentFileIndex: number;
  currentBatchTotal: number;
  currentFileName?: string;
  startedAt?: number;
  // Lasting problems of this run; unlike notices they stay until the next file starts.
  warnings?: ProcessingWarning[];
  // Stopping lives with the run it stops.
  onStop?: () => void;
}

type PhaseInfo = {
  title: string;
  kind: 'normal' | 'cancel' | 'success';
  // Initial prep and unrecognised phases have no concrete step yet, so they skip the pulsing ring.
  indeterminate?: boolean;
};

// A problem the pipeline is recovering from. "wait" pauses the run; "retrying" redoes work right away.
type ProcessingNotice = {
  kind: 'wait' | 'retrying';
  icon: React.ReactElement;
  label: string;
  waitSecs: number | null;
  attempt: { current: number; total: number } | null;
  // What resumes when the countdown ends, or a fixed detail when there is no countdown.
  resumeLabel: string;
  detail?: string;
};

type StepState = 'done' | 'active' | 'pending';
// Cutting the audio lasts under a second on the web, so it has no step of its own: until the first
// block it counts as preparation, with every step still pending.
type StepKey = 'trascrizione' | 'revisione';
type StepperState = Record<StepKey, StepState> | null;
type WorkKind = 'chunks' | 'macro';

const STEP_TOOLTIPS: Record<StepKey, string> = {
  trascrizione: 'Invia i blocchi audio a Gemini uno alla volta e trascrive la lezione.',
  revisione: 'Elimina ripetizioni e sovrapposizioni tra blocchi e rifinisce la sbobina sezione per sezione.',
};

const ICON_CLASS = 'h-7 w-7';
const TITLE_CHECK_CLASS = 'h-5 w-5 shrink-0';
const NOTICE_ICON_CLASS = 'h-4 w-4';

function getPhaseInfo(appState: AppStatus, currentPhase: string): PhaseInfo {
  if (appState === 'canceling') {
    return { title: 'Interruzione in corso...', kind: 'cancel' };
  }

  const phase = currentPhase.trim();

  if (!phase) {
    return { title: 'Preparazione...', kind: 'normal', indeterminate: true };
  }
  if (phase === COMPLETED_PHASE) {
    return { title: 'Sbobinatura completata!', kind: 'success' };
  }
  switch (getPhaseStage(phase)) {
    case 'analysis':
      return { title: 'Controllo file e sessione', kind: 'normal' };
    case 'preconversion':
      return { title: 'Divisione audio in blocchi', kind: 'normal' };
    case 'transcription':
      return { title: 'Trascrizione dei blocchi audio', kind: 'normal' };
    case 'revision':
      return {
        title: isRevisionRetryPhase(phase) ? 'Revisione delle sezioni mancanti' : 'Revisione della sbobina',
        kind: 'normal',
      };
    case 'export':
      return { title: 'Esportazione della sbobina', kind: 'normal' };
    default:
      break;
  }

  return { title: 'Elaborazione in corso', kind: 'normal', indeterminate: true };
}

// The pipeline reports recoverable problems as phase messages (see web/pipeline/retry.ts and phaseLabels.ts).
// The console keeps the technical details; the banner says what is happening in plain words.
function getProcessingNotice(currentPhase: string): ProcessingNotice | null {
  const phase = currentPhase.trim();
  const waitSecs = parseWaitSecs(phase);
  const attempt = parseAttempt(phase);

  if (phase.startsWith(NOTICE_PREFIX.serverBusy)) {
    return {
      kind: 'wait',
      icon: <ServerCrash className={NOTICE_ICON_CLASS} />,
      label: 'Server Gemini sovraccarico',
      waitSecs,
      attempt,
      resumeLabel: 'nuovo tentativo',
    };
  }
  if (phase.includes(NOTICE_PREFIX.rateLimit)) {
    return {
      kind: 'wait',
      icon: <Pause className={NOTICE_ICON_CLASS} />,
      label: 'Limite di richieste al minuto raggiunto',
      waitSecs,
      attempt,
      resumeLabel: 'ripresa',
    };
  }
  if (phase.startsWith(NOTICE_PREFIX.offline)) {
    return {
      kind: 'wait',
      icon: <WifiOff className={NOTICE_ICON_CLASS} />,
      label: 'Connessione internet assente',
      waitSecs: null,
      attempt: null,
      resumeLabel: 'ripresa',
      detail: 'riprendo appena torna la rete',
    };
  }
  if (phase.startsWith(NOTICE_PREFIX.emptyResponse)) {
    return {
      kind: 'wait',
      icon: <MessageSquareOff className={NOTICE_ICON_CLASS} />,
      label: 'Gemini ha restituito una risposta vuota',
      waitSecs,
      attempt,
      resumeLabel: 'nuovo tentativo',
    };
  }
  if (phase.startsWith(NOTICE_PREFIX.temporaryError)) {
    return {
      kind: 'wait',
      icon: <TriangleAlert className={NOTICE_ICON_CLASS} />,
      label: 'Errore temporaneo di Gemini',
      waitSecs,
      attempt,
      resumeLabel: 'nuovo tentativo',
    };
  }
  if (phase.startsWith(NOTICE_PREFIX.invalidOutput)) {
    return {
      kind: 'retrying',
      icon: <RefreshCw className={NOTICE_ICON_CLASS} />,
      label: phase.split(' — ')[0],
      waitSecs: null,
      attempt: null,
      resumeLabel: 'nuovo tentativo',
      detail: 'rigenero il blocco',
    };
  }
  return null;
}

// The success check draws itself once instead of popping in.
function DrawnCheck() {
  return (
    <svg className={TITLE_CHECK_CLASS} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-testid="drawn-check">
      <motion.circle cx="12" cy="12" r="10" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={enterTransition(DURATION.slow * 1.5)} />
      <motion.path d="m9 12 2 2 4-4" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={enterTransition(DURATION.slow, DURATION.slow)} />
    </svg>
  );
}

const formatPercent = (latest: number) => `${Math.round(Math.min(100, Math.max(0, latest)))}%`;

// Percent counts up smoothly instead of jumping; snaps straight to 100% on completion flash.
function ProgressNumber({ value, snap = false }: { value: number; snap?: boolean }) {
  const spring = useSpring(value, { stiffness: 90, damping: 30 });
  const text = useTransform(spring, formatPercent);
  useEffect(() => {
    if (snap && typeof spring.jump === 'function') spring.jump(value);
    else spring.set(value);
  }, [spring, value, snap]);
  return <motion.span>{text}</motion.span>;
}

// Shown quietly under 100% once the file is done; active steps keep the hero clean and put
// their live unit (minutes transcribed or section number) in the details row instead.
function getCompletionCaption(kind: PhaseInfo['kind'], workTotals: WorkCounts): string | null {
  if (kind !== 'success' || !workTotals.audioSec) return null;
  return `${formatLectureMinutes(workTotals.audioSec)} di lezione sbobinati`;
}

// Counts down from the moment the notice arrived; the row is keyed by message, so each retry restarts it.
function useCountdown(totalSecs: number | null): number | null {
  const [shownAt] = useState(() => Date.now());
  const [now, setNow] = useState(shownAt);
  useEffect(() => {
    if (totalSecs === null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [totalSecs]);
  if (totalSecs === null) return null;
  return Math.max(0, totalSecs - Math.floor((now - shownAt) / 1000));
}

function NoticeRow({ notice }: { notice: ProcessingNotice }) {
  const remaining = useCountdown(notice.waitSecs);
  let detail = notice.detail ?? '';
  if (remaining !== null) {
    detail = remaining > 0 ? `${notice.resumeLabel} tra ${remaining}s` : `${notice.resumeLabel} in corso…`;
  }
  if (notice.attempt) {
    detail += ` · tentativo ${notice.attempt.current} di ${notice.attempt.total}`;
  }

  return (
    <div className="processing-notice" data-testid="processing-notice" data-notice-kind={notice.kind}>
      <span className="flex shrink-0" aria-hidden="true">{notice.icon}</span>
      <span className="min-w-0 truncate">
        <span role="status" className="font-medium">{notice.label}</span>
        {detail && <span className="processing-notice-detail tabular-nums"> — {detail}</span>}
      </span>
    </div>
  );
}

// A block or section normally takes about a minute; past this one Google's servers are almost
// certainly overloaded, and the student deserves to know why nothing moves.
export const SLOW_BLOCK_SECS = 180;

// The block under way and when it started. It lives outside the banner, so leaving the page and
// coming back does not restart the count; the run's start in the key keeps a new run from inheriting it.
let blockClock: { key: string; since: number } | null = null;

// Seconds since the block named by key started. Retries keep the same step text, so they keep the count.
function useBlockElapsedSecs(key: string | null): number {
  const [reading, setReading] = useState<{ key: string; elapsedSecs: number } | null>(null);
  useEffect(() => {
    if (!key) return;
    if (blockClock?.key !== key) blockClock = { key, since: Date.now() };
    const { since } = blockClock;
    const id = setInterval(() => setReading({ key, elapsedSecs: Math.floor((Date.now() - since) / 1000) }), 1000);
    return () => clearInterval(id);
  }, [key]);
  return key && reading?.key === key ? reading.elapsedSecs : 0;
}

function SlowBlockNotice({ unit, elapsedSecs }: { unit: 'blocco' | 'sezione'; elapsedSecs: number }) {
  return (
    <div className="processing-notice" data-testid="processing-notice" data-notice-kind="slow">
      <span className="flex shrink-0" aria-hidden="true"><Hourglass className={NOTICE_ICON_CLASS} /></span>
      <span className="min-w-0">
        <span role="status" className="font-medium">
          {unit === 'blocco' ? 'Questo blocco' : 'Questa sezione'} sta richiedendo più del solito
        </span>
        <span className="processing-notice-detail tabular-nums"> — in corso da {Math.floor(elapsedSecs / 60)} min</span>
        <span className="processing-notice-body">
          Molto probabilmente i server di Google sono molto carichi in questo momento. Puoi aspettare:
          l'elaborazione continua da sola, ma potrebbe volerci parecchio. Oppure interrompi e riprova più tardi:
          il lavoro già fatto resta salvato.
        </span>
      </span>
    </div>
  );
}

function getStepperState(currentPhase: string): StepperState {
  const phase = currentPhase.trim();
  const stage = getPhaseStage(phase);
  // Show the steps while preparing too, so the banner keeps its height when the first block starts.
  if (!phase || stage === 'analysis' || stage === 'preconversion') {
    return { trascrizione: 'pending', revisione: 'pending' };
  }
  if (phase === COMPLETED_PHASE || stage === 'export') {
    return { trascrizione: 'done', revisione: 'done' };
  }
  if (stage === 'transcription') {
    return { trascrizione: 'active', revisione: 'pending' };
  }
  if (stage === 'revision') {
    return { trascrizione: 'done', revisione: 'active' };
  }
  return null;
}

function parseCurrentIndex(phase: string, stage: WorkKind): { current: number; total: number } | null {
  if (stage === 'chunks') return parseChunkIndex(phase);
  return parseRevisionIndex(phase);
}

function getActiveStepIndex(done: number, total: number): number {
  if (total <= 0) return 0;
  if (done >= total) return total;
  return Math.min(total, Math.max(1, done + 1));
}

function getProgressLabel(
  currentPhase: string,
  workDone: WorkCounts,
  workTotals: WorkCounts,
): { label: string; isMinutes: boolean } | null {
  const phase = currentPhase.trim();
  const stage = getPhaseStage(phase);

  if (stage === 'transcription' && workTotals.audioSec) {
    return {
      label: `${formatLectureMinutes(workDone.audioSec ?? 0)} / ${formatLectureMinutes(workTotals.audioSec)}`,
      isMinutes: true,
    };
  }

  const chunkInfo = parseCurrentIndex(phase, 'chunks');
  if (chunkInfo) return { label: `Blocco ${chunkInfo.current} di ${chunkInfo.total}`, isMinutes: false };
  if (stage === 'transcription' && workTotals.chunks > 0) {
    return { label: `Blocco ${getActiveStepIndex(workDone.chunks, workTotals.chunks)} di ${workTotals.chunks}`, isMinutes: false };
  }

  const macroInfo = parseCurrentIndex(phase, 'macro');
  const macroCurrentNum = macroInfo
    ? macroInfo.current
    : getActiveStepIndex(workDone.macro, workTotals.macro);
  const macroTotalNum = macroInfo ? macroInfo.total : workTotals.macro;

  if (stage === 'revision' && macroTotalNum > 0) {
    return { label: `Sezione ${macroCurrentNum} di ${macroTotalNum}`, isMinutes: false };
  }

  return null;
}

function inferStepPhase(
  workDone: { chunks: number; macro: number },
  workTotals: { chunks: number; macro: number },
): string {
  if (workTotals.chunks > 0 && workDone.chunks >= workTotals.chunks) return phaseText.revision();
  if (workTotals.chunks > 0) return `${PHASE_PREFIX.transcription}: trascrizione`;
  return '';
}

function formatElapsed(secs: number): string {
  if (secs < 60) return `${secs}s trascorsi`;
  const minutes = Math.floor(secs / 60);
  const remainingSeconds = secs % 60;
  if (minutes < 60) return `${minutes}m ${remainingSeconds < 10 ? '0' : ''}${remainingSeconds}s trascorsi`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${hours}h ${remainingMinutes}m trascorsi`;
}

// Each segment is as wide as its share of the run: transcription covers 0-70% (preparation
// included), revision 70-100% (export included).
const REVISION_FROM = PROGRESS_SPAN.revision[0] * 100;
const STEPS: Array<{ key: StepKey; label: string; span: [number, number] }> = [
  { key: 'trascrizione', label: 'Trascrizione', span: [0, REVISION_FROM] },
  { key: 'revisione', label: 'Revisione', span: [REVISION_FROM, 100] },
];

// A segment fills with the concrete unit of its step: minutes of lecture transcribed, then
// sections revised. Without those counts it follows the percent over its span.
function getActiveFraction(step: StepKey, [from, to]: [number, number], activeProgress: number, workDone: WorkCounts, workTotals: WorkCounts): number {
  if (step === 'trascrizione' && workTotals.audioSec) return (workDone.audioSec ?? 0) / workTotals.audioSec;
  if (step === 'revisione' && workTotals.macro > 0) return workDone.macro / workTotals.macro;
  return (activeProgress - from) / (to - from);
}

// The running segment uses the brand gradient and carries the sheen; finished ones are solid.
const ACTIVE_FILL = 'linear-gradient(90deg, var(--accent-gradient-start), var(--accent-gradient-end))';

// The bar fill and the percent share one overdamped spring, so they arrive together and never overshoot.
const FILL_SPRING = { type: 'spring', stiffness: 90, damping: 30 } as const;
// A finished step closes its fill in this fixed time; the next step starts filling only after it.
const HANDOFF_SECS = 0.45;

// A step that just finished draws its ring, then the tick, once its bar is full (as the success check does);
// steps already done when the banner mounts stay still. The check carries the accent; the label stays quiet.
function StepCheck({ draw, color }: { draw: boolean; color: string }) {
  if (!draw) return <CircleCheck className="h-3.5 w-3.5 shrink-0" style={{ color }} aria-hidden="true" data-testid="step-check" />;
  return (
    <motion.svg
      className="h-3.5 w-3.5 shrink-0"
      style={{ color }}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.25}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-testid="step-drawn-check"
      initial={{ scale: 0.5, opacity: 0 }}
      animate={{ scale: [0.5, 1.2, 1], opacity: 1 }}
      transition={{ duration: 0.5, ease: EASE_OUT, delay: HANDOFF_SECS, times: [0, 0.55, 1] }}
    >
      <motion.circle cx="12" cy="12" r="10" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={enterTransition(DURATION.slow * 1.5, HANDOFF_SECS)} />
      <motion.path d="m9 12 2 2 4-4" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={enterTransition(DURATION.slow, HANDOFF_SECS + DURATION.slow)} />
    </motion.svg>
  );
}

function StepLabel({ state, label, accentColor, tooltip, live = false, settled = false }: { state: StepState; label: string; accentColor: string; tooltip: string; live?: boolean; settled?: boolean }) {
  const id = useId();
  const group = useTooltipGroup();
  const [instant, setInstant] = useState(false);

  const handleEnter = () => {
    setInstant(group?.isWarm(id) ?? false);
    group?.open(id);
  };
  const handleLeave = () => {
    setInstant(group?.hasActivePeer(id) ?? false);
    group?.close(id);
  };

  useEffect(() => () => { group?.close(id); }, [group, id]);

  const color = state === 'active' ? accentColor : state === 'done' ? 'var(--text-secondary)' : 'var(--text-muted)';
  return (
    <span
      className="processing-step-label group relative inline-flex min-w-0"
      tabIndex={0}
      aria-label={`${label}. ${tooltip}`}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onFocus={handleEnter}
      onBlur={handleLeave}
    >
      <span className={`flex cursor-help items-center gap-1 truncate text-xs ${state === 'active' ? 'font-semibold' : 'font-medium'}`} style={{ color, transition: 'color var(--duration-base) var(--ease-out)' }}>
        {state === 'done' && <StepCheck draw={settled} color={accentColor} />}
        {state === 'active' && live && (
          <span className="relative mr-0.5 flex h-1.5 w-1.5 shrink-0" aria-hidden="true" data-testid="step-live-dot">
            <span className="processing-live-dot-halo absolute inset-0 rounded-full" style={{ background: accentColor }} />
            <span className="relative h-1.5 w-1.5 rounded-full" style={{ background: accentColor }} />
          </span>
        )}
        {label}
      </span>
      <span
        role="tooltip"
        className="pointer-events-none absolute left-1/2 top-full z-20 mt-2 w-48 -translate-x-1/2 translate-y-1 rounded-xl border px-3 py-2 text-left text-caption leading-snug opacity-0 transition-[opacity,transform] duration-[var(--duration-fast)] ease-[var(--ease-out)] group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100"
        style={{
          background: 'var(--bg-floating)',
          borderColor: 'var(--border-floating)',
          color: 'var(--text-secondary)',
          boxShadow: 'var(--shadow-floating)',
          transitionDuration: instant ? '0ms' : undefined,
        }}
      >
        {tooltip}
      </span>
    </span>
  );
}

export const ProcessingStatusBanner = memo(function ProcessingStatusBanner({
  appState,
  currentPhase,
  currentModel,
  activeProgress,
  workDone,
  workTotals,
  currentFileIndex,
  currentBatchTotal,
  currentFileName,
  startedAt,
  warnings = [],
  onStop,
}: ProcessingStatusBannerProps) {
  // While a problem is being handled, the banner keeps describing the step it interrupted.
  const phaseNotice = getProcessingNotice(currentPhase);
  const lastStepPhaseRef = useRef('');
  if (!phaseNotice) lastStepPhaseRef.current = currentPhase;
  // Mounted mid-problem (e.g. back from the archive), there is no remembered step: infer it from the counters.
  const stepPhase = phaseNotice
    ? lastStepPhaseRef.current || inferStepPhase(workDone, workTotals)
    : currentPhase;

  const { title, kind, indeterminate = false } = getPhaseInfo(appState, stepPhase);
  const stepStage = getPhaseStage(stepPhase.trim());
  const notice = kind === 'cancel' ? null : phaseNotice;
  const isWaiting = notice?.kind === 'wait';
  const isDimmed = kind === 'cancel' || isWaiting;

  // Unrecognised status messages keep the last steps on screen instead of shrinking the banner.
  const lastStepperRef = useRef<StepperState>(null);
  const stepperState = getStepperState(stepPhase) ?? lastStepperRef.current;
  lastStepperRef.current = stepperState;

  // The step that went from running to done during this banner's life gets a one-off settle.
  const stepperKey = stepperState ? STEPS.map(({ key }) => stepperState[key]).join() : '';
  const [seenStepper, setSeenStepper] = useState({ key: stepperKey, state: stepperState });
  const [settledStep, setSettledStep] = useState<StepKey | null>(null);
  // Until that step has filled up, the next one waits, so the fill never seems to jump ahead.
  const [handingOff, setHandingOff] = useState(false);
  if (seenStepper.key !== stepperKey) {
    const finished = STEPS.find(({ key }) => seenStepper.state?.[key] === 'active' && stepperState?.[key] === 'done');
    setSeenStepper({ key: stepperKey, state: stepperState });
    if (finished) {
      setSettledStep(finished.key);
      setHandingOff(true);
    }
  }
  useEffect(() => {
    if (!handingOff) return;
    const id = setTimeout(() => setHandingOff(false), HANDOFF_SECS * 1000);
    return () => clearTimeout(id);
  }, [handingOff, settledStep]);
  const settledIndex = STEPS.findIndex(({ key }) => key === settledStep);
  const waitingStep = handingOff && settledIndex >= 0 ? STEPS[settledIndex + 1]?.key ?? null : null;

  // The block or section under way, named by its step text; without a run start the count is this banner's own.
  const mountId = useId();
  const blockUnit = parseChunkIndex(stepPhase) ? 'blocco' : parseRevisionIndex(stepPhase) ? 'sezione' : null;
  const blockKey = appState === 'processing' && blockUnit ? `${startedAt ?? mountId}|${stepPhase.trim()}` : null;
  const blockElapsedSecs = useBlockElapsedSecs(blockKey);
  // A retry, a wait or a missing network already says what is going on: the slow notice waits for the silence.
  const isSlowBlock = kind === 'normal' && !notice && blockUnit !== null && blockElapsedSecs >= SLOW_BLOCK_SECS;

  const completionCaption = getCompletionCaption(kind, workTotals);
  const progressUnit = kind === 'normal' ? getProgressLabel(stepPhase, workDone, workTotals) : null;
  const progressValueDetail = completionCaption
    ?? (stepStage === 'transcription' && workTotals.audioSec
      ? `${formatLectureMinutes(workDone.audioSec ?? 0)} su ${formatLectureMinutes(workTotals.audioSec)} trascritti`
      : stepStage === 'revision' && progressUnit
        ? `${progressUnit.label} in revisione`
        : null);

  const [elapsedSecs, setElapsedSecs] = useState(0);

  useEffect(() => {
    if (!startedAt) return;
    const update = () => setElapsedSecs(Math.floor((Date.now() - startedAt) / 1000));
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [startedAt]);

  const accentColor = kind === 'cancel'
    ? 'var(--error-text)'
    : isWaiting
      ? 'var(--warning-text)'
      : kind === 'success'
        ? 'var(--success-text)'
        : 'var(--processing-text)';

  const accentSubtle = kind === 'cancel'
    ? 'var(--error-subtle)'
    : isWaiting
      ? 'var(--warning-subtle)'
      : kind === 'success'
        ? 'var(--success-subtle)'
        : 'var(--processing-bg)';

  // Where the run is (file, then block or section) comes first; model and time follow.
  const metaItems: Array<{ icon: React.ReactElement; label: string }> = [];
  if (currentBatchTotal > 1) {
    metaItems.push({ icon: <Files className="h-3.5 w-3.5" />, label: `File ${currentFileIndex + 1} di ${currentBatchTotal}` });
  }
  if (progressUnit) {
    metaItems.push({
      icon: progressUnit.isMinutes ? <AudioLines className="h-3.5 w-3.5" /> : <Layers className="h-3.5 w-3.5" />,
      label: progressUnit.label,
    });
  }
  if (currentModel && kind !== 'success') {
    metaItems.push({ icon: <Bot className="h-3.5 w-3.5" />, label: shortModelName(currentModel) });
  }
  if (startedAt && elapsedSecs > 0 && kind !== 'success') {
    metaItems.push({ icon: <Timer className="h-3.5 w-3.5" />, label: formatElapsed(elapsedSecs) });
  }

  const isStoppable = appState === 'processing' && kind !== 'success' && Boolean(onStop);
  // Live motion (ring, breathing halo, mascot animation, sheen) only while a step is really running; waits, cancel and success stay calm.
  const isLive = kind === 'normal' && !isWaiting;
  const mascotProp: MascotProp = kind === 'success'
    ? 'cocktail'
    : isWaiting
      ? 'coffee'
      : stepStage === 'transcription'
        ? 'writing'
        : stepStage === 'revision'
          ? 'reading'
          : 'cocktail';
  const mascotMood: MascotMood = kind === 'success'
    ? 'celebrate'
    : isWaiting
      ? 'waiting'
      : stepStage === 'transcription'
        ? 'transcribing'
        : stepStage === 'revision'
          ? 'revising'
          : 'processing';

  return (
    <motion.section
      {...staggerContainer}
      className="processing-hero relative w-full"
      data-kind={kind}
      data-waiting={isWaiting || undefined}
      aria-label="Stato elaborazione"
    >
      <div className="relative z-10 flex flex-col items-center gap-6 text-center">
        <motion.div {...staggerItem} className="flex w-full flex-col items-center gap-4">
          <span className="processing-hero-icon-wrap">
            <span className={`processing-hero-glow${isLive ? ' is-live' : ''}`} style={{ '--hero-glow-color': accentColor } as React.CSSProperties} aria-hidden="true" />
            {kind === 'cancel' ? (
              <span className="processing-hero-icon" style={{ background: accentSubtle, color: accentColor }}>
                <span className="flex"><XCircle className={ICON_CLASS} /></span>
              </span>
            ) : (
              <span className="processing-hero-mascot-stage" data-testid="processing-mascot" data-mood={mascotMood}>
                {isLive && !indeterminate && (
                  <span className="processing-hero-ring" style={{ color: accentColor }} aria-hidden="true" data-testid="processing-ping" />
                )}
                <span className="processing-hero-mascot-disc" style={{ background: accentSubtle }}>
                  <MascotSvg
                    mood={mascotMood}
                    prop={mascotProp}
                    confetti={kind === 'success'}
                    ariaHidden
                    className="processing-hero-mascot"
                  />
                </span>
              </span>
            )}
          </span>
          <div className="flex w-full max-w-xl flex-col items-center gap-1.5">
            {/* popLayout crossfades step titles; "wait" left the header empty between quick phases. */}
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.h2
                key={title}
                initial={{ opacity: 0, y: 4, filter: 'blur(4px)' }}
                animate={{ opacity: 1, y: 0, filter: 'blur(0px)', transition: enterTransition() }}
                exit={{ opacity: 0, filter: 'blur(4px)', transition: exitTransition }}
                className="processing-hero-title inline-flex items-center justify-center gap-2"
                data-testid="processing-step-title"
              >
                {kind === 'success' && (
                  <span className="inline-flex" style={{ color: accentColor }}>
                    <DrawnCheck />
                  </span>
                )}
                {title}
              </motion.h2>
            </AnimatePresence>
            {currentFileName && (
              <p className="flex max-w-full items-center justify-center text-sm" data-testid="processing-file-name">
                <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }} title={currentFileName}>{currentFileName}</span>
              </p>
            )}
          </div>
        </motion.div>

        <motion.div {...staggerItem} className="flex flex-col items-center gap-2">
          <span className="processing-hero-percent" style={{ color: accentColor }} data-testid="progress-percent">
            <ProgressNumber value={activeProgress} snap={kind === 'success'} />
          </span>
          {completionCaption && (
            <span
              className="text-sm tabular-nums"
              style={{ color: 'var(--text-secondary)' }}
              data-testid="progress-caption"
            >
              {completionCaption}
            </span>
          )}
        </motion.div>

        <motion.div {...staggerItem} className="flex w-full max-w-2xl flex-col gap-2.5">
          <div
            className="flex gap-1.5"
            role="progressbar"
            aria-label="Avanzamento"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={activeProgress}
            aria-valuetext={progressValueDetail ? `${formatPercent(activeProgress)} — ${progressValueDetail}` : formatPercent(activeProgress)}
            style={{ opacity: isDimmed ? 0.55 : 1, transition: 'opacity var(--duration-base) var(--ease-out)' }}
          >
            {STEPS.map(({ key, span }) => {
              const state = stepperState?.[key] ?? 'pending';
              const fraction = state === 'done'
                ? 1
                : state === 'active'
                  ? Math.max(0, Math.min(1, getActiveFraction(key, span, activeProgress, workDone, workTotals)))
                  : 0;
              return (
                <div
                  key={key}
                  className={`phase-segment${state === 'active' && isLive ? ' is-live' : ''}${state === 'done' && settledStep === key ? ' is-settled' : ''}`}
                  style={{ '--segment-accent': accentColor, '--fill-fraction': fraction, flexGrow: span[1] - span[0] } as React.CSSProperties}
                  data-testid={`phase-segment-${key}`}
                  data-state={state}
                  data-waiting={waitingStep === key || undefined}
                >
                  <motion.div
                    className={`phase-segment-fill${state === 'active' && isLive ? ' is-live' : ''}${state === 'done' && settledStep === key ? ' is-settled' : ''}`}
                    style={{ background: state === 'active' && isLive ? ACTIVE_FILL : accentColor }}
                    initial={false}
                    animate={{ scaleX: fraction }}
                    transition={
                      state === 'done' && settledStep === key && handingOff
                        ? enterTransition(HANDOFF_SECS)
                        : waitingStep === key
                          ? { ...FILL_SPRING, delay: HANDOFF_SECS }
                          : FILL_SPRING
                    }
                  />
                </div>
              );
            })}
          </div>
          {stepperState && (
            <TooltipGroupProvider>
              <div className="flex gap-1.5">
                {/* Each label sits centred under its segment, with the same width. */}
                {STEPS.map(({ key, label, span }) => (
                  <div key={key} className="flex min-w-0 basis-0 justify-center" style={{ flexGrow: span[1] - span[0] }}>
                    <StepLabel
                      state={stepperState[key]}
                      label={label}
                      accentColor={isDimmed ? 'var(--text-muted)' : accentColor}
                      tooltip={STEP_TOOLTIPS[key]}
                      live={isLive}
                      settled={settledStep === key}
                    />
                  </div>
                ))}
              </div>
            </TooltipGroupProvider>
          )}
        </motion.div>

        <AnimatePresence initial={false}>
          {(notice || isSlowBlock) && (
            <motion.div
              key="notice"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto', transition: enterTransition() }}
              exit={{ opacity: 0, height: 0, transition: exitTransition }}
              className="-my-1 w-full max-w-2xl overflow-hidden py-1 text-left"
            >
              {notice
                ? <NoticeRow key={currentPhase} notice={notice} />
                : blockUnit && <SlowBlockNotice unit={blockUnit} elapsedSecs={blockElapsedSecs} />}
            </motion.div>
          )}
        </AnimatePresence>

        {warnings.length > 0 && (
          <ul className="processing-warnings w-full max-w-2xl text-left" aria-label="Avvisi elaborazione" data-testid="processing-warnings">
            {warnings.map(warning => (
              <li key={warning.code} className="processing-warning" data-code={warning.code}>
                <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{warning.message}</span>
              </li>
            ))}
          </ul>
        )}

        {(metaItems.length > 0 || isStoppable || kind === 'cancel') && (
          <motion.div {...staggerItem} className="flex flex-col items-center gap-4">
            {metaItems.length > 0 && (
              <div
                className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs tabular-nums"
                data-testid="processing-meta"
                style={{ color: 'var(--text-secondary)', opacity: isDimmed ? 0.6 : 1, transition: 'opacity var(--duration-base) var(--ease-out)' }}
              >
                {metaItems.map(({ icon, label }, index) => (
                  <span key={index} className="flex items-center gap-1.5">
                    <span className="flex" style={{ color: 'var(--text-muted)' }}>{icon}</span>
                    {label}
                  </span>
                ))}
              </div>
            )}
            {isStoppable && (
              <button type="button" onClick={onStop} className="processing-stop-button">
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                Interrompi
              </button>
            )}
            {kind === 'cancel' && (
              <button type="button" disabled className="processing-stop-button is-pending">
                <Loader className="h-4 w-4 animate-spin" aria-hidden="true" />
                Annullamento in corso...
              </button>
            )}
          </motion.div>
        )}
      </div>
    </motion.section>
  );
});

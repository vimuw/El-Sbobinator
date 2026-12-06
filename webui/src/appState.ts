import { isPausedError, normalizeSessionPath, type BreakerPauseCause } from './utils';

export type FileItem = {
  id: string;
  name: string;
  size: number;
  duration: number;
  status: 'queued' | 'processing' | 'done' | 'error' | 'paused';
  progress: number;
  phase: number;
  phaseText?: string;
  errorText?: string;
  errorDetail?: string;
  retryable?: boolean;
  retryReason?: string;
  recommendedRetryAt?: string;
  forceRetry?: boolean;
  path?: string;
  outputHtml?: string;
  outputDir?: string;
  completedAt?: number;
  // Display title chosen in the archive; `name` stays the audio file name for duplicate checks.
  title?: string;
  startedAt?: number;
  effectiveModel?: string;
  resumeSession?: boolean;
  allowCompletedDestroy?: boolean;
  completionStatus?: 'completed' | 'completed_with_warnings';
  revisionFailedBlocks?: number[];
  isRetryingBlocks?: boolean;
};

/**
 * A finished sbobina's name as the archive shows it. Completions saved before fileDone carried
 * the archive's name have no title: their audio file's name, without the extension, stands in.
 */
export function doneFileTitle(file: Pick<FileItem, 'name' | 'title'>): string {
  return file.title || file.name.replace(/\.[^.]+$/, '') || file.name;
}

export function getPendingFiles(files: FileItem[]): FileItem[] {
  return files.filter(f => f.status !== 'done');
}

/** Always returns a new sorted array. Wrap in useMemo to avoid per-render allocations. */
export function getDoneFiles(files: FileItem[]): FileItem[] {
  return [...files.filter(f => f.status === 'done')]
    .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
}

// Recenti keeps only the latest completions; older ones stay reachable in the archive.
export const RECENT_DONE_LIMIT = 3;

export function resetFilesForRetry(files: FileItem[], id?: string): FileItem[] {
  return files.map(file =>
    (id === undefined || file.id === id) && (file.status === 'error' || file.status === 'paused')
      ? {
          ...file,
          status: 'queued',
          progress: 0,
          phase: 0,
          phaseText: undefined,
          errorText: undefined,
          errorDetail: undefined,
          forceRetry: file.status === 'paused',
          retryable: undefined,
          retryReason: undefined,
          recommendedRetryAt: undefined,
          resumeSession: undefined,
        }
      : file,
  );
}

function keepRecentDone(files: FileItem[]): FileItem[] {
  const done = getDoneFiles(files);
  if (done.length <= RECENT_DONE_LIMIT) return files;
  const dropped = new Set(done.slice(RECENT_DONE_LIMIT).map(f => f.id));
  return files.filter(f => !dropped.has(f.id));
}

export type FileDescriptor = {
  id: string;
  path?: string;
  name: string;
  size: number;
  duration?: number;
  resume_session?: boolean;
  allow_completed_destroy?: boolean;
  force_retry?: boolean;
};

export type AppStatus = 'idle' | 'processing' | 'canceling';

export type ProcessDonePayload = {
  cancelled?: boolean;
  completed?: number;
  completed_with_warnings?: number;
  failed?: number;
  paused?: number;
  total?: number;
  quota_exhausted?: boolean;
};

export function isSuccessfulProcessDone(data?: ProcessDonePayload | null): boolean {
  if (!data || data.cancelled) return false;
  return Number(data.completed ?? 0) > 0 && Number(data.completed_with_warnings ?? 0) === 0 && Number(data.failed ?? 0) === 0;
}

export type SetCurrentFilePayload = {
  index: number;
  id: string;
  total: number;
};

export type FileDonePayload = {
  index: number;
  id: string;
  output_html?: string;
  output_dir?: string;
  html_path?: string;
  session_dir?: string;
  /** The archived sbobina's name, without the audio file's extension. */
  title?: string;
  effective_model?: string;
  completion_status?: 'completed' | 'completed_with_warnings';
  revision_failed_blocks?: number[];
  /** Web: the sbobina already existed and was kept as it is, so its audio may be kept in the browser. */
  reused_existing?: boolean;
};

export type FileFailedPayload = {
  index: number;
  id: string;
  error: string;
  error_detail?: string;
  retryable?: boolean;
  retry_reason?: string;
  pause_cause?: BreakerPauseCause;
  has_progress?: boolean;
  recommended_retry_at?: string | null;
};

// A lasting problem in the current run (see PipelineRuntime.warning); message null clears the code.
export type ProcessingWarningPayload = {
  code: string;
  message: string | null;
};

export type ProcessingWarning = {
  code: string;
  message: string;
};

/**
 * How the last batch left a file that needs the user: stopped (paused or error) or finished with
 * warnings. Shown in place of the processing banner until dismissed, the file is retried or
 * removed, or a new batch starts. Within a batch the most serious one is kept.
 */
export type RunOutcome = {
  kind: 'error' | 'paused' | 'warning';
  fileId: string;
  fileName: string;
  error?: string;
  errorDetail?: string;
  retryReason?: string;
  pauseCause?: BreakerPauseCause;
  hasProgress?: boolean;
  recommendedRetryAt?: string;
  htmlPath?: string;
  sessionDir?: string;
  revisionFailedBlocks?: number[];
  /** The run's lasting warnings at the moment it ended. */
  warnings: ProcessingWarning[];
};

// The outcome banner says what is true now; the console keeps how the run went. Every other code
// ends with the run: "keep the page open", "quota of key 5 over: on with key 6".
// Still worth reading after a sbobina is done.
const AFTER_DONE_WARNING_CODES = new Set(['truncated_output', 'unrevised_blocks', 'fallback_key_invalid', 'fallback_key_model_missing']);
// Still to fix while a sbobina is stopped: a reserve key that was skipped. A truncated block waits
// for the finished sbobina, where it is worth checking (the run keeps it across a resume).
const STOPPED_WARNING_CODES = new Set(['fallback_key_invalid', 'fallback_key_model_missing']);
const OUTCOME_RANK: Record<RunOutcome['kind'], number> = { warning: 1, paused: 2, error: 3 };

function keepOutcome(current: RunOutcome | null, next: RunOutcome): RunOutcome {
  return current && OUTCOME_RANK[current.kind] > OUTCOME_RANK[next.kind] ? current : next;
}

export type WorkTotalsPayload = {
  chunks?: number | null;
  macro?: number | null;
  /** The lecture's length in seconds, once the audio is cut. */
  audio_sec?: number | null;
};

export type WorkDonePayload = {
  kind: 'chunks' | 'macro';
  done: number;
  total?: number | null;
  /** Chunks only: the seconds of lecture the finished chunks cover. */
  audio_sec?: number | null;
};

/** Per-kind counters of the current file; `audioSec` is in seconds of lecture, when known. */
export type WorkCounts = {
  chunks: number;
  macro: number;
  audioSec?: number;
};

export type ProcessingState = {
  files: FileItem[];
  structuralVersion: number;
  appState: AppStatus;
  currentPhase: string;
  currentModel: string;
  activeProgress: number;
  currentFileIndex: number;
  currentBatchTotal: number;
  workTotals: WorkCounts;
  workDone: WorkCounts;
  processingWarnings: ProcessingWarning[];
  runOutcome: RunOutcome | null;
};

export type ProcessingAction =
  | { type: 'queue/add'; files: FileItem[] }
  | { type: 'queue/remove_sessions'; sessionDirs: string[] }
  | { type: 'queue/rename_session'; sessionDir: string; title: string }
  | { type: 'queue/prepend'; files: FileItem[] }
  | { type: 'queue/remove'; id: string }
  | { type: 'queue/reorder'; fromIndex: number; toIndex: number }
  | { type: 'queue/update_source'; id?: string; sessionDir?: string; path?: string; name?: string; size?: number; duration?: number }
  | { type: 'queue/retry_failed' }
  | { type: 'queue/retry_one'; id: string }
  | { type: 'queue/update_revision_failed_blocks'; fileId?: string; sessionDir: string; blocks: number[]; htmlPath?: string; effectiveModel?: string }
  | { type: 'queue/set_retrying_blocks'; id: string; value: boolean }
  | { type: 'queue/clear_all' }
  | { type: 'app/set_status'; status: AppStatus }
  | { type: 'outcome/clear' }
  | { type: 'bridge/update_progress'; value: number }
  | { type: 'bridge/update_phase'; text: string }
  | { type: 'bridge/processing_warning'; data: ProcessingWarningPayload }
  | { type: 'bridge/update_model'; model: string }
  | { type: 'bridge/process_done'; data: ProcessDonePayload }
  | { type: 'bridge/set_work_totals'; data: WorkTotalsPayload }
  | { type: 'bridge/update_work_done'; data: WorkDonePayload }
  | { type: 'bridge/set_current_file'; data: SetCurrentFilePayload }
  | { type: 'bridge/file_done'; data: FileDonePayload }
  | { type: 'bridge/file_failed'; data: FileFailedPayload };

export function createInitialProcessingState(initialFiles: FileItem[] = []): ProcessingState {
  return {
    // A queue saved before the Recenti cap may hold more completions than it allows.
    files: keepRecentDone(initialFiles),
    structuralVersion: 0,
    appState: 'idle',
    currentPhase: '',
    currentModel: '',
    activeProgress: 0,
    currentFileIndex: 0,
    currentBatchTotal: 0,
    workTotals: {
      chunks: 0,
      macro: 0,
    },
    workDone: {
      chunks: 0,
      macro: 0,
    },
    processingWarnings: [],
    runOutcome: null,
  };
}

export const initialProcessingState: ProcessingState = createInitialProcessingState();

export function processingReducer(state: ProcessingState, action: ProcessingAction): ProcessingState {
  const next = withOutcome(state, reduceProcessing(state, action), action);
  if (next.files === state.files) return next;
  const files = keepRecentDone(next.files);
  if (files === next.files) return next;
  return {
    ...next,
    files,
    structuralVersion: next.structuralVersion === state.structuralVersion ? next.structuralVersion + 1 : next.structuralVersion,
  };
}

/** Sets or drops runOutcome; `prev` is the state before the action, `next` after it. */
function withOutcome(prev: ProcessingState, next: ProcessingState, action: ProcessingAction): ProcessingState {
  const outcome = nextOutcome(prev, next, action);
  return outcome === next.runOutcome ? next : { ...next, runOutcome: outcome };
}

function nextOutcome(prev: ProcessingState, next: ProcessingState, action: ProcessingAction): RunOutcome | null {
  const current = next.runOutcome;
  const name = (id: string) => {
    const file = prev.files.find(item => item.id === id);
    return file?.title || file?.name || '';
  };
  switch (action.type) {
    case 'outcome/clear':
      return null;
    case 'bridge/file_failed': {
      const data = action.data;
      // Same split as the failure notification (useBridgeCallbacks): progress kept, nothing to fix.
      const paused = data.retry_reason === 'circuit_breaker_paused' || Boolean(data.retryable) || isPausedError(data.error, data.error_detail);
      return keepOutcome(current, {
        kind: paused ? 'paused' : 'error',
        fileId: data.id,
        fileName: name(data.id),
        error: data.error || undefined,
        errorDetail: data.error_detail || undefined,
        retryReason: data.retry_reason,
        pauseCause: data.pause_cause,
        hasProgress: data.has_progress,
        recommendedRetryAt: data.recommended_retry_at ?? undefined,
        warnings: prev.processingWarnings.filter(warning => STOPPED_WARNING_CODES.has(warning.code)),
      });
    }
    case 'bridge/file_done': {
      const data = action.data;
      const failedBlocks = Array.isArray(data.revision_failed_blocks) ? data.revision_failed_blocks : [];
      const warnings = prev.processingWarnings.filter(warning => AFTER_DONE_WARNING_CODES.has(warning.code));
      if (current?.fileId === data.id && !warnings.length && !failedBlocks.length) return null;
      if (!warnings.length && !failedBlocks.length && data.completion_status !== 'completed_with_warnings') return current;
      const doneFile = next.files.find(file => file.id === data.id);
      return keepOutcome(current, {
        kind: 'warning',
        fileId: data.id,
        fileName: doneFile ? doneFileTitle(doneFile) : '',
        htmlPath: data.output_html || data.html_path,
        sessionDir: data.output_dir || data.session_dir,
        revisionFailedBlocks: failedBlocks,
        warnings,
      });
    }
    default:
      break;
  }
  if (!current) return null;
  const target = next.files.find(file => file.id === current.fileId);
  // The file was removed, retried, restarted or (for a finished one) had its sections revised again.
  if (!target) return null;
  if (current.kind !== 'warning' && target.status !== 'error' && target.status !== 'paused') return null;
  if (current.kind === 'warning' && (target.status !== 'done' || target.isRetryingBlocks)) return null;
  if (action.type === 'queue/update_revision_failed_blocks' && current.kind === 'warning') {
    const blocks = target.revisionFailedBlocks ?? [];
    if (!blocks.length && !current.warnings.some(warning => warning.code !== 'unrevised_blocks')) return null;
    return { ...current, revisionFailedBlocks: blocks, warnings: blocks.length ? current.warnings : current.warnings.filter(warning => warning.code !== 'unrevised_blocks') };
  }
  return current;
}

function reduceProcessing(state: ProcessingState, action: ProcessingAction): ProcessingState {
  switch (action.type) {
    case 'queue/add':
      return { ...state, structuralVersion: state.structuralVersion + 1, files: [...state.files, ...action.files] };
    case 'queue/prepend':
      return { ...state, structuralVersion: state.structuralVersion + 1, files: [...action.files, ...state.files] };
    case 'queue/remove':
      return { ...state, structuralVersion: state.structuralVersion + 1, files: state.files.filter(file => file.id !== action.id) };
    case 'queue/remove_sessions': {
      // Recenti and the archive show the same completed session, so deleting it drops both.
      const dirs = new Set(action.sessionDirs.map(normalizeSessionPath));
      const files = state.files.filter(file => file.status !== 'done' || !dirs.has(normalizeSessionPath(file.outputDir)));
      if (files.length === state.files.length) return state;
      return { ...state, structuralVersion: state.structuralVersion + 1, files };
    }
    case 'queue/rename_session': {
      const dir = normalizeSessionPath(action.sessionDir);
      if (!state.files.some(file => file.status === 'done' && normalizeSessionPath(file.outputDir) === dir)) return state;
      return {
        ...state,
        structuralVersion: state.structuralVersion + 1,
        files: state.files.map(file => (file.status === 'done' && normalizeSessionPath(file.outputDir) === dir ? { ...file, title: action.title } : file)),
      };
    }
    case 'queue/reorder': {
      const { fromIndex, toIndex } = action;
      if (fromIndex === toIndex) return state;
      if (fromIndex < 0 || fromIndex >= state.files.length) return state;
      if (toIndex < 0 || toIndex >= state.files.length) return state;
      const files = [...state.files];
      const [moved] = files.splice(fromIndex, 1);
      files.splice(toIndex, 0, moved);
      return { ...state, structuralVersion: state.structuralVersion + 1, files };
    }
    case 'queue/update_source':
      return {
        ...state,
        structuralVersion: state.structuralVersion + 1,
        files: state.files.map(file =>
          (action.id ? file.id === action.id : false)
          || (action.sessionDir ? normalizeSessionPath(file.outputDir) === normalizeSessionPath(action.sessionDir) : false)
            ? {
                ...file,
                path: action.path ?? file.path,
                name: action.name ?? file.name,
                size: action.size ?? file.size,
                duration: action.duration ?? file.duration,
              }
            : file,
        ),
      };
    case 'queue/retry_failed':
      return {
        ...state,
        structuralVersion: state.structuralVersion + 1,
        files: resetFilesForRetry(state.files),
      };
    case 'queue/retry_one':
      return {
        ...state,
        structuralVersion: state.structuralVersion + 1,
        files: resetFilesForRetry(state.files, action.id),
      };
    case 'queue/update_revision_failed_blocks': {
      const targetDir = normalizeSessionPath(action.sessionDir);
      const hasFileIdMatch = action.fileId
        ? state.files.some(file => file.id === action.fileId)
        : false;
      let changed = false;
      const files = state.files.map(file => {
        const matches = hasFileIdMatch
          ? file.id === action.fileId
          : normalizeSessionPath(file.outputDir) === targetDir;
        if (!matches) return file;
        changed = true;
        return {
          ...file,
          status: 'done' as const,
          isRetryingBlocks: false,
          revisionFailedBlocks: action.blocks,
          completionStatus: action.blocks.length > 0 ? ('completed_with_warnings' as const) : ('completed' as const),
          outputHtml: action.htmlPath ?? file.outputHtml,
          effectiveModel: action.effectiveModel ?? file.effectiveModel,
        };
      });
      if (!changed) return state;
      return { ...state, structuralVersion: state.structuralVersion + 1, files };
    }
    case 'queue/set_retrying_blocks': {
      const target = state.files.find(file => file.id === action.id);
      if (!target) return state;
      const updatedTarget: FileItem = {
        ...target,
        isRetryingBlocks: action.value,
        status: action.value ? ('processing' as const) : ('done' as const),
        // A finished retry counts as a fresh completion, so an old archive session stays in Recenti.
        ...(!action.value && target.isRetryingBlocks ? { completedAt: Date.now() } : {}),
      };
      if (action.value) {
        const remaining = state.files.filter(file => file.id !== action.id);
        return {
          ...state,
          structuralVersion: state.structuralVersion + 1,
          files: [updatedTarget, ...remaining],
        };
      }
      const files = state.files.map(file => (file.id === action.id ? updatedTarget : file));
      return { ...state, structuralVersion: state.structuralVersion + 1, files };
    }
    case 'queue/clear_all':
      return { ...state, structuralVersion: state.structuralVersion + 1, files: state.files.filter(file => file.status === 'done') };
    case 'app/set_status':
      return { ...state, appState: action.status };
    case 'bridge/update_progress': {
      const next = Math.round(action.value * 100);
      if (state.activeProgress === next) return state;
      return { ...state, activeProgress: next };
    }
    case 'bridge/update_phase':
      if (state.currentPhase === action.text) return state;
      return { ...state, currentPhase: action.text };
    case 'bridge/processing_warning': {
      const code = String(action.data?.code ?? '').trim();
      if (!code) return state;
      const message = String(action.data?.message ?? '').trim();
      const index = state.processingWarnings.findIndex(warning => warning.code === code);
      if (!message) {
        if (index === -1) return state;
        return { ...state, processingWarnings: state.processingWarnings.filter(warning => warning.code !== code) };
      }
      if (index !== -1 && state.processingWarnings[index].message === message) return state;
      // A code keeps its place when its message is updated, so the list does not jump around.
      const processingWarnings = index === -1
        ? [...state.processingWarnings, { code, message }]
        : state.processingWarnings.map((warning, i) => (i === index ? { code, message } : warning));
      return { ...state, processingWarnings };
    }
    case 'bridge/update_model':
      if (state.currentModel === action.model) return state;
      return { ...state, currentModel: action.model };
    case 'bridge/process_done':
      return {
        ...state,
        structuralVersion: action.data?.cancelled ? state.structuralVersion + 1 : state.structuralVersion,
        appState: 'idle',
        currentPhase: '',
        currentModel: '',
        activeProgress: action.data?.cancelled ? 0 : state.activeProgress,
        currentFileIndex: 0,
        currentBatchTotal: 0,
        workTotals: action.data?.cancelled ? { chunks: 0, macro: 0 } : state.workTotals,
        workDone: action.data?.cancelled ? { chunks: 0, macro: 0 } : state.workDone,
        files: action.data?.cancelled
          ? state.files.map(file =>
              file.status === 'processing'
                ? { ...file, status: 'queued', progress: 0, phase: 0, phaseText: undefined, errorText: undefined, errorDetail: undefined, resumeSession: undefined }
                : file,
            )
          : state.files,
      };
    case 'bridge/set_work_totals': {
      const audioSec = action.data.audio_sec ?? state.workTotals.audioSec;
      return {
        ...state,
        workTotals: {
          chunks: Number(action.data.chunks ?? state.workTotals.chunks ?? 0),
          macro: Number(action.data.macro ?? state.workTotals.macro ?? 0),
          ...(audioSec === undefined ? {} : { audioSec: Number(audioSec) }),
        },
      };
    }
    case 'bridge/update_work_done': {
      const prev = state.workDone[action.data.kind];
      const next = Number(action.data.done ?? 0);
      const audioSec = action.data.kind === 'chunks' && action.data.audio_sec != null ? Number(action.data.audio_sec) : state.workDone.audioSec;
      if (prev === next && audioSec === state.workDone.audioSec) return state;
      return {
        ...state,
        workDone: {
          ...state.workDone,
          [action.data.kind]: next,
          ...(audioSec === undefined ? {} : { audioSec }),
        },
      };
    }

    case 'bridge/set_current_file':
      return {
        ...state,
        structuralVersion: state.structuralVersion + 1,
        appState: 'processing',
        currentPhase: '',
        currentModel: '',
        activeProgress: 0,
        // The counters and the lecture length belong to a file: the next one starts from nothing.
        workTotals: { chunks: 0, macro: 0 },
        workDone: { chunks: 0, macro: 0 },
        processingWarnings: [],
        currentFileIndex: action.data.index,
        currentBatchTotal: action.data.total,
        files: state.files.map(file =>
          file.id === action.data.id
            ? { ...file, status: 'processing', progress: 0, phase: 1, phaseText: undefined, errorText: undefined, errorDetail: undefined, forceRetry: undefined, resumeSession: undefined, startedAt: Date.now() }
            : file,
        ),
      };
    case 'bridge/file_done':
      return {
        ...state,
        structuralVersion: state.structuralVersion + 1,
        activeProgress: 0,
        files: state.files.map(file =>
          file.id === action.data.id
            ? {
                ...file,
                status: 'done',
                progress: 100,
                phase: 3,
                outputHtml: action.data.output_html || action.data.html_path,
                outputDir: action.data.output_dir || action.data.session_dir,
                // A name chosen in the archive before this completion wins over the run's.
                title: file.title || action.data.title || undefined,
                phaseText: undefined,
                errorText: undefined,
                errorDetail: undefined,
                completedAt: Date.now(),
                effectiveModel: action.data.effective_model || undefined,
                completionStatus: action.data.completion_status || (Array.isArray(action.data.revision_failed_blocks) && action.data.revision_failed_blocks.length > 0 ? 'completed_with_warnings' : 'completed'),
                revisionFailedBlocks: Array.isArray(action.data.revision_failed_blocks) ? action.data.revision_failed_blocks : [],
              }
            : file,
        ),
      };
    case 'bridge/file_failed':
      return {
        ...state,
        structuralVersion: state.structuralVersion + 1,
        files: state.files.map(file =>
          file.id === action.data.id
            ? {
                ...file,
                status: (action.data.retry_reason === 'circuit_breaker_paused' || action.data.retryable) ? ('paused' as const) : ('error' as const),
                progress: 0,
                phase: 0,
                phaseText: (action.data.retry_reason === 'circuit_breaker_paused' || action.data.retryable) ? 'In pausa' : 'Errore',
                errorText: action.data.error || 'Elaborazione non completata.',
                errorDetail: action.data.error_detail || undefined,
                retryable: action.data.retryable,
                retryReason: action.data.retry_reason,
                recommendedRetryAt: action.data.recommended_retry_at ?? undefined,
              }
            : file,
        ),
      };
    default:
      return state;
  }
}

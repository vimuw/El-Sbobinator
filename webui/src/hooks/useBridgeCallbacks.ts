import { type Dispatch, useEffect, useLayoutEffect, useRef } from 'react';
import type React from 'react';
import { createBridge, type ElSbobinatorBridge } from '../bridge';
import type { AppStatus, FileDonePayload, FileItem, ProcessDonePayload, ProcessingAction } from '../appState';
import { BREAKER_PAUSE_REASON, BREAKER_RETRY_WHEN, breakerPauseCause, errorLabel, isPausedError, shortModelName } from '../utils';
import type { AddNotificationOptions, NotificationCategory, NotificationType } from './useNotifications';

// The dialog itself takes the new key, for this run only.
function newKeyNotice(): string {
  return 'Limite API raggiunto: le tue chiavi Gemini hanno esaurito la quota gratuita. Incolla un’altra chiave nella finestra che si è aperta per continuare: vale solo per questa elaborazione.';
}

// Web: the audio copy goes when the sbobina is done, and the page's File goes at the next reload.
// The player's switch can still keep it while this page holds the file.
export const WEB_AUDIO_NOT_KEPT_NOTE = 'Audio non salvato nel browser.';

export function useBridgeCallbacks(options: {
  dispatch: Dispatch<ProcessingAction>;
  appendConsole: (msg: string) => void;
  filesRef: React.RefObject<FileItem[]>;
  appStateRef: React.RefObject<AppStatus>;
  setRegeneratePrompt: (data: { filename: string; mode?: 'completed' | 'resume'; sessionDir?: string } | null) => void;
  setAskNewKeyPrompt: (open: boolean) => void;
  autoContinueRef: React.RefObject<boolean>;
  startProcessingRef: React.RefObject<(isContinuation?: boolean) => Promise<boolean>>;
  onFileContinued: () => void;
  onBatchReset: () => void;
  onBatchFullyDone: (data: ProcessDonePayload) => void;
  clearCompletionFlash: () => void;
  onRevisionWarning?: (data: FileDonePayload) => void;
  addNotification?: (
    title: string,
    message: string,
    type?: NotificationType,
    category?: NotificationCategory,
    opts?: AddNotificationOptions,
  ) => void;
  // Web previews with Drive sync.
  onArchiveChangedRemotely?: () => void;
  onDocumentChangedElsewhere?: (data: { session_dir: string }) => void;
  onDriveNeedsReconnect?: () => void;
}) {
  const optionsRef = useRef(options);
  useLayoutEffect(() => {
    optionsRef.current = options;
  });

  useEffect(() => {
    let continueTimer: ReturnType<typeof setTimeout> | null = null;
    window.elSbobinatorBridge = createBridge({
      dispatch: (...args) => optionsRef.current.dispatch(...args),
      appendConsole: msg => optionsRef.current.appendConsole(msg),
      onArchiveChangedRemotely: () => { optionsRef.current.onArchiveChangedRemotely?.(); },
      onDocumentChangedElsewhere: data => { optionsRef.current.onDocumentChangedElsewhere?.(data); },
      onDriveNeedsReconnect: () => { optionsRef.current.onDriveNeedsReconnect?.(); },
      onRegenerate: data => { optionsRef.current.setRegeneratePrompt(data); },
      onBatchStart: () => { optionsRef.current.clearCompletionFlash(); },
      onAskNewKey: () => {
        optionsRef.current.setAskNewKeyPrompt(true);
        optionsRef.current.addNotification?.(
          'Chiavi esaurite',
          newKeyNotice(),
          'warning',
          'system',
        );
      },
      onDismissNewKey: () => {
        optionsRef.current.setAskNewKeyPrompt(false);
      },
      onBatchDone: data => {
        optionsRef.current.setRegeneratePrompt(null);
        if (!data.cancelled && !data.quota_exhausted && !data.paused && optionsRef.current.autoContinueRef.current) {
          const hasQueued = optionsRef.current.filesRef.current?.some(f => f.status === 'queued');
          if (hasQueued) {
            if (continueTimer !== null) clearTimeout(continueTimer);
            continueTimer = setTimeout(() => {
              continueTimer = null;
              void optionsRef.current.startProcessingRef.current(true).then(started => {
                if (started) {
                  optionsRef.current.onFileContinued();
                  return;
                }
                optionsRef.current.onBatchReset();
              });
            }, 50);
            return;
          }
        }
        optionsRef.current.onBatchFullyDone(data);
      },
      onFileDone: data => {
        optionsRef.current.onRevisionWarning?.(data);
        const currentFile = optionsRef.current.filesRef.current?.find(file => file.id === data.id);
        const isWarning = data.completion_status === 'completed_with_warnings' || (Array.isArray(data.revision_failed_blocks) && data.revision_failed_blocks.length > 0);

        if (optionsRef.current.addNotification && currentFile) {
          if (!isWarning) {
            const model = data.effective_model || currentFile.effectiveModel;
            const modelPart = model ? ` con ${shortModelName(model)}` : '';
            const elapsed = currentFile.startedAt ? Math.round((Date.now() - currentFile.startedAt) / 60000) : null;
            const elapsedPart = elapsed !== null && elapsed > 0 ? ` · ${elapsed} min` : '';
            // Only a sbobina made by this run surely has no audio kept: an existing one may keep it.
            const audioNote = data.reused_existing ? '' : ` · ${WEB_AUDIO_NOT_KEPT_NOTE}`;
            const hasSessionTarget = Boolean(data.output_dir || data.output_html);
            optionsRef.current.addNotification(
              'Sbobina pronta',
              `"${currentFile.name}" pronta${modelPart}${elapsedPart}${audioNote}`,
              'success',
              'processing',
              hasSessionTarget
                ? {
                  actionType: 'open_session',
                  actionData: {
                    sessionDir: data.output_dir,
                    htmlPath: data.output_html,
                    title: data.title || currentFile.title || currentFile.name,
                    inputPath: currentFile.path,
                    fileId: currentFile.id,
                  },
                }
                : undefined,
            );
          }
          // Note: revision warnings are already added via onRevisionWarning -> handleRevisionWarning inside App.tsx
        }
      },
      onFileFailed: data => {
        const currentFile = optionsRef.current.filesRef.current?.find(file => file.id === data.id);
        const isPaused = data.retry_reason === 'circuit_breaker_paused' || Boolean(data.retryable) || isPausedError(data.error, data.error_detail);
        const isGoogleServerOverload = !isPaused && (data.error?.includes('indisponibile') || data.error?.includes('unavailable'));
        // Worded by the cause, like the outcome banner: a per-minute limit or a timeout is no overload.
        const pauseCause = data.pause_cause ?? breakerPauseCause(data.error_detail);
        const friendlyError = data.retry_reason === 'circuit_breaker_paused'
          ? `${BREAKER_PAUSE_REASON[pauseCause]} L'elaborazione è in pausa: clicca Riprendi ${BREAKER_RETRY_WHEN[pauseCause]} per riprovare.`
          : errorLabel(data.error, data.error_detail);

        if (optionsRef.current.addNotification && currentFile) {
          if (isGoogleServerOverload) {
            optionsRef.current.addNotification(
              'Server occupati',
              `I server di Google sono sovraccarichi. L'elaborazione per "${currentFile.name}" è stata interrotta.`,
              'warning',
              'processing',
            );
          } else if (isPaused) {
            optionsRef.current.addNotification(
              'Elaborazione in pausa',
              `Per "${currentFile.name}": ${friendlyError}`,
              'warning',
              'processing',
            );
          } else {
            optionsRef.current.addNotification(
              'Errore elaborazione',
              `Errore per "${currentFile.name}": ${friendlyError}`,
              'error',
              'processing',
            );
          }
        }
      },
    });
    return () => {
      if (continueTimer !== null) clearTimeout(continueTimer);
      window.elSbobinatorBridge = null as ElSbobinatorBridge;
    };
  }, []);
}

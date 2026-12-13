import { useEffect, useId, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { AlertCircle, X } from 'lucide-react';
import { modalBackdrop, modalCard } from '../../motion';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { MascotSvg } from '../MascotSvg';

interface RegenerateModalProps {
  prompt: { filename: string; mode?: 'completed' | 'resume' } | null;
  onAnswer: (yes: boolean) => void;
  onDismiss: () => void;
}

export function RegenerateModal({ prompt, onAnswer, onDismiss }: RegenerateModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocusTrap(dialogRef, prompt !== null);
  useEffect(() => {
    if (!prompt) return;
    // Captured and stopped here: the prompt sits above Impostazioni and the editor, whose own
    // window listeners would otherwise close them on the same Escape.
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onDismiss();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [prompt, onDismiss]);

  return (
    <AnimatePresence>
      {prompt && (
        <div className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center p-4">
          <motion.div
            {...modalBackdrop}
            className="modal-overlay absolute inset-0"
          />
          <motion.div
            {...modalCard}
            ref={dialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            className="modal-card relative w-full max-w-md max-h-[86vh] overflow-hidden flex flex-col"
          >
            <div className="modal-header">
              <div className="flex items-center gap-3 min-w-0">
                <span className="modal-mascot-badge is-warning" data-testid="regenerate-modal-mascot" aria-hidden="true">
                  <span className="modal-mascot-disc">
                    <MascotSvg mood={prompt.mode === 'completed' ? 'alert-warning' : 'waiting'} ariaHidden />
                  </span>
                  <span className="modal-mascot-corner">
                    <AlertCircle className="w-3 h-3" />
                  </span>
                </span>
                <h2 id={titleId} className="text-lg font-semibold leading-snug text-balance text-[var(--text-primary)]">
                  {prompt.mode === 'completed' ? 'Versione già pronta' : 'Ripresa disponibile'}
                </h2>
              </div>
              <button
                onClick={onDismiss}
                className="icon-button modal-icon-button"
                aria-label="Chiudi finestra"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="modal-body space-y-4">
              <p>
                {prompt.mode === 'completed'
                  ? <><strong className="text-[var(--text-primary)]">{prompt.filename}</strong> {' '}risulta già completato.</>
                  : <>Per il file <strong className="text-[var(--text-primary)]">{prompt.filename}</strong> ci sono progressi salvati e pronti per essere ripresi.</>}
              </p>
              <p>
                {prompt.mode === 'completed'
                  ? 'Puoi usare la versione già pronta oppure rigenerare tutto da zero.'
                  : 'Puoi riprendere da dove eri rimasto oppure ricominciare da zero perdendo i progressi salvati.'}
              </p>
            </div>
            <div className="modal-footer">
              <button onClick={() => onAnswer(false)} className="modal-action-button flex-1">
                {prompt.mode === 'completed' ? 'Usa versione pronta' : 'Riprendi'}
              </button>
              <button onClick={() => onAnswer(true)} className="modal-action-button is-danger flex-1">
                {prompt.mode === 'completed' ? 'Rigenera da zero' : 'Ricomincia da zero'}
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

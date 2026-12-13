import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Key, X } from 'lucide-react';
import { GEMINI_KEY_PATTERN } from '../../utils';
import { modalBackdrop, modalCard } from '../../motion';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { MascotSvg } from '../MascotSvg';

interface NewKeyModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function NewKeyModal({ isOpen, onClose }: NewKeyModalProps) {
  const [newKeyInput, setNewKeyInput] = useState('');
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Progress stays in the browser and the typed key serves this run only.
  // Not the input's autoFocus: React focuses it before the trap notes which control to return to.
  useDialogFocusTrap(dialogRef, isOpen, { autoFocus: false });
  useEffect(() => {
    if (isOpen) inputRef.current?.focus({ preventScroll: true });
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      setNewKeyInput('');
    }
  }, [isOpen]);

  const isReplacementKeyValid = GEMINI_KEY_PATTERN.test(newKeyInput.trim());

  const handleClose = useCallback(() => {
    if (window.pywebview?.api?.answer_new_key) {
      window.pywebview.api.answer_new_key(null);
    }
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;
    // Captured and stopped here: the prompt sits above Impostazioni and the editor, whose own
    // window listeners would otherwise close them on the same Escape.
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, handleClose]);

  const handleSubmit = () => {
    if (!isReplacementKeyValid) return;
    if (window.pywebview?.api?.answer_new_key) {
      window.pywebview.api.answer_new_key(newKeyInput.trim());
    }
    onClose();
  };

  return (
    <AnimatePresence>
      {isOpen && (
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
                <span className="modal-mascot-badge is-warning" data-testid="new-key-mascot" aria-hidden="true">
                  <span className="modal-mascot-disc">
                    <MascotSvg mood="waiting" ariaHidden />
                  </span>
                  <span className="modal-mascot-corner">
                    <Key className="w-3 h-3" />
                  </span>
                </span>
                <h2 id={titleId} className="text-lg font-semibold leading-snug text-balance text-[var(--text-primary)]">Esaurimento quota</h2>
              </div>
              <button
                onClick={handleClose}
                className="icon-button modal-icon-button"
                aria-label="Chiudi finestra"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="modal-body space-y-4">
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                Tutte le chiavi API configurate hanno esaurito la quota disponibile per Google Gemini (errore 429).{' '}
                L’avanzamento della lezione è salvato in questo browser.
              </p>

              <div className="space-y-2">
                <p className="text-xs text-[var(--text-secondary)]">
                  Se hai un’altra API Key con quota disponibile, incollala qui sotto per continuare da dove eri rimasto. Vale solo per questa elaborazione: non viene salvata nelle impostazioni.
                </p>
                <input
                  type="password"
                  value={newKeyInput}
                  onChange={(e) => setNewKeyInput(e.target.value)}
                  placeholder="Incolla qui la nuova API Key..."
                  autoComplete="off"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-form-type="other"
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="off"
                  ref={inputRef}
                  className="app-input font-mono text-sm w-full"
                />
                <p
                  className={`text-xs ${newKeyInput.trim().length === 0 || isReplacementKeyValid ? 'text-[var(--text-muted)]' : 'text-[var(--error-text)]'}`}
                >
                  {newKeyInput.trim().length === 0
                    ? 'Inserisci una chiave Gemini valida per continuare.'
                    : isReplacementKeyValid
                      ? 'Formato chiave valido.'
                      : 'La chiave non sembra valida. Deve iniziare con AIzaSy o AQ.'}
                </p>
              </div>
            </div>
            <div className="modal-footer">
              <button
                onClick={handleClose}
                className="modal-action-button flex-1"
                title="L’avanzamento resta in questo browser: potrai riprendere quando la quota si azzera, verso le 9:00"
              >
                Sospendi elaborazione
              </button>
              <button
                onClick={handleSubmit}
                className="modal-action-button is-primary flex-1"
                disabled={!isReplacementKeyValid}
              >
                Continua
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

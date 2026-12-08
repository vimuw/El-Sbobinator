import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, X } from 'lucide-react';
import { modalBackdrop, modalCard } from '../../motion';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';

interface ConfirmActionModalProps {
  isOpen: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  onClose: () => void;
  onConfirm: () => void;
}

export function ConfirmActionModal({
  isOpen,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Annulla',
  onClose,
  onConfirm,
}: ConfirmActionModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  // The shared trap (Tab inside, focus back to the opener, stepping aside for a dialog on top);
  // declared first, so it records the opener before "Annulla" takes the focus.
  useDialogFocusTrap(dialogRef, isOpen, { autoFocus: false });

  useEffect(() => {
    if (isOpen) cancelButtonRef.current?.focus();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };

    window.addEventListener('keydown', handleWindowKeyDown, true);
    return () => window.removeEventListener('keydown', handleWindowKeyDown, true);
  }, [isOpen, onClose]);

  const content = (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center p-4">
          <motion.div
            {...modalBackdrop}
            className="modal-overlay absolute inset-0"
          />
          <motion.div
            ref={dialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={descriptionId}
            tabIndex={-1}
            {...modalCard}
            className="modal-card relative w-full max-w-md max-h-[86vh] overflow-hidden flex flex-col"
          >
            <div className="modal-header">
              <div className="flex items-center gap-3 min-w-0">
                <AlertTriangle className="w-5 h-5 shrink-0 text-[var(--error-text)]" aria-hidden="true" />
                <h2 id={titleId} className="text-lg font-semibold truncate text-[var(--text-primary)]">
                  {title}
                </h2>
              </div>
              <button
                onClick={onClose}
                className="icon-button modal-icon-button"
                aria-label="Chiudi finestra"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              <p id={descriptionId}>{description}</p>
            </div>
            <div className="modal-footer">
              <button
                ref={cancelButtonRef}
                onClick={onClose}
                className="modal-action-button flex-1"
              >
                {cancelLabel}
              </button>
              <button
                onClick={onConfirm}
                className="modal-action-button is-danger flex-1"
              >
                {confirmLabel}
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}

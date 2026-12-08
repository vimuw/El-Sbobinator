import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { motion } from 'motion/react';
import { X } from 'lucide-react';
import type { ArchiveSession } from '../../bridge';
import { modalBackdrop, modalCard } from '../../motion';
import { useBackdropDismiss } from '../../hooks/useBackdropDismiss';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { UnsavedChangesHint } from '../modals/UnsavedChangesHint';

export function RenameSessionModal({ session, onSave, onClose }: {
  session: ArchiveSession;
  onSave: (sessionDir: string, name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState(session.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const inputId = useId();
  const errorId = useId();

  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  // The shared trap (Tab inside, focus back to the opener); declared first, so it records the
  // opener before the name field takes the focus.
  useDialogFocusTrap(dialogRef, true, { autoFocus: false });
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    const handler = (event: KeyboardEvent) => {
      if (event.key === '/') event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!pendingRef.current) onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, []);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const title = name.trim();
    if (!title || title.length > 200 || pendingRef.current) return;
    pendingRef.current = true;
    setSaving(true);
    setError('');
    try {
      await onSave(session.session_dir, title);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      pendingRef.current = false;
      setSaving(false);
    }
  };

  const backdrop = useBackdropDismiss({ dirty: name.trim() !== session.name.trim(), onClose, blocked: saving });

  return (
    <div className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center p-4">
      <motion.div {...modalBackdrop} className="modal-overlay absolute inset-0" onClick={backdrop.onBackdropClick} data-testid="rename-session-backdrop" />
      <motion.div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className={`modal-card${backdrop.shaking ? ' is-shaking' : ''} relative w-full max-w-md overflow-hidden`} {...modalCard}>
        <div className="modal-header">
          <h2 id={titleId} className="text-lg font-semibold">Rinomina sbobina</h2>
          <button type="button" className="icon-button modal-icon-button" aria-label="Chiudi finestra" disabled={saving} onClick={onClose}><X className="w-4 h-4" aria-hidden="true" /></button>
        </div>
        <form onSubmit={handleSubmit} aria-busy={saving}>
          <div className="modal-body space-y-3">
            <label htmlFor={inputId} className="text-xs font-semibold block">Nome sbobina</label>
            <input ref={inputRef} id={inputId} className="app-input w-full text-sm" type="text" maxLength={200}
              value={name} readOnly={saving} onChange={event => { setName(event.target.value); setError(''); }}
              aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined} />
            {error && <p id={errorId} role="alert" className="text-sm text-[var(--error-text)]">{error}</p>}
          </div>
          <UnsavedChangesHint show={backdrop.showHint} className="is-above-footer" />
          <div className="modal-footer">
            <button type="button" onClick={onClose} disabled={saving} className="modal-action-button flex-1">Annulla</button>
            <button type="submit" disabled={saving || !name.trim() || name.trim().length > 200} className={`modal-action-button is-primary flex-1${backdrop.shaking ? ' is-attention' : ''}`}>{saving ? 'Salvataggio…' : 'Salva'}</button>
          </div>
        </form>
      </motion.div>
    </div>
  );
}

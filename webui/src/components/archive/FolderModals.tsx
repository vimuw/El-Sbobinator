import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Check, Trash2, X } from 'lucide-react';
import type { ArchiveFolder } from '../../bridge';
import { DEFAULT_FOLDER_COLOR, FOLDER_COLORS, FOLDER_COLOR_NAMES, type FolderModalState } from './types';
import { getFolderColor, NEUTRAL_FOLDER_COLOR } from '../../archiveFolders';
import { modalBackdrop, modalCard } from '../../motion';
import { getHostCapabilities } from '../../hostCapabilities';
import { useBackdropDismiss } from '../../hooks/useBackdropDismiss';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { UnsavedChangesHint } from '../modals/UnsavedChangesHint';

interface FolderModalProps {
  state: FolderModalState;
  onClose: () => void;
  onSave: (name: string, color: string) => void;
  folders?: ArchiveFolder[];
}

export function FolderModal({ state, onClose, onSave, folders = [] }: FolderModalProps) {
  const [name, setName] = useState(state.type === 'edit' ? state.folder.name : '');
  const [color, setColor] = useState(state.type === 'edit' ? state.folder.color ?? '' : '');
  const parentId = state.type === 'edit' ? state.folder.parent_id : state.parentId;
  const parent = folders.find(folder => folder.id === parentId);
  const previewColor = color || (parent ? getFolderColor(parent, folders) : NEUTRAL_FOLDER_COLOR);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialogFocusTrap(dialogRef, true, { autoFocus: false });

  useEffect(() => {
    setName(state.type === 'edit' ? state.folder.name : '');
    setColor(state.type === 'edit' ? state.folder.color ?? '' : '');
  }, [state]);

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 80);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onSave(name.trim(), color);
  };
  const initialName = state.type === 'edit' ? state.folder.name : '';
  const initialColor = state.type === 'edit' ? state.folder.color ?? '' : '';
  const backdrop = useBackdropDismiss({ dirty: name.trim() !== initialName.trim() || color !== initialColor, onClose });

  return (
    <div className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center p-4">
      <motion.div
        {...modalBackdrop}
        className="modal-overlay absolute inset-0"
        onClick={backdrop.onBackdropClick}
        data-testid="folder-modal-backdrop"
      />
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        {...modalCard}
        className={`modal-card${backdrop.shaking ? ' is-shaking' : ''} relative w-full max-w-md max-h-[86vh] overflow-hidden flex flex-col`}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="modal-header">
          <div className="flex items-center gap-3 min-w-0">
            <span className="folder-color-dot" style={{ '--folder-color': previewColor } as React.CSSProperties} />
            <h2 id={titleId} className="text-lg font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {state.type === 'create' ? 'Nuova raccolta' : 'Modifica raccolta'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="icon-button modal-icon-button"
            aria-label="Chiudi finestra"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto flex flex-col">
          <div className="modal-body space-y-4">
            <div>
              <label htmlFor="folder-name" className="text-xs font-semibold block mb-1.5" style={{ color: 'var(--text-muted)' }}>
                Nome raccolta
              </label>
              <input
                ref={inputRef}
                id="folder-name"
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="es. Anatomia"
                maxLength={48}
                className="app-input w-full text-sm"
              />
            </div>
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <span id="folder-color-label" className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                  Colore identificativo
                </span>
                <button
                  type="button"
                  onClick={() => setColor('')}
                  aria-pressed={!color}
                  title="Usa il colore ereditato o neutro"
                  className="inline-flex items-center gap-1 h-7 px-1.5 rounded text-xs font-medium cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ color: !color ? 'var(--text-primary)' : 'var(--text-muted)' }}
                >
                  <Check className={`w-3 h-3 ${color ? 'invisible' : ''}`} aria-hidden="true" />
                  Automatico
                </button>
              </div>
              <div role="group" aria-labelledby="folder-color-label" className="flex flex-wrap gap-2">
                {FOLDER_COLORS.map(c => {
                  const isSelected = color.trim().toLowerCase() === c.trim().toLowerCase();
                  const colorName = FOLDER_COLOR_NAMES[c] ?? c;
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setColor(c)}
                      className="w-7 h-7 rounded-full transition-transform hover:scale-105"
                      style={{
                        background: c,
                        border: isSelected ? '3px solid var(--text-primary)' : '3px solid transparent',
                        // The selection ring is a shadow, so the keyboard focus ring (an outline) still shows.
                        boxShadow: isSelected ? `0 0 0 2px var(--glass-bg), 0 0 0 4px ${c}` : undefined,
                      }}
                      title={colorName}
                      aria-label={`Colore ${colorName}`}
                      aria-pressed={isSelected}
                    />
                  );
                })}
              </div>
              {!color && <p className="text-xs mt-2" style={{ color: 'var(--text-muted)' }}>{parent ? `Colore ereditato da ${parent.name}.` : 'Colore neutro; eredita quello della raccolta superiore quando viene spostata.'}</p>}
            </div>
          </div>
          {/* Footer Actions */}
          <UnsavedChangesHint show={backdrop.showHint} className="is-above-footer" />
          <div className="modal-footer">
            <button type="button" onClick={onClose} className="modal-action-button flex-1">
              Annulla
            </button>
            <button
              type="submit"
              disabled={!name.trim()}
              className={`modal-action-button is-primary flex-1${backdrop.shaking ? ' is-attention' : ''}`}
            >
              {state.type === 'create' ? 'Crea raccolta' : 'Salva modifiche'}
            </button>
          </div>
        </form>
      </motion.div>
    </div>
  );
}

interface DeleteFolderConfirmModalProps {
  folder: ArchiveFolder;
  onClose: () => void;
  onConfirm: () => void;
  childCount?: number;
}

export function DeleteFolderConfirmModal({
  folder,
  onClose,
  onConfirm,
  childCount = 0,
}: DeleteFolderConfirmModalProps) {
  const sessionCount = folder.session_dirs.length;
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialogFocusTrap(dialogRef, true);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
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
        tabIndex={-1}
        {...modalCard}
        className="modal-card relative w-full max-w-md max-h-[86vh] overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="flex items-center gap-3 min-w-0">
            <Trash2 className="w-5 h-5 shrink-0" style={{ color: 'var(--error-text)' }} aria-hidden="true" />
            <h2 id={titleId} className="text-lg font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              Eliminare questa raccolta?
            </h2>
          </div>
          <button
            onClick={onClose}
            className="icon-button modal-icon-button"
            aria-label="Chiudi finestra"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="modal-body space-y-4">
          <div
            className="flex items-center gap-2 px-3 py-2 rounded-xl"
            style={{
              '--folder-color': folder.color || DEFAULT_FOLDER_COLOR,
              background: 'color-mix(in srgb, var(--folder-color) 12%, transparent)',
              border: '1px solid color-mix(in srgb, var(--folder-color) 28%, transparent)',
            } as React.CSSProperties}
          >
            <span className="folder-color-dot is-small" />
            <span className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>{folder.name}</span>
            {sessionCount > 0 && (
              <span className="ml-auto text-xs shrink-0" style={{ color: 'var(--text-muted)' }}>
                {sessionCount === 1 ? '1 lezione' : `${sessionCount} lezioni`}
              </span>
            )}
          </div>

          <p style={{ color: 'var(--text-muted)' }}>
            La raccolta verrà eliminata. Le sbobine al suo interno{' '}
            <strong style={{ color: 'var(--text-primary)' }}>non verranno cancellate</strong>{' '}
            e resteranno disponibili nell&apos;archivio.
          </p>
          {childCount > 0 && <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Le sottoraccolte verranno spostate al livello superiore insieme alle lezioni presenti direttamente in questa raccolta.</p>}
        </div>

        <div className="modal-footer">
          <button onClick={onClose} className="modal-action-button flex-1">
            Annulla
          </button>
          <button
            onClick={onConfirm}
            className="modal-action-button is-danger flex-1"
          >
            Elimina raccolta
          </button>
        </div>
      </motion.div>
    </div>
  );
}

interface DeleteMultipleSessionsConfirmModalProps {
  sessions: { sessionDir: string; name: string }[];
  onClose: () => void;
  onConfirm: () => void;
}

export function DeleteMultipleSessionsConfirmModal({
  sessions,
  onClose,
  onConfirm,
}: DeleteMultipleSessionsConfirmModalProps) {
  const count = sessions.length;
  const previewList = sessions.slice(0, 5);
  const remainingCount = count - previewList.length;
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialogFocusTrap(dialogRef, true);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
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
        tabIndex={-1}
        {...modalCard}
        className="modal-card relative w-full max-w-md max-h-[86vh] overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="flex items-center gap-3 min-w-0">
            <Trash2 className="w-5 h-5 shrink-0" style={{ color: 'var(--error-text)' }} aria-hidden="true" />
            <h2 id={titleId} className="text-lg font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {count === 1 ? 'Eliminare questa sbobina?' : `Eliminare ${count} sbobine?`}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="icon-button modal-icon-button"
            aria-label="Chiudi finestra"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="modal-body space-y-3">
          <div className="p-3 rounded-xl border space-y-1.5" style={{ background: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
            {previewList.map(s => (
              <div key={s.sessionDir} className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                • {s.name}
              </div>
            ))}
            {remainingCount > 0 && (
              <div className="text-xs italic pt-1" style={{ color: 'var(--text-muted)' }}>
                …e altre {remainingCount} {remainingCount === 1 ? 'sbobina' : 'sbobine'}
              </div>
            )}
          </div>

          {!getHostCapabilities().permanentDelete ? (
            <p style={{ color: 'var(--text-muted)' }}>
              Vanno nel cestino: puoi ripristinarle per 30 giorni da Impostazioni → Archiviazione.
            </p>
          ) : (
            <p style={{ color: 'var(--text-muted)' }}>
              Tutti i file e i dati di sessione relativi verranno eliminati definitivamente da questo browser.{' '}
              <strong style={{ color: 'var(--error-text)' }}>L&apos;operazione è irreversibile.</strong>
            </p>
          )}
        </div>

        <div className="modal-footer">
          <button onClick={onClose} className="modal-action-button flex-1">
            Annulla
          </button>
          <button
            onClick={onConfirm}
            className="modal-action-button is-danger flex-1"
          >
            {!getHostCapabilities().permanentDelete
              ? 'Sposta nel cestino'
              : count === 1
                ? 'Elimina definitivamente'
                : `Elimina ${count} sbobine`}
          </button>
        </div>
      </motion.div>
    </div>
  );
}

export { DEFAULT_FOLDER_COLOR, FOLDER_COLORS } from './types';
export { AddSessionsToFolderModal, type AddSessionsToFolderModalProps } from './AddSessionsToFolderModal';

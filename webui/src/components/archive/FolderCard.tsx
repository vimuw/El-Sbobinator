import { useMemo } from 'react';
import { FolderPlus, Pencil, Trash2, FolderInput } from 'lucide-react';
import { useSortable } from '@dnd-kit/sortable';
import type { ArchiveFolder, ArchiveSession } from '../../bridge';
import { normalizeSessionPath } from '../../utils';
import { KebabMenu, type KebabMenuItem } from '../KebabMenu';
import { FolderCardTitle } from './FolderCardTitle';
import { getFolderChildren, getFolderColor, getFolderSessionDirs } from '../../archiveFolders';

export interface FolderCardProps {
  folder: ArchiveFolder;
  sessionsByDir: Map<string, ArchiveSession>;
  onNavigate: () => void;
  onEdit: () => void;
  onDelete: () => void;
  allFolders?: ArchiveFolder[];
  onMove?: () => void;
  isDragging?: boolean;
}

export function FolderCard({
  folder,
  sessionsByDir,
  onNavigate,
  onEdit,
  onDelete,
  allFolders = [folder],
  onMove,
  isDragging = false,
}: FolderCardProps) {
  const count = useMemo(
    () => getFolderSessionDirs(folder, allFolders).filter(d => sessionsByDir.has(normalizeSessionPath(d))).length,
    [folder, allFolders, sessionsByDir],
  );
  const childCount = getFolderChildren(allFolders, folder.id).length;

  const kebabItems: KebabMenuItem[] = [
    ...(onMove ? [{ label: 'Sposta in…', icon: <FolderInput className="w-3.5 h-3.5" />, onClick: onMove }] : []),
    {
      label: 'Modifica',
      icon: <Pencil className="w-3.5 h-3.5" />,
      onClick: onEdit,
    },
    {
      label: 'Elimina',
      icon: <Trash2 className="w-3.5 h-3.5" />,
      danger: true,
      onClick: onDelete,
    },
  ];

  return (
    <div
      className={`folder-card h-full cursor-pointer group/folder${isDragging ? ' is-dragging' : ''}`}
      style={{ '--folder-color': getFolderColor(folder, allFolders) } as React.CSSProperties}
      onClick={onNavigate}
    >
      <div className="flex flex-col gap-1.5 px-3.5 py-3 sm:grid sm:grid-cols-[16px_minmax(0,1fr)_36px] sm:gap-x-3 sm:gap-y-2 sm:px-4">
        <div className="flex items-center justify-between gap-2 sm:contents">
          <span className="folder-color-dot is-large sm:mt-0.5 sm:order-1" />
          <div className="shrink-0 -mr-1.5 -my-1.5 sm:mr-0 sm:-my-2 sm:order-3" onClick={e => e.stopPropagation()}>
            <KebabMenu items={kebabItems} />
          </div>
        </div>
        <div className="min-w-0 sm:order-2">
          <FolderCardTitle name={folder.name} onNavigate={onNavigate} />
        </div>
        <p className="sm:order-4 sm:col-start-2 sm:col-span-2 text-xs" style={{ color: 'var(--text-muted)' }}>
          {childCount > 0 && `${childCount} ${childCount === 1 ? 'raccolta' : 'raccolte'} · `}
          {count === 1 ? '1 lezione' : `${count} lezioni`}
        </p>
      </div>
    </div>
  );
}

export function SortableFolderCard({
  folder,
  sessionsByDir,
  onNavigate,
  onEdit,
  onDelete,
  allFolders,
  onMove,
}: FolderCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: folder.id });

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: transform ? `translate3d(${transform.x}px,${transform.y}px,0) scaleX(${transform.scaleX}) scaleY(${transform.scaleY})` : undefined,
        transition,
        opacity: isDragging ? 0.4 : 1,
        touchAction: 'none',
        cursor: isDragging ? 'grabbing' : 'grab',
      }}
      {...attributes}
      {...listeners}
      onKeyDown={event => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter') {
          // dnd-kit drops a keyboard drag on this same Enter from its document listener.
          if (isDragging) return;
          event.preventDefault();
          onNavigate();
        }
        else listeners?.onKeyDown?.(event);
      }}
    >
      <FolderCard
        folder={folder}
        sessionsByDir={sessionsByDir}
        onNavigate={onNavigate}
        onEdit={onEdit}
        onDelete={onDelete}
        allFolders={allFolders}
        onMove={onMove}
        isDragging={isDragging}
      />
    </div>
  );
}

export function FolderCardOverlay({
  folder,
  sessionsByDir,
  allFolders = [folder],
}: {
  folder: ArchiveFolder;
  sessionsByDir: Map<string, ArchiveSession>;
  allFolders?: ArchiveFolder[];
}) {
  const count = getFolderSessionDirs(folder, allFolders).filter(d => sessionsByDir.has(normalizeSessionPath(d))).length;
  return (
    <div
      className="folder-card opacity-95 pointer-events-none cursor-grabbing"
      style={{
        '--folder-color': getFolderColor(folder, allFolders),
        boxShadow: 'var(--shadow-strong)',
      } as React.CSSProperties}
    >
      <div className="flex flex-col gap-1.5 px-3.5 py-3 sm:grid sm:grid-cols-[16px_minmax(0,1fr)_36px] sm:gap-x-3 sm:gap-y-2 sm:px-4">
        <div className="flex items-center justify-between gap-2 sm:contents">
          <span className="folder-color-dot is-large sm:mt-0.5 sm:order-1" />
          <div className="compact-icon-button shrink-0 -mr-1.5 -my-1.5 sm:mr-0 sm:-my-2 sm:order-3" aria-hidden="true" />
        </div>
        <span className="folder-card-title flex-1 min-w-0 text-sm font-semibold sm:order-2" style={{ color: 'var(--text-primary)' }}>
          {folder.name}
        </span>
        <p className="sm:order-4 sm:col-start-2 sm:col-span-2 text-xs" style={{ color: 'var(--text-muted)' }}>
          {count === 1 ? '1 lezione' : `${count} lezioni`}
        </p>
      </div>
    </div>
  );
}

export function NewFolderCard({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="folder-card folder-card-new cursor-pointer w-full text-left"
    >
      <FolderPlus className="w-5 h-5" style={{ color: 'var(--accent-text)' }} />
      <span className="text-xs font-semibold" style={{ color: 'var(--accent-text)' }}>Nuova raccolta</span>
    </button>
  );
}

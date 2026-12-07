import { useCallback, useMemo, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import {
  ArrowLeft, FileText, Pencil, Plus, Trash2, FolderInput,
} from 'lucide-react';
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, useSensor, useSensors,
  type DragEndEvent, type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext, arrayMove, sortableKeyboardCoordinates, verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import type { ArchiveFolder, ArchiveSession } from '../../bridge';
import type { EditorSession } from '../../editorSessions';
import { useFullTextSearch } from '../../hooks/useFullTextSearch';
import { useSessionSelection } from '../../hooks/useSessionSelection';
import { normalizeSessionPath } from '../../utils';
import { KebabMenu, type KebabMenuItem } from '../KebabMenu';
import { FullTextResultList } from './FullTextResults';
import { FolderSessionCardOverlay, SortableSessionCard } from './SessionCard';
import { ArchiveSelectionBar } from './ArchiveSelectionBar';
import { ArchiveSearchBar } from './ArchiveSearchBar';
import { AddSessionsToFolderModal } from './AddSessionsToFolderModal';
import { type ArchivePageProps } from './types';
import { getFolderColor, getFolderSessionDirs } from '../../archiveFolders';
import { FolderBreadcrumbs } from './FolderBreadcrumbs';
import { FolderIndicatorChip } from '../FolderChip';
import { ArchivePageTitle, ArchiveSectionHeading } from './ArchiveLayout';

export interface FolderDetailViewProps {
  folder: ArchiveFolder;
  allFolders?: ArchiveFolder[];
  sessionsByDir: Map<string, ArchiveSession>;
  editorSessionsMap?: Record<string, EditorSession>;
  onBack: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onRemoveSession: (dir: string) => void;
  onRemoveMultipleSessions?: (dirs: string[]) => void;
  onAddSession: (dir: string) => void;
  onAddMultipleSessions?: (dirs: string[]) => void;
  onReorderSessions: (dirs: string[]) => void;
  onAssignMultipleToFolder?: (dirs: string[], targetFolderId: string) => void;
  onNewFolder?: () => void;
  onPreview: ArchivePageProps['onPreview'];
  onDeleteSession: ArchivePageProps['onDeleteSession'];
  onDeleteMultipleSessions?: ArchivePageProps['onDeleteMultipleSessions'];
  onRetryFailedRevisionBlocks?: ArchivePageProps['onRetryFailedRevisionBlocks'];
  onRenameSession?: (session: ArchiveSession) => void;
  onNavigate?: (id: string | null) => void;
  collectionGrid?: React.ReactNode;
  onMove?: () => void;
  onMoveSessions?: (dirs: string[], onComplete?: () => void) => void;
}

export function FolderDetailView({
  folder,
  allFolders,
  sessionsByDir,
  editorSessionsMap,
  onBack,
  onEdit,
  onDelete,
  onRemoveSession,
  onRemoveMultipleSessions,
  onAddSession,
  onAddMultipleSessions,
  onReorderSessions,
  onAssignMultipleToFolder,
  onNewFolder,
  onPreview,
  onDeleteSession,
  onDeleteMultipleSessions,
  onRetryFailedRevisionBlocks,
  onRenameSession,
  onNavigate,
  collectionGrid,
  onMove,
  onMoveSessions,
}: FolderDetailViewProps) {
  const {
    search,
    setSearch,
    searchFocused: folderSearchFocused,
    setSearchFocused: setFolderSearchFocused,
    searchInputRef: folderSearchInputRef,
    fullTextMode,
    setFullTextMode,
    rawFtResults: ftResults,
    isSearching,
    ftError,
  } = useFullTextSearch();

  const [showAddModal, setShowAddModal] = useState(false);

  const scopedDirs = useMemo(() => getFolderSessionDirs(folder, allFolders ?? [folder]), [folder, allFolders]);
  const folderColor = getFolderColor(folder, allFolders ?? [folder]);
  const hasNestedSessions = scopedDirs.some(dir => !folder.session_dirs.some(own => normalizeSessionPath(own) === normalizeSessionPath(dir)));
  const sessionFolders = new Map((allFolders ?? [folder]).flatMap(item => item.session_dirs.map(dir => [normalizeSessionPath(dir), item] as const)));
  const folderSessions = useMemo(() => {
    const all = scopedDirs.map(d => sessionsByDir.get(normalizeSessionPath(d))).filter(Boolean) as ArchiveSession[];
    const q = search.trim().toLowerCase();
    return q ? all.filter(s => s.name.toLowerCase().includes(q)) : all;
  }, [scopedDirs, sessionsByDir, search]);
  // An empty collection has nothing to search: the toolbar comes back with the first lesson
  // (or stays while a search is still typed, so it can be cleared).
  const showSearchToolbar = fullTextMode || search.trim().length > 0 || scopedDirs.some(d => sessionsByDir.has(normalizeSessionPath(d)));

  const {
    selectedSessionDirs: selectedFolderSessionDirs,
    toggleSelectSession: toggleSelectFolderSession,
    selectAllSessions: selectAllFolderSessions,
    handleDeselectOrRestore: handleDeselectOrRestoreFolderSessions,
    clearSelection: clearSelectFolderSessions,
  } = useSessionSelection({ visibleSessions: folderSessions });

  const filteredFtResults = useMemo(() => {
    if (!ftResults) return null;
    const inFolder = new Set(scopedDirs.map(normalizeSessionPath));
    return ftResults.filter(r => inFolder.has(normalizeSessionPath(r.session_dir)))
      .map(result => ({ ...result, name: sessionsByDir.get(normalizeSessionPath(result.session_dir))?.name ?? result.name }));
  }, [ftResults, scopedDirs, sessionsByDir]);

  const pageData = folderSessions;

  const [activeSortId, setActiveSortId] = useState<string | null>(null);
  const isFilteringName = hasNestedSessions || (!fullTextMode && search.trim().length > 0);

  const sortSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleSortStart = useCallback((event: DragStartEvent) => {
    setActiveSortId(String(event.active.id));
  }, []);

  const handleSortEnd = useCallback((event: DragEndEvent) => {
    setActiveSortId(null);
    if (hasNestedSessions) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const activeNorm = normalizeSessionPath(String(active.id));
    const overNorm = normalizeSessionPath(String(over.id));
    const oldIndex = folderSessions.findIndex(s => normalizeSessionPath(s.session_dir) === activeNorm);
    const newIndex = folderSessions.findIndex(s => normalizeSessionPath(s.session_dir) === overNorm);
    if (oldIndex === -1 || newIndex === -1) return;
    const reorderedVisible = arrayMove(folderSessions, oldIndex, newIndex).map(s => s.session_dir);
    const visibleSet = new Set(folderSessions.map(s => normalizeSessionPath(s.session_dir)));
    let vi = 0;
    const merged = folder.session_dirs.map(d => visibleSet.has(normalizeSessionPath(d)) ? reorderedVisible[vi++] : d);
    onReorderSessions(merged);
  }, [folder.session_dirs, folderSessions, onReorderSessions, hasNestedSessions]);

  const availableToAddAll = useMemo(() => {
    const inFolder = new Set(scopedDirs.map(normalizeSessionPath));
    return Array.from(sessionsByDir.values()).filter(s => !inFolder.has(normalizeSessionPath(s.session_dir)));
  }, [scopedDirs, sessionsByDir]);

  const handleAddSessions = useCallback((dirs: string[]) => {
    if (onAddMultipleSessions) {
      onAddMultipleSessions(dirs);
    } else {
      dirs.forEach(d => onAddSession(d));
    }
  }, [onAddMultipleSessions, onAddSession]);

  const deleteSelectedFolderSessions = onDeleteMultipleSessions ? () => {
    const targets = folderSessions
      .filter(s => selectedFolderSessionDirs.has(s.session_dir))
      .map(s => ({ sessionDir: s.session_dir, name: s.name }));
    onDeleteMultipleSessions(targets);
  } : undefined;

  const headerKebabItems: KebabMenuItem[] = [
    ...(onMove ? [{ label: 'Sposta in…', icon: <FolderInput className="w-3.5 h-3.5" />, onClick: onMove }] : []),
    {
      label: 'Modifica raccolta',
      icon: <Pencil className="w-3.5 h-3.5" />,
      onClick: onEdit,
    },
    {
      label: 'Elimina raccolta',
      icon: <Trash2 className="w-3.5 h-3.5" />,
      danger: true,
      onClick: onDelete,
    },
  ];

  return (
    <div className="flex flex-col gap-6 w-full">
      {onNavigate && <FolderBreadcrumbs folder={folder} folders={allFolders ?? [folder]} onNavigate={onNavigate} />}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="grid grid-cols-[36px_16px_1fr] sm:flex flex-1 min-w-[min(100%,16rem)] items-center gap-3">
          <button
            onClick={onBack}
            className="icon-button compact-icon-button shrink-0"
            aria-label="Torna al livello superiore"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <span className="folder-color-dot is-large" style={{ '--folder-color': folderColor } as React.CSSProperties} />
          <ArchivePageTitle count={folderSessions.length} className="col-span-3 row-start-2">
            {folder.name}
          </ArchivePageTitle>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="archive-action-button is-accent folder-add-lessons-btn"
            title="Aggiungi lezioni a questa raccolta"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Aggiungi lezioni</span>
            {availableToAddAll.length > 0 && (
              <span className="folder-add-lessons-badge">
                {availableToAddAll.length}
              </span>
            )}
          </button>
          <KebabMenu items={headerKebabItems} />
        </div>
      </div>

      {collectionGrid}
      <div className="flex flex-col gap-3">
        <ArchiveSectionHeading>Lezioni</ArchiveSectionHeading>
        {showSearchToolbar && (
          <ArchiveSearchBar
            search={search}
            onSearchChange={setSearch}
            searchFocused={folderSearchFocused}
            onSearchFocus={() => setFolderSearchFocused(true)}
            onSearchBlur={() => setFolderSearchFocused(false)}
            searchInputRef={folderSearchInputRef}
            fullTextMode={fullTextMode}
            onToggleFullText={() => setFullTextMode(m => {
              const next = !m;
              if (next) requestAnimationFrame(() => folderSearchInputRef.current?.focus());
              return next;
            })}
            isSearching={isSearching}
            nameResultCount={folderSessions.length}
            ftResultCount={filteredFtResults ? filteredFtResults.length : null}
            ftError={ftError}
          />
        )}

        {!fullTextMode ? (
          <DndContext
            sensors={sortSensors}
            onDragStart={handleSortStart}
            onDragEnd={handleSortEnd}
          >
            <div className="flex flex-col gap-2">
              {folderSessions.length === 0 && !search.trim() && (
                <div className="py-12 text-center flex flex-col items-center justify-center gap-2" style={{ color: 'var(--text-muted)' }}>
                  <FileText className="w-8 h-8 opacity-30" />
                  <p className="text-sm">Nessuna sbobina in questa raccolta.</p>
                  {/* The header already has "Aggiungi lezioni": a second button here would repeat it. */}
                  {availableToAddAll.length > 0 && (
                    <p className="text-xs">Usa «Aggiungi lezioni» in alto per sceglierle dall'Archivio.</p>
                  )}
                </div>
              )}
              {folderSessions.length === 0 && search.trim() && (
                <div className="py-8 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
                  Nessun risultato per &ldquo;{search}&rdquo;
                </div>
              )}
              <div className="py-1">
                <SortableContext
                  items={pageData.map(s => s.session_dir)}
                  strategy={verticalListSortingStrategy}
                >
                  <div className="archive-session-list flex flex-col gap-2">
                    {pageData.map((session) => (
                      <SortableSessionCard
                        key={session.session_dir}
                        session={session}
                        folderColor={getFolderColor(sessionFolders.get(normalizeSessionPath(session.session_dir)) ?? folder, allFolders ?? [folder])}
                        onMove={onMoveSessions ? () => onMoveSessions([session.session_dir]) : undefined}
                        collectionIndicator={sessionFolders.get(normalizeSessionPath(session.session_dir))?.id !== folder.id ? <FolderIndicatorChip folder={sessionFolders.get(normalizeSessionPath(session.session_dir)) ?? folder} folders={allFolders} relativeTo={folder.id} /> : undefined}
                        disabled={isFilteringName}
                        selected={selectedFolderSessionDirs.has(session.session_dir)}
                        onToggleSelect={() => toggleSelectFolderSession(session.session_dir)}
                        editorSessionsMap={editorSessionsMap}
                        onRemove={() => onRemoveSession(session.session_dir)}
                        onPreview={onPreview}
                        onDeleteSession={(sessionDir, name) => {
                          if (deleteSelectedFolderSessions && selectedFolderSessionDirs.size > 1 && selectedFolderSessionDirs.has(sessionDir)) {
                            deleteSelectedFolderSessions();
                          } else {
                            onDeleteSession(sessionDir, name);
                          }
                        }}
                        onRetryFailedRevisionBlocks={onRetryFailedRevisionBlocks}
                        onRenameSession={onRenameSession}
                      />
                    ))}
                  </div>
                </SortableContext>
              </div>
            </div>
            <DragOverlay>
              {activeSortId ? (() => {
                const activeNorm = normalizeSessionPath(activeSortId);
                const s = folderSessions.find(x => normalizeSessionPath(x.session_dir) === activeNorm);
                return s ? <FolderSessionCardOverlay session={s} folderColor={folderColor} /> : null;
              })() : null}
            </DragOverlay>
          </DndContext>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="py-1">
              <FullTextResultList
                query={search.trim()}
                results={filteredFtResults}
                isSearching={isSearching}
                onPreview={(r) => onPreview(r.html_path, r.name, undefined, undefined, r.session_dir, search.trim())}
              />
              {filteredFtResults !== null && filteredFtResults.length === 0 && !isSearching && search.trim().length >= 3 && !ftError && (
                <div className="py-8 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
                  Nessun risultato nel testo delle sbobine per &ldquo;{search.trim()}&rdquo;
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <AnimatePresence>
        {selectedFolderSessionDirs.size > 0 && (
          <ArchiveSelectionBar
            selectedCount={selectedFolderSessionDirs.size}
            totalCount={folderSessions.length}
            folders={allFolders ?? [folder]}
            onSelectAll={selectAllFolderSessions}
            onDeselectAll={handleDeselectOrRestoreFolderSessions}
            onAssignToFolder={targetFolderId => {
              if (onAssignMultipleToFolder) {
                onAssignMultipleToFolder(Array.from(selectedFolderSessionDirs), targetFolderId);
              }
              clearSelectFolderSessions();
            }}
            onNewFolder={onNewFolder ?? (() => {})}
            onMove={onMoveSessions ? () => onMoveSessions(Array.from(selectedFolderSessionDirs), clearSelectFolderSessions) : undefined}
            hasAssignedFolder={true}
            onRemoveFromFolder={() => {
              const dirs = Array.from(selectedFolderSessionDirs);
              if (onRemoveMultipleSessions) {
                onRemoveMultipleSessions(dirs);
              } else {
                dirs.forEach(d => onRemoveSession(d));
              }
              clearSelectFolderSessions();
            }}
            onDeleteSelected={deleteSelectedFolderSessions}
            onClose={clearSelectFolderSessions}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showAddModal && (
          <AddSessionsToFolderModal
            folder={{ ...folder, color: folderColor }}
            availableSessions={availableToAddAll}
            onClose={() => setShowAddModal(false)}
            onAdd={handleAddSessions}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

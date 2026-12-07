import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowRight, AudioLines, CheckCircle, Eye, FileSearch, FileText, Pencil, RefreshCw, X,
} from 'lucide-react';
import type { ArchiveFolder, ArchiveSession } from '../bridge';
import { loadAllEditorSessions } from '../editorSessions';
import { formatRelativeTime, formatSize, normalizeSessionPath, shortModelName } from '../utils';
import { FolderIndicatorChip } from './FolderChip';
import { MascotSvg } from './MascotSvg';
import { MiddleTruncate } from './MiddleTruncate';
import { ArchivePageTitle, ArchiveSectionHeading } from './archive/ArchiveLayout';

import {
  AUDIO_SIZE_SORT_OPTION,
  type ArchivePageProps,
  type DeleteFolderConfirmState,
  type DeleteMultipleSessionsConfirmState,
  type FolderModalState,
  FULL_TEXT_SORT_OPTIONS,
  getOpenedAtMs,
  keptAudioBytes,
  SORT_OPTIONS,
  type SortOption,
} from './archive/types';
import { SortMenu } from './archive/SortMenu';
import { FolderCollectionGrid } from './archive/FolderCollectionGrid';
import { MoveToFolderModal } from './archive/MoveToFolderModal';
import { RenameSessionModal } from './archive/RenameSessionModal';
import { deleteFolder, getFolderChildren, getFolderParentId, getFolderPath, moveFolder, moveSessionsToFolder } from '../archiveFolders';
import { DURATION, enterTransition } from '../motion';
import { DraggableSessionCard } from './archive/SessionCard';
import { FolderDetailView } from './archive/FolderDetailView';
import { DeleteFolderConfirmModal, DeleteMultipleSessionsConfirmModal, FolderModal } from './archive/FolderModals';
import { ArchiveSelectionBar } from './archive/ArchiveSelectionBar';
import { ArchiveSearchBar } from './archive/ArchiveSearchBar';
import { FullTextResultList } from './archive/FullTextResults';

import { useArchiveSearch } from '../hooks/useArchiveSearch';
import { useArchiveSelection } from '../hooks/useArchiveSelection';

export type { ArchivePageProps, SortOption, FolderModalState, DeleteFolderConfirmState, DeleteMultipleSessionsConfirmState };
export { SortMenu } from './archive/SortMenu';
export { FolderCard, SortableFolderCard, FolderCardOverlay, NewFolderCard } from './archive/FolderCard';
export { DraggableSessionCard, SortableSessionCard, FolderSessionCardOverlay } from './archive/SessionCard';
export { FolderDetailView } from './archive/FolderDetailView';
export {
  FolderModal,
  DeleteFolderConfirmModal,
  DeleteMultipleSessionsConfirmModal,
  AddSessionsToFolderModal,
  DEFAULT_FOLDER_COLOR,
  FOLDER_COLORS,
} from './archive/FolderModals';
export { ArchiveSelectionBar } from './archive/ArchiveSelectionBar';
export { FullTextResultList } from './archive/FullTextResults';

export function ArchivePage({
  sessions, total, folders, onFoldersChange,
  onPreview, onDeleteSession, onDeleteMultipleSessions, onRefresh,
  onRetryFailedRevisionBlocks, onRenameSession,
  showKeptAudioRequest, onShowKeptAudioHandled,
}: ArchivePageProps) {
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [folderModal, setFolderModal] = useState<FolderModalState | null>(null);
  const [deleteFolderConfirm, setDeleteFolderConfirm] = useState<DeleteFolderConfirmState | null>(null);
  const [deleteMultipleConfirm, setDeleteMultipleConfirm] = useState<DeleteMultipleSessionsConfirmState | null>(null);

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [moveTarget, setMoveTarget] = useState<{ folderId?: string; dirs?: string[]; parentId: string | null; onComplete?: () => void } | null>(null);

  const [renamingSession, setRenamingSession] = useState<ArchiveSession | null>(null);

  const handleRefresh = useCallback(async () => {
    if (isRefreshing || !onRefresh) return;
    setIsRefreshing(true);
    try {
      await Promise.all([onRefresh(), new Promise<void>(r => setTimeout(r, 600))]);
    } finally {
      setIsRefreshing(false);
    }
  }, [isRefreshing, onRefresh]);

  const sessionsByDir = useMemo(() => {
    const map = new Map<string, ArchiveSession>();
    for (const s of sessions) map.set(normalizeSessionPath(s.session_dir), s);
    return map;
  }, [sessions]);

  const sessionFolderMap = useMemo(() => {
    const map = new Map<string, ArchiveFolder>();
    for (const f of folders) for (const d of f.session_dirs) map.set(normalizeSessionPath(d), f);
    return map;
  }, [folders]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const editorSessionsMap = useMemo(() => loadAllEditorSessions(), [sessions]);

  const lastOpenedOrModifiedSessionData = useMemo(() => {
    if (!sessions || sessions.length === 0) return null;
    let bestSession: ArchiveSession | null = null;
    let maxTime = -1;
    let bestOpenedAtMs = 0;
    let bestSavedAtMs = 0;
    let bestCompletedAtMs = 0;

    for (const s of sessions) {
      const openedAtMs = getOpenedAtMs(s, editorSessionsMap);
      const completedAtMs = s.completed_at_iso ? new Date(s.completed_at_iso).getTime() : 0;
      const savedAtMs = editorSessionsMap[s.session_dir]?.savedAt
        ?? editorSessionsMap[s.html_path]?.savedAt
        ?? 0;

      const time = Math.max(openedAtMs, completedAtMs, savedAtMs);
      if (time > maxTime) {
        maxTime = time;
        bestSession = s;
        bestOpenedAtMs = openedAtMs;
        bestSavedAtMs = savedAtMs;
        bestCompletedAtMs = completedAtMs;
      }
    }

    if (!bestSession || maxTime <= 0) return null;

    const isOpenedRecently = bestOpenedAtMs >= bestCompletedAtMs && bestOpenedAtMs >= bestSavedAtMs && bestOpenedAtMs > 0;
    const isSavedRecently = bestSavedAtMs > bestOpenedAtMs && bestSavedAtMs >= bestCompletedAtMs;

    return {
      session: bestSession,
      activityTimeMs: maxTime,
      isOpened: isOpenedRecently,
      isSaved: isSavedRecently,
      folder: sessionFolderMap.get(normalizeSessionPath(bestSession.session_dir)),
    };
  }, [sessions, editorSessionsMap, sessionFolderMap]);

  const {
    search,
    setSearch,
    sort,
    setSort,
    audioOnly,
    setAudioOnly,
    searchFocused,
    setSearchFocused,
    searchInputRef,
    fullTextMode,
    setFullTextMode,
    ftSort,
    setFtSort,
    ftResults,
    sortedFtResults,
    ftTotal,
    isSearching,
    ftError,
    allSortedSessions,
  } = useArchiveSearch({
    sessions,
    editorSessionsMap,
  });

  const sessionPageData = allSortedSessions;

  // Web: the sbobine that keep their audio in this browser, which make up "Audio delle sbobine" in
  // Archiviazione. The size order is offered only while there is some. The filter has no button of
  // its own: "Vedi quali" in Archiviazione turns it on and a pill over the list turns it off.
  const hasKeptAudio = useMemo(() => sessions.some(session => keptAudioBytes(session) > 0), [sessions]);
  const shownAudioBytes = useMemo(
    () => (audioOnly ? sessionPageData.reduce((sum, session) => sum + keptAudioBytes(session), 0) : 0),
    [audioOnly, sessionPageData],
  );
  const sortOptions = hasKeptAudio ? [...SORT_OPTIONS, AUDIO_SIZE_SORT_OPTION] : SORT_OPTIONS;
  useEffect(() => {
    if (!hasKeptAudio && sort === 'audio_size') setSort('newest');
  }, [hasKeptAudio, sort, setSort]);

  // Leaving the filter gives back the usual order too, unless the user picked another one meanwhile.
  const clearAudioFilter = useCallback(() => {
    setAudioOnly(false);
    if (sort === 'audio_size') setSort('newest');
  }, [setAudioOnly, setSort, sort]);

  const {
    selectedSessionDirs,
    assignToFolder,
    removeFromFolder,
    toggleSelectSession,
    selectAllSessions,
    handleDeselectOrRestore,
    clearSelection,
    bulkAssignToFolder,
    bulkRemoveFromFolders,
    handleOpenDeleteMultiple,
  } = useArchiveSelection({
    sessions,
    folders,
    onFoldersChange,
    sessionPageData,
    onDeleteMultipleSessions,
    setDeleteMultipleConfirm,
  });

  useEffect(() => {
    if (selectedFolderId && !folders.find(f => f.id === selectedFolderId)) {
      setSelectedFolderId(null);
    }
  }, [folders, selectedFolderId]);

  // "Vedi quali" from Archiviazione: the whole archive, filtered to the kept audio, heaviest first.
  useEffect(() => {
    if (!showKeptAudioRequest) return;
    setSelectedFolderId(null);
    setFullTextMode(false);
    setSearch('');
    setAudioOnly(true);
    setSort('audio_size');
    onShowKeptAudioHandled?.();
  }, [showKeptAudioRequest, onShowKeptAudioHandled, setFullTextMode, setSearch, setAudioOnly, setSort]);

  const selectedFolder = selectedFolderId ? folders.find(f => f.id === selectedFolderId) ?? null : null;

  const handleFolderSave = (name: string, color?: string) => {
    if (!folderModal) return;
    const finalColor = color ?? '';
    if (folderModal.type === 'create') {
      const pending = folderModal.pendingSessionDirs ?? [];
      const pendingNorm = new Set(pending.map(d => normalizeSessionPath(d)));
      const newFolder: ArchiveFolder = {
        id: crypto.randomUUID(),
        name: name.trim(),
        color: finalColor,
        parent_id: folderModal.parentId ?? null,
        session_dirs: pending,
      };
      const updated = folders.map(f => ({
        ...f,
        session_dirs: f.session_dirs.filter(d => !pendingNorm.has(normalizeSessionPath(d))),
      }));
      onFoldersChange([...updated, newFolder]);
      clearSelection();
    } else {
      onFoldersChange(folders.map(f =>
        f.id === folderModal.folder.id ? { ...f, name: name.trim(), color: finalColor } : f,
      ));
    }
    setFolderModal(null);
  };

  const handleFolderDelete = () => {
    if (!deleteFolderConfirm) return;
    onFoldersChange(deleteFolder(folders, deleteFolderConfirm.folder.id));
    if (selectedFolderId === deleteFolderConfirm.folder.id) {
      setSelectedFolderId(getFolderParentId(deleteFolderConfirm.folder, folders));
    }
    setDeleteFolderConfirm(null);
  };

  // "Elimina" from a row menu applies to the whole selection when that row is part of it.
  const handleRowDeleteSession = (sessionDir: string, name: string) => {
    if (selectedSessionDirs.size > 1 && selectedSessionDirs.has(sessionDir)) {
      handleOpenDeleteMultiple();
    } else {
      onDeleteSession(sessionDir, name);
    }
  };

  const handleBulkDeleteSessions = () => {
    if (!deleteMultipleConfirm) return;
    deleteMultipleConfirm.sessions.forEach(s => onDeleteSession(s.sessionDir, s.name));
    clearSelection();
    setDeleteMultipleConfirm(null);
  };

  const renderModals = () => (
    <>
      <AnimatePresence>
        {renamingSession && onRenameSession && <RenameSessionModal session={renamingSession} onSave={onRenameSession} onClose={() => setRenamingSession(null)} />}
      </AnimatePresence>
      <AnimatePresence>
        {moveTarget && <MoveToFolderModal folders={folders} movingFolderId={moveTarget.folderId} initialParentId={moveTarget.parentId}
          movingSessions={moveTarget.dirs?.map(dir => ({ session_dir: dir, name: sessionsByDir.get(normalizeSessionPath(dir))?.name ?? 'Sbobina non disponibile' }))}
          onClose={() => setMoveTarget(null)} onConfirm={(targetId, created) => {
            const updated = [...folders, ...created];
            onFoldersChange(moveTarget.folderId ? moveFolder(updated, moveTarget.folderId, targetId) : moveSessionsToFolder(updated, moveTarget.dirs ?? [], targetId));
            clearSelection(); moveTarget.onComplete?.(); setMoveTarget(null);
          }} />}
      </AnimatePresence>
      <AnimatePresence>
        {folderModal && (
          <FolderModal
            state={folderModal}
            folders={folders}
            onClose={() => setFolderModal(null)}
            onSave={handleFolderSave}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {deleteFolderConfirm && (
          <DeleteFolderConfirmModal
            folder={deleteFolderConfirm.folder}
            childCount={getFolderChildren(folders, deleteFolderConfirm.folder.id).length}
            onClose={() => setDeleteFolderConfirm(null)}
            onConfirm={handleFolderDelete}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {deleteMultipleConfirm && (
          <DeleteMultipleSessionsConfirmModal
            sessions={deleteMultipleConfirm.sessions}
            onClose={() => setDeleteMultipleConfirm(null)}
            onConfirm={handleBulkDeleteSessions}
          />
        )}
      </AnimatePresence>
    </>
  );

  const viewKey = selectedFolder ? selectedFolder.id : 'archive-root';
  const currentDepth = selectedFolder ? getFolderPath(selectedFolder, folders).length : 0;
  const [navState, setNavState] = useState<{ key: string; depth: number; dir: -1 | 0 | 1 }>({
    key: viewKey,
    depth: currentDepth,
    dir: 0,
  });
  if (navState.key !== viewKey) {
    setNavState({
      key: viewKey,
      depth: currentDepth,
      dir: currentDepth >= navState.depth ? 1 : -1,
    });
  }
  const navDir = navState.key !== viewKey ? (currentDepth >= navState.depth ? 1 : -1) : navState.dir;

  return (
    <>
      <motion.div
        key={viewKey}
        initial={navDir === 0 ? false : { opacity: 0, x: navDir * 8 }}
        animate={{ opacity: 1, x: 0, transition: enterTransition(DURATION.state), transitionEnd: { transform: 'none' } }}
        className="w-full"
      >
        {selectedFolder ? (
          <FolderDetailView
            key={selectedFolder.id}
            folder={selectedFolder}
            allFolders={folders}
            sessionsByDir={sessionsByDir}
            editorSessionsMap={editorSessionsMap}
            onBack={() => setSelectedFolderId(getFolderParentId(selectedFolder, folders))}
            onNavigate={setSelectedFolderId}
            collectionGrid={<FolderCollectionGrid folders={folders} parentId={selectedFolder.id} sessionsByDir={sessionsByDir}
              onNavigate={setSelectedFolderId} onCreate={() => setFolderModal({ type: 'create', parentId: selectedFolder.id })}
              onEdit={folder => setFolderModal({ type: 'edit', folder })} onDelete={folder => setDeleteFolderConfirm({ folder })}
              onMove={folder => setMoveTarget({ folderId: folder.id, parentId: getFolderParentId(folder, folders) })} onFoldersChange={onFoldersChange} />}
            onMove={() => setMoveTarget({ folderId: selectedFolder.id, parentId: getFolderParentId(selectedFolder, folders) })}
            onMoveSessions={(dirs, onComplete) => setMoveTarget({ dirs, parentId: selectedFolder.id, onComplete })}
            onEdit={() => setFolderModal({ type: 'edit', folder: selectedFolder })}
            onDelete={() => setDeleteFolderConfirm({ folder: selectedFolder })}
            onRemoveSession={dir => bulkRemoveFromFolders([dir])}
            onRemoveMultipleSessions={dirs => bulkRemoveFromFolders(dirs)}
            onAddSession={dir => assignToFolder(dir, selectedFolder.id)}
            onAddMultipleSessions={dirs => bulkAssignToFolder(selectedFolder.id, dirs)}
            onReorderSessions={dirs => onFoldersChange(folders.map(f =>
              f.id === selectedFolder.id ? { ...f, session_dirs: dirs } : f,
            ))}
            onAssignMultipleToFolder={(dirs, fId) => bulkAssignToFolder(fId, dirs)}
            onNewFolder={() => setFolderModal({ type: 'create', parentId: selectedFolder.id })}
            onPreview={onPreview}
            onDeleteSession={onDeleteSession}
            onDeleteMultipleSessions={handleOpenDeleteMultiple}
            onRetryFailedRevisionBlocks={onRetryFailedRevisionBlocks}
            onRenameSession={onRenameSession ? setRenamingSession : undefined}
          />
        ) : (
          <div className="flex flex-col gap-6 w-full">
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <ArchivePageTitle count={total != null && total > sessions.length ? total : sessions.length}>
          Archivio Sbobine
        </ArchivePageTitle>
      </div>

      <FolderCollectionGrid folders={folders} parentId={null} sessionsByDir={sessionsByDir}
        onNavigate={setSelectedFolderId} onCreate={() => setFolderModal({ type: 'create' })}
        onEdit={folder => setFolderModal({ type: 'edit', folder })} onDelete={folder => setDeleteFolderConfirm({ folder })}
        onMove={folder => setMoveTarget({ folderId: folder.id, parentId: getFolderParentId(folder, folders) })} onFoldersChange={onFoldersChange} />

      {/* Mini Section: Ultima sbobina aperta / modificata (shown when actually opened/edited or when archive is long) */}
      {lastOpenedOrModifiedSessionData && (lastOpenedOrModifiedSessionData.isOpened || lastOpenedOrModifiedSessionData.isSaved || sessions.length > 5) && (
        <div className="flex flex-col gap-3">
          <ArchiveSectionHeading>Ultima sbobina aperta / modificata</ArchiveSectionHeading>
          <div
            onClick={() => onPreview(
              lastOpenedOrModifiedSessionData.session.html_path,
              lastOpenedOrModifiedSessionData.session.name,
              lastOpenedOrModifiedSessionData.session.input_path,
              undefined,
              lastOpenedOrModifiedSessionData.session.session_dir,
            )}
            className="archive-session-card flex items-center justify-between gap-4 p-4 cursor-pointer group/recent hover:border-[var(--border-strong)]"
          >
            <div className="flex items-center gap-3.5 min-w-0 flex-1">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                style={{ background: 'var(--accent-subtle)', color: 'var(--accent-text)' }}
              >
                <FileText className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold truncate tracking-tight" style={{ color: 'var(--text-primary)' }}>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPreview(
                        lastOpenedOrModifiedSessionData.session.html_path,
                        lastOpenedOrModifiedSessionData.session.name,
                        lastOpenedOrModifiedSessionData.session.input_path,
                        undefined,
                        lastOpenedOrModifiedSessionData.session.session_dir,
                      );
                    }}
                    className="text-left max-w-full hover:underline focus-visible:underline bg-transparent border-0 p-0 text-inherit font-inherit cursor-pointer"
                  >
                    <MiddleTruncate text={lastOpenedOrModifiedSessionData.session.name} />
                  </button>
                </p>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5 text-xs min-w-0" style={{ color: 'var(--text-muted)' }}>
                  {lastOpenedOrModifiedSessionData.isOpened ? (
                    <span className="inline-flex items-center gap-1 shrink-0" title={`Ultima apertura: ${new Date(lastOpenedOrModifiedSessionData.activityTimeMs).toLocaleString('it-IT')}`}>
                      <Eye className="w-3 h-3" style={{ opacity: 0.7 }} aria-hidden="true" />
                      Aperto {formatRelativeTime(lastOpenedOrModifiedSessionData.activityTimeMs)}
                    </span>
                  ) : lastOpenedOrModifiedSessionData.isSaved ? (
                    <span className="inline-flex items-center gap-1 shrink-0" title={`Ultima modifica: ${new Date(lastOpenedOrModifiedSessionData.activityTimeMs).toLocaleString('it-IT')}`}>
                      <Pencil className="w-3 h-3" style={{ opacity: 0.7 }} aria-hidden="true" />
                      Modificato {formatRelativeTime(lastOpenedOrModifiedSessionData.activityTimeMs)}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 shrink-0" title={`Completato: ${new Date(lastOpenedOrModifiedSessionData.activityTimeMs).toLocaleString('it-IT')}`}>
                      <CheckCircle className="w-3 h-3" style={{ opacity: 0.7 }} aria-hidden="true" />
                      Completato {formatRelativeTime(lastOpenedOrModifiedSessionData.activityTimeMs)}
                    </span>
                  )}
                  {lastOpenedOrModifiedSessionData.session.effective_model && (
                    <>
                      <span className="w-1 h-1 rounded-full shrink-0" style={{ background: 'var(--border-default)' }} />
                      <span className="shrink-0">{shortModelName(lastOpenedOrModifiedSessionData.session.effective_model)}</span>
                    </>
                  )}
                  {lastOpenedOrModifiedSessionData.folder && (
                    <span className="inline-flex items-center gap-2 min-w-0 max-w-full">
                      <span className="w-1 h-1 rounded-full shrink-0" style={{ background: 'var(--border-default)' }} />
                      <FolderIndicatorChip folder={lastOpenedOrModifiedSessionData.folder} folders={folders} />
                    </span>
                  )}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onPreview(
                  lastOpenedOrModifiedSessionData.session.html_path,
                  lastOpenedOrModifiedSessionData.session.name,
                  lastOpenedOrModifiedSessionData.session.input_path,
                  undefined,
                  lastOpenedOrModifiedSessionData.session.session_dir,
                );
              }}
              aria-label={`Riprendi ${lastOpenedOrModifiedSessionData.session.name}`}
              className="archive-action-button is-accent recent-session-action relative touch-hit"
            >
              <span className="recent-session-action-label">Riprendi</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Unfiled sessions */}
      <div className="flex flex-col gap-3 flex-1 min-h-0">
        <ArchiveSectionHeading>Tutte le sbobine</ArchiveSectionHeading>

        {/* Search + Sort + Actions */}
        <ArchiveSearchBar
          search={search}
          onSearchChange={setSearch}
          searchFocused={searchFocused}
          onSearchFocus={() => setSearchFocused(true)}
          onSearchBlur={() => setSearchFocused(false)}
          searchInputRef={searchInputRef}
          fullTextMode={fullTextMode}
          onToggleFullText={() => {
            setFullTextMode(m => {
              const next = !m;
              if (next) requestAnimationFrame(() => searchInputRef.current?.focus());
              return next;
            });
            setAudioOnly(false);
          }}
          isSearching={isSearching}
          nameResultCount={allSortedSessions.length}
          showNameCount={!audioOnly}
          ftResultCount={ftResults ? ftResults.length : null}
          ftTotal={ftTotal}
          ftError={ftError}
          trailingControls={(
            <>
              <SortMenu
                sort={fullTextMode ? ftSort : sort}
                onSortChange={s => {
                  if (fullTextMode) {
                    setFtSort(s);
                  } else {
                    setSort(s);
                  }
                }}
                options={fullTextMode ? FULL_TEXT_SORT_OPTIONS : sortOptions}
              />
              <div className="ml-auto flex items-center gap-2 shrink-0">
                {onRefresh && (
                  <button
                    type="button"
                    onClick={handleRefresh}
                    disabled={isRefreshing}
                    className="filter-chip w-9 p-0 flex items-center justify-center shrink-0 group/refresh"
                    title="Aggiorna archivio"
                    aria-label="Aggiorna archivio"
                  >
                    <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : 'opacity-80 group-hover/refresh:opacity-100'}`} />
                  </button>
                )}
              </div>
            </>
          )}
          belowInput={!fullTextMode && audioOnly ? (
            <div className="flex">
              <span className="kept-audio-filter" data-testid="kept-audio-summary">
                <AudioLines className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {sessionPageData.length === 0
                    ? 'Nessuna sbobina con audio salvato'
                    : `Con audio salvato · ${sessionPageData.length} ${sessionPageData.length === 1 ? 'sbobina' : 'sbobine'} · ${formatSize(shownAudioBytes)}`}
                </span>
                <button type="button" onClick={clearAudioFilter} className="kept-audio-filter-clear" aria-label="Mostra tutte le sbobine" title="Mostra tutte le sbobine">
                  <X className="w-3 h-3" />
                </button>
              </span>
            </div>
          ) : undefined}
        />

        <div className="flex flex-col gap-3">
          {!fullTextMode && sessionPageData.length === 0 && sessions.length === 0 && (
            <div className="py-12 flex flex-col items-center gap-3 text-center" style={{ color: 'var(--text-muted)' }}>
              <span
                className="inline-flex items-center justify-center w-20 h-20 p-2 rounded-full"
                style={{ background: 'var(--accent-subtle)' }}
                data-testid="archive-empty-mascot"
                aria-hidden="true"
              >
                <MascotSvg mood="sidebar-home" ariaHidden />
              </span>
              <p className="text-sm">Nessuna sbobina nell&apos;archivio.</p>
            </div>
          )}

          {!fullTextMode && sessionPageData.length === 0 && sessions.length > 0 && audioOnly && !search.trim() && (
            <div className="py-8 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
              Nessuna sbobina tiene l&apos;audio in questo browser.
            </div>
          )}

          {!fullTextMode && sessionPageData.length === 0 && sessions.length > 0 && search.trim() && (
            <div className="py-8 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
              {`Nessun risultato per "${search}"`}
            </div>
          )}

          {fullTextMode && (
            <div className="py-1">
              {search.trim().length < 3 ? (
                <div className="py-10 px-4 flex flex-col items-center gap-3 text-center rounded-xl border border-dashed border-[var(--border-subtle)]" style={{ color: 'var(--text-muted)' }}>
                  <FileSearch className="w-5 h-5 opacity-75" style={{ color: 'var(--accent-text)' }} aria-hidden="true" />
                  <p className="text-sm max-w-sm">
                    {search.trim().length === 0
                      ? 'Cerca una parola o frase dentro il testo di tutte le sbobine (almeno 3 caratteri).'
                      : 'Continua a scrivere: servono almeno 3 caratteri per cercare nel contenuto.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => setFullTextMode(false)}
                    className="queue-text-button"
                  >
                    Torna all&apos;elenco delle sbobine
                  </button>
                </div>
              ) : (
                <FullTextResultList
                  query={search.trim()}
                  results={sortedFtResults}
                  isSearching={isSearching}
                  onPreview={(r) => onPreview(r.html_path, r.name, undefined, undefined, r.session_dir, search.trim())}
                />
              )}
              {ftResults !== null && ftResults.length === 0 && !isSearching && search.trim().length >= 3 && !ftError && (
                <div className="py-8 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
                  Nessun risultato nel testo delle sbobine per &ldquo;{search.trim()}&rdquo;
                </div>
              )}
            </div>
          )}

          {!fullTextMode && (
            <div className="py-1">
              <div className="archive-session-list flex flex-col gap-3">
                {sessionPageData.map(session => (
                  <DraggableSessionCard
                    key={session.session_dir}
                    session={session}
                    allFolders={folders}
                    currentFolder={sessionFolderMap.get(normalizeSessionPath(session.session_dir))}
                    editorSessionsMap={editorSessionsMap}
                    selected={selectedSessionDirs.has(session.session_dir)}
                    onToggleSelect={() => toggleSelectSession(session.session_dir)}
                    onMove={() => setMoveTarget({ dirs: [session.session_dir], parentId: sessionFolderMap.get(normalizeSessionPath(session.session_dir))?.id ?? null })}
                    onAssignToFolder={fId => assignToFolder(session.session_dir, fId)}
                    onRemoveFromFolder={() => {
                      const f = sessionFolderMap.get(normalizeSessionPath(session.session_dir));
                      if (f) removeFromFolder(session.session_dir, f.id);
                    }}
                    onPreview={onPreview}
                    onDeleteSession={handleRowDeleteSession}
                    onRetryFailedRevisionBlocks={onRetryFailedRevisionBlocks}
                    onRenameSession={onRenameSession ? setRenamingSession : undefined}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
          </div>
        )}
      </motion.div>

      {/* Selection Action Bar */}
      <AnimatePresence>
        {!selectedFolder && selectedSessionDirs.size > 0 && (
          <ArchiveSelectionBar
            selectedCount={selectedSessionDirs.size}
            totalCount={sessionPageData.length}
            folders={folders}
            onSelectAll={selectAllSessions}
            onDeselectAll={handleDeselectOrRestore}
            onMove={() => setMoveTarget({ dirs: Array.from(selectedSessionDirs), parentId: null })}
            onAssignToFolder={fId => bulkAssignToFolder(fId)}
            onNewFolder={() => setFolderModal({ type: 'create', pendingSessionDirs: Array.from(selectedSessionDirs) })}
            hasAssignedFolder={Array.from(selectedSessionDirs).some(d => sessionFolderMap.has(normalizeSessionPath(d)))}
            onRemoveFromFolder={() => bulkRemoveFromFolders()}
            onDeleteSelected={() => handleOpenDeleteMultiple()}
            onClose={clearSelection}
          />
        )}
      </AnimatePresence>

      {/* Archive modals */}
      {renderModals()}
    </>
  );
}

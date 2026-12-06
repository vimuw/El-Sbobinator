import { useCallback } from 'react';
import type { ArchiveFolder, ArchiveSession } from '../bridge';
import { normalizeSessionPath } from '../utils';
import type { DeleteMultipleSessionsConfirmState } from '../components/archive/types';
import { useSessionSelection } from './useSessionSelection';

export interface UseArchiveSelectionOptions {
  sessions: ArchiveSession[];
  folders: ArchiveFolder[];
  onFoldersChange: (folders: ArchiveFolder[]) => void;
  sessionPageData: ArchiveSession[];
  onDeleteMultipleSessions?: (sessions: { sessionDir: string; name: string }[]) => void;
  setDeleteMultipleConfirm: React.Dispatch<React.SetStateAction<DeleteMultipleSessionsConfirmState | null>>;
}

export function useArchiveSelection({
  sessions,
  folders,
  onFoldersChange,
  sessionPageData,
  onDeleteMultipleSessions,
  setDeleteMultipleConfirm,
}: UseArchiveSelectionOptions) {
  const {
    selectedSessionDirs,
    setSelectedSessionDirs,
    toggleSelectSession,
    selectAllSessions,
    handleDeselectOrRestore,
    clearSelection,
  } = useSessionSelection({
    visibleSessions: sessionPageData,
    validSessions: sessions,
  });

  const assignToFolder = useCallback(
    (sessionDir: string, folderId: string) => {
      const normTarget = normalizeSessionPath(sessionDir);
      const next = folders.map((f) => {
        if (f.id === folderId) {
          if (f.session_dirs.some((d) => normalizeSessionPath(d) === normTarget)) return f;
          return { ...f, session_dirs: [...f.session_dirs, sessionDir] };
        }
        return { ...f, session_dirs: f.session_dirs.filter((d) => normalizeSessionPath(d) !== normTarget) };
      });
      onFoldersChange(next);
    },
    [folders, onFoldersChange]
  );

  const removeFromFolder = useCallback(
    (sessionDir: string, folderId: string) => {
      const normTarget = normalizeSessionPath(sessionDir);
      const next = folders.map((f) =>
        f.id === folderId
          ? { ...f, session_dirs: f.session_dirs.filter((d) => normalizeSessionPath(d) !== normTarget) }
          : f
      );
      onFoldersChange(next);
    },
    [folders, onFoldersChange]
  );

  const bulkAssignToFolder = useCallback(
    (folderId: string, customDirs?: string[]) => {
      const targetDirs = customDirs ?? Array.from(selectedSessionDirs);
      const normDirSet = new Set(targetDirs.map((d) => normalizeSessionPath(d)));
      const next = folders.map((f) => {
        if (f.id === folderId) {
          const existingNorm = new Set(f.session_dirs.map((d) => normalizeSessionPath(d)));
          const toAdd = targetDirs.filter((d) => !existingNorm.has(normalizeSessionPath(d)));
          return { ...f, session_dirs: [...f.session_dirs, ...toAdd] };
        }
        return { ...f, session_dirs: f.session_dirs.filter((d) => !normDirSet.has(normalizeSessionPath(d))) };
      });
      onFoldersChange(next);
      if (!customDirs) clearSelection();
    },
    [folders, onFoldersChange, selectedSessionDirs, clearSelection]
  );

  const bulkRemoveFromFolders = useCallback(
    (customDirs?: string[]) => {
      const targetDirs = customDirs ?? Array.from(selectedSessionDirs);
      const normDirSet = new Set(targetDirs.map((d) => normalizeSessionPath(d)));
      const next = folders.map((f) => ({
        ...f,
        session_dirs: f.session_dirs.filter((d) => !normDirSet.has(normalizeSessionPath(d))),
      }));
      onFoldersChange(next);
      if (!customDirs) clearSelection();
    },
    [folders, onFoldersChange, selectedSessionDirs, clearSelection]
  );

  const handleOpenDeleteMultiple = useCallback(
    (targets?: { sessionDir: string; name: string }[]) => {
      const list =
        targets ??
        sessionPageData
          .filter((s) => selectedSessionDirs.has(s.session_dir))
          .map((s) => ({ sessionDir: s.session_dir, name: s.name }));
      if (list.length === 0) return;
      if (onDeleteMultipleSessions) {
        onDeleteMultipleSessions(list);
      } else {
        setDeleteMultipleConfirm({ sessions: list });
      }
    },
    [sessionPageData, selectedSessionDirs, onDeleteMultipleSessions, setDeleteMultipleConfirm]
  );

  return {
    selectedSessionDirs,
    setSelectedSessionDirs,
    assignToFolder,
    removeFromFolder,
    toggleSelectSession,
    selectAllSessions,
    handleDeselectOrRestore,
    clearSelection,
    bulkAssignToFolder,
    bulkRemoveFromFolders,
    handleOpenDeleteMultiple,
  };
}

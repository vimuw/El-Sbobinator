import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ArchiveFolder, ArchiveSession } from '../bridge';
import type { FileItem, ProcessingAction } from '../appState';
import { filterArchiveSessionsForReplacement } from '../duplicateDetection';
import { getFolderPresentation } from '../archiveFolders';
import type { ActivePage } from '../components/NavSidebar';
import { STORAGE_KEYS } from '../storageKeys';
import { normalizeSessionPath } from '../utils';
import type { AddNotificationOptions, NotificationCategory, NotificationType } from './useNotifications';
import { settleRevisionRetry } from './useRevisionRetry';

export type PendingArchiveReplacement = {
  fileName: string;
  inputPath?: string;
  fileSize?: number;
  sessions: ArchiveSession[];
};

export interface DeleteArchiveSessionsOptions {
  errorContext?: string;
  removeFromQueue?: boolean;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface UseArchiveSyncOptions {
  files: FileItem[];
  dispatch: React.Dispatch<ProcessingAction>;
  setActivePage: (page: ActivePage) => void;
  appState: string;
  apiReady: boolean;
  appendConsole: (msg: string) => void;
  addNotification: (
    title: string,
    message: string,
    type: NotificationType,
    category: NotificationCategory,
    options?: AddNotificationOptions,
  ) => void;
  handleRetryFailedRevisionBlocks: (sessionDir: string, fileId?: string) => Promise<void>;
}

export function useArchiveSync({
  files,
  dispatch,
  setActivePage,
  appState,
  apiReady,
  appendConsole,
  addNotification,
  handleRetryFailedRevisionBlocks,
}: UseArchiveSyncOptions) {
  const [archiveSessions, setArchiveSessions] = useState<ArchiveSession[]>([]);
  const [archiveTotal, setArchiveTotal] = useState(0);
  const [isArchiveLoaded, setIsArchiveLoaded] = useState(false);
  const [folders, setFolders] = useState<ArchiveFolder[]>([]);
  const folderSaveQueueRef = useRef<Promise<void>>(Promise.resolve());

  const archiveSessionsRef = useRef<ArchiveSession[]>(archiveSessions);
  const foldersRef = useRef<ArchiveFolder[]>(folders);
  const filesRef = useRef<FileItem[]>(files);
  const appStateRef = useRef(appState);
  const pendingArchiveReplacementsRef = useRef<Map<string, PendingArchiveReplacement>>(new Map());
  const archiveReplacementCleanupInFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    archiveSessionsRef.current = archiveSessions;
    foldersRef.current = folders;
    filesRef.current = files;
    appStateRef.current = appState;
  });

  const refreshArchiveSessions = useCallback(async () => {
    try {
      const result = await window.pywebview?.api?.get_completed_sessions?.(0);
      if (result?.ok && result.sessions) {
        setArchiveSessions(result.sessions);
        setArchiveTotal(result.total ?? result.sessions.length);
        try {
          localStorage.setItem(STORAGE_KEYS.HAS_SESSIONS_V1, String(result.sessions.length > 0));
        } catch (_) {}
      }
    } catch (_) {} finally {
      setIsArchiveLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (isArchiveLoaded) {
      try {
        localStorage.setItem(STORAGE_KEYS.HAS_SESSIONS_V1, String(archiveSessions.length > 0));
      } catch (_) {}
    }
  }, [archiveSessions, isArchiveLoaded]);

  const handleRenameSession = useCallback(async (sessionDir: string, name: string) => {
    const api = window.pywebview?.api;
    if (!api?.rename_session) throw new Error('Rinomina non disponibile in questa versione.');
    const result = await api.rename_session(sessionDir, name);
    if (!result?.ok) throw new Error(result?.error || 'Rinomina non riuscita.');
    const title = result.name ?? name.trim();
    const key = normalizeSessionPath(sessionDir);
    setArchiveSessions(prev => prev.map(session => normalizeSessionPath(session.session_dir) === key ? { ...session, name: title } : session));
    dispatch({ type: 'queue/rename_session', sessionDir, title });
    return title;
  }, [dispatch]);

  const handleOpenFailed = useCallback((_htmlPath: string, sessionDir: string) => {
    addNotification(
      'File non disponibile',
      'La sbobina non è più in questo browser: forse è stata eliminata o il browser ha svuotato i dati del sito.',
      'warning',
      'system',
    );
    if (sessionDir) {
      const target = normalizeSessionPath(sessionDir);
      setArchiveSessions(prev => prev.filter(s => normalizeSessionPath(s.session_dir) !== target));
      setArchiveTotal(prev => Math.max(0, prev - 1));
    }
  }, [addNotification]);

  const handleFoldersChange = useCallback(async (next: ArchiveFolder[]) => {
    foldersRef.current = next;
    setFolders(next);
    const save = folderSaveQueueRef.current.then(async () => {
      try {
        const response = await window.pywebview?.api?.save_archive_folders?.(next);
        if (response && !response.ok) throw new Error(response.error || 'Salvataggio non riuscito');
      } catch (error) {
        addNotification('Raccolte non salvate', getErrorMessage(error), 'error', 'system');
      }
    });
    folderSaveQueueRef.current = save;
    await save;
  }, [addNotification]);

  const deleteArchiveSessions = useCallback(async (
    sessionDirs: string[],
    options: DeleteArchiveSessionsOptions = {},
  ): Promise<string[]> => {
    const uniqueDirs: string[] = [];
    const seen = new Set<string>();
    for (const dir of sessionDirs) {
      const norm = normalizeSessionPath(dir);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      uniqueDirs.push(dir);
    }
    if (uniqueDirs.length === 0) return [];

    const errorContext = options.errorContext ?? (uniqueDirs.length === 1 ? 'sessione' : 'sessioni');
    const deleted: string[] = [];

    await Promise.all(uniqueDirs.map(async dir => {
      try {
        const res = await window.pywebview?.api?.delete_session?.(dir);
        if (res?.ok) {
          deleted.push(dir);
        } else {
          appendConsole(`❌ Errore eliminazione ${errorContext}: ${res?.error ?? 'errore sconosciuto'}`);
        }
      } catch (error) {
        appendConsole(`❌ Errore eliminazione ${errorContext}: ${getErrorMessage(error)}`);
      }
    }));

    if (deleted.length > 0) {
      const deletedNorm = new Set(deleted.map(normalizeSessionPath));
      setArchiveSessions(prev => prev.filter(s => !deletedNorm.has(normalizeSessionPath(s.session_dir))));
      setArchiveTotal(prev => Math.max(0, prev - deleted.length));
      if (options.removeFromQueue !== false) {
        dispatch({ type: 'queue/remove_sessions', sessionDirs: deleted });
      }
      const hasFolderRef = foldersRef.current.some(folder =>
        folder.session_dirs.some(d => deletedNorm.has(normalizeSessionPath(d))),
      );
      if (hasFolderRef) {
        const updated = foldersRef.current.map(folder => ({
          ...folder,
          session_dirs: folder.session_dirs.filter(d => !deletedNorm.has(normalizeSessionPath(d))),
        }));
        void handleFoldersChange(updated);
      }
    }

    if (deleted.length !== uniqueDirs.length) {
      await refreshArchiveSessions();
    }

    return deleted;
  }, [appendConsole, dispatch, handleFoldersChange, refreshArchiveSessions]);

  // Re-reads the archive and its folders: a backup import or a Drive sync changed them.
  const reloadArchive = useCallback(async () => {
    await refreshArchiveSessions();
    try {
      const res = await window.pywebview?.api?.get_archive_folders?.();
      if (res?.ok && res.folders) {
        setFolders(res.folders);
      }
    } catch (_) {}
  }, [refreshArchiveSessions]);

  const finalizeArchiveReplacement = useCallback(async (fileId: string) => {
    const pendingReplacement = pendingArchiveReplacementsRef.current.get(fileId);
    if (!pendingReplacement || archiveReplacementCleanupInFlightRef.current.has(fileId)) return;
    archiveReplacementCleanupInFlightRef.current.add(fileId);
    const currentFile = filesRef.current.find(file => file.id === fileId);
    const deletableSessions = filterArchiveSessionsForReplacement(
      {
        name: pendingReplacement.fileName,
        path: pendingReplacement.inputPath || currentFile?.path,
        size: pendingReplacement.fileSize ?? currentFile?.size ?? 0,
      },
      pendingReplacement.sessions,
    );
    const rawNewDir = currentFile?.outputDir
      || (currentFile?.outputHtml ? String(currentFile.outputHtml).replace(/[^/\\]+$/, '').replace(/[/\\]+$/, '') : undefined);
    const newOutputDirNorm = rawNewDir ? normalizeSessionPath(rawNewDir) : null;
    const targetDirs = deletableSessions
      .filter(session => !newOutputDirNorm || normalizeSessionPath(session.session_dir) !== newOutputDirNorm)
      .map(session => session.session_dir);
    try {
      await deleteArchiveSessions(targetDirs, {
        errorContext: `sessione archiviata per ${pendingReplacement.fileName}`,
        removeFromQueue: false,
      });
    } finally {
      pendingArchiveReplacementsRef.current.delete(fileId);
      archiveReplacementCleanupInFlightRef.current.delete(fileId);
    }
  }, [deleteArchiveSessions]);

  useEffect(() => {
    const currentFileIds = new Set(files.map(f => f.id));
    for (const fileId of pendingArchiveReplacementsRef.current.keys()) {
      if (!currentFileIds.has(fileId)) {
        pendingArchiveReplacementsRef.current.delete(fileId);
        archiveReplacementCleanupInFlightRef.current.delete(fileId);
      }
    }
    for (const file of files) {
      if (file.status === 'done' && pendingArchiveReplacementsRef.current.has(file.id)) {
        void finalizeArchiveReplacement(file.id);
      }
    }
  }, [files, finalizeArchiveReplacement]);

  // Initial load when api is ready
  useEffect(() => {
    if (!apiReady) return;
    void refreshArchiveSessions();
    window.pywebview?.api?.get_archive_folders?.().then(res => {
      if (res?.ok && res.folders) setFolders(res.folders);
    }).catch(() => {});
  }, [apiReady, refreshArchiveSessions]);

  const executeRetryFromArchive = useCallback(async (session: ArchiveSession) => {
    const normDir = normalizeSessionPath(session.session_dir);
    const existing = filesRef.current.find(f => normalizeSessionPath(f.outputDir) === normDir);

    if (existing?.isRetryingBlocks) {
      addNotification('Retry in corso', 'Retry già in corso per questa sessione.', 'warning', 'processing');
      return;
    }
    if (appStateRef.current !== 'idle') {
      addNotification('Elaborazione in corso', 'Elaborazione in corso: riprova al termine.', 'warning', 'processing');
      return;
    }

    setActivePage('queue');
    const fileId = existing ? existing.id : `archive-${Date.now()}`;
    if (!existing) {
      const newFile: FileItem = {
        id: fileId,
        name: session.name,
        size: session.input_size ?? 0,
        duration: session.duration_sec ?? 0,
        status: 'processing',
        progress: 0,
        phase: 2,
        path: session.input_path,
        outputHtml: session.html_path,
        outputDir: session.session_dir,
        completedAt: session.completed_at_iso ? new Date(session.completed_at_iso).getTime() : Date.now(),
        effectiveModel: session.effective_model,
        completionStatus: 'completed_with_warnings',
        revisionFailedBlocks: session.revision_failed_blocks,
        isRetryingBlocks: true,
      };
      dispatch({ type: 'queue/prepend', files: [newFile] });
    } else {
      dispatch({ type: 'queue/set_retrying_blocks', id: fileId, value: true });
    }
    try {
      await settleRevisionRetry(handleRetryFailedRevisionBlocks(session.session_dir, fileId), 'Archive retry error:');
    } finally {
      dispatch({ type: 'queue/set_retrying_blocks', id: fileId, value: false });
    }
  }, [handleRetryFailedRevisionBlocks, addNotification, setActivePage, dispatch]);

  const archiveFiltered = useMemo(() => {
    // Completed files show in Recenti and in the archive; only work still in progress is hidden here.
    const activeHtmlPaths = new Set(files.filter(f => f.status !== 'done').map(f => normalizeSessionPath(f.outputHtml)).filter(Boolean));
    const currentFileIds = new Set(files.map(f => f.id));
    const pendingSessionDirs = new Set<string>();
    const pendingHtmlPaths = new Set<string>();

    for (const [fileId, replacement] of pendingArchiveReplacementsRef.current.entries()) {
      if (currentFileIds.has(fileId)) {
        for (const s of replacement.sessions) {
          if (s.session_dir) {
            pendingSessionDirs.add(normalizeSessionPath(s.session_dir));
          }
          if (s.html_path) {
            pendingHtmlPaths.add(normalizeSessionPath(s.html_path));
          }
        }
      }
    }

    return archiveSessions.filter(
      s => !activeHtmlPaths.has(normalizeSessionPath(s.html_path))
        && !pendingHtmlPaths.has(normalizeSessionPath(s.html_path))
        && !pendingSessionDirs.has(normalizeSessionPath(s.session_dir)),
    );
  }, [archiveSessions, files]);

  const completedSessionFolderMap = useMemo(() => {
    const map = new Map<string, ArchiveFolder>();
    for (const folder of folders) {
      const displayFolder = getFolderPresentation(folder, folders);
      for (const dir of folder.session_dirs) map.set(normalizeSessionPath(dir), displayFolder);
    }
    return map;
  }, [folders]);

  return {
    archiveSessions,
    setArchiveSessions,
    archiveTotal,
    setArchiveTotal,
    isArchiveLoaded,
    folders,
    setFolders,
    archiveSessionsRef,
    foldersRef,
    pendingArchiveReplacementsRef,
    refreshArchiveSessions,
    deleteArchiveSessions,
    handleRenameSession,
    handleOpenFailed,
    handleFoldersChange,
    reloadArchive,
    finalizeArchiveReplacement,
    executeRetryFromArchive,
    archiveFiltered,
    completedSessionFolderMap,
  };
}

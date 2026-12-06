import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { useArchiveSync } from './useArchiveSync';
import type { PywebviewApi, ArchiveSession, ArchiveFolder } from '../bridge';
import type { FileItem } from '../appState';

describe('useArchiveSync', () => {
  const dispatch = vi.fn();
  const setActivePage = vi.fn();
  const appendConsole = vi.fn();
  const addNotification = vi.fn();
  const handleRetryFailedRevisionBlocks = vi.fn();

  const mockSession: ArchiveSession = {
    session_dir: '/path/to/session1',
    name: 'Lecture 1',
    html_path: '/path/to/session1/Lecture 1.html',
    completed_at_iso: '2026-08-24T00:00:00Z',
    effective_model: 'gemini-2.5-flash',
    input_path: '/audio/lecture1.mp3',
    input_size: 1024,
    duration_sec: 120,
    completion_status: 'completed',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    delete window.pywebview;
    localStorage.clear();
  });

  it('updates only the display name after successful persistence and retains the old name on failure', async () => {
    const rename_session = vi.fn().mockResolvedValueOnce({ ok: false, error: 'Disco pieno' }).mockResolvedValueOnce({ ok: true, name: 'Nuovo titolo' });
    window.pywebview = { api: { rename_session } };
    const { result } = renderHook(() => useArchiveSync({ files: [], dispatch, setActivePage,
      appState: 'idle', apiReady: false, appendConsole, addNotification, handleRetryFailedRevisionBlocks }));
    act(() => result.current.setArchiveSessions([mockSession]));
    await act(async () => {
      await expect(result.current.handleRenameSession(mockSession.session_dir, 'Nuovo titolo')).rejects.toThrow('Disco pieno');
    });
    expect(result.current.archiveSessions).toEqual([mockSession]);
    await act(async () => { await result.current.handleRenameSession(mockSession.session_dir, 'Nuovo titolo'); });
    expect(result.current.archiveSessions).toEqual([{ ...mockSession, name: 'Nuovo titolo' }]);
    // The same session may also be in Recenti, so only the successful rename reaches the queue.
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: 'queue/rename_session', sessionDir: mockSession.session_dir, title: 'Nuovo titolo' });
  });

  it('saves consecutive hierarchy edits in order and reports failed persistence', async () => {
    let release: (value: { ok: boolean }) => void = () => {};
    const firstSave = new Promise<{ ok: boolean }>(resolve => { release = resolve; });
    const save = vi.fn().mockReturnValueOnce(firstSave).mockResolvedValueOnce({ ok: false, error: 'Disk full' }).mockResolvedValue({ ok: true });
    window.pywebview = { api: { save_archive_folders: save } as unknown as PywebviewApi };
    const { result } = renderHook(() => useArchiveSync({ files: [], dispatch, setActivePage, appState: 'idle', apiReady: false, appendConsole, addNotification, handleRetryFailedRevisionBlocks }));
    const first: ArchiveFolder[] = [{ id: 'year', name: 'Anno', color: '', session_dirs: [] }];
    const second: ArchiveFolder[] = [...first, { id: 'course', name: 'Corso', color: '', parent_id: 'year', session_dirs: [mockSession.session_dir] }];
    let save1!: Promise<void>; let save2!: Promise<void>;
    await act(async () => {
      save1 = result.current.handleFoldersChange(first);
      save2 = result.current.handleFoldersChange(second);
      await Promise.resolve();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(result.current.folders).toEqual(second);
    await act(async () => { release({ ok: true }); await Promise.all([save1, save2]); });
    expect(save.mock.calls.map(call => call[0])).toEqual([first, second]);
    expect(addNotification).toHaveBeenCalledWith('Raccolte non salvate', 'Disk full', 'error', 'system');
    await act(async () => { await result.current.handleFoldersChange(second); });
    expect(save).toHaveBeenCalledTimes(3);
    expect(result.current.completedSessionFolderMap.get(mockSession.session_dir)).toMatchObject({ displayName: 'Anno › Corso', fullPath: 'Anno › Corso', color: '#94A3B8' });
  });

  it('loads sessions when API is ready', async () => {
    const mockApi: Partial<PywebviewApi> = {
      get_completed_sessions: vi.fn().mockResolvedValue({
        ok: true,
        sessions: [mockSession],
        total: 1,
      }),
      get_archive_folders: vi.fn().mockResolvedValue({
        ok: true,
        folders: [{ id: 'f1', name: 'Folder 1', session_dirs: [mockSession.session_dir] }],
      }),
    };
    window.pywebview = { api: mockApi as PywebviewApi };

    const { result } = renderHook(() =>
      useArchiveSync({
        files: [],
        dispatch,
        setActivePage,
        appState: 'idle',
        apiReady: true,
        appendConsole,
        addNotification,
        handleRetryFailedRevisionBlocks,
      }),
    );

    await act(async () => {
      await result.current.refreshArchiveSessions();
    });

    expect(result.current.archiveSessions).toHaveLength(1);
    expect(result.current.archiveTotal).toBe(1);
    expect(result.current.isArchiveLoaded).toBe(true);
    expect(result.current.archiveFiltered).toHaveLength(1);
  });

  it('keeps completed Recenti sessions in the archive but hides ones still being reprocessed', async () => {
    const mockApi: Partial<PywebviewApi> = {
      get_completed_sessions: vi.fn().mockResolvedValue({
        ok: true,
        sessions: [mockSession],
        total: 1,
      }),
    };
    window.pywebview = { api: mockApi as PywebviewApi };

    const { result } = renderHook(() =>
      useArchiveSync({
        files: [
          {
            id: 'file-1',
            name: 'Lecture 1',
            size: 1024,
            duration: 120,
            status: 'done',
            progress: 100,
            phase: 3,
            outputHtml: mockSession.html_path,
          },
        ],
        dispatch,
        setActivePage,
        appState: 'idle',
        apiReady: true,
        appendConsole,
        addNotification,
        handleRetryFailedRevisionBlocks,
      }),
    );

    await act(async () => {
      await result.current.refreshArchiveSessions();
    });

    expect(result.current.archiveSessions).toHaveLength(1);
    expect(result.current.archiveFiltered).toHaveLength(1);

    const { result: retrying } = renderHook(() =>
      useArchiveSync({
        files: [
          {
            id: 'file-1',
            name: 'Lecture 1',
            size: 1024,
            duration: 120,
            status: 'processing',
            isRetryingBlocks: true,
            progress: 0,
            phase: 2,
            outputHtml: mockSession.html_path,
          },
        ],
        dispatch,
        setActivePage,
        appState: 'processing',
        apiReady: true,
        appendConsole,
        addNotification,
        handleRetryFailedRevisionBlocks,
      }),
    );

    await act(async () => {
      await retrying.current.refreshArchiveSessions();
    });

    expect(retrying.current.archiveFiltered).toHaveLength(0);
  });

  it('reloads the archive and its folders after an import or a Drive sync', async () => {
    const mockApi: Partial<PywebviewApi> = {
      get_completed_sessions: vi.fn().mockResolvedValue({ ok: true, sessions: [] }),
      get_archive_folders: vi.fn().mockResolvedValue({
        ok: true,
        folders: [{ id: 'f1', name: 'New Folder', session_dirs: [] }],
      }),
    };
    window.pywebview = { api: mockApi as PywebviewApi };

    const { result } = renderHook(() =>
      useArchiveSync({
        files: [],
        dispatch,
        setActivePage,
        appState: 'idle',
        apiReady: true,
        appendConsole,
        addNotification,
        handleRetryFailedRevisionBlocks,
      }),
    );

    await act(async () => {
      await result.current.reloadArchive();
    });

    expect(mockApi.get_completed_sessions).toHaveBeenCalled();
    expect(result.current.folders).toHaveLength(1);
  });

  it('filters out pending archive replacement sessions across refreshes and restores them if file is canceled', async () => {
    const mockApi: Partial<PywebviewApi> = {
      get_completed_sessions: vi.fn().mockResolvedValue({
        ok: true,
        sessions: [mockSession],
        total: 1,
      }),
    };
    window.pywebview = { api: mockApi as PywebviewApi };

    let currentFiles: FileItem[] = [
      {
        id: 'replacement-1',
        name: 'Lecture 1',
        size: 1024,
        duration: 120,
        status: 'queued',
        progress: 0,
        phase: 0,
      },
    ];

    const { result, rerender } = renderHook(
      ({ files }: { files: FileItem[] }) =>
        useArchiveSync({
          files,
          dispatch,
          setActivePage,
          appState: 'idle',
          apiReady: true,
          appendConsole,
          addNotification,
          handleRetryFailedRevisionBlocks,
        }),
      { initialProps: { files: currentFiles } },
    );

    // Register pending replacement
    result.current.pendingArchiveReplacementsRef.current.set('replacement-1', {
      fileName: 'Lecture 1',
      inputPath: mockSession.input_path,
      sessions: [mockSession],
    });

    // Refresh archive (simulating user clicking refresh button)
    await act(async () => {
      await result.current.refreshArchiveSessions();
    });

    // Backend returned the session on disk
    expect(result.current.archiveSessions).toHaveLength(1);
    // But archiveFiltered excludes it because replacement-1 is still queued
    expect(result.current.archiveFiltered).toHaveLength(0);

    // Now simulate user canceling/removing replacement-1 from the queue
    currentFiles = [];
    rerender({ files: currentFiles });

    // The session should immediately reappear in archiveFiltered
    expect(result.current.archiveFiltered).toHaveLength(1);
    expect(result.current.archiveFiltered[0].session_dir).toBe(mockSession.session_dir);
  });

  it('deleteArchiveSessions checks per-item ok, prunes folders/queue, and refreshes on partial failure', async () => {
    const secondSession: ArchiveSession = {
      ...mockSession,
      session_dir: '/path/to/session2',
      name: 'Lecture 2',
      html_path: '/path/to/session2/Lecture 2.html',
    };
    const delete_session = vi.fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'Permesso negato' });
    const get_completed_sessions = vi.fn().mockResolvedValue({
      ok: true,
      sessions: [secondSession],
      total: 1,
    });
    const save_archive_folders = vi.fn().mockResolvedValue({ ok: true });
    window.pywebview = {
      api: { delete_session, get_completed_sessions, save_archive_folders } as unknown as PywebviewApi,
    };

    const { result } = renderHook(() =>
      useArchiveSync({
        files: [],
        dispatch,
        setActivePage,
        appState: 'idle',
        apiReady: false,
        appendConsole,
        addNotification,
        handleRetryFailedRevisionBlocks,
      }),
    );

    act(() => {
      result.current.setArchiveSessions([mockSession, secondSession]);
      result.current.setArchiveTotal(2);
      result.current.setFolders([
        { id: 'f1', name: 'Corso', color: '', session_dirs: [mockSession.session_dir, secondSession.session_dir] },
      ]);
    });

    let deleted: string[] = [];
    await act(async () => {
      deleted = await result.current.deleteArchiveSessions([mockSession.session_dir, secondSession.session_dir]);
    });

    expect(deleted).toEqual([mockSession.session_dir]);
    expect(dispatch).toHaveBeenCalledWith({ type: 'queue/remove_sessions', sessionDirs: [mockSession.session_dir] });
    expect(result.current.folders[0].session_dirs).toEqual([secondSession.session_dir]);
    expect(appendConsole).toHaveBeenCalledWith(expect.stringContaining('Permesso negato'));
    // Partial failure triggers a refresh to reconcile with storage.
    expect(get_completed_sessions).toHaveBeenCalledTimes(1);
    expect(result.current.archiveSessions).toEqual([secondSession]);
  });

  it('web: finalizeArchiveReplacement deletes the superseded local://<old-uuid> session when the re-picked file finishes', async () => {
    const oldSession: ArchiveSession = {
      ...mockSession,
      session_dir: 'web-session://old',
      name: 'Lezione 3',
      html_path: 'web-session://old/index.html',
      input_path: 'local://old-uuid/Lezione 3.mp3',
      input_name: 'Lezione 3.mp3',
      input_size: 48_123_456,
    };
    const delete_session = vi.fn().mockResolvedValue({ ok: true });
    window.pywebview = { api: { delete_session } as unknown as PywebviewApi };

    const repickedQueued: FileItem = {
      id: 'replacement-web-1',
      name: 'Lezione 3.mp3',
      path: 'local://new-uuid/Lezione 3.mp3',
      size: 48_123_456,
      duration: 0,
      status: 'queued',
      progress: 0,
      phase: 0,
    };

    const { result, rerender } = renderHook(
      ({ files }: { files: FileItem[] }) =>
        useArchiveSync({
          files,
          dispatch,
          setActivePage,
          appState: 'idle',
          apiReady: false,
          appendConsole,
          addNotification,
          handleRetryFailedRevisionBlocks,
        }),
      { initialProps: { files: [repickedQueued] } },
    );

    act(() => {
      result.current.setArchiveSessions([oldSession]);
      result.current.setArchiveTotal(1);
      result.current.pendingArchiveReplacementsRef.current.set('replacement-web-1', {
        fileName: 'Lezione 3.mp3',
        inputPath: 'local://new-uuid/Lezione 3.mp3',
        fileSize: 48_123_456,
        sessions: [oldSession],
      });
    });

    await act(async () => {
      rerender({
        files: [{
          ...repickedQueued,
          status: 'done',
          progress: 100,
          phase: 3,
          outputDir: 'web-session://new',
          outputHtml: 'web-session://new/index.html',
        }],
      });
    });

    expect(delete_session).toHaveBeenCalledTimes(1);
    expect(delete_session).toHaveBeenCalledWith('web-session://old');
    expect(result.current.archiveSessions).toEqual([]);
  });
});

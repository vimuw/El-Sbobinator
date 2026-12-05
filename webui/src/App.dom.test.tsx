import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import App from './App';
import { useApiReady } from './hooks/useApiReady';
import { useBridgeCallbacks } from './hooks/useBridgeCallbacks';
import { useQueuePersistence } from './hooks/useQueuePersistence';
import { STORAGE_KEYS } from './storageKeys';
import { BUG_REPORT_URL } from './branding';
import { setHostCapabilities } from './hostCapabilities';
import { setMovedAddressNotice } from './movedAddress';
import type { FileDonePayload, ProcessingAction } from './appState';
import type { PywebviewApi } from './bridge';

const motionCache = new Map<string, React.ForwardRefExoticComponent<React.PropsWithoutRef<Record<string, unknown>> & React.RefAttributes<unknown>>>();
const { logoAnimationControls } = vi.hoisted(() => ({
  logoAnimationControls: { start: vi.fn(), stop: vi.fn(), set: vi.fn() },
}));
vi.mock('motion/react', () => ({
  motion: new Proxy({}, {
    get: (_: unknown, tag: string) => {
      if (!motionCache.has(tag)) {
        motionCache.set(
          tag,
          React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
            const { initial: _i, animate: _a, exit: _e, transition: _t, layout: _l, variants: _v, layoutId: _li, whileTap: _wt, whileHover: _wh, onAnimationStart: _as, onAnimationComplete: _ac, custom: _c, ...rest } = props;
            return React.createElement(tag, { ...rest, ref: ref as React.Ref<unknown> });
          })
        );
      }
      return motionCache.get(tag);
    },
  }),
  AnimatePresence: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  MotionConfig: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  useSpring: (v: unknown) => ({ get: () => v, set: vi.fn() }),
  useTransform: (source: { get: () => unknown }, transform: (value: unknown) => unknown) => transform(source.get()),
  useAnimation: () => ({ start: vi.fn(), stop: vi.fn() }),
  useAnimationControls: () => logoAnimationControls,
  useMotionValue: (v: unknown) => ({ get: () => v, set: vi.fn() }),
  // The console's fold (QueuePage) and the eased heights (AutoHeight, ConsolePanel).
  useIsPresent: () => true,
  animate: () => ({ stop: vi.fn(), finished: Promise.resolve() }),
}));

vi.mock('./hooks/useApiReady');

const mockApiReadyDefault = {
  apiReady: true,
  bridgeDelayed: false,
  apiKey: '',
  setApiKey: vi.fn(),
  fallbackKeys: [],
  setFallbackKeys: vi.fn(),
  preferredModel: 'gemini-2.5-flash',
  setPreferredModel: vi.fn(),

  availableModels: [],
  refreshSettings: vi.fn(),
};

const mockApiReadyWithKey = {
  ...mockApiReadyDefault,
  apiReady: true,
  apiKey: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345',
};

vi.mock('./hooks/useQueuePersistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./hooks/useQueuePersistence')>();
  return {
    ...actual,
    useQueuePersistence: vi.fn(),
  };
});

vi.mock('./hooks/useBridgeCallbacks', () => ({
  useBridgeCallbacks: vi.fn().mockReturnValue(undefined),
}));

vi.mock('./hooks/usePreview', () => ({
  usePreview: () => ({
    preview: { content: null, title: '', path: '', audioSrc: null, fileId: null, sourcePath: '', sessionDir: '', audioRelinkNeeded: false, initAudio: {} },
    openPreview: vi.fn(),
    closePreview: vi.fn(),
    relinkPreviewAudio: vi.fn(),
    handleAudioStateChange: vi.fn(),
    handleScrollTopChange: vi.fn(),
  }),
}));

vi.mock('./components/EditorFullPage', () => ({
  EditorFullPage: () => null,
}));

function setPywebview(api: Record<string, unknown> | undefined) {
  Object.defineProperty(window, 'pywebview', {
    value: api === undefined ? undefined : { api },
    writable: true,
    configurable: true,
  });
}

function setElSbobinatorBridge() {
  const callbacks: Record<string, (...args: unknown[]) => void> = {};
  Object.defineProperty(window, 'elSbobinatorBridge', {
    value: {
      onSetCurrentFile: (cb: (...args: unknown[]) => void) => { callbacks['setCurrentFile'] = cb; },
      onFileDone: (cb: (...args: unknown[]) => void) => { callbacks['fileDone'] = cb; },
      onFileFailed: (cb: (...args: unknown[]) => void) => { callbacks['fileFailed'] = cb; },
      onProcessDone: (cb: (...args: unknown[]) => void) => { callbacks['processDone'] = cb; },
      onWorkTotals: (cb: (...args: unknown[]) => void) => { callbacks['workTotals'] = cb; },
      onWorkDone: (cb: (...args: unknown[]) => void) => { callbacks['workDone'] = cb; },
      onStepTime: (cb: (...args: unknown[]) => void) => { callbacks['stepTime'] = cb; },
      onAskNewKey: (cb: (...args: unknown[]) => void) => { callbacks['askNewKey'] = cb; },
    },
    writable: true,
    configurable: true,
  });
  return callbacks;
}

beforeEach(() => {
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  localStorage.clear();
  setPywebview({
    get_completed_sessions: vi.fn().mockResolvedValue({ ok: true, sessions: [] }),
    get_archive_folders: vi.fn().mockResolvedValue({ ok: true, folders: [] }),
  });
  setElSbobinatorBridge();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network')));
  vi.mocked(useApiReady).mockReturnValue(mockApiReadyDefault);
  vi.mocked(useBridgeCallbacks).mockReturnValue(undefined);
});

afterEach(() => {
  localStorage.clear();
  setPywebview(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('App', () => {
  it('renders the app header with logo', async () => {
    await act(async () => { render(<App />); });
    const sidebar = screen.getByRole('navigation');
    const logo = within(sidebar).getByRole('img', { name: 'El Sbobinator' });
    expect(logo.tagName.toLowerCase()).toBe('svg');
  });

  it('renders in setup mode when no API key is set', async () => {
    await act(async () => { render(<App />); });
    // The default 1 s wait times out under the parallel coverage run.
    expect(await screen.findByText('Configura la tua API Key', {}, { timeout: 5000 })).toBeTruthy();
  });

  it('renders loading connection screen when API is not ready', async () => {
    vi.mocked(useApiReady).mockReturnValue({
      ...mockApiReadyDefault,
      apiReady: false,
    });
    await act(async () => { render(<App />); });
    expect(await screen.findByText('Connessione in corso...')).toBeTruthy();
  });

  it('renders warning when API bridge is delayed', async () => {
    vi.mocked(useApiReady).mockReturnValue({
      ...mockApiReadyDefault,
      apiReady: false,
      bridgeDelayed: true,
    });
    await act(async () => { render(<App />); });
    expect(await screen.findByText(/Il caricamento sta impiegando più tempo del previsto/)).toBeTruthy();
  });

  it('renders footer with GitHub link', async () => {
    await act(async () => { render(<App />); });
    expect(screen.getByRole('link', { name: 'Progetto Open-Source — GitHub' })).toBeTruthy();
  });

  it('shows no moved-address notice unless the web start-up asked for it', async () => {
    await act(async () => { render(<App />); });
    expect(screen.queryByTestId('moved-address-banner')).toBeNull();
  });

  it('opens the backup in Archiviazione from the moved-address notice, and only from there', async () => {
    setMovedAddressNotice(true);
    try {
      await act(async () => { render(<App />); });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Apri il backup' }));
      });
      expect(await screen.findByRole('heading', { name: 'Archiviazione', level: 2 }, { timeout: 5000 })).toBeTruthy();

      // Closing forgets the request: the settings button opens where the user left them.
      await act(async () => { fireEvent.click(screen.getByText('Generale').closest('button')!); });
      await act(async () => { fireEvent.click(screen.getByLabelText('Chiudi finestra')); });
      await act(async () => { fireEvent.click(screen.getByLabelText('Apri impostazioni')); });
      expect(await screen.findByRole('heading', { name: 'Generale', level: 2 }, { timeout: 5000 })).toBeTruthy();
    } finally {
      setMovedAddressNotice(false);
    }
  });

  it('does not render Ko-fi link in footer', async () => {
    await act(async () => { render(<App />); });
    expect(screen.queryByText(/caffè/)).toBeNull();
  });

  it('shows API key input in setup mode', async () => {
    await act(async () => { render(<App />); });
    expect(await screen.findByPlaceholderText(/Incolla qui la tua API Key/)).toBeTruthy();
  });

  it('settings button opens settings modal', async () => {
    await act(async () => { render(<App />); });
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Apri impostazioni'));
    });
    expect(await screen.findByRole('heading', { name: /Impostazioni/ }, { timeout: 5000 })).toBeTruthy();
  });

  it('offers no console in setup mode, and marks the settings gear for the missing key', async () => {
    await act(async () => { render(<App />); });
    expect(screen.queryByRole('button', { name: 'Mostra console' })).toBeNull();
    expect(screen.getByLabelText('Apri impostazioni').getAttribute('aria-description')).toBe('Attenzione: manca la chiave API');
  });

});

describe('App — ready-empty mode (valid API key, no files)', () => {
  beforeEach(() => {
    vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
  });

  it('shows DropZone when api key is valid and no files queued', async () => {
    await act(async () => { render(<App />); });
    expect(screen.getByText('Trascina i file qui')).toBeTruthy();
  });

  it('leaves the settings gear unmarked while the key is ready', async () => {
    await act(async () => { render(<App />); });
    const settings = screen.getByLabelText('Apri impostazioni');
    expect(settings.getAttribute('aria-description')).toBeNull();
    expect(settings.querySelector('.sidebar-badge')).toBeNull();
  });

  it('footer links are visible', async () => {
    await act(async () => { render(<App />); });
    expect(screen.getByRole('link', { name: 'Progetto Open-Source — GitHub' })).toBeTruthy();
    expect(screen.queryByText(/caffè/)).toBeNull();
  });

  it('offers no console while the queue is empty', async () => {
    await act(async () => { render(<App />); });
    expect(screen.queryByRole('button', { name: 'Mostra console' })).toBeNull();
  });

  it('offers the console in the Dashboard when files are in queue, and takes it away when the queue becomes empty', async () => {
    let localDispatch: React.Dispatch<ProcessingAction> | null = null;
    vi.mocked(useQueuePersistence).mockImplementation((_files, _structuralVersion, dispatch) => {
      localDispatch = dispatch;
      React.useEffect(() => {
        dispatch({
          type: 'queue/add',
          files: [{
            id: 'file-1',
            name: 'lesson.mp3',
            size: 123,
            duration: 60,
            path: 'C:\\Media\\lesson.mp3',
            status: 'queued',
            progress: 0,
            phase: 0,
          }],
        });
      }, [dispatch]);
    });

    await act(async () => { render(<App />); });
    // Not in the sidebar any more: in the page, where the console goes.
    const consoleBtn = screen.getByRole('button', { name: 'Mostra console' });
    expect(consoleBtn.closest('nav')).toBeNull();

    await act(async () => {
      fireEvent.click(consoleBtn);
    });
    expect(screen.getByRole('heading', { name: 'Console' })).toBeTruthy();
    expect(localStorage.getItem(STORAGE_KEYS.SHOW_CONSOLE)).toBe('true');
    expect(screen.queryByRole('button', { name: 'Mostra console' })).toBeNull();

    await act(async () => {
      localDispatch({ type: 'queue/remove', id: 'file-1' });
    });

    expect(screen.queryByRole('button', { name: 'Mostra console' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Console' })).toBeNull();
  });

  it('preserves showConsole state across app restarts when persisted queue has files', async () => {
    localStorage.setItem(STORAGE_KEYS.SHOW_CONSOLE, 'true');
    localStorage.setItem(STORAGE_KEYS.QUEUE_V1, JSON.stringify([{
      id: 'done-1',
      name: 'lesson-done.mp3',
      size: 1024,
      duration: 120,
      status: 'done',
      completedAt: Date.now(),
    }]));

    await act(async () => { render(<App />); });

    expect(screen.getByRole('heading', { name: 'Console' })).toBeTruthy();
    expect(localStorage.getItem(STORAGE_KEYS.SHOW_CONSOLE)).toBe('true');

    // The panel closes itself, and the choice is kept for the next start.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Chiudi console' }));
    });
    expect(screen.queryByRole('heading', { name: 'Console' })).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.SHOW_CONSOLE)).toBe('false');
    expect(screen.getByRole('button', { name: 'Mostra console' })).toBeTruthy();
  });
});

describe('App — executeRetryFromArchive concurrency protection', () => {
  beforeEach(() => {
    vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
  });

  it('guards against concurrent retry triggers in executeRetryFromArchive', async () => {
    const testSession = {
      session_dir: 'C:\\sessions\\session-1',
      name: 'Lezione test',
      html_path: '', // Empty string to prevent filtering from Archive list
      input_path: 'C:\\audio\\test-session.mp3',
      input_size: 1000,
      duration_sec: 120,
      completed_at_iso: '2026-05-22T23:54:52+02:00',
      effective_model: 'gemini-2.5-flash',
      revision_failed_blocks: [1, 2],
    };

    const retryFailed = vi.fn().mockImplementation(() => new Promise(() => {}));

    setPywebview({
      get_completed_sessions: vi.fn().mockResolvedValue({ ok: true, sessions: [testSession] }),
      get_archive_folders: vi.fn().mockResolvedValue({ ok: true, folders: [] }),
      retry_failed_revision_blocks: retryFailed,
    });

    await act(async () => {
      render(<App />);
    });

    // Switch to Archive page (second sidebar button)
    await act(async () => {
      const navButtons = document.querySelectorAll('.sidebar-nav-item');
      fireEvent.click(navButtons[1]);
    });

    // Verify session card is shown on Archive page
    expect((await screen.findAllByText('Lezione test')).length).toBeGreaterThan(0);

    // Click "Riprova revisione" button on the session card
    await act(async () => {
      fireEvent.click(screen.getByText('Riprova revisione'));
    });

    // Check that confirm modal is shown
    expect(await screen.findByRole('heading', { name: 'Ripristinare e riprovare la revisione?' })).toBeTruthy();

    // Click "Riprova revisione" in the confirm modal
    await act(async () => {
      const confirmButton = document.querySelector('.modal-action-button.is-danger');
      if (confirmButton) fireEvent.click(confirmButton);
    });

    // Verify "Riprovo…" spinner/text is shown (meaning the file item was added and isRetryingBlocks is true)
    expect(await screen.findByText('Riprovo…')).toBeTruthy();
    expect(await screen.findByText('Revisione delle sezioni mancanti')).toBeTruthy();

    // Now go back to Archive page to trigger second retry
    await act(async () => {
      const navButtons = document.querySelectorAll('.sidebar-nav-item');
      fireEvent.click(navButtons[1]);
    });

    // Click "Riprova revisione" on the card again
    await act(async () => {
      fireEvent.click(screen.getByText('Riprova revisione'));
    });

    // Confirm dialog shown again
    expect(await screen.findByRole('heading', { name: 'Ripristinare e riprovare la revisione?' })).toBeTruthy();

    // Click "Riprova revisione" in the confirm modal again
    await act(async () => {
      const confirmButton = document.querySelector('.modal-action-button.is-danger');
      if (confirmButton) fireEvent.click(confirmButton);
    });

    // This will call executeRetryFromArchive again while the first one is still running.
    // Let's verify that the toast warning "Retry già in corso per questa sessione." is displayed!
    expect(await screen.findByText('Retry già in corso per questa sessione.')).toBeTruthy();
  });

  it('displays the general failure toast when retry fails with general error', async () => {
    const testSession = {
      session_dir: 'C:\\sessions\\session-2',
      name: 'Lezione errore generale',
      html_path: '',
      input_path: 'C:\\audio\\error-session.mp3',
      input_size: 1000,
      duration_sec: 120,
      completed_at_iso: '2026-05-22T23:54:52+02:00',
      effective_model: 'gemini-2.5-flash',
      revision_failed_blocks: [1],
    };

    const retryFailed = vi.fn().mockResolvedValue({
      ok: false,
      error: 'API key mancante sul disco',
    });

    setPywebview({
      get_completed_sessions: vi.fn().mockResolvedValue({ ok: true, sessions: [testSession] }),
      get_archive_folders: vi.fn().mockResolvedValue({ ok: true, folders: [] }),
      retry_failed_revision_blocks: retryFailed,
    });

    await act(async () => {
      render(<App />);
    });

    // Switch to Archive page (second sidebar button)
    await act(async () => {
      const navButtons = document.querySelectorAll('.sidebar-nav-item');
      fireEvent.click(navButtons[1]);
    });

    // Verify session card is shown
    expect((await screen.findAllByText('Lezione errore generale')).length).toBeGreaterThan(0);

    // Click "Riprova revisione" button
    await act(async () => {
      fireEvent.click(screen.getByText('Riprova revisione'));
    });

    // Confirm dialog shown
    expect(await screen.findByRole('heading', { name: 'Ripristinare e riprovare la revisione?' })).toBeTruthy();

    // Click "Riprova revisione" in the confirm modal
    await act(async () => {
      const confirmButton = document.querySelector('.modal-action-button.is-danger');
      if (confirmButton) fireEvent.click(confirmButton);
    });

    // Verify "API key mancante sul disco" toast is displayed!
    expect(await screen.findByText('API key mancante sul disco')).toBeTruthy();
  });

  it('updates isRetryingBlocks and guards against concurrent retries when Toast "Riprova" is clicked', async () => {
    const testSession = {
      session_dir: 'C:\\sessions\\session-3',
      name: 'Lezione avvisi toast',
      html_path: '',
      input_path: 'C:\\audio\\toast-session.mp3',
      input_size: 1000,
      duration_sec: 120,
      completed_at_iso: '2026-05-22T23:54:52+02:00',
      effective_model: 'gemini-2.5-flash',
      revision_failed_blocks: [1, 2, 3],
    };

    const retryFailed = vi.fn().mockImplementation(() => new Promise(() => {}));

    setPywebview({
      get_completed_sessions: vi.fn().mockResolvedValue({ ok: true, sessions: [testSession] }),
      get_archive_folders: vi.fn().mockResolvedValue({ ok: true, folders: [] }),
      retry_failed_revision_blocks: retryFailed,
    });

    vi.mocked(useQueuePersistence).mockImplementation((_files, _structuralVersion, dispatch) => {
      React.useEffect(() => {
        dispatch({
          type: 'queue/add',
          files: [{
            id: 'file-toast-1',
            name: 'Lezione avvisi toast',
            size: 1000,
            duration: 120,
            path: 'C:\\audio\\toast-session.mp3',
            status: 'done',
            progress: 100,
            phase: 3,
            outputDir: 'C:\\sessions\\session-3',
            outputHtml: 'C:\\sessions\\session-3\\toast-session.html',
            completionStatus: 'completed_with_warnings',
            revisionFailedBlocks: [1, 2, 3],
          }],
        });
      }, [dispatch]);
    });

    let bridgeCallbacks: { onFileDone?: (data: FileDonePayload) => void } = {};
    vi.mocked(useBridgeCallbacks).mockImplementation((options) => {
      bridgeCallbacks = {
        onFileDone: (data: FileDonePayload) => options.onRevisionWarning?.(data),
      };
      return undefined;
    });

    await act(async () => {
      render(<App />);
    });

    // Verify file card is rendered in the queue
    expect(await screen.findByText('Lezione avvisi toast')).toBeTruthy();

    // Trigger the fileDone bridge event to show the warning toast
    await act(async () => {
      bridgeCallbacks.onFileDone?.({
        index: 0,
        id: 'file-toast-1',
        output_html: 'C:\\sessions\\session-3\\toast-session.html',
        output_dir: 'C:\\sessions\\session-3',
        revision_failed_blocks: [1, 2, 3],
        completion_status: 'completed_with_warnings',
      });
    });

    // Check that warning toast is displayed
    expect(await screen.findByText(/sezioni sono state incluse/i)).toBeTruthy();

    // Click "Riprova" action button on the toast
    await act(async () => {
      const riprovaToastBtn = screen.getByText('Riprova');
      fireEvent.click(riprovaToastBtn);
    });

    // The notification action should show loading "Riprovo..."
    expect(await screen.findByText('Riprovo...')).toBeTruthy();

    // The queue card should now show loading/retrying spinner or disabled state
    expect(await screen.findByText('Riprovo…')).toBeTruthy();
  });

  describe('Notification Drawer Interaction', () => {
    it('opens the notification drawer, marks notifications as read, and clears them', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 6, 11, 10, 0, 0));
      localStorage.clear();
      vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
      setPywebview({
        get_completed_sessions: vi.fn().mockResolvedValue({ ok: true, sessions: [] }),
        get_archive_folders: vi.fn().mockResolvedValue({ ok: true, folders: [] }),
      });

      // Mock useBridgeCallbacks before rendering
      let bridgeCallbacks: { onFileDone?: (data: FileDonePayload) => void } = {};
      vi.mocked(useBridgeCallbacks).mockImplementation((options) => {
        bridgeCallbacks = {
          onFileDone: (data: FileDonePayload) => options.onRevisionWarning?.(data),
        };
        return undefined;
      });

      const { unmount } = render(<App />);

      // Initially, there should be no notifications
      // Let's click the "Notifiche" button in the sidebar to open the drawer
      await act(async () => {
        fireEvent.click(screen.getByLabelText('Apri notifiche'));
      });

      // Verify the empty state message
      expect(screen.getByText('Nessuna notifica')).toBeTruthy();

      // Trigger a warning notification through bridge simulation
      await act(async () => {
        bridgeCallbacks.onFileDone?.({
          index: 0,
          id: 'test-file-notif',
          output_html: 'C:\\sessions\\session-notif\\file.html',
          output_dir: 'C:\\sessions\\session-notif',
          revision_failed_blocks: [1],
          completion_status: 'completed_with_warnings',
        });
      });

      // Verify notification is displayed
      expect(screen.getAllByText('Completata con avvisi').length).toBeGreaterThan(0);

      // Click "Segna come già lette"
      await act(async () => {
        fireEvent.click(screen.getByLabelText('Segna come già lette'));
      });

      // Dismiss the notification using the close button
      await act(async () => {
        fireEvent.click(screen.getByLabelText('Archivia notifica'));
      });

      // Verify empty state again
      expect(screen.getByText('Nessuna notifica')).toBeTruthy();
      unmount();
      vi.useRealTimers();
    });
  });

  it('asks no storage question, and "Apri Impostazioni" on a notification opens Archiviazione', async () => {
    vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
    localStorage.setItem(STORAGE_KEYS.NOTIFICATIONS_V1, JSON.stringify([{
      id: 'storage', title: 'Le sbobine restano solo in questo browser', message: 'Fai un backup.', type: 'warning',
      category: 'system', timestamp: Date.now(), read: false, dedupeKey: 'web-storage-notice', actionType: 'open_settings',
    }]));
    setPywebview({
      get_completed_sessions: vi.fn().mockResolvedValue({ ok: true, sessions: [{ session_dir: 's1', name: 'Cardiologia' }] }),
      get_archive_folders: vi.fn().mockResolvedValue({ ok: true, folders: [] }),
      get_drive_status: vi.fn().mockResolvedValue({ available: true, connected: false, email: null, needs_reconnect: false, syncing: false, last_sync_at: null, error: null }),
      connect_drive: vi.fn(),
    });
    await act(async () => { render(<App />); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.queryByRole('dialog')).toBeNull();

    await act(async () => { fireEvent.click(screen.getByLabelText('Apri notifiche')); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Apri Impostazioni' })); });
    expect(await screen.findByRole('heading', { name: 'Archiviazione', level: 2 }, { timeout: 5000 })).toBeTruthy();
  });

  // The Drive reconnect notice is about Drive: its "Apri Impostazioni" leads to Google Drive, where
  // "Riconnetti" is, and its text names that path rather than Archiviazione.
  it('"Apri Impostazioni" on the Drive reconnect notice opens Google Drive, with Riconnetti', async () => {
    vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
    let driveNeedsReconnect: (() => void) | undefined;
    vi.mocked(useBridgeCallbacks).mockImplementation((options) => {
      driveNeedsReconnect = options.onDriveNeedsReconnect;
      return undefined;
    });
    setPywebview({
      get_completed_sessions: vi.fn().mockResolvedValue({ ok: true, sessions: [] }),
      get_archive_folders: vi.fn().mockResolvedValue({ ok: true, folders: [] }),
      get_drive_status: vi.fn().mockResolvedValue({ available: true, connected: true, email: 'studente@example.com', needs_reconnect: true, syncing: false, last_sync_at: null, error: null }),
      connect_drive: vi.fn(),
    });
    await act(async () => { render(<App />); });
    await act(async () => { driveNeedsReconnect?.(); });

    await act(async () => { fireEvent.click(screen.getByLabelText('Apri notifiche')); });
    expect(screen.getByText(/Apri Impostazioni → Google Drive e tocca Riconnetti\./)).toBeTruthy();
    expect(screen.queryByText(/tocca per riconnettere/)).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Apri Impostazioni' })); });
    expect(await screen.findByRole('heading', { name: 'Google Drive', level: 2 }, { timeout: 5000 })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Riconnetti' })).toBeTruthy();
  });

  describe('App — Queue management interactions', () => {
    it('handles clear-all confirmation dialog and clear completed', async () => {
      vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
      vi.mocked(useQueuePersistence).mockImplementation((_files, _structuralVersion, dispatch) => {
        React.useEffect(() => {
          dispatch({
            type: 'queue/add',
            files: [
              { id: 'f1', name: 'f1.mp3', size: 100, duration: 10, path: 'C:\\f1.mp3', status: 'queued', progress: 0, phase: 0 },
              { id: 'f2', name: 'f2.mp3', size: 100, duration: 10, path: 'C:\\f2.mp3', status: 'done', progress: 100, phase: 3 },
            ],
          });
        }, [dispatch]);
      });

      await act(async () => { render(<App />); });

      const clearAllBtn = await screen.findByRole('button', { name: 'Svuota coda' });
      await act(async () => {
        fireEvent.click(clearAllBtn);
      });
      expect(screen.getByRole('heading', { name: 'Svuotare tutta la coda?' })).toBeTruthy();
      await act(async () => {
        fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Svuota coda' }));
      });
      expect(screen.queryByRole('heading', { name: 'Svuotare tutta la coda?' })).toBeNull();
    });

    it('handles remove file confirmation and cancel', async () => {
      vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
      vi.mocked(useQueuePersistence).mockImplementation((_files, _structuralVersion, dispatch) => {
        React.useEffect(() => {
          dispatch({
            type: 'queue/add',
            files: [
              { id: 'f1', name: 'f1.mp3', size: 100, duration: 10, path: 'C:\\f1.mp3', status: 'queued', progress: 0, phase: 0 },
            ],
          });
        }, [dispatch]);
      });

      await act(async () => { render(<App />); });
      const f1Heading = await screen.findByText('f1.mp3');
      const card = f1Heading.closest('.queue-card');
      expect(card).toBeTruthy();
      const removeBtn = within(card as HTMLElement).getByRole('button', { name: 'Rimuovi' });
      expect(removeBtn).toBeTruthy();

      await act(async () => {
        fireEvent.click(removeBtn);
      });
      expect(screen.getByRole('heading', { name: 'Rimuovere questo elemento?' })).toBeTruthy();
      await act(async () => {
        fireEvent.click(screen.getByText('Tieni elemento'));
      });
      expect(screen.queryByRole('heading', { name: 'Rimuovere questo elemento?' })).toBeNull();
    });

    it('removes a Recenti transcript at once, since it stays in the Archivio', async () => {
      vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
      vi.mocked(useQueuePersistence).mockImplementation((_files, _structuralVersion, dispatch) => {
        React.useEffect(() => {
          dispatch({
            type: 'queue/add',
            files: [
              { id: 'd1', name: 'lezione_03.m4a', title: 'Anatomia del cuore', size: 100, duration: 10, path: 'C:\\lezione_03.m4a', status: 'done', progress: 100, phase: 3, outputHtml: 'C:\\s\\d1\\out.html', outputDir: 'C:\\s\\d1', completedAt: Date.now() },
            ],
          });
        }, [dispatch]);
      });

      await act(async () => { render(<App />); });
      const card = (await screen.findByText('Anatomia del cuore')).closest('.queue-card') as HTMLElement;
      await act(async () => {
        fireEvent.click(within(card).getByRole('button', { name: 'Rimuovi dai Recenti' }));
      });
      expect(screen.queryByRole('alertdialog')).toBeNull();
      await waitFor(() => expect(screen.queryByText('Anatomia del cuore')).toBeNull());
    });

    it('handles start and retry queue actions', async () => {
      vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
      vi.mocked(useQueuePersistence).mockImplementation((_files, _structuralVersion, dispatch) => {
        React.useEffect(() => {
          dispatch({
            type: 'queue/add',
            files: [
              { id: 'f1', name: 'f1.mp3', size: 100, duration: 10, path: 'C:\\f1.mp3', status: 'queued', progress: 0, phase: 0 },
            ],
          });
        }, [dispatch]);
      });

      await act(async () => { render(<App />); });

      const startBtn = await screen.findByText('Avvia sbobinatura (1 file)');
      expect(startBtn).toBeTruthy();
    });
  });

  describe('App — Browse files and drag/drop', () => {
    it('handles browse files selection', async () => {
      vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
      const askFiles = vi.fn().mockResolvedValue([
        { id: 'f-new', name: 'nuovo.mp3', size: 1024, duration: 60, path: 'C:\\nuovo.mp3' },
      ]);
      setPywebview({
        get_completed_sessions: vi.fn().mockResolvedValue({ ok: true, sessions: [] }),
        get_archive_folders: vi.fn().mockResolvedValue({ ok: true, folders: [] }),
        ask_files: askFiles,
      });

      await act(async () => { render(<App />); });
      const dropzone = (await screen.findByRole('button', { name: /Aggiungi file/i }).catch(() => null))
        ?? (await screen.findByText(/Trascina/i));
      await act(async () => {
        fireEvent.click(dropzone);
      });
      expect(askFiles).toHaveBeenCalled();
    });

    it('handles drag over, leave, and drop events', async () => {
      vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
      setPywebview({
        get_completed_sessions: vi.fn().mockResolvedValue({ ok: true, sessions: [] }),
        get_archive_folders: vi.fn().mockResolvedValue({ ok: true, folders: [] }),
      });

      await act(async () => { render(<App />); });
      const main = document.querySelector('main');
      expect(main).toBeTruthy();

      act(() => {
        fireEvent.dragOver(main!, { preventDefault: vi.fn() });
      });
      act(() => {
        fireEvent.dragLeave(main!);
      });
      act(() => {
        fireEvent.drop(main!, {
          preventDefault: vi.fn(),
          stopPropagation: vi.fn(),
          dataTransfer: { files: [{ name: 'dragged.mp3' }] },
        });
      });
    });
  });

  describe('App — Regenerate modal answering', () => {
    it('answers regenerate prompt via bridge', async () => {
      vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
      const answerRegenerate = vi.fn().mockResolvedValue({ ok: true });
      setPywebview({
        get_completed_sessions: vi.fn().mockResolvedValue({ ok: true, sessions: [] }),
        get_archive_folders: vi.fn().mockResolvedValue({ ok: true, folders: [] }),
        answer_regenerate: answerRegenerate,
      });

      let bridgeCallbacks: Record<string, unknown> = {};
      vi.mocked(useBridgeCallbacks).mockImplementation((options) => {
        bridgeCallbacks = options as unknown as Record<string, unknown>;
        return undefined;
      });

      await act(async () => { render(<App />); });

      await act(async () => {
        (bridgeCallbacks.setRegeneratePrompt as (p: { filename: string; mode?: string; sessionDir?: string }) => void)({
          filename: 'lezione.mp3',
          mode: 'completed',
          sessionDir: 'C:\\sessions\\1',
        });
      });

      expect(await screen.findByText('Versione già pronta')).toBeTruthy();

      await act(async () => {
        fireEvent.click(screen.getByText('Usa versione pronta'));
      });

      expect(answerRegenerate).toHaveBeenCalledWith(false);
    });
  });

  describe('Dashboard queue actions', () => {
    beforeEach(() => {
      vi.mocked(useApiReady).mockReturnValue(mockApiReadyWithKey);
      vi.mocked(useQueuePersistence).mockReset();
    });

    it('prevents unload when busy with processing or block retry', async () => {
      vi.mocked(useQueuePersistence).mockImplementation((_files, _structuralVersion, dispatch) => {
        React.useEffect(() => {
          dispatch({
            type: 'queue/add',
            files: [{
              id: 'file-retry',
              name: 'lesson.mp3',
              size: 123,
              duration: 60,
              path: 'C:\\Media\\lesson.mp3',
              status: 'done',
              progress: 100,
              phase: 0,
              isRetryingBlocks: true,
            }],
          });
        }, [dispatch]);
      });

      await act(async () => {
        render(<App />);
      });

      const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
      const preventDefaultSpy = vi.spyOn(event, 'preventDefault');

      window.dispatchEvent(event);

      expect(preventDefaultSpy).toHaveBeenCalled();
    });

    it('lets a busy page go without asking once the host is leaving it (another tab took over)', async () => {
      vi.mocked(useQueuePersistence).mockImplementation((_files, _structuralVersion, dispatch) => {
        React.useEffect(() => {
          dispatch({
            type: 'queue/add',
            files: [{
              id: 'file-retry',
              name: 'lesson.mp3',
              size: 123,
              duration: 60,
              path: 'C:\\Media\\lesson.mp3',
              status: 'done',
              progress: 100,
              phase: 0,
              isRetryingBlocks: true,
            }],
          });
        }, [dispatch]);
      });
      const leaving = window as unknown as { __elSbobinatorQuitting?: boolean };
      try {
        await act(async () => {
          render(<App />);
        });
        // web/webHost.ts leaveTab() sets the flag before reloading into the waiting page.
        leaving.__elSbobinatorQuitting = true;
        expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
      } finally {
        delete leaving.__elSbobinatorQuitting;
      }
    });

    it('opens the report email in a new tab during a run: this page stays and asks nothing', async () => {
      // Regression: the email opened in place (location.href = mailto:). Chromium fired
      // beforeunload, so mid-run the browser asked "Leave site?"; with a web mail handler (Gmail,
      // Outlook) the app tab itself became the mail site and the run stopped.
      setHostCapabilities({ reportByEmail: true });
      vi.mocked(useQueuePersistence).mockImplementation((_files, _structuralVersion, dispatch) => {
        React.useEffect(() => {
          dispatch({
            type: 'queue/add',
            files: [{
              id: 'file-retry',
              name: 'lesson.mp3',
              size: 123,
              duration: 60,
              path: 'C:\\Media\\lesson.mp3',
              status: 'done',
              progress: 100,
              phase: 0,
              isRetryingBlocks: true,
            }],
          });
        }, [dispatch]);
      });
      const opened: Array<{ href: string; target: string; rel: string; inPage: boolean }> = [];
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        opened.push({ href: this.getAttribute('href') ?? '', target: this.target, rel: this.rel, inPage: this.isConnected });
      });
      let unloads = 0;
      const countUnload = () => { unloads += 1; };
      window.addEventListener('beforeunload', countUnload);
      try {
        await act(async () => {
          render(<App />);
        });
        const address = window.location.href;

        fireEvent.click(screen.getByRole('button', { name: 'Segnala un problema' }));

        expect(opened).toEqual([{ href: BUG_REPORT_URL, target: '_blank', rel: expect.stringContaining('noopener'), inPage: true }]);
        expect(document.querySelector('a[href^="mailto:"][target="_blank"]')).toBeNull();
        expect(unloads).toBe(0);
        expect(window.location.href).toBe(address);
        // The run is still guarded: a real reload asks.
        expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
      } finally {
        window.removeEventListener('beforeunload', countUnload);
        click.mockRestore();
      }
    });

    it('one-click resume: clicking Riprendi on a failed queue item starts processing immediately', async () => {
      const startProcessing = vi.fn().mockResolvedValue({ ok: true });
      window.pywebview = {
        api: {
          load_settings: vi.fn().mockResolvedValue({ api_key: 'AIzaSyTestKeyValidPatternXXXXXX12345' }),
          get_archive_sessions: vi.fn().mockResolvedValue([]),
          get_archive_folders: vi.fn().mockResolvedValue([]),
          start_processing: startProcessing,
        } as unknown as PywebviewApi,
      };

      vi.mocked(useQueuePersistence).mockImplementation((_files, _structuralVersion, dispatch) => {
        React.useEffect(() => {
          dispatch({
            type: 'queue/add',
            files: [{
              id: 'file-failed',
              name: 'lesson-failed.mp3',
              size: 1000,
              duration: 60,
              path: 'C:\\Media\\lesson.mp3',
              status: 'error',
              errorText: 'phase1_chunk_failed_1',
              progress: 0,
              phase: 0,
            }],
          });
        }, [dispatch]);
      });

      await act(async () => {
        render(<App />);
      });

      const riprendiBtn = await screen.findByRole('button', { name: 'Riprendi' });
      expect(riprendiBtn).toBeTruthy();

      await act(async () => {
        fireEvent.click(riprendiBtn);
      });

      expect(startProcessing).toHaveBeenCalledTimes(1);
    });

    it('unified queue start: clicking Avvia sbobinatura with mixed queued and failed files resets failed to queued and starts processing', async () => {
      const startProcessing = vi.fn().mockResolvedValue({ ok: true });
      window.pywebview = {
        api: {
          load_settings: vi.fn().mockResolvedValue({ api_key: 'AIzaSyTestKeyValidPatternXXXXXX12345' }),
          get_archive_sessions: vi.fn().mockResolvedValue([]),
          get_archive_folders: vi.fn().mockResolvedValue([]),
          start_processing: startProcessing,
        } as unknown as PywebviewApi,
      };

      vi.mocked(useQueuePersistence).mockImplementation((_files, _structuralVersion, dispatch) => {
        React.useEffect(() => {
          dispatch({
            type: 'queue/add',
            files: [
              {
                id: 'file-failed',
                name: 'lesson-1-failed.mp3',
                size: 1000,
                duration: 60,
                path: 'C:\\Media\\lesson1.mp3',
                status: 'error',
                errorText: 'phase1_chunk_failed_1',
                progress: 0,
                phase: 0,
              },
              {
                id: 'file-queued',
                name: 'lesson-2-waiting.mp3',
                size: 1000,
                duration: 60,
                path: 'C:\\Media\\lesson2.mp3',
                status: 'queued',
                progress: 0,
                phase: 0,
              },
            ],
          });
        }, [dispatch]);
      });

      await act(async () => {
        render(<App />);
      });

      const startBtn = await screen.findByRole('button', { name: /Avvia sbobinatura \(2 file\)/i });
      expect(startBtn).toBeTruthy();

      await act(async () => {
        fireEvent.click(startBtn);
      });

      expect(startProcessing).toHaveBeenCalledTimes(1);
      // The first file processed is the failed file, which was reset to queued
      const passedFiles = startProcessing.mock.calls[0][0];
      expect(passedFiles[0].id).toBe('file-failed');
    });
  });
});

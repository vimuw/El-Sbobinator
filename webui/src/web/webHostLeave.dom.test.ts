import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { createDriveApi } from './drive/driveApi';
import { createFakeAuth, createFakeDrive } from './drive/fakeDrive';
import { createWebPywebviewApi, leaveTab } from './webHost';

// Another tab of the site took over this one (activeTab.ts). In a file of its own: the page stays
// "left" for the rest of the module.

describe('web host taken over by another tab', () => {
  it('drops its Drive token, stops an active run, and reloads without asking', async () => {
    const drive = createFakeDrive();
    const login = createFakeAuth('pc', { token: true, email: 'studente@example.com' });
    const api = createWebPywebviewApi(() => {}, {
      database: new IDBFactory(),
      simulation: true,
      simulationStepMs: 60_000,
      drive: { auth: login.auth, api: createDriveApi({ getToken: () => login.auth.token(), fetchImpl: drive.fetch, sleep: async () => {} }) },
      driveDelayMs: 60_000,
    });
    expect(await api.get_drive_status!()).toMatchObject({ connected: true, needs_reconnect: false });

    const [file] = await api.upload_browser_files!([new File(['audio'], 'Lezione.mp3')]);
    expect(await api.start_processing!([file], 'AIzaSyMain12345678901234567', true, 'gemini-3.6-flash')).toEqual({ ok: true });
    // While the run is active, a normal reload is guarded.
    const guarded = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(guarded);
    expect(guarded.defaultPrevented).toBe(true);

    const reload = vi.fn();
    const renewals = login.refreshes();
    leaveTab(reload);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(login.auth.token()).toBeNull();
    // Regression: the server's login is still valid (the other tab uses it); a renewal through it
    // brought the token back and this tab's sync went on next to the new one's.
    expect(await login.auth.freshToken()).toBeNull();
    expect(login.refreshes()).toBe(renewals);
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
  });
});

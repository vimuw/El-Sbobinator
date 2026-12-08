import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it } from 'vitest';
import { STORAGE_KEYS } from '../../../storageKeys';
import { DriveAuthError } from '../../../web/drive/auth';
import { createDriveApi } from '../../../web/drive/driveApi';
import { createFakeAuth, createFakeDrive, type FakeDrive } from '../../../web/drive/fakeDrive';
import { createWebPywebviewApi } from '../../../web/webHost';
import { createWebArchive } from '../../../web/webSessions';
import { DRIVE_WAITING_FOR_RUN, useDriveStatus } from '../../../hooks/useDriveStatus';
import { WebDriveEraseSection, WebDriveExportRow, WebDriveSection } from './WebDriveSection';

// The Drive parts of the web settings (the account and "Elimina i dati da Drive" sections of
// Impostazioni → Google Drive, and the "Esporta nel mio Drive" row of the backup), sharing one
// status, on the real web host with a fake login and Drive.

// lucide's cloud-sync outline and refresh-cw's first arrow: which icon a button draws.
const CLOUD_SYNC_OUTLINE = 'M20.996 15.251A4.5 4.5 0 0 0 17.495 8h-1.79a7 7 0 1 0-12.709 5.607';
const REFRESH_ARROW = 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8';
const svgPaths = (element: Element) => Array.from(element.querySelectorAll('svg path')).map(path => path.getAttribute('d'));

function DriveCards() {
  const drive = useDriveStatus();
  return (
    <>
      <WebDriveSection drive={drive} />
      <WebDriveEraseSection drive={drive} />
      <WebDriveExportRow drive={drive} />
    </>
  );
}

function setup(drive: FakeDrive, initial: { token?: boolean; email?: string | null } = {}) {
  const factory = new IDBFactory();
  const login = createFakeAuth('pc', initial);
  const client = (getToken: () => string | null) => createDriveApi({ getToken, onUnauthorized: () => login.auth.expire(), fetchImpl: drive.fetch, sleep: async () => {} });
  const connection = { auth: login.auth, api: client(() => login.auth.token()), exportApi: (token: string) => client(() => token) };
  window.pywebview = { api: createWebPywebviewApi(() => {}, { database: factory, drive: connection, driveDelayMs: 20 }) };
  return { factory, login };
}

afterEach(() => {
  delete window.pywebview;
  localStorage.clear();
});

const choice = () => localStorage.getItem(STORAGE_KEYS.WEB_STORAGE_CHOICE_V1);
const input = (name: string) => ({ name, completed_at_iso: '2026-10-27T08:00:00.000Z', effective_model: 'm', input_path: '' });
const emptyFolders = { format: 'el-sbobinator-sync-folders', version: 1, folders: [], deleted: {} };

describe('WebDriveSection', () => {
  it('unlinked, says why to link and links in one tap, with no browser/Drive choice to make first', async () => {
    const drive = createFakeDrive();
    const { login, factory } = setup(drive);
    await createWebArchive(factory).create(input('Anatomia'), '<p>ossa</p>');
    render(<DriveCards />);
    const linkButton = await screen.findByRole('button', { name: 'Collega Google Drive' });
    await waitFor(() => expect((linkButton as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryAllByRole('radio')).toEqual([]);
    // The reasons of the sidebar menu, word for word; the scope after them does not name the
    // hidden folder a second time.
    expect(Array.from(screen.getByTestId('web-drive-reasons').querySelectorAll('li')).map(item => item.textContent))
      .toEqual(['le ritrovi sugli altri dispositivi', 'se il browser le cancella, restano su Drive', 'in una cartella nascosta che vede solo l’app']);
    expect(screen.getByTestId('web-drive-scope').textContent).not.toContain('cartella nascosta');
    // The button answers the reasons on their right, at its own width (no full-width bar); what
    // goes to Drive is the detail after it.
    expect(screen.getByTestId('web-drive-reasons').parentElement!.nextElementSibling).toBe(linkButton.parentElement);
    expect(linkButton.parentElement!.className).toContain('settings-callout-action');
    expect(linkButton.className).not.toContain('w-full');
    expect(linkButton.compareDocumentPosition(screen.getByTestId('web-drive-scope')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Elimina tutti i miei dati da Drive' })).toBeNull();

    fireEvent.click(linkButton);
    expect(login.calls).toEqual(['link']);
    expect(choice()).toBe('drive');
    await waitFor(() => expect(screen.getByTestId('web-drive-status').textContent).toBe('Collegato come studente@example.com'));
    await waitFor(() => expect(screen.getByTestId('web-drive-last-sync').textContent).toMatch(/^Ultima sincronizzazione: /));
    expect(drive.files()).toHaveLength(1);
    expect(screen.queryByTestId('web-drive-reasons')).toBeNull();
  });

  it('offers the reconnect tap when the login of a remembered account is gone', async () => {
    const drive = createFakeDrive();
    const { login } = setup(drive, { email: 'studente@example.com' });
    render(<DriveCards />);
    const reconnect = await screen.findByRole('button', { name: 'Riconnetti' });
    // Said once, in the account box, beside the badge.
    const expired = screen.getByTestId('web-drive-last-sync');
    expect(expired.textContent).toContain('non vanno su Drive finché non riconnetti');
    expect(expired.className).toContain('--warning-text');
    expect(screen.queryByRole('button', { name: 'Sincronizza' })).toBeNull();
    // Urgent reconnect CTA is promoted to a primary labelled button (the settings' filled pill),
    // matching SidebarAccount.
    expect(reconnect.textContent).toBe('Riconnetti');
    expect(reconnect.className).toBe('settings-pill-button');
    expect(svgPaths(reconnect)).toContain(REFRESH_ARROW);
    fireEvent.click(reconnect);
    expect(login.calls).toEqual(['link']);
    // The sync is the Drive cloud with arrows, with a short label, never the reconnect's arrows.
    const sync = await screen.findByRole('button', { name: 'Sincronizza' });
    expect(sync.textContent).toBe('Sincronizza');
    expect(svgPaths(sync)).toContain(CLOUD_SYNC_OUTLINE);
    expect(svgPaths(sync)).not.toContain(REFRESH_ARROW);
  });

  it('"Riconnetti", a primary button, spins in its own text colour like "Collega Google Drive"', async () => {
    const status = {
      available: true, connected: true, email: 'studente@example.com', needs_reconnect: true, syncing: false,
      last_sync_at: null, error: null,
    };
    // The Google window stays open: the tap is still running.
    window.pywebview = { api: { get_drive_status: async () => status, connect_drive: () => new Promise(() => {}) } };
    render(<DriveCards />);
    const reconnect = await screen.findByRole('button', { name: 'Riconnetti' });
    fireEvent.click(reconnect);
    await waitFor(() => expect(reconnect.querySelector('svg.animate-spin')).not.toBeNull());
    const spin = reconnect.querySelector('svg.animate-spin')!;
    expect(spin.getAttribute('class')).not.toContain('--accent-text');
    expect(spin.getAttribute('aria-hidden')).toBe('true');
  });

  it('the linked account sits on a flat panel, like the other settings surfaces, not a bordered card', async () => {
    window.pywebview = { api: { get_drive_status: async () => ({
      available: true, connected: true, email: 'studente@example.com', needs_reconnect: false, syncing: false,
      last_sync_at: '2026-11-10T08:00:00.000Z', error: null,
    }) } };
    render(<DriveCards />);
    const account = await screen.findByTestId('web-drive-account');
    expect(account.className).toContain('bg-[var(--bg-panel)]');
    expect(account.className).not.toMatch(/(^|\s)border(\s|$)/);
  });

  it('"Collega Google Drive" and "Riconnetti" are the settings\' primary pill, as tall as "Sincronizza" and "Scollega"', async () => {
    let linked = false;
    window.pywebview = { api: { get_drive_status: async () => ({
      available: true, connected: linked, email: linked ? 'studente@example.com' : null, needs_reconnect: linked, syncing: false,
      last_sync_at: null, error: null,
    }) } };
    const { unmount } = render(<DriveCards />);
    // Not the modal footer's button (40px, 14px): the pill of "Aggiungi" in the API keys (36px, 13px).
    expect((await screen.findByRole('button', { name: 'Collega Google Drive' })).className).toBe('settings-pill-button');
    unmount();

    linked = true;
    render(<DriveCards />);
    expect((await screen.findByRole('button', { name: 'Riconnetti' })).className).toBe('settings-pill-button');
    expect(screen.getByRole('button', { name: 'Scollega Drive' }).className).toContain('is-settings-action');
  });

  it('unlinked, the "Collega" card is the same flat panel as the linked account, so linking keeps the box', async () => {
    window.pywebview = { api: { get_drive_status: async () => ({
      available: true, connected: false, email: null, needs_reconnect: false, syncing: false, last_sync_at: null, error: null,
    }) } };
    render(<DriveCards />);
    const card = await screen.findByTestId('web-drive-link');
    expect(card.className).toContain('settings-callout');
    expect(card.className).toContain('is-flat');
    // The variant's rule mirrors the linked panel's classes (p-2.5, rounded-lg, bg-panel, no border).
    const css = readFileSync('src/index.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = css.match(/\.settings-callout\.is-flat\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/background:\s*var\(--bg-panel\)/);
    expect(rule).toMatch(/border:\s*0/);
    expect(rule).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    expect(rule).toMatch(/padding:\s*10px/);
  });

  it('"Sincronizza" during an elaborazione says it waits for its end instead of seeming to do nothing', async () => {
    let waiting = false;
    const status = () => ({
      available: true, connected: true, email: 'studente@example.com', needs_reconnect: false, syncing: false,
      waiting_for_run: waiting, last_sync_at: '2026-11-10T08:00:00.000Z', error: null,
    });
    // The host keeps the round for the end of the Gemini run (driveService), as during a real one.
    window.pywebview = { api: { get_drive_status: async () => status(), sync_drive_now: async () => { waiting = true; return status(); } } };
    render(<DriveCards />);
    const sync = await screen.findByRole('button', { name: 'Sincronizza' });
    await waitFor(() => expect(screen.getByTestId('web-drive-last-sync').textContent).toMatch(/^Ultima sincronizzazione: /));

    fireEvent.click(sync);
    await waitFor(() => expect(screen.getByTestId('web-drive-last-sync').textContent).toBe(DRIVE_WAITING_FOR_RUN));
    expect((sync as HTMLButtonElement).disabled).toBe(true);

    waiting = false;
    await waitFor(() => expect(screen.getByTestId('web-drive-last-sync').textContent).toMatch(/^Ultima sincronizzazione: /), { timeout: 4000 });
    expect((sync as HTMLButtonElement).disabled).toBe(false);
  });

  it('"Scollega Drive" unlinks at once, as in the sidebar menu, and deletes nothing', async () => {
    const drive = createFakeDrive();
    drive.put('raccolte.json', emptyFolders);
    const { login } = setup(drive, { token: true, email: 'studente@example.com' });
    render(<DriveCards />);
    await waitFor(() => expect(screen.getByTestId('web-drive-last-sync').textContent).toMatch(/^Ultima sincronizzazione: /), { timeout: 5000 });
    drive.setOffline(true);
    fireEvent.click(screen.getByRole('button', { name: 'Sincronizza' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Google Drive non raggiungibile'));
    drive.setOffline(false);

    // The way out sits in the account box, beside "Sincronizza".
    const account = screen.getByTestId('web-drive-account');
    // Avatar and text form one block that keeps its width; the actions wrap under it on a phone
    // instead of squeezing the text to a word per line.
    const identity = within(account).getByTestId('web-drive-identity');
    expect(identity.className).toContain('flex-[1_1_14rem]');
    expect(identity.contains(screen.getByTestId('web-drive-last-sync'))).toBe(true);
    const leave = within(account).getByRole('button', { name: 'Scollega Drive' });
    expect(identity.contains(leave)).toBe(false);
    expect(leave.getAttribute('title')).toBe('Scollega Drive');
    expect(account.nextElementSibling).toBe(screen.getByTestId('web-drive-when'));

    // Linking again brings everything back, so no question, as in the sidebar; erasing Drive
    // is only in its own section.
    const files = drive.files().length;
    fireEvent.click(leave);
    await screen.findByRole('button', { name: 'Collega Google Drive' });
    expect(screen.queryByRole('button', { name: 'Annulla' })).toBeNull();
    expect(screen.queryByRole('button', { name: /elimina/i })).toBeNull();
    expect(login.disconnects).toHaveLength(1);
    expect(choice()).toBe('browser');
    expect(drive.files()).toHaveLength(files);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('"Elimina tutti i miei dati da Drive" asks first, with the other ways to do it', async () => {
    const drive = createFakeDrive();
    drive.put('raccolte.json', emptyFolders);
    setup(drive, { token: true, email: 'studente@example.com' });
    render(<DriveCards />);
    expect((await screen.findByRole('link', { name: 'myaccount.google.com/permissions' })).getAttribute('href')).toBe('https://myaccount.google.com/permissions');
    expect(screen.getByTestId('web-drive-erase').textContent).toContain('Gestisci app → El Sbobinator → Opzioni → Elimina dati app nascosti');

    fireEvent.click(await screen.findByRole('button', { name: 'Elimina tutti i miei dati da Drive' }));
    const confirm = screen.getByRole('group', { name: 'Elimina tutti i miei dati da Drive' });
    // Only what the section text doesn't already say: no repeat of "Le sbobine in questo browser restano".
    expect(confirm.textContent).toContain('Questo browser verrà scollegato da Drive');
    expect(confirm.textContent).toContain('scollegali prima');
    expect(confirm.textContent).not.toContain('Le sbobine in questo browser restano');
    expect(screen.getByTestId('web-drive-erase').textContent).toContain('Le sbobine in questo browser restano');
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
    expect(drive.files()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Elimina tutti i miei dati da Drive' }));
    fireEvent.click(screen.getByRole('button', { name: 'Elimina' }));
    await waitFor(() => expect(choice()).toBe('browser'));
    expect(drive.files()).toEqual([]);
  });

  it('exports with progress and a link to the new folder, also from the browser only', async () => {
    const drive = createFakeDrive();
    const { login, factory } = setup(drive);
    const archive = createWebArchive(factory);
    await archive.create(input('Rene'), '<p>nefrone</p>');
    await archive.create(input('Cuore'), '<p>valvole</p>');
    render(<DriveCards />);
    fireEvent.click(await screen.findByRole('button', { name: 'Esporta tutte le sbobine nel mio Drive' }));
    expect(login.calls).toEqual(['export']);
    const result = await screen.findByTestId('web-drive-export-result');
    expect(result.textContent).toMatch(/^2 sbobine esportate in “El Sbobinator – esportazione \d{4}-\d{2}-\d{2}”\./);
    expect(screen.getByRole('link', { name: 'Apri la cartella' }).getAttribute('href')).toContain('drive.google.com');
    expect(drive.visibleFiles().filter(file => file.name.endsWith('.html'))).toHaveLength(2);
    // Still not linked: the export does not turn the sync on.
    expect(screen.getByRole('button', { name: 'Collega Google Drive' })).toBeTruthy();
  });

  it('says why an export could not start', async () => {
    const drive = createFakeDrive();
    const { login } = setup(drive);
    render(<DriveCards />);
    login.failures.push(new DriveAuthError('file_scope_missing'));
    fireEvent.click(await screen.findByRole('button', { name: 'Esporta tutte le sbobine nel mio Drive' }));
    expect((await screen.findByTestId('web-drive-export-result')).textContent).toContain('permesso di creare file');
    expect(screen.queryByRole('link', { name: 'Apri la cartella' })).toBeNull();
  });
});

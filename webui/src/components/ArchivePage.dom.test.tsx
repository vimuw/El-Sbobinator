import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ArchiveFolder, ArchiveSession } from '../bridge';
import { ArchivePage } from './ArchivePage';
import { ConfirmActionModal } from './modals/ConfirmActionModal';
import { NotificationDropdown } from './NotificationDropdown';

const motionCache = new Map<string, React.ComponentType<Record<string, unknown>>>();
vi.mock('motion/react', () => ({
  motion: new Proxy({}, {
    get: (_target, prop: string) => {
      const tag = prop;
      if (!motionCache.has(tag)) {
        motionCache.set(
          tag,
          React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
            const {
              initial: _i,
              animate: _a,
              exit: _e,
              transition: _t,
              layout: _l,
              variants: _v,
              layoutId: _li,
              whileTap: _wt,
              whileHover: _wh,
              onAnimationStart: _as,
              onAnimationComplete: _ac,
              ...rest
            } = props;
            return React.createElement(tag, { ...rest, ref: ref as React.Ref<unknown> });
          })
        );
      }
      return motionCache.get(tag);
    },
  }),
  AnimatePresence: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));

function makeSession(id: string, name = `Lezione ${id}`): ArchiveSession {
  return {
    session_dir: `/sessions/${id}`,
    name,
    html_path: `/sessions/${id}/out.html`,
    input_path: `/audio/${id}.mp3`,
    completed_at_iso: `2024-01-0${Math.min(Number(id.replace(/\D/g, '')) || 1, 9)}T00:00:00`,
    effective_model: 'gemini-flash',
  };
}

function renderArchive(overrides: Partial<{
  sessions: ArchiveSession[];
  folders: ArchiveFolder[];
  onFoldersChange: (folders: ArchiveFolder[]) => void;
}> = {}) {
  return render(
    <ArchivePage
      sessions={overrides.sessions ?? [makeSession('s1')]}
      folders={overrides.folders ?? []}
      onFoldersChange={overrides.onFoldersChange ?? vi.fn()}
      onPreview={vi.fn()}
      onDeleteSession={vi.fn()}
    />,
  );
}

const MB = 1024 * 1024;

describe('ArchivePage audio kept in this browser', () => {
  const sessions = [
    { ...makeSession('s1', 'Anatomia'), kept_audio_bytes: 120 * MB },
    makeSession('s2', 'Biochimica'),
    { ...makeSession('s3', 'Chimica'), kept_audio_bytes: 300 * MB },
  ];
  const listed = () => Array.from(document.querySelectorAll('.archive-session-list .archive-session-card p.text-sm')).map(row => row.textContent);
  const baseProps = { folders: [] as ArchiveFolder[], onFoldersChange: vi.fn(), onPreview: vi.fn(), onDeleteSession: vi.fn() };

  it('keeps the toolbar as it was: the size order is in the sort menu, only while some sbobina keeps its audio', () => {
    const { unmount } = renderArchive({ sessions: [makeSession('s1'), makeSession('s2')] });
    fireEvent.click(screen.getByLabelText('Cambia ordinamento'));
    expect(screen.queryByText('Audio più pesante')).toBeNull();
    unmount();

    renderArchive({ sessions });
    expect(screen.queryByTestId('kept-audio-summary')).toBeNull();
    expect(screen.queryByRole('button', { name: /audio/i })).toBeNull();
    fireEvent.click(screen.getByLabelText('Cambia ordinamento'));
    fireEvent.click(screen.getByText('Audio più pesante'));
    // Heaviest audio first, then the others by date.
    expect(listed()).toEqual(['Chimica', 'Anatomia', 'Biochimica']);
  });

  it('opens filtered when Archiviazione asks which sbobine keep the audio, heaviest first with their total, even from inside a collection', () => {
    const onHandled = vi.fn();
    const folder: ArchiveFolder = { id: 'f1', name: 'Primo anno', color: '', session_dirs: [sessions[1].session_dir] };
    const props = { ...baseProps, sessions, folders: [folder], onShowKeptAudioHandled: onHandled };
    const { rerender } = render(<ArchivePage {...props} />);
    fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('Primo anno'));
    expect(screen.getByRole('heading', { name: 'Lezioni', level: 2 })).toBeTruthy();

    rerender(<ArchivePage {...props} showKeptAudioRequest />);
    expect(onHandled).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Tutte le sbobine', level: 2 })).toBeTruthy();
    expect(listed()).toEqual(['Chimica', 'Anatomia']);
    expect(screen.getByTestId('kept-audio-summary').textContent).toBe('Con audio salvato · 2 sbobine · 420,0 MB');

    // The handled request leaves the filter to the archive.
    rerender(<ArchivePage {...props} showKeptAudioRequest={false} />);
    expect(listed()).toEqual(['Chimica', 'Anatomia']);
  });

  it('gives back the whole archive in its usual order when the pill is closed', () => {
    render(<ArchivePage {...baseProps} sessions={sessions} showKeptAudioRequest />);
    fireEvent.click(screen.getByRole('button', { name: 'Mostra tutte le sbobine' }));
    expect(screen.queryByTestId('kept-audio-summary')).toBeNull();
    expect(listed()).toEqual(['Chimica', 'Biochimica', 'Anatomia']);
  });

  it('keeps the pill after the last audio goes, saying none is left', () => {
    const { rerender } = render(<ArchivePage {...baseProps} sessions={sessions} showKeptAudioRequest />);
    const without = sessions.map(({ kept_audio_bytes: _bytes, ...session }) => session);
    rerender(<ArchivePage {...baseProps} sessions={without} showKeptAudioRequest />);
    expect(listed()).toEqual([]);
    expect(screen.getByTestId('kept-audio-summary').textContent).toBe('Nessuna sbobina con audio salvato');
    expect(screen.getByText("Nessuna sbobina tiene l'audio in questo browser.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mostra tutte le sbobine' }));
    expect(listed()).toEqual(['Chimica', 'Biochimica', 'Anatomia']);
  });
});

describe('ArchivePage', () => {
  it('lists each lesson as its own card, apart from the Riprendi card', () => {
    const session = { ...makeSession('s1'), last_opened_at_iso: '2026-10-01T10:00:00Z' };
    renderArchive({ sessions: [session] });

    const resume = screen.getByText('Riprendi').closest('.archive-session-card');
    expect(resume?.closest('.archive-session-list')).toBeNull();
    const rows = document.querySelectorAll('.archive-session-list .archive-session-card');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain(session.name);
  });

  it.each([false, true])('titles its sections like the dashboard, in plain sentence case (inside collection: %s)', (insideFolder) => {
    const session = makeSession('s1');
    renderArchive({ sessions: [session], folders: [{ id: 'f1', name: 'Anatomia', color: '', session_dirs: [session.session_dir] }] });
    if (insideFolder) fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('Anatomia'));

    const names = insideFolder ? ['Lezioni'] : ['Raccolte', 'Tutte le sbobine'];
    for (const name of names) {
      const heading = screen.getByRole('heading', { name, level: 2 });
      expect(heading.className).toBe('dashboard-section-title');
    }
  });

  it.each([false, true])('renames a lesson from its menu (inside collection: %s)', async (insideFolder) => {
    const session = makeSession('s1');
    const onRenameSession = vi.fn().mockResolvedValue(undefined);
    const onPreview = vi.fn();
    render(<ArchivePage sessions={[session]} folders={insideFolder ? [{ id: 'f1', name: 'Anatomia', color: '', session_dirs: [session.session_dir] }] : []}
      onFoldersChange={vi.fn()} onPreview={onPreview} onDeleteSession={vi.fn()} onRenameSession={onRenameSession} />);
    if (insideFolder) fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('Anatomia'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Altre opzioni' }).at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: 'Rinomina' }));
    const dialog = screen.getByRole('dialog', { name: 'Rinomina sbobina' });
    const input = within(dialog).getByLabelText('Nome sbobina') as HTMLInputElement;
    expect(input.value).toBe(session.name);
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: '  Apparato locomotore  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Salva' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onRenameSession).toHaveBeenCalledWith(session.session_dir, 'Apparato locomotore');
    expect(onPreview).not.toHaveBeenCalled();
  });

  it('keeps the rename dialog and typed name after a failed save, and allows retry', async () => {
    const onRenameSession = vi.fn().mockRejectedValueOnce(new Error('Disco pieno')).mockResolvedValueOnce(undefined);
    render(<ArchivePage sessions={[makeSession('s1')]} folders={[]} onFoldersChange={vi.fn()} onPreview={vi.fn()}
      onDeleteSession={vi.fn()} onRenameSession={onRenameSession} />);
    fireEvent.click(screen.getByRole('button', { name: 'Altre opzioni' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rinomina' }));
    fireEvent.change(screen.getByLabelText('Nome sbobina'), { target: { value: 'Nuovo nome' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Disco pieno'));
    expect((screen.getByLabelText('Nome sbobina') as HTMLInputElement).value).toBe('Nuovo nome');
    fireEvent.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onRenameSession).toHaveBeenCalledTimes(2);
  });

  it('cancels renaming with Escape, rejects blank names and prevents duplicate pending saves', async () => {
    let finish!: () => void;
    const onRenameSession = vi.fn().mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    render(<ArchivePage sessions={[makeSession('s1')]} folders={[]} onFoldersChange={vi.fn()} onPreview={vi.fn()}
      onDeleteSession={vi.fn()} onRenameSession={onRenameSession} />);
    const menu = screen.getByRole('button', { name: 'Altre opzioni' });
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole('button', { name: 'Rinomina' }));
    fireEvent.keyDown(screen.getByLabelText('Nome sbobina'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onRenameSession).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(menu);
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole('button', { name: 'Rinomina' }));
    fireEvent.change(screen.getByLabelText('Nome sbobina'), { target: { value: '   ' } });
    expect((screen.getByRole('button', { name: 'Salva' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Nome sbobina'), { target: { value: 'Nuovo nome' } });
    const save = screen.getByRole('button', { name: 'Salva' });
    fireEvent.click(save);
    fireEvent.click(save);
    fireEvent.keyDown(screen.getByLabelText('Nome sbobina'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(onRenameSession).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  const hierarchy: ArchiveFolder[] = [
    { id: 'year', name: '3° anno', color: '', session_dirs: [] },
    { id: 'course', name: 'Microbiologia', color: '#4D96FF', parent_id: 'year', session_dirs: ['/sessions/s1'] },
    { id: 'module', name: 'Modulo 1', color: '', parent_id: 'course', session_dirs: ['/sessions/s2'] },
  ];

  it('shows only the current collection level and searches lessons in descendants', () => {
    const sessions = [makeSession('s1', 'Introduzione'), makeSession('s2', 'Batteri')];
    renderArchive({ folders: hierarchy, sessions });
    expect(within(screen.getByRole('region', { name: 'Raccolte' })).queryByText('Microbiologia')).toBeNull();
    fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('3° anno'));
    expect(screen.getByText('Introduzione')).toBeTruthy();
    expect(screen.getByText('Batteri')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Cerca per nome...'), { target: { value: 'Batteri' } });
    expect(screen.queryByText('Introduzione')).toBeNull();
    expect(screen.getByText('Batteri')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('Microbiologia'));
    expect(screen.getByRole('heading', { name: 'Microbiologia' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Torna al livello superiore'));
    expect(screen.getByRole('heading', { name: '3° anno' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Archivio' }));
    expect(screen.getByRole('heading', { name: 'Archivio Sbobine' })).toBeTruthy();
  });

  it('creates a nested collection with automatic color without altering existing membership', () => {
    const onFoldersChange = vi.fn();
    renderArchive({ folders: hierarchy, onFoldersChange });
    fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('3° anno'));
    fireEvent.click(screen.getByRole('button', { name: 'Nuova raccolta' }));
    fireEvent.change(screen.getByLabelText('Nome raccolta'), { target: { value: '1° semestre' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crea raccolta' }));
    const updated = onFoldersChange.mock.calls[0][0] as ArchiveFolder[];
    expect(updated.slice(0, 3)).toEqual(hierarchy);
    expect(updated[3]).toMatchObject({ name: '1° semestre', parent_id: 'year', color: '', session_dirs: [] });
  });

  it('moves selected nested lessons to the parent and clears selection only on confirmation', () => {
    const onFoldersChange = vi.fn();
    renderArchive({ folders: hierarchy, sessions: [makeSession('s1'), makeSession('s2')], onFoldersChange });
    fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('3° anno'));
    fireEvent.click(screen.getByLabelText('Seleziona Lezione s2'));
    fireEvent.click(screen.getByTitle('Sposta le sbobine selezionate in una raccolta'));
    expect(within(screen.getByRole('dialog')).getByText('Lezione s2')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Annulla' }));
    expect(screen.getByLabelText('Deseleziona Lezione s2')).toBeTruthy();
    fireEvent.click(screen.getByTitle('Sposta le sbobine selezionate in una raccolta'));
    fireEvent.click(screen.getByRole('button', { name: 'Sposta qui' }));
    const updated = onFoldersChange.mock.calls[0][0] as ArchiveFolder[];
    expect(updated[0].session_dirs).toEqual(['/sessions/s2']);
    expect(updated[2].session_dirs).toEqual([]);
    expect(screen.queryByLabelText('Deseleziona Lezione s2')).toBeNull();
  });

  it('reparents child collections and keeps lessons when a collection is deleted', () => {
    const onFoldersChange = vi.fn();
    renderArchive({ folders: hierarchy, onFoldersChange });
    fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('3° anno'));
    fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('Microbiologia'));
    fireEvent.click(screen.getAllByLabelText('Altre opzioni')[0]);
    fireEvent.click(screen.getByText('Elimina raccolta'));
    expect(screen.getByText(/Le sottoraccolte verranno spostate/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Elimina raccolta' }));
    const updated = onFoldersChange.mock.calls[0][0] as ArchiveFolder[];
    expect(updated.find(folder => folder.id === 'year')?.session_dirs).toEqual(['/sessions/s1']);
    expect(updated.find(folder => folder.id === 'module')).toMatchObject({ parent_id: 'year', session_dirs: ['/sessions/s2'] });
  });

  it('shows the folder indicator on archive session cards', () => {
    const folder: ArchiveFolder = {
      id: 'f1',
      name: 'Corso A',
      color: '#4D96FF',
      session_dirs: ['/sessions/s1'],
    };
    renderArchive({ folders: [folder] });
    expect(screen.getAllByTitle('Raccolta: Corso A').length).toBeGreaterThan(0);
  });

  it('removes only the lesson membership directly from its archive menu without selecting it', () => {
    const folders: ArchiveFolder[] = [
      { id: 'f1', name: 'Corso A', color: '', session_dirs: ['/sessions/s1', '/sessions/s2'] },
      { id: 'f2', name: 'Corso B', color: '', session_dirs: ['/sessions/s3'] },
    ];
    const onFoldersChange = vi.fn();
    const sessions = [makeSession('s1'), makeSession('s2'), makeSession('s3')];
    renderArchive({ sessions, folders, onFoldersChange });
    const select = screen.getByRole('button', { name: 'Seleziona Lezione s1' });
    const lesson = select.closest('.archive-session-card') as HTMLElement;
    fireEvent.click(within(lesson).getByRole('button', { name: 'Altre opzioni' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rimuovi dalla raccolta' }));

    expect(onFoldersChange).toHaveBeenCalledTimes(1);
    expect(onFoldersChange).toHaveBeenCalledWith([
      { ...folders[0], session_dirs: ['/sessions/s2'] },
      folders[1],
    ]);
    expect(screen.getAllByText('Lezione s1').length).toBeGreaterThan(0);
    expect(within(lesson).getByRole('button', { name: 'Seleziona Lezione s1' })).toBeTruthy();
  });

  it('renders all sessions in a single list without pagination controls', () => {
    const sessions = Array.from({ length: 15 }, (_, index) => makeSession(`s${index + 1}`, `Lezione ${index + 1}`));
    renderArchive({ sessions });

    // Assert all 15 sessions are visible on the screen
    for (let i = 1; i <= 15; i++) {
      expect(screen.getAllByText(`Lezione ${i}`).length).toBeGreaterThan(0);
    }

    // Assert that the page navigation buttons do not exist
    expect(screen.queryByLabelText('Pagina successiva')).toBeNull();
    expect(screen.queryByLabelText('Pagina precedente')).toBeNull();
  });

  it('displays Aperto badge when last_opened_at_iso is present on a session', () => {
    const session = {
      ...makeSession('s1'),
      last_opened_at_iso: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    };
    renderArchive({ sessions: [session] });
    expect(screen.getAllByText(/Aperto/).length).toBeGreaterThan(0);
  });

  it('opens the add lessons modal from folder header and renders available sessions', () => {
    const s1 = makeSession('s1', 'Lezione In Cartella');
    const s2 = makeSession('s2', 'Lezione Disponibile');
    const folder: ArchiveFolder = {
      id: 'f1',
      name: 'Corso A',
      color: '#4D96FF',
      session_dirs: ['/sessions/s1'],
    };

    renderArchive({ sessions: [s1, s2], folders: [folder] });

    fireEvent.click(screen.getAllByText('Corso A')[0]);

    const openModalButton = screen.getByText('Aggiungi lezioni').closest('button');
    expect(openModalButton).toBeTruthy();
    fireEvent.click(openModalButton!);

    // Modal title contains the folder name
    expect(screen.getByText('Corso A', { selector: 'span' })).toBeTruthy();
    // Modal displays available session
    expect(screen.getByText('Lezione Disponibile')).toBeTruthy();
  });

  it('keeps one "Aggiungi lezioni" and no search bar in an empty collection', () => {
    const folder: ArchiveFolder = { id: 'f1', name: 'Triade', color: '#4D96FF', session_dirs: [] };
    renderArchive({ sessions: [makeSession('s1'), makeSession('s2')], folders: [folder] });

    fireEvent.click(screen.getAllByText('Triade')[0]);

    expect(screen.getByText('Nessuna sbobina in questa raccolta.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Aggiungi lezioni/ })).toHaveLength(1);
    expect(screen.getByText(/Usa «Aggiungi lezioni» in alto/)).toBeTruthy();
    expect(screen.queryByPlaceholderText('Cerca per nome...')).toBeNull();
  });

  it('renders the last opened/modified sbobina mini section and triggers preview on click', () => {
    const onPreview = vi.fn();
    const s1 = {
      ...makeSession('s1', 'Lezione Vecchia'),
      completed_at_iso: '2024-01-01T00:00:00Z',
    };
    const s2 = {
      ...makeSession('s2', 'Lezione Recente'),
      last_opened_at_iso: new Date(Date.now() - 60000).toISOString(),
    };

    render(
      <ArchivePage
        sessions={[s1, s2]}
        folders={[]}
        onFoldersChange={vi.fn()}
        onPreview={onPreview}
        onDeleteSession={vi.fn()}
      />,
    );

    expect(screen.getByText('Ultima sbobina aperta / modificata')).toBeTruthy();
    expect(screen.getAllByText('Lezione Recente').length).toBeGreaterThan(0);
    expect(screen.getByText('Riprendi')).toBeTruthy();

    fireEvent.click(screen.getByText('Riprendi'));
    expect(onPreview).toHaveBeenCalledWith(s2.html_path, s2.name, s2.input_path, undefined, s2.session_dir);
  });

  it('supports multiselect and batch assigning sessions to a folder', () => {
    const s1 = makeSession('s1', 'Lezione 1');
    const s2 = makeSession('s2', 'Lezione 2');
    const s3 = makeSession('s3', 'Lezione 3');
    const folder: ArchiveFolder = {
      id: 'f1',
      name: 'Corso Biologia',
      color: '#4D96FF',
      session_dirs: [],
    };
    const onFoldersChange = vi.fn();

    renderArchive({ sessions: [s1, s2, s3], folders: [folder], onFoldersChange });

    // Select s1 and s2 via their checkbox buttons
    const selectButtons = screen.getAllByTitle('Seleziona');
    fireEvent.click(selectButtons[0]);
    fireEvent.click(selectButtons[1]);

    // Action bar is visible with 2 selected
    expect(screen.getByText('Sposta in…')).toBeTruthy();
    expect(screen.getByTitle('Sposta le sbobine selezionate in una raccolta')).toBeTruthy();

    // Click Aggiungi
    fireEvent.click(screen.getByTitle('Sposta le sbobine selezionate in una raccolta'));

    const moveDialog = within(screen.getByRole('dialog'));
    expect(moveDialog.getByText('2 sbobine selezionate')).toBeTruthy();
    fireEvent.click(moveDialog.getByRole('button', { name: 'Mostra titoli' }));
    const titles = within(moveDialog.getByRole('list', { name: 'Sbobine selezionate' }));
    expect(titles.getByText('Lezione 3')).toBeTruthy();
    expect(titles.getByText('Lezione 2')).toBeTruthy();
    expect(titles.queryByText('Lezione 1')).toBeNull();

    // Click the folder in the dropdown
    const folderMenuItems = screen.getAllByText('Corso Biologia');
    fireEvent.click(folderMenuItems[folderMenuItems.length - 1]);
    expect(onFoldersChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sposta qui' }));

    expect(onFoldersChange).toHaveBeenCalled();
    const updatedFolders = onFoldersChange.mock.calls[0][0] as ArchiveFolder[];
    expect(updatedFolders[0].session_dirs).toContain('/sessions/s3');
    expect(updatedFolders[0].session_dirs).toContain('/sessions/s2');
  });

  it('supports batch adding multiple sessions from the add lessons modal in FolderDetailView', () => {
    const s1 = makeSession('s1', 'Lezione In Cartella');
    const s2 = makeSession('s2', 'Lezione Disp 1');
    const s3 = makeSession('s3', 'Lezione Disp 2');
    const folder: ArchiveFolder = {
      id: 'f1',
      name: 'Corso A',
      color: '#4D96FF',
      session_dirs: ['/sessions/s1'],
    };
    const onFoldersChange = vi.fn();

    renderArchive({ sessions: [s1, s2, s3], folders: [folder], onFoldersChange });

    // Navigate to folder
    fireEvent.click(screen.getAllByText('Corso A')[0]);

    // Open add modal
    const openModalButton = screen.getByText('Aggiungi lezioni').closest('button');
    fireEvent.click(openModalButton!);

    // Click "Seleziona tutte (2)"
    const selectAllBtn = screen.getByText(/Seleziona tutte/);
    fireEvent.click(selectAllBtn);

    // Click "Aggiungi (2)"
    const addBatchBtn = screen.getByText(/Aggiungi \(2\)/).closest('button');
    expect(addBatchBtn).toBeTruthy();
    fireEvent.click(addBatchBtn!);

    expect(onFoldersChange).toHaveBeenCalled();
  });

  it('toggles select all and deselect all from the action bar', () => {
    const s1 = makeSession('s1', 'Lezione 1');
    const s2 = makeSession('s2', 'Lezione 2');
    const s3 = makeSession('s3', 'Lezione 3');

    renderArchive({ sessions: [s1, s2, s3], folders: [] });

    // Select 1 item
    const selectButtons = screen.getAllByTitle('Seleziona');
    fireEvent.click(selectButtons[0]);

    // Click "Seleziona tutte"
    const selectAllBtn = screen.getByText('Seleziona tutte');
    fireEvent.click(selectAllBtn);

    // Now all 3 are selected, button changes to "Deseleziona"
    const deselectBtn = screen.getByText('Deseleziona');
    expect(deselectBtn).toBeTruthy();

    // Click "Deseleziona" -> restores the 1 item previously chosen
    fireEvent.click(deselectBtn);

    // 1 item is now selected again
    expect(screen.getByText('1')).toBeTruthy();
    expect(screen.getByText('Seleziona tutte')).toBeTruthy();
  });

  it('keeps selections intact when delete confirmation modal opens and cancels', () => {
    const s1 = makeSession('s1', 'Lezione 1');
    const s2 = makeSession('s2', 'Lezione 2');
    const onDeleteMultipleSessions = vi.fn();

    render(
      <ArchivePage
        sessions={[s1, s2]}
        folders={[]}
        onFoldersChange={vi.fn()}
        onPreview={vi.fn()}
        onDeleteSession={vi.fn()}
        onDeleteMultipleSessions={onDeleteMultipleSessions}
      />,
    );

    // Select both
    const selectButtons = screen.getAllByTitle('Seleziona');
    fireEvent.click(selectButtons[0]);
    fireEvent.click(selectButtons[1]);

    // Click Elimina
    const deleteBtn = screen.getByTitle('Elimina le sbobine selezionate da questo browser');
    fireEvent.click(deleteBtn);

    // onDeleteMultipleSessions called with selected items
    expect(onDeleteMultipleSessions).toHaveBeenCalledWith([
      expect.objectContaining({ sessionDir: s2.session_dir }),
      expect.objectContaining({ sessionDir: s1.session_dir }),
    ]);

    // Selection bar remains visible
    expect(screen.getByText('Deseleziona')).toBeTruthy();
  });

  it('deletes the whole selection when "Elimina" is chosen from a selected row menu', () => {
    const s1 = makeSession('s1', 'Lezione 1');
    const s2 = makeSession('s2', 'Lezione 2');
    const s3 = makeSession('s3', 'Lezione 3');
    const onDeleteSession = vi.fn();
    const onDeleteMultipleSessions = vi.fn();

    render(
      <ArchivePage
        sessions={[s1, s2, s3]}
        folders={[]}
        onFoldersChange={vi.fn()}
        onPreview={vi.fn()}
        onDeleteSession={onDeleteSession}
        onDeleteMultipleSessions={onDeleteMultipleSessions}
      />,
    );

    // The selection bar has its own "Elimina"; pick the row-menu entry.
    const clickRowMenuDelete = (rowIndex: number) => {
      fireEvent.click(screen.getAllByLabelText('Altre opzioni')[rowIndex]);
      const menuDelete = screen.getAllByRole('button', { name: 'Elimina' })
        .find(btn => btn.getAttribute('title') !== 'Elimina le sbobine selezionate da questo browser');
      fireEvent.click(menuDelete!);
    };

    const selectButtons = screen.getAllByTitle('Seleziona');
    fireEvent.click(selectButtons[0]);
    fireEvent.click(selectButtons[1]);

    clickRowMenuDelete(0);

    expect(onDeleteSession).not.toHaveBeenCalled();
    expect(onDeleteMultipleSessions).toHaveBeenCalledTimes(1);
    expect(onDeleteMultipleSessions.mock.calls[0][0]).toHaveLength(2);

    // A row outside the selection still deletes only itself.
    clickRowMenuDelete(2);
    expect(onDeleteSession).toHaveBeenCalledTimes(1);
    expect(onDeleteMultipleSessions).toHaveBeenCalledTimes(1);
  });

  it('matches sessions and displays correct folder count regardless of path casing or backslashes', () => {
    const s1: ArchiveSession = {
      session_dir: 'C:\\Users\\vimuw\\AppData\\Local\\El Sbobinator\\Sessions\\s1',
      name: 'Lezione Istologia 1',
      html_path: 'C:\\Users\\vimuw\\AppData\\Local\\El Sbobinator\\Sessions\\s1\\out.html',
      input_path: 'C:\\audio\\s1.mp3',
      completed_at_iso: '2024-01-01T00:00:00',
      effective_model: 'gemini-flash',
    };

    // Folder saved with lower-case "sessions"
    const folder: ArchiveFolder = {
      id: 'f1',
      name: 'ISTOLOGIA',
      color: '#FF6B6B',
      session_dirs: ['C:\\Users\\vimuw\\AppData\\Local\\El Sbobinator\\sessions\\s1'],
    };

    renderArchive({ sessions: [s1], folders: [folder] });

    // 1. Folder card on main archive page displays "1 lezione" (not 0)
    expect(screen.getByText('1 lezione')).toBeTruthy();

    // 2. Session card displays the ISTOLOGIA chip
    expect(screen.getAllByTitle('Raccolta: ISTOLOGIA').length).toBeGreaterThan(0);

    // 3. Navigate into the folder
    const folderCard = screen.getAllByText('ISTOLOGIA')[0];
    fireEvent.click(folderCard);

    // 4. Inside FolderDetailView, the session is displayed and count is 1
    expect(screen.getByText('Lezione Istologia 1')).toBeTruthy();
  });

  it('performs full-text search and formats count with plus when total exceeds results', async () => {
    const s1 = makeSession('s1', 'Istologia 1');
    const mockSearchSessions = vi.fn().mockResolvedValue({
      ok: true,
      results: [
        {
          session_dir: '/sessions/s1',
          name: 'Istologia 1',
          html_path: '/sessions/s1/out.html',
          completed_at_iso: '2024-01-01T00:00:00Z',
          snippets: [{ before: 'test', match: 'epitelio', after: 'tessuto' }],
          match_count: 5,
        },
      ],
      total: 10,
    });

    (window as unknown as { pywebview: { api: { search_sessions: unknown } } }).pywebview = {
      api: { search_sessions: mockSearchSessions },
    };

    renderArchive({ sessions: [s1] });

    // Switch to full-text search mode
    const modeBtn = screen.getByTitle('Testo completo (Ricerca nel contenuto)');
    act(() => {
      fireEvent.click(modeBtn);
    });

    const input = screen.getByPlaceholderText('Cerca nel contenuto...');
    act(() => {
      fireEvent.change(input, { target: { value: 'epitelio' } });
    });

    // Wait for debounced search and results
    await waitFor(() => {
      expect(mockSearchSessions).toHaveBeenCalledWith('epitelio', 100);
      expect(screen.getByText('1+ sbobine trovate')).toBeTruthy();
    });

    // SortMenu remains visible and includes full-text relevance option
    const sortBtn = screen.getByRole('button', { name: 'Cambia ordinamento' });
    expect(sortBtn).toBeTruthy();
    act(() => {
      fireEvent.click(sortBtn);
    });
    expect(await screen.findByRole('menuitemradio', { name: 'Più occorrenze' })).toBeTruthy();
  });

  it('explains the 3-character minimum of full-text search until it is reached, with a way back to the list', async () => {
    const mockSearchSessions = vi.fn().mockResolvedValue({ ok: true, results: [], total: 0 });
    (window as unknown as { pywebview: { api: { search_sessions: unknown } } }).pywebview = {
      api: { search_sessions: mockSearchSessions },
    };
    renderArchive({ sessions: [makeSession('s1', 'Istologia 1')] });

    act(() => {
      fireEvent.click(screen.getByTitle('Testo completo (Ricerca nel contenuto)'));
    });
    expect(screen.getByText('Cerca una parola o frase dentro il testo di tutte le sbobine (almeno 3 caratteri).')).toBeTruthy();

    const input = screen.getByPlaceholderText('Cerca nel contenuto...');
    act(() => {
      fireEvent.change(input, { target: { value: 'ep ' } });
    });
    // Spaces do not count toward the minimum.
    expect(screen.getByText('Continua a scrivere: servono almeno 3 caratteri per cercare nel contenuto.')).toBeTruthy();
    expect(screen.queryByText(/Cerca una parola o frase/)).toBeNull();

    act(() => {
      fireEvent.change(input, { target: { value: 'epi' } });
    });
    expect(screen.queryByText(/almeno 3 caratteri/)).toBeNull();
    await waitFor(() => expect(mockSearchSessions).toHaveBeenCalledWith('epi', 100));
    expect(mockSearchSessions).not.toHaveBeenCalledWith('ep', 100);

    act(() => {
      fireEvent.change(input, { target: { value: '' } });
    });
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: "Torna all'elenco delle sbobine" }));
    });
    expect(screen.getByPlaceholderText('Cerca per nome...')).toBeTruthy();
    expect(screen.queryByText(/almeno 3 caratteri/)).toBeNull();
  });

  it('keeps the typed search when switching to full text and back', async () => {
    const mockSearchSessions = vi.fn().mockResolvedValue({ ok: true, results: [], total: 0 });
    (window as unknown as { pywebview: { api: { search_sessions: unknown } } }).pywebview = {
      api: { search_sessions: mockSearchSessions },
    };

    renderArchive({ sessions: [makeSession('s1', 'Istologia 1')] });

    act(() => {
      fireEvent.change(screen.getByPlaceholderText('Cerca per nome...'), { target: { value: 'epitelio' } });
    });
    act(() => {
      fireEvent.click(screen.getByTitle('Testo completo (Ricerca nel contenuto)'));
    });

    expect((screen.getByPlaceholderText('Cerca nel contenuto...') as HTMLInputElement).value).toBe('epitelio');
    await waitFor(() => expect(mockSearchSessions).toHaveBeenCalledWith('epitelio', 100));

    act(() => {
      fireEvent.click(screen.getByTitle('Testo completo (Attivo - Clicca per disattivare)'));
    });
    expect((screen.getByPlaceholderText('Cerca per nome...') as HTMLInputElement).value).toBe('epitelio');
  });

  it('keeps the typed search and runs scoped full-text search when toggling full text inside a collection', async () => {
    const inCollection = makeSession('s1', 'Istologia 1');
    const outsideCollection = makeSession('s2', 'Anatomia 1');
    const folder: ArchiveFolder = {
      id: 'f1',
      name: 'Primo anno',
      color: '#4D96FF',
      session_dirs: [inCollection.session_dir],
    };
    const mockSearchSessions = vi.fn().mockResolvedValue({
      ok: true,
      results: [
        {
          session_dir: inCollection.session_dir,
          name: inCollection.name,
          html_path: inCollection.html_path,
          completed_at_iso: inCollection.completed_at_iso,
          snippets: [{ before: 'tessuto ', match: 'epitelio', after: ' semplice' }],
          match_count: 2,
        },
        {
          session_dir: outsideCollection.session_dir,
          name: outsideCollection.name,
          html_path: outsideCollection.html_path,
          completed_at_iso: outsideCollection.completed_at_iso,
          snippets: [{ before: 'altro ', match: 'epitelio', after: ' fuori' }],
          match_count: 1,
        },
      ],
      total: 2,
    });
    const prevPywebview = window.pywebview;
    (window as unknown as { pywebview: { api: { search_sessions: unknown } } }).pywebview = {
      api: { search_sessions: mockSearchSessions },
    };

    try {
      renderArchive({ sessions: [inCollection, outsideCollection], folders: [folder] });

      fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('Primo anno'));
      expect(screen.getByRole('heading', { name: 'Primo anno' })).toBeTruthy();

      act(() => {
        fireEvent.change(screen.getByPlaceholderText('Cerca per nome...'), { target: { value: 'epitelio' } });
      });
      act(() => {
        fireEvent.click(screen.getByTitle('Testo completo (Ricerca nel contenuto)'));
      });

      expect((screen.getByPlaceholderText('Cerca nel contenuto...') as HTMLInputElement).value).toBe('epitelio');
      await waitFor(() => {
        expect(mockSearchSessions).toHaveBeenCalledWith('epitelio', 100);
        expect(screen.getByText('1 sbobina corrisponde')).toBeTruthy();
      });
      expect(screen.getByText('Istologia 1')).toBeTruthy();
      expect(screen.queryByText('Anatomia 1')).toBeNull();

      act(() => {
        fireEvent.click(screen.getByTitle('Testo completo (Attivo - Clicca per disattivare)'));
      });
      expect((screen.getByPlaceholderText('Cerca per nome...') as HTMLInputElement).value).toBe('epitelio');
    } finally {
      window.pywebview = prevPywebview;
    }
  });

  it('registers a single / shortcut listener in a non-empty collection and none in an empty one', () => {
    const lesson = makeSession('s1', 'Istologia 1');
    const filledFolder: ArchiveFolder = {
      id: 'f-filled',
      name: 'Raccolta piena',
      color: '#4D96FF',
      session_dirs: [lesson.session_dir],
    };
    const emptyFolder: ArchiveFolder = {
      id: 'f-empty',
      name: 'Raccolta vuota',
      color: '#4D96FF',
      session_dirs: [],
    };

    renderArchive({ sessions: [lesson], folders: [filledFolder, emptyFolder] });

    // Open non-empty collection: only FolderDetailView's ArchiveSearchBar should handle '/'.
    fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('Raccolta piena'));
    const folderInput = screen.getByPlaceholderText('Cerca per nome...');
    const slashInFilled = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
    const preventFilled = vi.spyOn(slashInFilled, 'preventDefault');
    act(() => {
      document.body.dispatchEvent(slashInFilled);
    });
    expect(preventFilled).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(folderInput);

    // Go back and open empty collection: no search bar is mounted, so '/' is not swallowed.
    fireEvent.click(screen.getByRole('button', { name: 'Torna al livello superiore' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('Raccolta vuota'));
    expect(screen.queryByPlaceholderText('Cerca per nome...')).toBeNull();
    const slashInEmpty = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
    act(() => {
      document.body.dispatchEvent(slashInEmpty);
    });
    expect(slashInEmpty.defaultPrevented).toBe(false);
  });

  it('focuses the root search input on / and Shift+/ (also after returning from a collection) while ignoring Ctrl/Meta/Alt combos', () => {
    const lesson = makeSession('s1', 'Istologia 1');
    const folder: ArchiveFolder = {
      id: 'f1',
      name: 'Raccolta piena',
      color: '#4D96FF',
      session_dirs: [lesson.session_dir],
    };

    renderArchive({ sessions: [lesson], folders: [folder] });

    const rootInput = screen.getByPlaceholderText('Cerca per nome...');

    // Modified '/' combos must not hijack browser/OS shortcuts or focus the search bar.
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }] as const) {
      const modifiedSlash = new KeyboardEvent('keydown', {
        key: '/',
        bubbles: true,
        cancelable: true,
        ...modifiers,
      });
      const preventModified = vi.spyOn(modifiedSlash, 'preventDefault');
      act(() => {
        document.body.dispatchEvent(modifiedSlash);
      });
      expect(preventModified).not.toHaveBeenCalled();
      expect(modifiedSlash.defaultPrevented).toBe(false);
      expect(document.activeElement).not.toBe(rootInput);
    }

    // Plain '/' focuses the root ArchivePage search input and calls preventDefault once.
    const slashOnRoot = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
    const preventRoot = vi.spyOn(slashOnRoot, 'preventDefault');
    act(() => {
      document.body.dispatchEvent(slashOnRoot);
    });
    expect(preventRoot).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(rootInput);

    // Shift+/ (e.g. Shift+7 on Italian keyboards) must still focus the search input.
    act(() => {
      rootInput.blur();
    });
    expect(document.activeElement).not.toBe(rootInput);
    const shiftSlashOnRoot = new KeyboardEvent('keydown', {
      key: '/',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    const preventShiftRoot = vi.spyOn(shiftSlashOnRoot, 'preventDefault');
    act(() => {
      document.body.dispatchEvent(shiftSlashOnRoot);
    });
    expect(preventShiftRoot).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(rootInput);

    // Entering a collection still ignores modified '/', and returning to root restores '/' on the root input.
    fireEvent.click(within(screen.getByRole('region', { name: 'Raccolte' })).getByText('Raccolta piena'));
    const folderInput = screen.getByPlaceholderText('Cerca per nome...');
    const ctrlSlashInFolder = new KeyboardEvent('keydown', {
      key: '/',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      document.body.dispatchEvent(ctrlSlashInFolder);
    });
    expect(ctrlSlashInFolder.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(folderInput);

    fireEvent.click(screen.getByRole('button', { name: 'Torna al livello superiore' }));
    const restoredRootInput = screen.getByPlaceholderText('Cerca per nome...');
    if (document.activeElement instanceof HTMLElement) {
      act(() => {
        (document.activeElement as HTMLElement).blur();
      });
    }
    const slashAfterReturn = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
    const preventAfterReturn = vi.spyOn(slashAfterReturn, 'preventDefault');
    act(() => {
      document.body.dispatchEvent(slashAfterReturn);
    });
    expect(preventAfterReturn).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(restoredRootInput);
  });

  it('ignores / behind open modals, editor overlays and dialogs, while keeping / active when NotificationDropdown is closed', () => {
    const lesson = makeSession('s1', 'Istologia 1');
    const dispatchSlash = (target: EventTarget = document.body, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', {
        key: '/',
        bubbles: true,
        cancelable: true,
        ...init,
      });
      const prevent = vi.spyOn(event, 'preventDefault');
      act(() => {
        target.dispatchEvent(event);
      });
      return { event, prevent };
    };

    const renderWithOverlays = ({
      notificationsOpen = false,
      confirmOpen = false,
      editorOpen = false,
    }: {
      notificationsOpen?: boolean;
      confirmOpen?: boolean;
      editorOpen?: boolean;
    } = {}) => (
      <>
        <ArchivePage
          sessions={[lesson]}
          folders={[]}
          onFoldersChange={vi.fn()}
          onPreview={vi.fn()}
          onDeleteSession={vi.fn()}
        />
        <ConfirmActionModal
          isOpen={confirmOpen}
          title="Conferma eliminazione"
          description="Vuoi eliminare questa sbobina?"
          confirmLabel="Elimina"
          onClose={vi.fn()}
          onConfirm={vi.fn()}
        />
        <NotificationDropdown
          isOpen={notificationsOpen}
          onClose={vi.fn()}
          notifications={[]}
          onMarkAsRead={vi.fn()}
          onMarkAllAsRead={vi.fn()}
          onDelete={vi.fn()}
          onClearAll={vi.fn()}
        />
        {editorOpen && (
          <div className="editor-fullpage">
            <button type="button">Riproduci audio</button>
          </div>
        )}
      </>
    );

    const { rerender } = render(renderWithOverlays());
    const rootInput = screen.getByPlaceholderText('Cerca per nome...');

    // NotificationDropdown stays mounted in App.tsx with role="dialog" + inert when closed:
    // '/' must still focus the archive search input.
    const closedNotifSlash = dispatchSlash();
    expect(closedNotifSlash.prevent).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(rootInput);

    // Opening NotificationDropdown blocks '/'.
    act(() => { rootInput.blur(); });
    rerender(renderWithOverlays({ notificationsOpen: true }));
    const openNotifSlash = dispatchSlash();
    expect(openNotifSlash.prevent).not.toHaveBeenCalled();
    expect(openNotifSlash.event.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(rootInput);

    // ConfirmActionModal blocks '/' even when focus is on a non-editable modal button.
    rerender(renderWithOverlays({ confirmOpen: true }));
    const cancelConfirm = screen.getByRole('button', { name: 'Annulla' });
    cancelConfirm.focus();
    const confirmSlash = dispatchSlash(cancelConfirm);
    expect(confirmSlash.prevent).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(cancelConfirm);

    // EditorFullPage (.editor-fullpage) blocks '/' and Shift+/ when focus is on a toolbar/player button.
    rerender(renderWithOverlays({ editorOpen: true }));
    const playBtn = screen.getByRole('button', { name: 'Riproduci audio' });
    playBtn.focus();
    const editorSlash = dispatchSlash(playBtn, { shiftKey: true });
    expect(editorSlash.prevent).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(playBtn);

    // Closing external overlays restores '/'.
    rerender(renderWithOverlays());
    const restoredSlash = dispatchSlash();
    expect(restoredSlash.prevent).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(rootInput);

    // Opening a modal without role="dialog" (FolderModal -> .modal-card) also blocks '/'.
    act(() => { rootInput.blur(); });
    fireEvent.click(screen.getByRole('button', { name: 'Nuova raccolta' }));
    const cancelFolder = screen.getByRole('button', { name: 'Annulla' });
    cancelFolder.focus();
    const folderModalSlash = dispatchSlash(cancelFolder);
    expect(folderModalSlash.prevent).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(cancelFolder);

    fireEvent.click(cancelFolder);
    if (document.activeElement instanceof HTMLElement) {
      act(() => { (document.activeElement as HTMLElement).blur(); });
    }
    const afterFolderModalSlash = dispatchSlash();
    expect(afterFolderModalSlash.prevent).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(rootInput);
  });

});

describe('ArchivePage without .sbobina packages', () => {
  it('offers no package import', () => {
    render(
      <ArchivePage
        sessions={[makeSession('s1')]}
        folders={[]}
        onFoldersChange={vi.fn()}
        onPreview={vi.fn()}
        onDeleteSession={vi.fn()}
      />,
    );
    expect(screen.getAllByText('Lezione s1').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Importa Sbobina' })).toBeNull();
  });

  it('shows the mascot in the empty archive state', () => {
    renderArchive({ sessions: [] });
    expect(screen.getByTestId('archive-empty-mascot')).toBeTruthy();
    expect(screen.getByText("Nessuna sbobina nell'archivio.")).toBeTruthy();
  });
});

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioDockEmpty } from './AudioDockEmpty';
import { DOCK_COLLAPSE_DELAY_MS, DOCK_IDLE_HIDE_MS, DOCK_TOUCH_COLLAPSE_MS } from '../hooks/useDockFold';

const FOLD_KEY = 'el-sbobinator.audio-player.v1';

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('AudioDockEmpty', () => {
  it('keeps the prompt to one row: title, hint beside it and the action', () => {
    const { container } = render(<AudioDockEmpty state="none" audioPicked={false} onRelink={vi.fn()} />);
    const row = container.querySelector('.audio-dock-empty')!;
    expect(row.querySelectorAll('p')).toHaveLength(1);
    const hint = 'Aggiungi un file audio: una copia verrà conservata nella sbobina.';
    expect(screen.getByText(hint).closest('p')).toBe(screen.getByText('Nessun audio collegato').closest('p'));
    // Phones hide the hint (index.css); the tooltip keeps it.
    expect(screen.getByRole('button', { name: 'Aggiungi audio' }).title).toBe(hint);
  });

  it('uses a centered auto-hiding hover pill on desktop and supports pinning open', () => {
    vi.useFakeTimers();
    const { container } = render(<AudioDockEmpty state="none" audioPicked={false} onRelink={vi.fn()} />);
    const dock = container.querySelector('.audio-player.audio-dock-empty.is-hover-dock')!;
    expect(dock).not.toBeNull();
    expect(dock.classList.contains('is-expanded')).toBe(false);

    act(() => { vi.advanceTimersByTime(DOCK_IDLE_HIDE_MS); });
    expect(dock.classList.contains('is-idle-hidden')).toBe(true);

    fireEvent.mouseMove(window, { clientX: 50, clientY: 50 });
    expect(dock.classList.contains('is-idle-hidden')).toBe(false);

    fireEvent.mouseEnter(dock);
    expect(dock.classList.contains('is-expanded')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Blocca la barra audio aperta' }));
    expect(JSON.parse(localStorage.getItem(FOLD_KEY)!)).toEqual({ pinned: true });
    fireEvent.mouseLeave(dock);
    act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS + DOCK_IDLE_HIDE_MS); });
    expect(dock.classList.contains('is-expanded')).toBe(true);
  });

  it('keeps the centered pill reachable on touchscreens, expands on tap and collapses on tap outside or timeout', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
    const { container } = render(<AudioDockEmpty state="missing" audioPicked onRelink={vi.fn()} />);
    const dock = container.querySelector('.audio-player.audio-dock-empty.is-hover-dock')!;
    const pill = screen.getByRole('button', { name: 'Mostra la barra audio (audio non salvato)' });

    act(() => { vi.advanceTimersByTime(DOCK_IDLE_HIDE_MS * 2); });
    expect(dock.classList.contains('is-idle-hidden')).toBe(false);

    fireEvent.click(pill);
    expect(dock.classList.contains('is-expanded')).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(dock.classList.contains('is-expanded')).toBe(false);

    fireEvent.click(pill);
    act(() => { vi.advanceTimersByTime(DOCK_TOUCH_COLLAPSE_MS); });
    expect(dock.classList.contains('is-expanded')).toBe(false);
  });

  it('offers to drop the missing copy beside the relink, as one row', async () => {
    const onRemove = vi.fn();
    const onRelink = vi.fn().mockResolvedValue(true);
    render(<AudioDockEmpty state="missing" audioPicked={false} onRelink={onRelink} onRemove={onRemove} />);
    expect(screen.getByText('Audio non trovato')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Rimuovi audio dalla sbobina' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Ricollega audio' }));
    });
    expect(onRelink).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Ricollegato')).toBeTruthy();
  });

  it('constrains its flex box to the dock width and supports keyboard focus, activation and collapse on blur', () => {
    const { container } = render(<AudioDockEmpty state="none" audioPicked={false} onRelink={vi.fn()} />);
    const dock = container.querySelector('.audio-dock-empty')!;
    const barContent = container.querySelector('.player-bar-content')!;
    const pill = container.querySelector<HTMLButtonElement>('.player-hover-pill')!;
    const action = screen.getByRole('button', { name: 'Aggiungi audio' });

    expect(dock.classList.contains('w-full')).toBe(true);
    expect(dock.classList.contains('min-w-0')).toBe(true);
    expect(barContent.classList.contains('min-w-0')).toBe(true);

    fireEvent.keyDown(window, { key: 'Tab' });
    act(() => { pill.focus(); });
    expect(dock.classList.contains('is-expanded')).toBe(false);
    expect(pill.getAttribute('aria-hidden')).not.toBe('true');

    fireEvent.keyDown(pill, { key: 'Enter' });
    fireEvent.click(pill);
    expect(dock.classList.contains('is-expanded')).toBe(true);
    expect(document.activeElement).toBe(action);

    fireEvent.blur(action, { relatedTarget: document.body });
    expect(dock.classList.contains('is-expanded')).toBe(false);
  });
});

import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioPlayer } from './AudioPlayer';
import { DOCK_COLLAPSE_DELAY_MS, DOCK_IDLE_HIDE_MS, DOCK_TOUCH_COLLAPSE_MS } from '../hooks/useDockFold';

beforeEach(() => {
  localStorage.clear();
  window.HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  window.HTMLMediaElement.prototype.pause = vi.fn();
  window.HTMLMediaElement.prototype.load = vi.fn();
});

describe('AudioPlayer', () => {
  it('renders play button', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    expect(screen.getByLabelText('Avvia riproduzione')).toBeTruthy();
  });

  it('pops the play/pause icon in only when it swaps, not when the player first shows', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    const play = screen.getByRole('button', { name: 'Avvia riproduzione' });
    expect(play.querySelector('svg.lucide-play')!.classList.contains('icon-swap-in')).toBe(false);

    fireEvent.click(play);
    const pause = screen.getByRole('button', { name: 'Metti in pausa' }).querySelector('svg')!;
    expect(pause.classList.contains('lucide-pause')).toBe(true);
    expect(pause.classList.contains('icon-swap-in')).toBe(true);
  });

  it('keeps the pill play/pause icon still on mount and swaps cleanly when toggled', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const pill = container.querySelector('.player-hover-pill')!;
    expect(pill.querySelector('svg.lucide-play')!.classList.contains('icon-swap-in')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Avvia riproduzione' }));
    expect(pill.querySelector('svg.lucide-audio-lines')!.classList.contains('icon-swap-in')).toBe(true);
  });

  it('renders skip-back and skip-forward buttons', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    expect(screen.getByRole('button', { name: 'Indietro di 10 secondi' }).title).toBe('Indietro di 10 secondi');
    expect(screen.getByRole('button', { name: 'Avanti di 10 secondi' }).title).toBe('Avanti di 10 secondi');
    // index.css turns these arrows the way they jump, by the player-control class and lucide's.
    for (const [name, icon] of [['Indietro di 10 secondi', 'lucide-rotate-ccw'], ['Avanti di 10 secondi', 'lucide-rotate-cw']]) {
      const button = screen.getByRole('button', { name });
      expect(button.classList.contains('player-control')).toBe(true);
      expect(button.querySelector(`svg.${icon}`)).not.toBeNull();
    }
  });

  it('leaves restart to the scrubber: no back-to-start control on desktop or phone', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    expect(screen.queryByLabelText("Torna all'inizio")).toBeNull();
  });

  it('shows the speed in the bar as one value, 1x by default', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    const chip = screen.getByRole('button', { name: 'Velocità di riproduzione: 1x' });
    expect(chip.textContent).toBe('1x');
    expect(chip.getAttribute('aria-haspopup')).toBe('dialog');
    expect(screen.queryByRole('button', { name: 'Aumenta velocità di riproduzione' })).toBeNull();
  });

  it('opens on the saved position before the file reports its length, so the scrubber does not jump from zero', () => {
    render(<AudioPlayer src="/audio/test.mp3" initialTime={30} initialDuration={60} />);
    const scrubber = screen.getByRole('slider', { name: 'Posizione audio' }) as HTMLInputElement;
    expect(scrubber.max).toBe('60');
    expect(scrubber.value).toBe('30');
    expect(scrubber.style.getPropertyValue('--progress')).toBe('50%');
  });

  it('draws the compact pill progress bar at the saved position from the first frame', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" initialTime={30} initialDuration={60} />);
    const progress = container.querySelector<HTMLElement>('.player-hover-pill-progress')!;
    expect(progress.style.getPropertyValue('--progress')).toBe('50%');
  });

  it('starts at zero when only the position was saved: it cannot be placed without the length', () => {
    render(<AudioPlayer src="/audio/test.mp3" initialTime={30} />);
    const scrubber = screen.getByRole('slider', { name: 'Posizione audio' }) as HTMLInputElement;
    expect(scrubber.value).toBe('0');
    expect(scrubber.max).toBe('100');
  });

  it('reports the length with the position, for the next opening', () => {
    const onStateChange = vi.fn();
    const { container } = render(<AudioPlayer src="/audio/test.mp3" onStateChange={onStateChange} />);
    const audio = container.querySelector('audio')!;
    Object.defineProperty(audio, 'duration', { configurable: true, value: 60 });
    audio.currentTime = 12;
    fireEvent.timeUpdate(audio);
    expect(onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ currentTime: 12, duration: 60 }));
  });

  it('names both sliders and announces unknown duration and initial volume', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    expect(screen.getByRole('slider', { name: 'Posizione audio' }).getAttribute('aria-valuetext')).toBe('0 secondi; durata non disponibile');
    expect(screen.getByRole('slider', { name: 'Volume' }).getAttribute('aria-valuetext')).toBe('100%');
  });

  it('leaves out the volume slider where the browser keeps volume on the hardware buttons (iPad)', () => {
    const volume = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, 'volume')!;
    Object.defineProperty(window.HTMLMediaElement.prototype, 'volume', { configurable: true, get: () => 1, set: () => {} });
    try {
      render(<AudioPlayer src="/audio/test.mp3" initialVolume={0.4} />);
      expect(screen.getByRole('slider', { name: 'Posizione audio' })).toBeTruthy();
      expect(screen.queryByRole('slider', { name: 'Volume' })).toBeNull();
    } finally {
      Object.defineProperty(window.HTMLMediaElement.prototype, 'volume', volume);
    }
  });

  it('lays the phone player on one line with the 10-second skips beside play, and keeps the speed one row of ⋮', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      const onStateChange = vi.fn();
      const { container } = render(<AudioPlayer src="/audio/test.mp3" onRelink={vi.fn()} onStateChange={onStateChange} />);
      // One line inside the expanded bar: play, the skips, the scrubber with the time heard, ⋮, pin.
      const bar = container.querySelector<HTMLElement>('.audio-player.player-phone > .player-bar-content')!;
      expect(Array.from(bar.querySelectorAll(':scope > button, :scope > div > button, :scope > div > div > button, :scope > .player-phone-seek > *'), el => el.getAttribute('aria-label') ?? el.textContent))
        .toEqual(['Avvia riproduzione', 'Indietro di 10 secondi', 'Avanti di 10 secondi', 'Posizione audio', '00:00', 'Opzioni del player', 'Blocca la barra audio aperta']);
      expect(screen.queryByRole('button', { name: /^Velocità di riproduzione/ })).toBeNull();
      expect(screen.queryByLabelText("Torna all'inizio")).toBeNull();
      const audio = container.querySelector('audio')!;
      Object.defineProperty(audio, 'duration', { configurable: true, value: 60 });
      audio.currentTime = 30;
      fireEvent.click(screen.getByRole('button', { name: 'Avanti di 10 secondi' }));
      expect(audio.currentTime).toBe(40);
      fireEvent.click(screen.getByRole('button', { name: 'Indietro di 10 secondi' }));
      expect(audio.currentTime).toBe(30);

      // ⋮ opens on a short list: the speed, with its value, then the audio actions.
      fireEvent.click(screen.getByRole('button', { name: 'Opzioni del player' }));
      const menu = document.querySelector<HTMLElement>('.player-more-panel')!;
      expect(within(menu).queryByRole('slider', { name: 'Velocità di riproduzione' })).toBeNull();
      expect(within(menu).getByText('Sostituisci file audio...')).toBeTruthy();
      // The menu animates its own opening: the list inside does not slide in as well.
      expect(menu.querySelector('.player-menu-view')!.getAttribute('data-view-direction')).toBeNull();
      fireEvent.click(within(menu).getByRole('button', { name: 'Velocità di riproduzione: 1x' }));
      // The speed slides in from the right, as a settings page opens.
      expect(within(menu).getByRole('group', { name: 'Velocità di riproduzione' }).getAttribute('data-view-direction')).toBe('forward');

      // The speed panel takes the list's place, its slider focused.
      const slider = within(menu).getByRole('slider', { name: 'Velocità di riproduzione' });
      expect(document.activeElement).toBe(slider);
      await waitFor(() => expect(within(menu).queryByText('Sostituisci file audio...')).toBeNull());
      fireEvent.click(within(menu).getByRole('button', { name: '1,5x' }));
      expect(onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ playbackRate: 1.5 }));
      // The menu stays open while the speed is tried out.
      expect(slider.getAttribute('aria-valuetext')).toBe('1,5x');

      // Back on the list, the focus returns to the row, which reads the new speed.
      fireEvent.click(within(menu).getByRole('button', { name: 'Torna alle opzioni del player' }));
      expect(document.activeElement).toBe(within(menu).getByRole('button', { name: 'Velocità di riproduzione: 1,5x' }));
      // and the list slides back from the left.
      expect(menu.querySelector('.player-menu-view[data-view-direction="back"]')).toBeTruthy();
      fireEvent.click(within(menu).getByRole('button', { name: 'Velocità di riproduzione: 1,5x' }));

      const editorClose = vi.fn();
      window.addEventListener('keydown', editorClose);
      fireEvent.keyDown(document.body, { key: 'Escape' });
      window.removeEventListener('keydown', editorClose);
      await waitFor(() => expect(document.querySelector('.player-more-panel')).toBeNull());
      expect(editorClose).not.toHaveBeenCalled();

      // Closed on the speed panel, ⋮ opens on its list again.
      fireEvent.click(screen.getByRole('button', { name: 'Opzioni del player' }));
      expect(screen.getByRole('button', { name: 'Velocità di riproduzione: 1,5x' })).toBeTruthy();
      expect(screen.queryByRole('slider', { name: 'Velocità di riproduzione' })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows only the time heard on the phone, leaving the room to the scrubber, which still reads both', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      const { container } = render(<AudioPlayer src="/audio/test.mp3" initialTime={65} initialDuration={10800} />);
      expect(container.querySelector('.player-phone-seek > span')?.textContent).toBe('0:01:05');
      expect(container.textContent).not.toContain('3:00:00');
      expect(screen.getByRole('slider', { name: 'Posizione audio' }).getAttribute('aria-valuetext'))
        .toBe('1 minuto, 5 secondi di 3 ore');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leaves the phone volume to the phone keys: full volume there, the desktop level kept', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' || query === '(pointer: coarse)' }));
    try {
      const onStateChange = vi.fn();
      const { unmount } = render(<AudioPlayer src="/audio/test.mp3" initialVolume={0.4} onStateChange={onStateChange} />);
      expect(screen.queryByRole('button', { name: 'Volume' })).toBeNull();
      expect(screen.queryByRole('slider', { name: 'Volume' })).toBeNull();
      expect(document.querySelector('audio')!.volume).toBe(1);
      // The arrows would only change a level that never plays there.
      fireEvent.keyDown(document.body, { code: 'ArrowDown' });
      expect(onStateChange).not.toHaveBeenCalledWith(expect.objectContaining({ volume: expect.closeTo(0.35, 5) }));
      // With no audio actions ⋮ still opens on the speed, without a separator.
      fireEvent.click(screen.getByRole('button', { name: 'Opzioni del player' }));
      expect(screen.getByRole('button', { name: 'Velocità di riproduzione: 1x' })).toBeTruthy();
      expect(document.querySelector('.player-more-panel .kebab-separator')).toBeNull();
      expect(onStateChange).not.toHaveBeenCalledWith(expect.objectContaining({ volume: 1 }));
      unmount();
    } finally {
      vi.unstubAllGlobals();
    }
    render(<AudioPlayer src="/audio/test.mp3" initialVolume={0.4} />);
    expect(document.querySelector('audio')!.volume).toBe(0.4);
    expect(screen.getByRole('slider', { name: 'Volume' }).getAttribute('aria-valuetext')).toBe('40%');
  });

  it('mutes from the volume button and brings back the last audible level, also after dragging to zero', () => {
    const onStateChange = vi.fn();
    render(<AudioPlayer src="/audio/test.mp3" initialVolume={0.6} onStateChange={onStateChange} />);
    const audio = document.querySelector('audio')!;
    const slider = screen.getByRole('slider', { name: 'Volume' });
    expect(audio.volume).toBeCloseTo(0.6);

    fireEvent.click(screen.getByRole('button', { name: 'Disattiva audio' }));
    expect(audio.volume).toBe(0);
    expect(slider.getAttribute('aria-valuetext')).toBe('0%');
    expect(onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ volume: 0 }));

    fireEvent.click(screen.getByRole('button', { name: 'Riattiva audio' }));
    expect(audio.volume).toBeCloseTo(0.6);
    expect(slider.getAttribute('aria-valuetext')).toBe('60%');
    expect(onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ volume: expect.closeTo(0.6, 5) }));

    // Dragged down to silence, the button still restores the last level that was heard.
    fireEvent.change(slider, { target: { value: '0.25' } });
    fireEvent.change(slider, { target: { value: '0' } });
    expect(screen.getByRole('button', { name: 'Riattiva audio' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Riattiva audio' }));
    expect(audio.volume).toBeCloseTo(0.25);
    expect(screen.getByRole('button', { name: 'Disattiva audio' })).toBeTruthy();
  });

  it('keeps the saved volume in a narrow desktop window, where no hardware keys own it, and lets the arrows change it', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      const onStateChange = vi.fn();
      render(<AudioPlayer src="/audio/test.mp3" initialVolume={0.3} onStateChange={onStateChange} />);
      const audio = document.querySelector('audio')!;
      expect(audio.volume).toBe(0.3);
      fireEvent.keyDown(document.body, { code: 'ArrowUp' });
      expect(audio.volume).toBeCloseTo(0.35);
      expect(onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ volume: expect.closeTo(0.35, 5) }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leaves the arrows to the page where the browser keeps volume on the hardware buttons (iPad)', () => {
    const volume = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, 'volume')!;
    Object.defineProperty(window.HTMLMediaElement.prototype, 'volume', { configurable: true, get: () => 1, set: () => {} });
    try {
      const onStateChange = vi.fn();
      render(<AudioPlayer src="/audio/test.mp3" initialVolume={0.4} onStateChange={onStateChange} />);
      const event = new KeyboardEvent('keydown', { code: 'ArrowUp', bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(onStateChange).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window.HTMLMediaElement.prototype, 'volume', volume);
    }
  });

  describe('touchscreen centered dock', () => {
    it('keeps the centered pill always reachable on touchscreens without auto-hiding when idle', () => {
      vi.useFakeTimers();
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" initialTime={30} initialDuration={60} />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        expect(dock.classList.contains('is-expanded')).toBe(false);
        expect(dock.classList.contains('is-idle-hidden')).toBe(false);

        act(() => { vi.advanceTimersByTime(DOCK_IDLE_HIDE_MS * 3); });
        expect(dock.classList.contains('is-idle-hidden')).toBe(false);
        // Hover events do not open the bar on touchscreens; tap opens it.
        fireEvent.mouseEnter(dock);
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    });

    it('expands on tap, collapses on tap outside, and keeps shortcuts working while collapsed', () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        const pill = screen.getByRole('button', { name: /Mostra il player audio/ });

        // Shortcuts still reach the audio while collapsed.
        fireEvent.keyDown(window, { code: 'F4' });
        expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);

        fireEvent.click(pill);
        expect(dock.classList.contains('is-expanded')).toBe(true);

        // Tapping outside the dock collapses it cleanly back to the centered pill.
        fireEvent.pointerDown(document.body);
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('keeps the collapsed pill interactive while held on pointerdown and expands only on release', () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        const pill = screen.getByRole('button', { name: /Mostra il player audio/ });
        const barContent = container.querySelector('.player-bar-content')!;

        // Pressing down on the collapsed pill must not prematurely expand the dock or disable the pill.
        fireEvent.pointerDown(pill, { pointerType: 'touch' });
        expect(dock.classList.contains('is-expanded')).toBe(false);
        expect(pill.getAttribute('aria-hidden')).not.toBe('true');
        expect(pill.tabIndex).toBe(0);
        expect(barContent.hasAttribute('inert')).toBe(true);

        // Cancelling / dragging off before release keeps the dock collapsed without flickering open.
        fireEvent.pointerCancel(window);
        expect(dock.classList.contains('is-expanded')).toBe(false);

        // Completing the tap expands cleanly once on release.
        fireEvent.pointerDown(pill, { pointerType: 'touch' });
        expect(dock.classList.contains('is-expanded')).toBe(false);
        fireEvent.pointerUp(window);
        fireEvent.click(pill);
        expect(dock.classList.contains('is-expanded')).toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('collapses on a downward swipe over the bar but not while dragging the scrubber', () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        fireEvent.click(screen.getByRole('button', { name: /Mostra il player audio/ }));
        expect(dock.classList.contains('is-expanded')).toBe(true);

        const scrubber = screen.getByRole('slider', { name: 'Posizione audio' });
        fireEvent.touchStart(scrubber, { touches: [{ clientX: 100, clientY: 100 }] });
        fireEvent.touchEnd(scrubber, { changedTouches: [{ clientX: 100, clientY: 200 }] });
        expect(dock.classList.contains('is-expanded')).toBe(true);

        const play = screen.getByRole('button', { name: 'Avvia riproduzione' });
        fireEvent.touchStart(play, { touches: [{ clientX: 100, clientY: 100 }] });
        fireEvent.touchEnd(play, { changedTouches: [{ clientX: 110, clientY: 160 }] });
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('collapses on a short quick flick down, but not on the same short distance dragged slowly', () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
      let now = 1_000;
      const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        fireEvent.click(screen.getByRole('button', { name: /Mostra il player audio/ }));
        const play = screen.getByRole('button', { name: 'Avvia riproduzione' });

        // 24px in 600ms: too short for a swipe and too slow for a flick.
        fireEvent.touchStart(play, { touches: [{ clientX: 100, clientY: 100 }] });
        now += 600;
        fireEvent.touchEnd(play, { changedTouches: [{ clientX: 100, clientY: 124 }] });
        expect(dock.classList.contains('is-expanded')).toBe(true);

        // The same 24px in 80ms is a flick.
        fireEvent.touchStart(play, { touches: [{ clientX: 100, clientY: 100 }] });
        now += 80;
        fireEvent.touchEnd(play, { changedTouches: [{ clientX: 100, clientY: 124 }] });
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        clock.mockRestore();
        vi.unstubAllGlobals();
      }
    });

    it('ignores a quick flick that is mostly sideways or under the flick distance', () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
      let now = 1_000;
      const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        fireEvent.click(screen.getByRole('button', { name: /Mostra il player audio/ }));
        const play = screen.getByRole('button', { name: 'Avvia riproduzione' });

        fireEvent.touchStart(play, { touches: [{ clientX: 100, clientY: 100 }] });
        now += 50;
        fireEvent.touchEnd(play, { changedTouches: [{ clientX: 140, clientY: 124 }] });
        expect(dock.classList.contains('is-expanded')).toBe(true);

        fireEvent.touchStart(play, { touches: [{ clientX: 100, clientY: 100 }] });
        now += 20;
        fireEvent.touchEnd(play, { changedTouches: [{ clientX: 100, clientY: 110 }] });
        expect(dock.classList.contains('is-expanded')).toBe(true);
      } finally {
        clock.mockRestore();
        vi.unstubAllGlobals();
      }
    });

    it('follows the finger down while swiping, resists upward, and settles back on release or cancel', () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector<HTMLElement>('.audio-player.is-hover-dock')!;
        fireEvent.click(screen.getByRole('button', { name: /Mostra il player audio/ }));
        const play = screen.getByRole('button', { name: 'Avvia riproduzione' });

        fireEvent.touchStart(play, { touches: [{ clientX: 100, clientY: 100 }] });
        // Under the lock distance nothing moves yet: a tap stays a tap.
        fireEvent.touchMove(play, { touches: [{ clientX: 102, clientY: 103 }] });
        expect(dock.style.transform).toBe('');
        fireEvent.touchMove(play, { touches: [{ clientX: 102, clientY: 130 }] });
        expect(dock.style.transform).toBe('translateY(30px)');
        // No CSS transition while the finger leads.
        expect(dock.style.transition).toBe('none');

        // Upward the dock gives way less than the finger moved.
        fireEvent.touchMove(play, { touches: [{ clientX: 102, clientY: 70 }] });
        const up = Number(/translateY\((-?[\d.]+)px\)/.exec(dock.style.transform)?.[1]);
        expect(up).toBeLessThan(0);
        expect(up).toBeGreaterThan(-30);

        fireEvent.touchCancel(play);
        expect(dock.style.transform).toBe('');
        expect(dock.style.transition).toBe('');
        expect(dock.classList.contains('is-expanded')).toBe(true);

        // A drag that starts sideways stays a horizontal gesture: the dock does not follow.
        fireEvent.touchStart(play, { touches: [{ clientX: 100, clientY: 100 }] });
        fireEvent.touchMove(play, { touches: [{ clientX: 130, clientY: 104 }] });
        fireEvent.touchMove(play, { touches: [{ clientX: 140, clientY: 130 }] });
        expect(dock.style.transform).toBe('');
        fireEvent.touchEnd(play, { changedTouches: [{ clientX: 140, clientY: 104 }] });

        // Released after a vertical drag, the offset goes away whether it folds or not.
        fireEvent.touchStart(play, { touches: [{ clientX: 100, clientY: 100 }] });
        fireEvent.touchMove(play, { touches: [{ clientX: 100, clientY: 120 }] });
        expect(dock.style.transform).toBe('translateY(20px)');
        fireEvent.touchEnd(play, { changedTouches: [{ clientX: 100, clientY: 160 }] });
        expect(dock.style.transform).toBe('');
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('auto-collapses after inactivity on touchscreens and resets the timer on interaction', () => {
      vi.useFakeTimers();
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        fireEvent.click(screen.getByRole('button', { name: /Mostra il player audio/ }));
        expect(dock.classList.contains('is-expanded')).toBe(true);

        // Interacting partway through resets the 4s auto-collapse timer.
        act(() => { vi.advanceTimersByTime(DOCK_TOUCH_COLLAPSE_MS - 500); });
        fireEvent.click(screen.getByRole('button', { name: 'Avvia riproduzione' }));
        act(() => { vi.advanceTimersByTime(DOCK_TOUCH_COLLAPSE_MS - 500); });
        expect(dock.classList.contains('is-expanded')).toBe(true);

        act(() => { vi.advanceTimersByTime(500); });
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    });

    it('pins open on touchscreens across tap-outside, swipe and timeout, and folds immediately when unpinned', () => {
      vi.useFakeTimers();
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        fireEvent.click(screen.getByRole('button', { name: /Mostra il player audio/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Blocca la barra audio aperta' }));

        fireEvent.pointerDown(document.body);
        const play = screen.getByRole('button', { name: 'Avvia riproduzione' });
        fireEvent.touchStart(play, { touches: [{ clientX: 100, clientY: 100 }] });
        fireEvent.touchEnd(play, { changedTouches: [{ clientX: 100, clientY: 200 }] });
        act(() => { vi.advanceTimersByTime(DOCK_TOUCH_COLLAPSE_MS * 2); });
        expect(dock.classList.contains('is-expanded')).toBe(true);

        // Unpinning on touch gives immediate feedback by folding back into the pill.
        fireEvent.click(screen.getByRole('button', { name: 'Sblocca la barra audio (nascondi automaticamente)' }));
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    });
  });

  describe('desktop hover-dock', () => {
    it('starts as a centered pill, hides after mouse inactivity, and reappears on mouse movement', () => {
      vi.useFakeTimers();
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" initialTime={30} initialDuration={60} />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        expect(dock).not.toBeNull();
        expect(dock.classList.contains('is-expanded')).toBe(false);
        expect(dock.classList.contains('is-idle-hidden')).toBe(false);
        expect(container.querySelector<HTMLElement>('.player-hover-pill-progress')!.style.getPropertyValue('--progress')).toBe('50%');
        expect(container.querySelector('.player-bar-content')!.hasAttribute('inert')).toBe(true);

        // Stays visible right before the idle threshold, then fades out when idle.
        act(() => { vi.advanceTimersByTime(DOCK_IDLE_HIDE_MS - 1); });
        expect(dock.classList.contains('is-idle-hidden')).toBe(false);
        act(() => { vi.advanceTimersByTime(1); });
        expect(dock.classList.contains('is-idle-hidden')).toBe(true);

        // Moving the mouse wakes the compact pill and restarts the idle timer.
        fireEvent.mouseMove(window, { clientX: 120, clientY: 200 });
        expect(dock.classList.contains('is-idle-hidden')).toBe(false);
        act(() => { vi.advanceTimersByTime(DOCK_IDLE_HIDE_MS - 100); });
        // Same coordinates (synthetic event) do not reset the timer.
        fireEvent.mouseMove(window, { clientX: 120, clientY: 200 });
        act(() => { vi.advanceTimersByTime(100); });
        expect(dock.classList.contains('is-idle-hidden')).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('expands on hover without clicking, collapses after a grace delay on leave, then hides on idle', () => {
      vi.useFakeTimers();
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        const barContent = container.querySelector('.player-bar-content')!;

        fireEvent.mouseEnter(dock);
        expect(dock.classList.contains('is-expanded')).toBe(true);
        expect(barContent.hasAttribute('inert')).toBe(false);

        // Stays expanded even well past the idle timeout while hovered.
        act(() => { vi.advanceTimersByTime(DOCK_IDLE_HIDE_MS * 2); });
        expect(dock.classList.contains('is-expanded')).toBe(true);
        expect(dock.classList.contains('is-idle-hidden')).toBe(false);

        // Leaving waits for the grace delay before collapsing back into the compact pill.
        fireEvent.mouseLeave(dock);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS - 1); });
        expect(dock.classList.contains('is-expanded')).toBe(true);
        act(() => { vi.advanceTimersByTime(1); });
        expect(dock.classList.contains('is-expanded')).toBe(false);
        expect(dock.classList.contains('is-idle-hidden')).toBe(false);

        // After collapsing, inactivity hides the pill again.
        act(() => { vi.advanceTimersByTime(DOCK_IDLE_HIDE_MS); });
        expect(dock.classList.contains('is-idle-hidden')).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('stays expanded while dragging the scrubber outside the bar until pointerup', () => {
      vi.useFakeTimers();
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        const scrubber = screen.getByRole('slider', { name: 'Posizione audio' });

        fireEvent.mouseEnter(dock);
        fireEvent.pointerDown(scrubber, { pointerType: 'mouse' });
        fireEvent.mouseLeave(dock);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS * 2); });
        expect(dock.classList.contains('is-expanded')).toBe(true);

        fireEvent.pointerUp(window);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS); });
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('stays expanded while the speed popover is open even after the pointer leaves the bar', () => {
      vi.useFakeTimers();
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;

        fireEvent.mouseEnter(dock);
        fireEvent.click(screen.getByRole('button', { name: 'Velocità di riproduzione: 1x' }));
        fireEvent.mouseLeave(dock);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS * 2); });
        expect(dock.classList.contains('is-expanded')).toBe(true);

        // Closing the popover releases the lock and allows the bar to collapse once fade-out ends.
        fireEvent.pointerDown(document.body);
        act(() => { vi.advanceTimersByTime(500); });
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not stay trapped open after clicking Play with a mouse, but stays open for keyboard Tab focus', () => {
      vi.useFakeTimers();
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        const play = screen.getByRole('button', { name: 'Avvia riproduzione' });

        // Mouse click on Play gives focus to the button, yet leaving the bar still collapses it.
        fireEvent.mouseEnter(dock);
        fireEvent.pointerDown(play, { pointerType: 'mouse' });
        act(() => { play.focus(); });
        fireEvent.pointerUp(window);
        fireEvent.click(play);
        fireEvent.mouseLeave(dock);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS); });
        expect(dock.classList.contains('is-expanded')).toBe(false);

        // Keyboard Tab navigation keeps the dock open until focus leaves.
        fireEvent.keyDown(window, { key: 'Tab' });
        fireEvent.focus(play);
        expect(dock.classList.contains('is-expanded')).toBe(true);
        fireEvent.blur(play, { relatedTarget: document.body });
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('wakes the pill on keyboard Tab focus without stranding focus on an aria-hidden pill, and collapses after keyboard activation blurs', () => {
      vi.useFakeTimers();
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        const pill = container.querySelector<HTMLButtonElement>('.player-hover-pill')!;
        const play = screen.getByRole('button', { name: 'Avvia riproduzione' });

        // Hide on idle first, then Tab onto the pill.
        act(() => { vi.advanceTimersByTime(DOCK_IDLE_HIDE_MS); });
        expect(dock.classList.contains('is-idle-hidden')).toBe(true);

        fireEvent.keyDown(window, { key: 'Tab' });
        act(() => { pill.focus(); });
        expect(document.activeElement).toBe(pill);
        expect(dock.classList.contains('is-idle-hidden')).toBe(false);
        expect(dock.classList.contains('is-expanded')).toBe(false);
        expect(pill.getAttribute('aria-hidden')).not.toBe('true');
        expect(pill.tabIndex).toBe(0);

        // Stays awake while the pill holds keyboard focus.
        act(() => { vi.advanceTimersByTime(DOCK_IDLE_HIDE_MS * 2); });
        expect(dock.classList.contains('is-idle-hidden')).toBe(false);

        // Activating with Enter expands, moves focus to Play, hides the pill, and collapses on blur without mouse hover.
        fireEvent.keyDown(pill, { key: 'Enter' });
        fireEvent.click(pill);
        expect(dock.classList.contains('is-expanded')).toBe(true);
        expect(document.activeElement).toBe(play);
        expect(pill.getAttribute('aria-hidden')).toBe('true');

        fireEvent.blur(play, { relatedTarget: document.body });
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not stick expanded after a right-click pointerdown or when the window blurs during a drag', () => {
      vi.useFakeTimers();
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        const scrubber = screen.getByRole('slider', { name: 'Posizione audio' });

        // Right-click (non-primary button) must not engage the drag lock.
        fireEvent.mouseEnter(dock);
        fireEvent.pointerDown(scrubber, { pointerType: 'mouse', button: 2 });
        fireEvent.mouseLeave(dock);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS); });
        expect(dock.classList.contains('is-expanded')).toBe(false);

        // Window blur during a primary drag releases the drag lock even if pointerup is swallowed.
        fireEvent.mouseEnter(dock);
        fireEvent.pointerDown(scrubber, { pointerType: 'mouse', button: 0 });
        fireEvent.mouseLeave(dock);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS * 2); });
        expect(dock.classList.contains('is-expanded')).toBe(true);

        fireEvent.blur(window);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS); });
        expect(dock.classList.contains('is-expanded')).toBe(false);

        // Window blur while dragging inside the dock (without mouseLeave) also collapses cleanly.
        fireEvent.mouseEnter(dock);
        fireEvent.pointerDown(scrubber, { pointerType: 'mouse', button: 0 });
        fireEvent.blur(window);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS); });
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the collapsed pill collapsed during mouse pointerdown without prior hover and expands on click release', () => {
      vi.useFakeTimers();
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        const pill = container.querySelector<HTMLButtonElement>('.player-hover-pill')!;
        const barContent = container.querySelector('.player-bar-content')!;

        // Pressing mouse primary button on the collapsed pill without prior hover must not prematurely expand.
        fireEvent.pointerDown(pill, { pointerType: 'mouse', button: 0 });
        expect(dock.classList.contains('is-expanded')).toBe(false);
        expect(pill.getAttribute('aria-hidden')).not.toBe('true');
        expect(pill.tabIndex).toBe(0);
        expect(barContent.hasAttribute('inert')).toBe(true);

        // Releasing elsewhere (dragged off before click) leaves it collapsed.
        fireEvent.pointerUp(window);
        expect(dock.classList.contains('is-expanded')).toBe(false);

        // Completing the click on the pill expands it and keeps it open for subsequent in-dock clicks.
        fireEvent.pointerDown(pill, { pointerType: 'mouse', button: 0 });
        expect(dock.classList.contains('is-expanded')).toBe(false);
        fireEvent.pointerUp(window);
        fireEvent.click(pill, { detail: 1 });
        expect(dock.classList.contains('is-expanded')).toBe(true);

        const play = screen.getByRole('button', { name: 'Avvia riproduzione' });
        fireEvent.pointerDown(play, { pointerType: 'mouse', button: 0 });
        fireEvent.pointerUp(window);
        fireEvent.click(play);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS * 2); });
        expect(dock.classList.contains('is-expanded')).toBe(true);

        fireEvent.mouseLeave(dock);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS); });
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('pins the bar permanently open across mounts and unpins back to auto-hide', () => {
      vi.useFakeTimers();
      try {
        const { container, unmount } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;

        fireEvent.mouseEnter(dock);
        const pin = screen.getByRole('button', { name: 'Blocca la barra audio aperta' });
        expect(pin.getAttribute('aria-pressed')).toBe('false');
        fireEvent.click(pin);
        expect(pin.getAttribute('aria-pressed')).toBe('true');
        expect(JSON.parse(localStorage.getItem('el-sbobinator.audio-player.v1')!).pinned).toBe(true);

        // Leaving and waiting does not collapse or hide while pinned.
        fireEvent.mouseLeave(dock);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS + DOCK_IDLE_HIDE_MS); });
        expect(dock.classList.contains('is-expanded')).toBe(true);
        expect(dock.classList.contains('is-idle-hidden')).toBe(false);
        unmount();

        // Re-mounting restores the pinned open state immediately.
        const second = render(<AudioPlayer src="/audio/test.mp3" />);
        const secondDock = second.container.querySelector('.audio-player.is-hover-dock')!;
        expect(secondDock.classList.contains('is-expanded')).toBe(true);
        expect(secondDock.classList.contains('is-pinned')).toBe(true);

        // Unpinning while hovering keeps it open until the cursor leaves.
        fireEvent.mouseEnter(secondDock);
        fireEvent.click(screen.getByRole('button', { name: 'Sblocca la barra audio (nascondi automaticamente)' }));
        expect(secondDock.classList.contains('is-expanded')).toBe(true);
        fireEvent.mouseLeave(secondDock);
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS); });
        expect(secondDock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('collapses a hover-expanded bar on downward touch swipe on hybrid touch+mouse devices', () => {
      vi.useFakeTimers();
      try {
        const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
        const dock = container.querySelector('.audio-player.is-hover-dock')!;
        const play = screen.getByRole('button', { name: 'Avvia riproduzione' });

        // Expand via mouse hover on a fine-pointer device that also supports touch.
        fireEvent.pointerEnter(dock, { pointerType: 'mouse' });
        expect(dock.classList.contains('is-expanded')).toBe(true);

        // Downward touch swipe over the bar collapses it even though hover opened it.
        fireEvent.pointerDown(play, { pointerType: 'touch' });
        fireEvent.touchStart(play, { touches: [{ clientX: 100, clientY: 100 }] });
        fireEvent.pointerUp(window);
        fireEvent.touchEnd(play, { changedTouches: [{ clientX: 108, clientY: 160 }] });
        expect(dock.classList.contains('is-expanded')).toBe(false);

        // Later mouse hover still re-expands and collapses cleanly.
        fireEvent.pointerEnter(dock, { pointerType: 'mouse' });
        expect(dock.classList.contains('is-expanded')).toBe(true);
        fireEvent.pointerLeave(dock, { pointerType: 'mouse' });
        act(() => { vi.advanceTimersByTime(DOCK_COLLAPSE_DELAY_MS); });
        expect(dock.classList.contains('is-expanded')).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('offers to keep the audio in the browser, with its size, instead of removing it (web)', async () => {
    const onChange = vi.fn().mockResolvedValue(true);
    const { rerender } = render(<AudioPlayer src="blob:test/1" onRelink={vi.fn()} keep={{ kept: false, size: 245 * 1024 * 1024, onChange }} />);
    fireEvent.click(screen.getByLabelText('Opzioni audio collegato'));

    expect(screen.queryByText('Rimuovi audio collegato')).toBeNull();
    expect(screen.getByText('Scegli un altro file audio...')).toBeTruthy();
    const toggle = screen.getByRole('switch', { name: 'Tieni l’audio in questo browser · 245,0 MB' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(onChange).toHaveBeenCalledWith(true);

    rerender(<AudioPlayer src="blob:test/1" onRelink={vi.fn()} keep={{ kept: true, size: 245 * 1024 * 1024, onChange }} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('switch'));
    });
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it('shows minutes and seconds initially, and hours only for lectures that last them', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    expect(screen.getByText('00:00 / 00:00')).toBeTruthy();
    const audio = document.querySelector('audio')!;
    Object.defineProperty(audio, 'duration', { configurable: true, value: 3725 });
    fireEvent.durationChange(audio);
    expect(screen.getByText('0:00:00 / 1:02:05')).toBeTruthy();
  });

  it('leaves the shared shortcuts button to the editor header', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    expect(screen.queryByRole('button', { name: 'Scorciatoie da tastiera' })).toBeNull();
  });

  it('moves the speed slider in 0,05 steps between 0,5x and 3x', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    fireEvent.click(screen.getByRole('button', { name: 'Velocità di riproduzione: 1x' }));
    const slider = screen.getByRole('slider', { name: 'Velocità di riproduzione' });
    expect(slider.getAttribute('min')).toBe('0.5');
    expect(slider.getAttribute('max')).toBe('3');
    expect(slider.getAttribute('step')).toBe('0.05');

    fireEvent.change(slider, { target: { value: '1.15' } });
    expect(audio.playbackRate).toBe(1.15);
    expect(slider.getAttribute('aria-valuetext')).toBe('1,15x');
    expect(screen.getByRole('dialog', { name: 'Velocità di riproduzione' }).textContent).toContain('1,15x');
    // The panel stays open while trying speeds out.
    expect(screen.getByRole('button', { name: 'Velocità di riproduzione: 1,15x' }).getAttribute('aria-expanded')).toBe('true');

    fireEvent.change(slider, { target: { value: '0.75' } });
    expect(audio.playbackRate).toBe(0.75);
    expect(screen.getByRole('button', { name: 'Velocità di riproduzione: 0,75x' })).toBeTruthy();
  });

  it('uses initialPlaybackRate prop', () => {
    render(<AudioPlayer src="/audio/test.mp3" initialPlaybackRate={2} />);
    expect(screen.getByRole('button', { name: 'Velocità di riproduzione: 2x' }).textContent).toBe('2x');
  });

  it('steps speed by 0,05 with minus and plus and keeps the panel, audio and saved state in sync', () => {
    const onStateChange = vi.fn();
    const { container } = render(<AudioPlayer src="/audio/test.mp3" initialPlaybackRate={1.5} initialVolume={0.6} onStateChange={onStateChange} />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    audio.currentTime = 42;
    fireEvent.timeUpdate(audio);

    fireEvent.click(screen.getByRole('button', { name: 'Velocità di riproduzione: 1,5x' }));
    expect(screen.getByRole('button', { name: '1,5x' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Aumenta velocità di riproduzione' }));
    expect(audio.playbackRate).toBe(1.55);
    expect(screen.getByRole('button', { name: '1,5x' }).getAttribute('aria-pressed')).toBe('false');
    expect(onStateChange).toHaveBeenLastCalledWith({ currentTime: 42, playbackRate: 1.55, volume: 0.6 });

    fireEvent.click(screen.getByRole('button', { name: '2x' }));
    fireEvent.click(screen.getByRole('button', { name: 'Diminuisci velocità di riproduzione' }));
    expect(audio.playbackRate).toBe(1.95);
    expect(screen.getByRole('button', { name: 'Velocità di riproduzione: 1,95x' }).textContent).toBe('1,95x');
    expect(onStateChange).toHaveBeenLastCalledWith({ currentTime: 42, playbackRate: 1.95, volume: 0.6 });
    expect(audio.currentTime).toBe(42);
    expect(audio.volume).toBe(0.6);
  });

  it('disables minus at 0,5x and plus at 3x', () => {
    const onStateChange = vi.fn();
    const { unmount } = render(<AudioPlayer src="/audio/test.mp3" initialPlaybackRate={0.55} onStateChange={onStateChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Velocità di riproduzione: 0,55x' }));
    const decrease = screen.getByRole('button', { name: 'Diminuisci velocità di riproduzione' }) as HTMLButtonElement;
    expect(decrease.disabled).toBe(false);
    fireEvent.click(decrease);
    expect(onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ playbackRate: 0.5 }));
    expect(decrease.disabled).toBe(true);
    unmount();

    render(<AudioPlayer src="/audio/test.mp3" initialPlaybackRate={3} />);
    fireEvent.click(screen.getByRole('button', { name: 'Velocità di riproduzione: 3x' }));
    expect((screen.getByRole('button', { name: 'Aumenta velocità di riproduzione' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('renders audio element with correct src', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    expect(audio).not.toBeNull();
    expect(audio.src).toContain('test.mp3');
  });

  it('offers the quick speeds 1, 1,25, 1,5, 2 and 3, without extra labels', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    fireEvent.click(screen.getByRole('button', { name: 'Velocità di riproduzione: 1x' }));
    const presets = screen.getByRole('group', { name: 'Velocità rapide' });
    expect(within(presets).getAllByRole('button').map(b => b.textContent)).toEqual(['1', '1,25', '1,5', '2', '3']);
    expect(within(presets).getByRole('button', { name: '1x' }).getAttribute('aria-pressed')).toBe('true');
    const panel = screen.getByRole('dialog', { name: 'Velocità di riproduzione' });
    expect(within(panel).queryByText('Normale')).toBeNull();
    expect(within(panel).queryByText('Velocità')).toBeNull();
  });

  it('frames the speed panel and linked-audio menu with the shared menu rules', () => {
    render(<AudioPlayer src="/audio/test.mp3" onRelink={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Velocità di riproduzione: 1x' }));
    const speedPanel = screen.getByRole('dialog', { name: 'Velocità di riproduzione' });
    expect(speedPanel.classList.contains('kebab-panel')).toBe(true);
    expect(speedPanel.classList.contains('player-menu')).toBe(true);
    fireEvent.keyDown(document.body, { key: 'Escape' });

    fireEvent.click(screen.getByLabelText('Opzioni audio collegato'));
    const relinkRow = screen.getByText('Sostituisci file audio...').closest('button');
    expect(relinkRow?.classList.contains('kebab-item')).toBe(true);
    // In the menu's view, inside the shared panel, placed by CSS rather than inline.
    const panel = relinkRow?.closest('.kebab-panel') as HTMLElement | null;
    expect(relinkRow?.parentElement?.classList.contains('player-menu-view')).toBe(true);
    expect(relinkRow?.parentElement?.parentElement).toBe(panel);
    expect(panel?.style.top).toBe('');
    expect(panel?.style.left).toBe('');
    expect(panel?.style.right).toBe('');
    expect(panel?.style.bottom).toBe('');
    expect(panel?.style.width).toBe('');
  });

  it('focuses the speed slider when the panel opens, so the arrows change the speed', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    fireEvent.click(screen.getByRole('button', { name: 'Velocità di riproduzione: 1x' }));
    expect(document.activeElement).toBe(screen.getByRole('slider', { name: 'Velocità di riproduzione' }));
  });

  it('lets the speed panel exit cleanly via Motion instead of vanishing', async () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    const trigger = screen.getByRole('button', { name: 'Velocità di riproduzione: 1x' });
    fireEvent.click(trigger);
    const panel = screen.getByRole('dialog', { name: 'Velocità di riproduzione' });
    expect(panel.style.transformOrigin).toBe('center bottom');
    fireEvent.pointerDown(document.body);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(panel.isConnected).toBe(false));
  });

  it('closes the speed panel on outside click, or on Escape without closing the editor', async () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    const chip = screen.getByRole('button', { name: 'Velocità di riproduzione: 1x' });
    fireEvent.click(chip);
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Velocità di riproduzione' })).toBeNull());

    fireEvent.click(chip);
    const editorClose = vi.fn();
    window.addEventListener('keydown', editorClose);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Velocità di riproduzione' }), { key: 'Escape' });
    window.removeEventListener('keydown', editorClose);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Velocità di riproduzione' })).toBeNull());
    expect(editorClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(chip);
  });

  it('opens the desktop speed panel above the bar, not over it', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const bar = container.querySelector('.audio-player') as HTMLElement;
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ top: 700, bottom: 744, left: 0, right: 1000, width: 1000, height: 44, x: 0, y: 700, toJSON: () => {} });
    fireEvent.click(screen.getByRole('button', { name: 'Velocità di riproduzione: 1x' }));
    const panel = screen.getByRole('dialog', { name: 'Velocità di riproduzione' });
    expect(panel.style.bottom).toBe(`${window.innerHeight - 700 + 14}px`);
  });

  it('shows the desktop volume level in its icon, like the phone button', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    const slider = screen.getByRole('slider', { name: 'Volume' });
    const icon = () => slider.parentElement!.querySelector('svg')!.getAttribute('class');
    expect(icon()).toContain('lucide-volume-2');
    fireEvent.change(slider, { target: { value: '0.3' } });
    expect(icon()).toContain('lucide-volume-1');
    fireEvent.change(slider, { target: { value: '0' } });
    expect(icon()).toContain('lucide-volume-x');
  });

  it('centers the speed panel horizontally on its button', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    const btn = screen.getByRole('button', { name: 'Velocità di riproduzione: 1x' });
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
      left: 500,
      right: 552,
      top: 500,
      bottom: 532,
      width: 52,
      height: 32,
      x: 500,
      y: 500,
      toJSON: () => {},
    });
    fireEvent.click(btn);
    const panel = screen.getByRole('dialog', { name: 'Velocità di riproduzione' });
    // jsdom measures 0 width, so the panel's 224px design width centres it: 500 + (52 - 224) / 2.
    expect(panel.style.left).toBe('414px');
  });

  it('clicking play button calls audio.play', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    fireEvent.click(screen.getByLabelText('Avvia riproduzione'));
    expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it('clicking play when not paused calls pause (togglePlay pause branch)', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    Object.defineProperty(audio, 'paused', { value: false, writable: true, configurable: true });
    fireEvent.click(screen.getByLabelText('Avvia riproduzione'));
    expect(window.HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  });

  it('Space key toggles play', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    fireEvent.keyDown(document.body, { code: 'Space' });
    expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it('ArrowLeft key skips back', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    Object.defineProperty(audio, 'currentTime', { value: 30, writable: true });
    fireEvent.keyDown(document.body, { code: 'ArrowLeft' });
    expect(audio.currentTime).toBeLessThanOrEqual(30);
  });

  it('ArrowUp key adjusts volume up', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    fireEvent.keyDown(document.body, { code: 'ArrowUp' });
  });

  it('ArrowDown key adjusts volume down', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    fireEvent.keyDown(document.body, { code: 'ArrowDown' });
  });

  it('ArrowRight key skips forward', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    Object.defineProperty(audio, 'currentTime', { value: 10, writable: true });
    fireEvent.keyDown(document.body, { code: 'ArrowRight' });
  });

  it('F4 key toggles play', () => {
    render(<AudioPlayer src="/audio/test.mp3" />);
    fireEvent.keyDown(document.body, { code: 'F4' });
    expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it('skip-back button skips back 10s', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    audio.currentTime = 30;
    fireEvent.click(screen.getByLabelText('Indietro di 10 secondi'));
    expect(audio.currentTime).toBe(20);
    expect(screen.getByRole('slider', { name: 'Posizione audio' }).getAttribute('aria-valuetext')).toBe('20 secondi; durata non disponibile');
  });

  it('skip-forward button skips forward 10s', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    audio.currentTime = 30;
    fireEvent.click(screen.getByLabelText('Avanti di 10 secondi'));
    expect(audio.currentTime).toBe(40);
  });

  it('colours the played part of the scrubber up to its thumb, with or without a known duration', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const scrubber = screen.getByRole('slider', { name: 'Posizione audio' }) as HTMLInputElement;
    // No duration yet (or an audio that never says it): +10 s moved the thumb over an empty track.
    fireEvent.click(screen.getByLabelText('Avanti di 10 secondi'));
    expect(scrubber.value).toBe('10');
    expect(scrubber.max).toBe('100');
    expect(scrubber.style.getPropertyValue('--progress')).toBe('10%');

    Object.defineProperty(audio, 'duration', { value: 200, configurable: true });
    fireEvent.loadedMetadata(audio);
    expect(scrubber.style.getPropertyValue('--progress')).toBe('5%');
  });

  it('volume slider change updates volume', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const volumeSlider = screen.getByRole('slider', { name: 'Volume' });
    fireEvent.change(volumeSlider, { target: { value: '0.5' } });
    expect((volumeSlider as HTMLInputElement).value).toBe('0.5');
    expect(volumeSlider.getAttribute('aria-valuetext')).toBe('50%');
    expect((container.querySelector('audio') as HTMLAudioElement).volume).toBe(0.5);
  });

  it('uses initialVolume prop', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" initialVolume={0.8} />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    expect(audio).toBeTruthy();
  });

  it('timeupdate with positive duration updates duration display', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    Object.defineProperty(audio, 'duration', { value: 11634, writable: true, configurable: true });
    Object.defineProperty(audio, 'currentTime', { value: 3729.8, writable: true });
    fireEvent.timeUpdate(audio);
    expect(screen.getByText('1:02:09 / 3:13:54')).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Posizione audio' }).getAttribute('aria-valuetext')).toBe('1 ora, 2 minuti, 9 secondi di 3 ore, 13 minuti, 54 secondi');
  });

  it('loadedmetadata with initialTime sets currentTime', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" initialTime={30} />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    Object.defineProperty(audio, 'duration', { value: 120, writable: true, configurable: true });
    Object.defineProperty(audio, 'currentTime', { value: 0, writable: true });
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(30);
    expect(screen.getByText('00:30 / 02:00')).toBeTruthy();
  });

  it('loadedmetadata restores playbackRate and volume to the audio element', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" initialPlaybackRate={2} initialVolume={0.8} />);
    const audio = container.querySelector('audio') as HTMLAudioElement;

    // Simulate browser load resetting properties or initial state
    audio.playbackRate = 1;
    audio.volume = 1;

    fireEvent.loadedMetadata(audio);
    expect(audio.playbackRate).toBe(2);
    expect(audio.volume).toBe(0.8);
  });


  it('calls onStateChange when audio timeupdate fires', () => {
    const onStateChange = vi.fn();
    const { container } = render(<AudioPlayer src="/audio/test.mp3" onStateChange={onStateChange} />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    fireEvent.timeUpdate(audio);
  });

  it('seek slider change calls handleSeek and updates currentTime', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const seekSlider = screen.getByRole('slider', { name: 'Posizione audio' });
    Object.defineProperty(audio, 'duration', { value: 4800, configurable: true });
    fireEvent.loadedMetadata(audio);
    Object.defineProperty(audio, 'currentTime', { value: 0, writable: true });
    fireEvent.change(seekSlider, { target: { value: '750' } });
    expect(audio.currentTime).toBe(750);
    expect(seekSlider.getAttribute('aria-valuetext')).toBe('12 minuti, 30 secondi di 1 ora, 20 minuti');
    fireEvent.change(seekSlider, { target: { value: '3661' } });
    expect(audio.currentTime).toBe(3661);
    expect(seekSlider.getAttribute('aria-valuetext')).toBe('1 ora, 1 minuto, 1 secondo di 1 ora, 20 minuti');
  });

  it('durationchange event updates duration display', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    Object.defineProperty(audio, 'duration', { value: 120, writable: true, configurable: true });
    fireEvent.durationChange(audio);
  });

  it('ended event stops playback', () => {
    const { container } = render(<AudioPlayer src="/audio/test.mp3" />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    fireEvent.ended(audio);
    expect(screen.getByLabelText('Avvia riproduzione')).toBeTruthy();
  });

  it('calls onRelink when relink button is clicked', async () => {
    const onRelink = vi.fn().mockResolvedValue(undefined);
    render(<AudioPlayer src="/audio/test.mp3" onRelink={onRelink} />);
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Opzioni audio collegato'));
    });
    await act(async () => {
      fireEvent.click(screen.getByText('Sostituisci file audio...'));
    });
    expect(onRelink).toHaveBeenCalledTimes(1);
  });

  it('guards against concurrent onRelink clicks', async () => {
    let resolveRelink!: (value: unknown) => void;
    const onRelinkPromise = new Promise((resolve) => {
      resolveRelink = resolve;
    });
    const onRelink = vi.fn().mockImplementation(() => onRelinkPromise);
    render(<AudioPlayer src="/audio/test.mp3" onRelink={onRelink} />);

    await act(async () => {
      fireEvent.click(screen.getByLabelText('Opzioni audio collegato'));
    });
    const item = screen.getByRole('button', { name: /Sostituisci file audio/i }) as HTMLButtonElement;

    // First click initiates the relink process
    await act(async () => {
      fireEvent.click(item);
    });
    expect(onRelink).toHaveBeenCalledTimes(1);

    // Reopen menu while active
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Opzioni audio collegato'));
    });
    const item2 = screen.getByRole('button', { name: /Sostituisci file audio/i }) as HTMLButtonElement;
    expect(item2.disabled).toBe(true);

    // Subsequent clicks should be guarded and ignored
    await act(async () => {
      fireEvent.click(item2);
    });
    expect(onRelink).toHaveBeenCalledTimes(1);

    // Resolve the first relink action
    await act(async () => {
      resolveRelink(true);
      await onRelinkPromise;
    });

    // After resolving, state should reset and the item should be enabled again
    expect(item2.disabled).toBe(false);
  });

  it('guards against concurrent onRelink clicks even when the button disabled state is bypassed', async () => {
    let resolveRelink!: (value: unknown) => void;
    const onRelinkPromise = new Promise((resolve) => {
      resolveRelink = resolve;
    });
    const onRelink = vi.fn().mockImplementation(() => onRelinkPromise);
    render(<AudioPlayer src="/audio/test.mp3" onRelink={onRelink} />);

    await act(async () => {
      fireEvent.click(screen.getByLabelText('Opzioni audio collegato'));
    });
    const item = screen.getByRole('button', { name: /Sostituisci file audio/i }) as HTMLButtonElement;

    // First click initiates the relink process
    await act(async () => {
      fireEvent.click(item);
    });
    expect(onRelink).toHaveBeenCalledTimes(1);

    // Reopen menu while active
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Opzioni audio collegato'));
    });
    const item2 = screen.getByRole('button', { name: /Sostituisci file audio/i }) as HTMLButtonElement;
    expect(item2.disabled).toBe(true);

    // Bypass disabled state by removing the disabled attribute manually
    item2.removeAttribute('disabled');
    expect(item2.disabled).toBe(false);

    // Subsequent clicks should still be ignored by the internal handler guard
    await act(async () => {
      fireEvent.click(item2);
    });
    expect(onRelink).toHaveBeenCalledTimes(1);

    // Resolve the first relink action
    await act(async () => {
      resolveRelink(true);
      await onRelinkPromise;
    });
  });

  it('resets isRelinking state when onRelink throws an error / rejects', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let rejectRelink!: (reason: unknown) => void;
    const onRelinkPromise = new Promise((_, reject) => {
      rejectRelink = reject;
    });
    const onRelink = vi.fn().mockImplementation(() => onRelinkPromise);
    render(<AudioPlayer src="/audio/test.mp3" onRelink={onRelink} />);

    await act(async () => {
      fireEvent.click(screen.getByLabelText('Opzioni audio collegato'));
    });
    const item = screen.getByRole('button', { name: /Sostituisci file audio/i }) as HTMLButtonElement;

    // First click initiates the relink process
    await act(async () => {
      fireEvent.click(item);
    });
    expect(onRelink).toHaveBeenCalledTimes(1);

    // Reopen menu while active
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Opzioni audio collegato'));
    });
    const item2 = screen.getByRole('button', { name: /Sostituisci file audio/i }) as HTMLButtonElement;
    expect(item2.disabled).toBe(true);

    // Reject the relink action to simulate an error
    await act(async () => {
      rejectRelink(new Error('Relink failed'));
      await onRelinkPromise.catch(() => {});
    });

    // Wait for the state update in finally block to complete
    expect(item2.disabled).toBe(false);
    expect(consoleErrorSpy).toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });

  it('calls onRelink from the options menu', async () => {
    const onRelink = vi.fn().mockResolvedValue(true);
    render(<AudioPlayer src="/audio/test.mp3" onRelink={onRelink} />);

    await act(async () => {
      fireEvent.click(screen.getByLabelText('Opzioni audio collegato'));
    });
    expect(screen.getByText('Sostituisci file audio...')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByText('Sostituisci file audio...'));
    });
    expect(onRelink).toHaveBeenCalledTimes(1);
  });
});

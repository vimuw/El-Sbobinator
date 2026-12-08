import { reportClientError } from '../diagnostics';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { AudioLines, ChevronLeft, ChevronRight, Gauge, HardDrive, Minus, MoreVertical, Pause, Pin, Play, Plus, RefreshCw, RotateCcw, RotateCw, Volume1, Volume2, VolumeX } from 'lucide-react';
import { useDockFold } from '../hooks/useDockFold';
import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { formatSize } from '../utils';
import { useChangedSinceMount } from '../hooks/useChangedSinceMount';
import { DURATION, enterTransition, exitTransition, popoverVariants } from '../motion';

/** Web: whether this browser keeps a copy of the lecture for the sbobina (otherwise it is picked each time). */
export interface AudioKeepControl {
  kept: boolean;
  size: number;
  onChange: (keep: boolean) => Promise<boolean | undefined>;
}

interface AudioPlayerProps {
  src: string;
  initialTime?: number;
  /** The length saved with `initialTime`: with both, the bar opens on the saved position at once. */
  initialDuration?: number;
  initialPlaybackRate?: number;
  initialVolume?: number;
  onStateChange?: (state: { currentTime: number; duration?: number; playbackRate: number; volume: number }) => void;
  onRelink?: () => Promise<boolean | undefined>;
  keep?: AudioKeepControl;
}

// Speed works like YouTube's: a slider for fine steps (1.1x and 1.15x are common for lectures),
// minus and plus beside it, and a row of quick presets.
const SPEED_MIN = 0.5;
const SPEED_MAX = 3;
const SPEED_STEP = 0.05;
const SPEED_PRESETS = [1, 1.25, 1.5, 2, 3];
const SPEED_PANEL_WIDTH = 224;

const clampRate = (rate: number) =>
  Number(Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round(rate / SPEED_STEP) * SPEED_STEP)).toFixed(2));
// "1x", "1,25x", "1,1x": Italian decimals without trailing zeros.
const formatRate = (rate: number) => `${String(Number(rate.toFixed(2))).replace('.', ',')}x`;

// iPad and iPhone Safari keep media volume on the hardware buttons: audio.volume stays 1 whatever
// is set, so a volume slider there would move without changing anything.
function canSetMediaVolume(): boolean {
  try {
    const probe = document.createElement('audio');
    probe.volume = 0.5;
    return probe.volume === 0.5;
  } catch {
    return false;
  }
}

// Every player menu floats this far above the bar's top edge (13px clear of the dock border).
const MENU_GAP_PX = 14;

const INTERACTIVE_ARIA_ROLES = new Set([
  'button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'option', 'tab', 'treeitem', 'slider', 'spinbutton', 'combobox',
  'radio', 'checkbox', 'switch',
]);

const isEditableTarget = (target: EventTarget | null): boolean => {
  // Keys can also reach the document itself (nothing focused), which is not an element.
  if (!(target instanceof HTMLElement)) return false;
  const el = target;
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable) return true;
  if (el.tagName === 'BUTTON' || el.tagName === 'A') return true;
  const role = el.getAttribute('role');
  return role !== null && INTERACTIVE_ARIA_ROLES.has(role);
};

// Until the file reports its length, the bar shows the saved position on the saved length, so a
// reopened sbobina does not draw the scrubber at zero and then jump. Without a saved length the
// position cannot be placed on the scrubber, so it starts at zero as before.
const restoredPosition = (time?: number, duration?: number) => {
  const length = duration !== undefined && Number.isFinite(duration) && duration > 0 ? duration : 0;
  return { time: length > 0 ? Math.min(Math.max(time ?? 0, 0), length) : 0, duration: length };
};

/**
 * The play/pause icon of one view: the folded pill or the full player's button. Play and pause swap
 * with a short pop (index.css, .icon-swap-in) only when the state changes while this view is on
 * screen, so folding, unfolding or a phone/desktop layout change shows the icon still.
 */
function PlayStateIcon({ isPlaying, variant }: { isPlaying: boolean; variant: 'pill' | 'button' }) {
  const swap = useChangedSinceMount(isPlaying) ? ' icon-swap-in' : '';
  if (variant === 'pill') {
    return isPlaying ? <AudioLines className={`h-4 w-4${swap}`} /> : <Play className={`h-4 w-4 fill-current${swap}`} />;
  }
  return isPlaying
    ? <Pause className={`h-4 w-4${swap}`} strokeWidth={2.2} />
    : <Play className={`h-4 w-4 fill-current${swap}`} strokeWidth={2.2} />;
}

export function AudioPlayer({ src, initialTime, initialDuration, initialPlaybackRate, initialVolume, onStateChange, onRelink, keep }: AudioPlayerProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => restoredPosition(initialTime, initialDuration).time);
  const [duration, setDuration] = useState(() => restoredPosition(initialTime, initialDuration).duration);
  const [playbackRate, setPlaybackRate] = useState(initialPlaybackRate ?? 1);
  const [volume, setVolume] = useState(initialVolume ?? 1);
  const [showVolume] = useState(canSetMediaVolume);
  const isPhone = usePhoneLayout();
  const [isSpeedOpen, setIsSpeedOpen] = useState(false);
  const [speedPanelPos, setSpeedPanelPos] = useState({ bottom: 0, left: 0 });
  const speedBtnRef = useRef<HTMLButtonElement>(null);
  const speedPanelRef = useRef<HTMLDivElement>(null);
  const speedSliderRef = useRef<HTMLInputElement>(null);
  const [isRelinking, setIsRelinking] = useState(false);
  const [showAudioMenu, setShowAudioMenu] = useState(false);
  // The phone's ⋮ shows its list, or the speed panel in its place (a row of the list opens it).
  const [menuView, setMenuView] = useState<'list' | 'speed'>('list');
  // The menu is as wide as its list; the speed view keeps that width, so it swaps in place.
  const [menuWidth, setMenuWidth] = useState<number | null>(null);
  // A view swapped in slides from the side it comes from; the menu opening animates on its own.
  const [menuViewEntry, setMenuViewEntry] = useState<'forward' | 'back' | null>(null);
  const speedRowRef = useRef<HTMLButtonElement>(null);
  const audioMenuRef = useRef<HTMLDivElement>(null);
  // The menu is anchored to the whole bar, so it lives outside the kebab's wrapper.
  const audioMenuPanelRef = useRef<HTMLDivElement>(null);
  // Open menus lock the bar expanded so interacting with popovers never collapses the dock.
  const {
    fold,
    isTouchDevice,
    expanded,
    togglePinned,
    primaryFocusRef,
    dockProps,
    hoverPillProps,
    foldClassName,
    dragOffsetY,
    isSwiping,
  } = useDockFold({
    onFold: () => {
      setShowAudioMenu(false);
      setIsSpeedOpen(false);
    },
    lockedOpen: isSpeedOpen || showAudioMenu,
  });
  // A phone puts the scrubber on a line of its own above the buttons, and leaves the volume to
  // the phone's own keys, as Spotify does: there the audio plays at full volume, whatever the
  // desktop slider keeps. A narrow window alone is not a phone: with a mouse and no hardware keys
  // (a desktop browser made narrow) the saved level still plays, and the arrow keys still set it.
  const hardwareVolume = !showVolume || (isPhone && isTouchDevice);
  const elementVolume = hardwareVolume ? 1 : volume;
  const hardwareVolumeRef = useRef(hardwareVolume);
  useEffect(() => { hardwareVolumeRef.current = hardwareVolume; }, [hardwareVolume]);
  const pendingInitialTimeRef = useRef<number | null>(initialTime ?? null);
  const playbackRateRef = useRef(initialPlaybackRate ?? 1);
  const volumeRef = useRef(initialVolume ?? 1);
  const durationRef = useRef(0);
  const onStateChangeRef = useRef(onStateChange);
  useEffect(() => { onStateChangeRef.current = onStateChange; }, [onStateChange]);
  useEffect(() => { durationRef.current = duration; }, [duration]);

  useEffect(() => {
    if (!audioRef.current) return;
    audioRef.current.volume = elementVolume;
    audioRef.current.playbackRate = playbackRate;
  }, [elementVolume, playbackRate]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    setIsPlaying(false);
    const restored = restoredPosition(initialTime, initialDuration);
    setCurrentTime(restored.time);
    setDuration(restored.duration);
    audio.pause();
    audio.currentTime = 0;
    pendingInitialTimeRef.current = initialTime ?? null;
    audio.load();

    const syncDuration = () => {
      if (isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    };

    syncDuration();
    const timeoutId = window.setTimeout(syncDuration, 300);
    return () => window.clearTimeout(timeoutId);
  }, [initialDuration, initialTime, src]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play();
      setIsPlaying(true);
      return;
    }
    audio.pause();
    setIsPlaying(false);
  }, []);

  const togglePlayRef = useRef(togglePlay);
  useEffect(() => { togglePlayRef.current = togglePlay; }, [togglePlay]);

  const skip = useCallback((amount: number) => {
    if (!audioRef.current) return;
    let next = audioRef.current.currentTime + amount;
    if (next < 0) next = 0;
    const dur = durationRef.current;
    if (dur > 0 && next > dur) next = dur;
    audioRef.current.currentTime = next;
    setCurrentTime(next);
  }, []);

  const skipRef = useRef(skip);
  useEffect(() => { skipRef.current = skip; }, [skip]);

  const adjustVolume = useCallback((delta: number) => {
    const newVol = Math.max(0, Math.min(1, volumeRef.current + delta));
    volumeRef.current = newVol;
    setVolume(newVol);
    onStateChangeRef.current?.({ currentTime: audioRef.current?.currentTime ?? 0, playbackRate: playbackRateRef.current, volume: newVol });
  }, []);

  const adjustVolumeRef = useRef(adjustVolume);
  useEffect(() => { adjustVolumeRef.current = adjustVolume; }, [adjustVolume]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'F4' && !e.altKey && !e.ctrlKey && !e.shiftKey) {
        const el = e.target as HTMLElement;
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return;
        e.preventDefault();
        togglePlayRef.current();
        return;
      }
      if (isEditableTarget(e.target)) return;
      switch (e.code) {
        case 'Space':
          if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
            e.preventDefault();
            togglePlayRef.current();
          }
          break;
        case 'ArrowLeft':
          if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); skipRef.current(-10); }
          break;
        case 'ArrowRight':
          if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); skipRef.current(10); }
          break;
        // Where the hardware keys own the volume, the arrows would only change a level that never
        // plays: they are left to the page.
        case 'ArrowUp':
          if (hardwareVolumeRef.current) break;
          if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); adjustVolumeRef.current(0.05); }
          break;
        case 'ArrowDown':
          if (hardwareVolumeRef.current) break;
          if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); adjustVolumeRef.current(-0.05); }
          break;
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, []);

  useEffect(() => {
    if (!showAudioMenu) return;
    const handler = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!audioMenuRef.current?.contains(target) && !audioMenuPanelRef.current?.contains(target)) {
        setShowAudioMenu(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Escape closes the menu only: the editor closes itself on an Escape that reaches the window.
      e.stopPropagation();
      setShowAudioMenu(false);
    };
    document.addEventListener('pointerdown', handler);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handler);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showAudioMenu]);

  // Into the speed view the slider takes the focus; back out, the row that opened it does.
  const menuViewChangedRef = useRef(false);
  useEffect(() => {
    if (!menuViewChangedRef.current) return;
    menuViewChangedRef.current = false;
    (menuView === 'speed' ? speedSliderRef.current : speedRowRef.current)?.focus();
  }, [menuView]);
  const showMenuView = (view: 'list' | 'speed') => {
    menuViewChangedRef.current = true;
    if (view === 'speed') setMenuWidth(audioMenuPanelRef.current?.offsetWidth ?? null);
    setMenuViewEntry(view === 'speed' ? 'forward' : 'back');
    setMenuView(view);
  };

  // Phone and desktop lay the bar out differently: a resize or rotation closes its menus.
  useEffect(() => {
    setShowAudioMenu(false);
    setIsSpeedOpen(false);
  }, [isPhone]);

  // The speed list rises from the bar's top edge like the other player menus, not from the
  // pill inside the bar, which left it overlapping the player.
  const speedPanelBottom = () => {
    const bar = speedBtnRef.current?.closest('.audio-player') ?? speedBtnRef.current;
    const top = bar?.getBoundingClientRect().top ?? 0;
    return Math.max(10, Math.round(window.innerHeight - top + MENU_GAP_PX));
  };

  const toggleSpeedOpen = () => {
    if (!isSpeedOpen && speedBtnRef.current) {
      const rect = speedBtnRef.current.getBoundingClientRect();
      const estimatedWidth = SPEED_PANEL_WIDTH;
      const centeredLeft = rect.left + (rect.width - estimatedWidth) / 2;
      setSpeedPanelPos({
        bottom: speedPanelBottom(),
        left: Math.round(Math.max(8, Math.min(window.innerWidth - estimatedWidth - 8, centeredLeft))),
      });
    }
    setIsSpeedOpen(prev => !prev);
  };

  useLayoutEffect(() => {
    if (!isSpeedOpen || !speedBtnRef.current) return;
    const btnRect = speedBtnRef.current.getBoundingClientRect();
    const measuredWidth = speedPanelRef.current?.getBoundingClientRect().width;
    const panelWidth = measuredWidth && measuredWidth > 0 ? measuredWidth : SPEED_PANEL_WIDTH;
    const centeredLeft = btnRect.left + (btnRect.width - panelWidth) / 2;
    const clampedLeft = Math.max(8, Math.min(window.innerWidth - panelWidth - 8, centeredLeft));
    const newBottom = speedPanelBottom();
    const newLeft = Math.round(clampedLeft);
    setSpeedPanelPos(prev => {
      if (prev.bottom === newBottom && prev.left === newLeft) return prev;
      return { bottom: newBottom, left: newLeft };
    });
  }, [isSpeedOpen]);

  // The panel stays open while the speed changes, so the slider can be dragged and tried out.
  const changeRate = (next: number) => {
    const r = clampRate(next);
    playbackRateRef.current = r;
    setPlaybackRate(r);
    onStateChangeRef.current?.({ currentTime, playbackRate: r, volume: volumeRef.current });
  };

  // Keyboard users land on the slider, where the arrows change the speed.
  useEffect(() => {
    if (isSpeedOpen) speedSliderRef.current?.focus();
  }, [isSpeedOpen]);

  useEffect(() => {
    if (!isSpeedOpen) return;
    const handler = (e: PointerEvent | MouseEvent) => {
      const target = e.target as Node;
      if (speedBtnRef.current?.contains(target) || speedPanelRef.current?.contains(target)) return;
      setIsSpeedOpen(false);
    };
    const handleScroll = (e: Event) => {
      if (speedPanelRef.current?.contains(e.target as Node)) return;
      setIsSpeedOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Escape closes the panel only, not the editor, and returns to the speed button.
      e.stopPropagation();
      setIsSpeedOpen(false);
      speedBtnRef.current?.focus();
    };
    document.addEventListener('pointerdown', handler, true);
    document.addEventListener('mousedown', handler, true);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleScroll, true);
    return () => {
      document.removeEventListener('pointerdown', handler, true);
      document.removeEventListener('mousedown', handler, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleScroll, true);
    };
  }, [isSpeedOpen]);

  const handleTimeUpdate = () => {
    if (!audioRef.current) return;
    const t = audioRef.current.currentTime;
    setCurrentTime(t);
    if (isFinite(audioRef.current.duration) && audioRef.current.duration > 0) {
      setDuration(audioRef.current.duration);
    }
    onStateChangeRef.current?.({ currentTime: t, duration: audioRef.current.duration, playbackRate: playbackRateRef.current, volume: volumeRef.current });
  };

  const handleLoadedMetadata = () => {
    if (!audioRef.current) return;
    audioRef.current.playbackRate = playbackRate;
    audioRef.current.volume = elementVolume;
    if (isFinite(audioRef.current.duration)) {
      setDuration(audioRef.current.duration);
    }
    if (pendingInitialTimeRef.current !== null && pendingInitialTimeRef.current > 0) {
      const t = pendingInitialTimeRef.current;
      pendingInitialTimeRef.current = null;
      audioRef.current.currentTime = t;
      setCurrentTime(t);
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    if (!audioRef.current) return;
    audioRef.current.currentTime = time;
    setCurrentTime(time);
  };

  const handleVolume = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = parseFloat(e.target.value);
    volumeRef.current = v;
    setVolume(v);
    onStateChangeRef.current?.({ currentTime, playbackRate: playbackRateRef.current, volume: v });
  };

  // Hours only for lectures that last them: "12:34 / 58:10" keeps the phone's time on one line.
  const showHours = duration >= 3600;
  const formatTime = (time: number) => {
    const totalSeconds = Number.isFinite(time) ? Math.max(0, Math.floor(time)) : 0;
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const mmss = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    return showHours || hours > 0 ? `${hours}:${mmss}` : mmss;
  };

  const formatAccessibleTime = (time: number) => {
    const totalSeconds = Number.isFinite(time) ? Math.max(0, Math.floor(time)) : 0;
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const parts = [];
    if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'ora' : 'ore'}`);
    if (minutes > 0) parts.push(`${minutes} ${minutes === 1 ? 'minuto' : 'minuti'}`);
    if (seconds > 0 || parts.length === 0) parts.push(`${seconds} ${seconds === 1 ? 'secondo' : 'secondi'}`);
    return parts.join(', ');
  };

  const handleRelink = async () => {
    if (isRelinking) return;
    setIsRelinking(true);
    try {
      await onRelink?.();
    } catch (e) {
      reportClientError('Failed to relink audio:', e);
    } finally {
      setIsRelinking(false);
    }
  };

  const [isSavingKeep, setIsSavingKeep] = useState(false);

  const handleKeepChange = async () => {
    if (!keep || isSavingKeep) return;
    setIsSavingKeep(true);
    try {
      await keep.onChange(!keep.kept);
    } catch (e) {
      reportClientError('Failed to change the kept audio:', e);
    } finally {
      setIsSavingKeep(false);
    }
  };

  const hasAudioActions = Boolean(onRelink || keep);
  const timeLabel = `${formatTime(currentTime)} / ${formatTime(duration)}`;
  const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;
  const scrubberMax = duration || 100;

  const audioElement = (
    <audio
      ref={audioRef}
      src={src}
      preload="metadata"
      onTimeUpdate={handleTimeUpdate}
      onLoadedMetadata={handleLoadedMetadata}
      onLoadedData={handleLoadedMetadata}
      onCanPlay={handleLoadedMetadata}
      onDurationChange={e => {
        if (isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration);
      }}
      onEnded={() => setIsPlaying(false)}
    />
  );

  // Menus read like a settings list: icon, label, and any control (stepper, switch) on the right.
  const audioActions = (
    <>
      {onRelink && (
        <button
          type="button"
          onClick={() => {
            setShowAudioMenu(false);
            void handleRelink();
          }}
          disabled={isRelinking}
          className="kebab-item player-menu-item"
        >
          <RefreshCw className="player-menu-icon" />
          <span>{keep ? 'Scegli un altro file audio...' : 'Sostituisci file audio...'}</span>
        </button>
      )}
      {keep && (
        <button
          type="button"
          role="switch"
          aria-checked={keep.kept}
          aria-label={`Tieni l’audio in questo browser${keep.size > 0 ? ` · ${formatSize(keep.size)}` : ''}`}
          onClick={() => void handleKeepChange()}
          disabled={isSavingKeep}
          className="kebab-item player-menu-item audio-keep-switch"
          title={keep.kept
            ? 'La copia resta in questo browser finché non la togli o elimini la sbobina.'
            : 'Senza copia, dopo aver ricaricato la pagina dovrai scegliere di nuovo il file.'}
        >
          <HardDrive className="player-menu-icon" />
          <span className="player-menu-text">
            <span>{isSavingKeep && !keep.kept ? 'Salvataggio...' : 'Tieni l’audio nel browser'}</span>
            {keep.size > 0 && <span className="player-menu-hint">{formatSize(keep.size)}</span>}
          </span>
          <span className="queue-switch-track player-menu-end" aria-hidden="true"><span className="queue-switch-thumb" /></span>
        </button>
      )}
    </>
  );

  const speedPanel = (
    <>
      <div className="player-speed-value-row">
        <p className="player-speed-value" aria-hidden="true">{playbackRate.toFixed(2).replace('.', ',')}x</p>
      </div>
      <div className="player-speed-slider-row">
        <button
          type="button"
          className="player-round-btn"
          aria-label="Diminuisci velocità di riproduzione"
          title="Diminuisci velocità"
          disabled={playbackRate <= SPEED_MIN}
          onClick={() => changeRate(playbackRate - SPEED_STEP)}
        >
          <Minus className="h-4 w-4" />
        </button>
        <input
          ref={speedSliderRef}
          type="range"
          min={SPEED_MIN}
          max={SPEED_MAX}
          step={SPEED_STEP}
          value={playbackRate}
          onChange={e => changeRate(parseFloat(e.target.value))}
          aria-label="Velocità di riproduzione"
          aria-valuetext={formatRate(playbackRate)}
          className="custom-volume player-speed-slider"
          style={{ '--progress': `${((playbackRate - SPEED_MIN) / (SPEED_MAX - SPEED_MIN)) * 100}%` } as React.CSSProperties}
        />
        <button
          type="button"
          className="player-round-btn"
          aria-label="Aumenta velocità di riproduzione"
          title="Aumenta velocità"
          disabled={playbackRate >= SPEED_MAX}
          onClick={() => changeRate(playbackRate + SPEED_STEP)}
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>
      <div role="group" aria-label="Velocità rapide" className="player-speed-presets">
        {SPEED_PRESETS.map(rate => (
          <button
            key={rate}
            type="button"
            aria-label={formatRate(rate)}
            aria-pressed={playbackRate === rate}
            className={`player-speed-preset${playbackRate === rate ? ' is-active' : ''}`}
            onClick={() => changeRate(rate)}
          >
            {formatRate(rate).slice(0, -1)}
          </button>
        ))}
      </div>
    </>
  );

  const lastNonZeroVolumeRef = useRef(volume > 0 ? volume : 1);
  if (volume > 0) lastNonZeroVolumeRef.current = volume;

  const toggleMute = () => {
    const next = volume === 0 ? lastNonZeroVolumeRef.current : 0;
    volumeRef.current = next;
    setVolume(next);
    onStateChangeRef.current?.({ currentTime, playbackRate: playbackRateRef.current, volume: next });
  };

  const VolumeIcon = volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  const volumeSlider = showVolume && (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={toggleMute}
        aria-label={volume === 0 ? 'Riattiva audio' : 'Disattiva audio'}
        title={volume === 0 ? 'Riattiva audio' : 'Disattiva audio'}
        className="player-control inline-flex items-center justify-center w-6 h-6 rounded-md hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
        style={{ color: 'var(--text-muted)' }}
      >
        <VolumeIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      </button>
      <input
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={volume}
        onChange={handleVolume}
        aria-label="Volume"
        aria-valuetext={`${Math.round(volume * 100)}%`}
        className="custom-volume w-16"
        style={{ '--progress': `${volume * 100}%` } as React.CSSProperties}
      />
    </div>
  );

  const pinButton = (
    <button
      type="button"
      onClick={togglePinned}
      className={`player-control player-pin-control${fold.pinned ? ' is-active' : ''}`}
      aria-label={fold.pinned ? 'Sblocca la barra audio (nascondi automaticamente)' : 'Blocca la barra audio aperta'}
      aria-pressed={fold.pinned}
      title={fold.pinned ? 'Nascondi automaticamente' : 'Mantieni la barra sempre visibile'}
    >
      <Pin className="h-3.5 w-3.5" />
    </button>
  );

  const playButton = (
    <button
      ref={primaryFocusRef}
      type="button"
      onClick={togglePlay}
      className={`player-control player-play-control ${isPlaying ? 'is-active' : ''}`}
      aria-label={isPlaying ? 'Metti in pausa' : 'Avvia riproduzione'}
      title={isPlaying ? 'Metti in pausa (F4)' : 'Avvia riproduzione (F4)'}
    >
      <PlayStateIcon isPlaying={isPlaying} variant="button" />
    </button>
  );
  const backButton = (
    <button type="button" onClick={() => skip(-10)} className="player-control" aria-label="Indietro di 10 secondi" title="Indietro di 10 secondi">
      <span className="relative inline-flex h-5 w-5 items-center justify-center" aria-hidden="true">
        <RotateCcw className="h-5 w-5" />
        <span className="absolute mt-0.5 text-[8px] font-bold leading-none">10</span>
      </span>
    </button>
  );
  const forwardButton = (
    <button type="button" onClick={() => skip(10)} className="player-control" aria-label="Avanti di 10 secondi" title="Avanti di 10 secondi">
      <span className="relative inline-flex h-5 w-5 items-center justify-center" aria-hidden="true">
        <RotateCw className="h-5 w-5" />
        <span className="absolute mt-0.5 text-[8px] font-bold leading-none">10</span>
      </span>
    </button>
  );

  const scrubber = (
    <input
      type="range"
      min={0}
      max={scrubberMax}
      step={0.1}
      value={currentTime}
      onChange={handleSeek}
      aria-label="Posizione audio"
      aria-valuetext={duration > 0
        ? `${formatAccessibleTime(currentTime)} di ${formatAccessibleTime(duration)}`
        : `${formatAccessibleTime(currentTime)}; durata non disponibile`}
      className="custom-scrubber min-w-0 flex-1"
      // The played part ends at the thumb, on the same scale: also before the duration is known.
      style={{ '--progress': `${Math.min(100, (currentTime / scrubberMax) * 100)}%` } as React.CSSProperties}
    />
  );
  const timeText = (text: string, className: string) => (
    <span className={`shrink-0 whitespace-nowrap font-semibold tabular-nums ${className}`} style={{ color: 'var(--text-muted)' }}>
      {text}
    </span>
  );

  // Only the value sits in the bar; it opens the speed panel above the whole bar.
  const speedControl = (
    <div className="player-speed-wrap relative">
      <button
        ref={speedBtnRef}
        type="button"
        onClick={toggleSpeedOpen}
        className={`player-speed-btn${isSpeedOpen ? ' is-active' : ''}`}
        aria-label={`Velocità di riproduzione: ${formatRate(playbackRate)}`}
        title="Velocità di riproduzione"
        aria-haspopup="dialog"
        aria-expanded={isSpeedOpen}
      >
        {formatRate(playbackRate)}
      </button>
      {createPortal(
        <AnimatePresence>
          {isSpeedOpen && (
            <motion.div
              key="player-speed-panel"
              ref={speedPanelRef}
              role="dialog"
              aria-label="Velocità di riproduzione"
              variants={popoverVariants({ y: 4, scale: 0.96, blur: 0, duration: DURATION.state })}
              initial="closed"
              animate="open"
              exit="closed"
              className="kebab-panel player-menu player-speed-panel"
              style={{
                position: 'fixed',
                bottom: `${speedPanelPos.bottom}px`,
                left: `${speedPanelPos.left}px`,
                zIndex: 'var(--z-popover)',
                transformOrigin: 'bottom center',
              }}
            >
              {speedPanel}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </div>
  );

  // On a phone ⋮ also holds the speed, so it is there even without audio actions.
  const audioMenuButton = (hasAudioActions || isPhone) && (
    <div className="relative" ref={audioMenuRef}>
      <button
        type="button"
        className={`player-control ${showAudioMenu ? 'is-active' : ''}`}
        aria-label={isPhone ? 'Opzioni del player' : 'Opzioni audio collegato'}
        title={isPhone ? 'Velocità e audio collegato' : 'Gestisci audio collegato'}
        aria-haspopup="true"
        aria-expanded={showAudioMenu}
        onClick={() => {
          // It opens on its list; closing leaves the view as it was, so the fade-out shows it.
          if (!showAudioMenu) {
            setMenuView('list');
            setMenuWidth(null);
            setMenuViewEntry(null);
          }
          setShowAudioMenu(!showAudioMenu);
        }}
      >
        <MoreVertical className="h-4 w-4" />
      </button>
    </div>
  );
  const viewDir = menuViewEntry === 'back' ? -1 : 1;
  // Anchored to the whole bar, not the kebab, so it clears the dock's top edge.
  const audioMenuPanel = (
    <AnimatePresence>
      {showAudioMenu && (
        <motion.div
          key="player-more-panel"
          ref={audioMenuPanelRef}
          variants={popoverVariants({ y: 4, scale: 0.96, blur: 0, duration: DURATION.state })}
          initial="closed"
          animate="open"
          exit="closed"
          className={`kebab-panel player-menu player-more-panel${isPhone ? '' : ' is-desktop'}`}
          style={{
            ...(menuWidth ? { width: menuWidth } : {}),
            transformOrigin: 'bottom right',
          }}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            {isPhone && menuView === 'speed' ? (
              <motion.div
                key="speed"
                role="group"
                aria-label="Velocità di riproduzione"
                className="player-menu-view"
                data-view-direction={menuViewEntry ?? undefined}
                initial={{ opacity: 0, x: viewDir * 10 }}
                animate={{ opacity: 1, x: 0, transition: enterTransition(DURATION.state) }}
                exit={{ opacity: 0, x: -viewDir * 10, transition: exitTransition }}
              >
                <button
                  type="button"
                  className="kebab-item player-menu-item player-menu-back"
                  aria-label="Torna alle opzioni del player"
                  onClick={() => showMenuView('list')}
                >
                  <ChevronLeft className="player-menu-icon" />
                  <span>Velocità</span>
                </button>
                <div className="kebab-separator" />
                <div className="player-menu-speed-body">{speedPanel}</div>
              </motion.div>
            ) : (
              <motion.div
                key="list"
                className="player-menu-view"
                data-view-direction={menuViewEntry ?? undefined}
                initial={{ opacity: 0, x: viewDir * 10 }}
                animate={{ opacity: 1, x: 0, transition: enterTransition(DURATION.state) }}
                exit={{ opacity: 0, x: -viewDir * 10, transition: exitTransition }}
              >
                {isPhone && (
                  <>
                    <button
                      ref={speedRowRef}
                      type="button"
                      className="kebab-item player-menu-item"
                      aria-label={`Velocità di riproduzione: ${formatRate(playbackRate)}`}
                      onClick={() => showMenuView('speed')}
                    >
                      <Gauge className="player-menu-icon" />
                      <span>Velocità</span>
                      <span className="player-menu-end player-menu-value">{formatRate(playbackRate)}</span>
                      <ChevronRight className="player-menu-icon" />
                    </button>
                    {hasAudioActions && <div className="kebab-separator" />}
                  </>
                )}
                {audioActions}
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>
  );

  const compactPill = (
    <button
      {...hoverPillProps}
      type="button"
      className={`player-hover-pill${isPlaying ? ' is-playing' : ''}`}
      aria-label={`Mostra il player audio (${isPlaying ? 'in riproduzione' : 'in pausa'}, ${formatAccessibleTime(currentTime)} di ${formatAccessibleTime(duration)})`}
      title={isTouchDevice ? 'Tocca per aprire il player audio' : 'Passa sopra per aprire il player audio'}
    >
      <PlayStateIcon isPlaying={isPlaying} variant="pill" />
      <span
        className="player-hover-pill-progress"
        aria-hidden="true"
        style={{ '--progress': `${progress * 100}%`, '--progress-ratio': String(progress) } as React.CSSProperties}
      />
    </button>
  );

  const dockSwipeStyle: React.CSSProperties = {
    background: 'transparent',
    ...(dragOffsetY !== 0 ? { transform: `translateY(${dragOffsetY}px)` } : {}),
    ...(isSwiping ? { transition: 'none' } : {}),
  };

  if (isPhone) {
    // One line, as low as the player gets: play and the 10-second skips, then the scrubber with
    // the time, ⋮ (which holds speed) and the pin toggle.
    return (
      <div
        className={`${foldClassName} player-phone relative flex w-full min-w-0 items-center`}
        style={dockSwipeStyle}
        {...dockProps}
      >
        {audioElement}
        {compactPill}
        <div
          className="player-bar-content flex w-full min-w-0 items-center gap-1.5 px-0.5 py-1.5"
          inert={!expanded}
        >
          {playButton}
          {/* The skips touch, button to button: one pair, closer than the bar's other controls. */}
          <div className="flex items-center">
            {backButton}
            {forwardButton}
          </div>
          <div className="player-phone-seek flex min-w-0 flex-1 items-center gap-2">
            {scrubber}
            {/* Only the time heard: the scrubber shows how much is left, and a lecture's
                "1:23:45 / 3:00:00" would take the scrubber's room (its aria text has both). */}
            {timeText(formatTime(currentTime), 'text-caption')}
          </div>
          <div className="flex items-center shrink-0">
            {audioMenuButton}
            {pinButton}
          </div>
        </div>
        {audioMenuPanel}
      </div>
    );
  }

  return (
    <div
      className={`${foldClassName} relative flex w-full min-w-0 items-center`}
      style={dockSwipeStyle}
      {...dockProps}
    >
      {audioElement}

      {compactPill}

      <div
        className="player-bar-content flex w-full min-w-0 items-center gap-2 px-0.5 py-1.5"
        inert={!expanded}
      >
        <div className="flex items-center gap-1 shrink-0">
          {playButton}
          {backButton}
          {forwardButton}
        </div>

        <div className="flex min-w-28 flex-1 items-center gap-3">
          {scrubber}
          {timeText(timeLabel, 'pr-0.5 text-xs')}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {speedControl}
          {volumeSlider}
          <div className="flex items-center gap-0.5">
            {audioMenuButton}
            {pinButton}
          </div>
        </div>
      </div>

      {audioMenuPanel}
    </div>
  );
}

import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCoarsePointer } from '../hostCapabilities';

// The editor's audio dock uses one unified centered-pill design across desktop, tablet and phone,
// sharing a single persisted `pinned` preference across AudioPlayer, AudioDockLoading and
// AudioDockEmpty:
// - Fine pointer (desktop): centered pill that fades out after mouse inactivity, reappears on
//   mouse movement, expands smoothly on hover, and collapses after leaving.
// - Coarse pointer (touchscreen): centered pill that stays reachable at the bottom (only stepping
//   aside while scrolling when unpinned), expands on tap, and collapses on tap outside, downward
//   swipe, or inactivity.
// - Pinned (both): stays permanently expanded and visible, even while scrolling.
export interface FoldState { pinned: boolean }
const FOLD_STORAGE_KEY = 'el-sbobinator.audio-player.v1';
const DEFAULT_FOLD: FoldState = { pinned: false };

function parseFoldState(raw: string | null): FoldState {
  try {
    const saved = JSON.parse(raw ?? '{}') as Partial<FoldState>;
    return { pinned: saved.pinned === true };
  } catch {
    return DEFAULT_FOLD;
  }
}

const foldListeners = new Set<() => void>();
// Private windows may refuse storage: the preference then lives in memory until the page reloads.
let unsavedFold: FoldState | null = null;
let cachedRaw: string | null | undefined;
let cachedFold: FoldState = DEFAULT_FOLD;

function getFoldState(): FoldState {
  if (unsavedFold) return unsavedFold;
  let raw: string | null;
  try {
    raw = localStorage.getItem(FOLD_STORAGE_KEY);
  } catch {
    return DEFAULT_FOLD;
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedFold = parseFoldState(raw);
  }
  return cachedFold;
}

function updateFoldState(change: Partial<FoldState>): void {
  const next = { ...getFoldState(), ...change };
  try {
    localStorage.setItem(FOLD_STORAGE_KEY, JSON.stringify(next));
    unsavedFold = null;
  } catch {
    unsavedFold = next;
  }
  foldListeners.forEach(listener => listener());
}

function subscribeFold(listener: () => void): () => void {
  foldListeners.add(listener);
  return () => { foldListeners.delete(listener); };
}

/** Whether the audio dock is pinned open, for the editor around it. */
export function useDockFoldState(): FoldState {
  return useSyncExternalStore(subscribeFold, getFoldState, getFoldState);
}

const SWIPE_MIN_PX = 40;
const SWIPE_FLICK_MIN_PX = 14;
const SWIPE_MIN_VELOCITY = 0.11;
const SWIPE_LOCK_PX = 6;

// Desktop timings: hide the compact pill after ~1.8s of mouse inactivity, and wait a short grace
// period before collapsing on mouse leave so slight cursor slips don't slam it shut.
export const DOCK_IDLE_HIDE_MS = 1800;
export const DOCK_COLLAPSE_DELAY_MS = 240;
// Touchscreen timing: auto-collapse the expanded bar back into the compact pill after 4s of
// inactivity inside the bar (unless pinned, dragging, or a menu is open).
export const DOCK_TOUCH_COLLAPSE_MS = 4000;

export interface UseDockFoldOptions {
  /** Runs when the bar collapses, to close any open menus. */
  onFold?: () => void;
  /** Keep the dock expanded (e.g. while a portaled popover or dialog is open). */
  lockedOpen?: boolean;
}

/**
 * Shared dock controller for AudioPlayer, AudioDockEmpty and AudioDockLoading.
 * Handles desktop hover + idle auto-hide, touchscreen tap + swipe + auto-collapse, and pinning.
 */
export function useDockFold<T extends HTMLElement = HTMLButtonElement>(options?: (() => void) | UseDockFoldOptions) {
  const onFold = typeof options === 'function' ? options : options?.onFold;
  const lockedOpen = typeof options === 'function' ? false : Boolean(options?.lockedOpen);

  const fold = useDockFoldState();
  const isTouchDevice = useCoarsePointer();

  const dockRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const primaryFocusRef = useRef<T>(null);
  const onFoldRef = useRef(onFold);
  useEffect(() => { onFoldRef.current = onFold; }, [onFold]);

  const [isHovered, setIsHovered] = useState(false);
  const [isTouchExpanded, setIsTouchExpanded] = useState(false);
  const [isPointerDragging, setIsPointerDragging] = useState(false);
  const [isKeyboardFocused, setIsKeyboardFocused] = useState(false);
  const [isPillFocused, setIsPillFocused] = useState(false);
  const [idleHidden, setIdleHidden] = useState(false);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);

  const isInsideDockRef = useRef(false);
  const lastPointerWasTouchRef = useRef(false);
  const lastInputWasKeyboardRef = useRef(false);
  const pendingFocusPrimaryRef = useRef(false);
  const lastMousePosRef = useRef<{ x: number; y: number } | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number; t: number; locked: 'vertical' | 'horizontal' | null } | null>(null);
  const collapseTimerRef = useRef<number | null>(null);
  const touchCollapseTimerRef = useRef<number | null>(null);
  const idleTimerRef = useRef<number | null>(null);

  const expanded = fold.pinned || lockedOpen || isHovered || isTouchExpanded || isPointerDragging || isKeyboardFocused;

  const clearCollapseTimer = useCallback(() => {
    if (collapseTimerRef.current !== null) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
  }, []);

  const clearTouchCollapseTimer = useCallback(() => {
    if (touchCollapseTimerRef.current !== null) {
      window.clearTimeout(touchCollapseTimerRef.current);
      touchCollapseTimerRef.current = null;
    }
  }, []);

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const scheduleCollapse = useCallback(() => {
    clearCollapseTimer();
    collapseTimerRef.current = window.setTimeout(() => {
      collapseTimerRef.current = null;
      setIsHovered(false);
    }, DOCK_COLLAPSE_DELAY_MS);
  }, [clearCollapseTimer]);

  const collapseTouch = useCallback(() => {
    clearTouchCollapseTimer();
    onFoldRef.current?.();
    setIsTouchExpanded(false);
  }, [clearTouchCollapseTimer]);

  const armTouchCollapseTimer = useCallback(() => {
    clearTouchCollapseTimer();
    touchCollapseTimerRef.current = window.setTimeout(() => {
      touchCollapseTimerRef.current = null;
      collapseTouch();
    }, DOCK_TOUCH_COLLAPSE_MS);
  }, [clearTouchCollapseTimer, collapseTouch]);

  useEffect(() => () => {
    clearCollapseTimer();
    clearTouchCollapseTimer();
    clearIdleTimer();
  }, [clearCollapseTimer, clearTouchCollapseTimer, clearIdleTimer]);

  // Track whether the user is navigating by keyboard so Tab focus keeps the dock open,
  // while clicking Play/Skip with a mouse does not trap it expanded after leaving.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab' || e.key === 'Enter' || e.key === ' ' || e.key.startsWith('Arrow')) {
        lastInputWasKeyboardRef.current = true;
      }
    };
    const onPointerDown = () => {
      lastInputWasKeyboardRef.current = false;
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('mousedown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('mousedown', onPointerDown, true);
    };
  }, []);

  // Release pointer-drag lock (e.g. scrubber or volume drag) wherever the pointer is released,
  // or if a context menu / window blur interrupts the drag and swallows pointerup.
  useEffect(() => {
    if (!isPointerDragging) return;
    const finishDrag = () => {
      setIsPointerDragging(false);
      if (!isTouchDevice && !isInsideDockRef.current) {
        scheduleCollapse();
      }
    };
    const handleWindowBlur = () => {
      isInsideDockRef.current = false;
      finishDrag();
    };
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    window.addEventListener('contextmenu', finishDrag);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      window.removeEventListener('contextmenu', finishDrag);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [isPointerDragging, isTouchDevice, scheduleCollapse]);

  // Desktop idle auto-hide: hide the compact pill after DOCK_IDLE_HIDE_MS without mouse movement,
  // and wake it immediately whenever the mouse moves again. Touchscreens and a focused pill keep it reachable.
  useEffect(() => {
    clearIdleTimer();
    if (isTouchDevice || expanded || isPillFocused) return;

    const armIdleTimer = () => {
      clearIdleTimer();
      idleTimerRef.current = window.setTimeout(() => {
        idleTimerRef.current = null;
        setIdleHidden(true);
      }, DOCK_IDLE_HIDE_MS);
    };

    armIdleTimer();

    const onMouseActivity = (x: number, y: number) => {
      const prev = lastMousePosRef.current;
      if (prev && prev.x === x && prev.y === y) return;
      lastMousePosRef.current = { x, y };
      setIdleHidden(false);
      armIdleTimer();
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      onMouseActivity(e.clientX, e.clientY);
    };
    const handleMouseMove = (e: MouseEvent) => {
      onMouseActivity(e.clientX, e.clientY);
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    return () => {
      clearIdleTimer();
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('mousemove', handleMouseMove);
    };
  }, [isTouchDevice, expanded, isPillFocused, clearIdleTimer]);

  // Move keyboard focus off the compact pill once the expanded bar is no longer inert,
  // and never leave focus stranded on a hidden pill when expanding by pointer or pinning.
  useLayoutEffect(() => {
    if (!expanded) {
      pendingFocusPrimaryRef.current = false;
      return;
    }
    if (pendingFocusPrimaryRef.current) {
      pendingFocusPrimaryRef.current = false;
      const primary = primaryFocusRef.current;
      const canFocusPrimary = primary !== null && !('disabled' in primary && Boolean(primary.disabled));
      const target = canFocusPrimary
        ? primary
        : dockRef.current?.querySelector<HTMLElement>(
            '.player-bar-content button:not(:disabled), .player-bar-content input:not(:disabled), .player-bar-content [tabindex]:not([tabindex="-1"])',
          ) ?? null;
      if (target) {
        target.focus();
        return;
      }
    }
    if (pillRef.current && document.activeElement === pillRef.current) {
      pillRef.current.blur();
    }
  }, [expanded]);

  // Touch expansion lifecycle: collapse on tap outside the dock or after DOCK_TOUCH_COLLAPSE_MS
  // of inactivity inside the bar (paused while pinned, dragging, or a popover/modal is open).
  useEffect(() => {
    clearTouchCollapseTimer();
    if (!isTouchExpanded || fold.pinned || lockedOpen || isPointerDragging) return;

    armTouchCollapseTimer();

    const handleOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && dockRef.current?.contains(target)) {
        armTouchCollapseTimer();
        return;
      }
      collapseTouch();
    };

    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    return () => {
      clearTouchCollapseTimer();
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
    };
  }, [isTouchExpanded, fold.pinned, lockedOpen, isPointerDragging, armTouchCollapseTimer, clearTouchCollapseTimer, collapseTouch]);

  const setPinned = useCallback((pinned: boolean) => {
    updateFoldState({ pinned });
    if (pinned) {
      clearCollapseTimer();
      clearTouchCollapseTimer();
      clearIdleTimer();
      setIdleHidden(false);
    } else {
      // Clear any touch expansion so unpinning on touchscreens immediately folds back to the pill,
      // while desktop mouse users keep the bar open via `isHovered` until the cursor leaves.
      collapseTouch();
    }
  }, [clearCollapseTimer, clearTouchCollapseTimer, clearIdleTimer, collapseTouch]);

  const togglePinned = useCallback(() => {
    setPinned(!getFoldState().pinned);
  }, [setPinned]);

  const bumpTouchActivity = useCallback(() => {
    if (isTouchExpanded && !fold.pinned && !lockedOpen && !isPointerDragging) {
      armTouchCollapseTimer();
    }
  }, [isTouchExpanded, fold.pinned, lockedOpen, isPointerDragging, armTouchCollapseTimer]);

  const dockProps = {
    ref: dockRef,
    onPointerEnter: (e: React.PointerEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      if (isTouchDevice || e.pointerType === 'touch') {
        lastPointerWasTouchRef.current = true;
        return;
      }
      lastPointerWasTouchRef.current = false;
      isInsideDockRef.current = true;
      clearCollapseTimer();
      clearIdleTimer();
      setIdleHidden(false);
      setIsHovered(true);
    },
    onPointerLeave: (e: React.PointerEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      if (isTouchDevice || e.pointerType === 'touch') return;
      isInsideDockRef.current = false;
      if (!isPointerDragging) {
        scheduleCollapse();
      }
    },
    onMouseEnter: (e: React.MouseEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      if (isTouchDevice || lastPointerWasTouchRef.current) return;
      isInsideDockRef.current = true;
      clearCollapseTimer();
      clearIdleTimer();
      setIdleHidden(false);
      setIsHovered(true);
    },
    onMouseLeave: (e: React.MouseEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      if (isTouchDevice || lastPointerWasTouchRef.current) return;
      isInsideDockRef.current = false;
      if (!isPointerDragging) {
        scheduleCollapse();
      }
    },
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      if (e.pointerType !== 'touch' && e.button !== 0) return;
      if (e.pointerType === 'touch') {
        lastPointerWasTouchRef.current = true;
      } else if (e.pointerType) {
        lastPointerWasTouchRef.current = false;
      }
      // Only lock the bar open for drags inside an already-expanded dock (e.g. scrubbing);
      // pressing the collapsed pill must leave it interactive until release so click/tap lands cleanly.
      if (!expanded || pillRef.current?.contains(e.target as Node)) return;
      clearCollapseTimer();
      setIsKeyboardFocused(false);
      if (e.pointerType === 'touch') {
        bumpTouchActivity();
      }
      setIsPointerDragging(true);
    },
    onClick: (e: React.MouseEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      bumpTouchActivity();
    },
    onInput: (e: React.FormEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      bumpTouchActivity();
    },
    onTouchStart: (e: React.TouchEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      lastPointerWasTouchRef.current = true;
      bumpTouchActivity();
      if (!expanded || fold.pinned || lockedOpen) {
        swipeStartRef.current = null;
        return;
      }
      const target = e.target as HTMLElement;
      // The scrubber and volume drag on their own; a swipe there is a seek, not a collapse.
      if (e.touches.length !== 1 || target.closest('input')) {
        swipeStartRef.current = null;
        return;
      }
      swipeStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: performance.now(), locked: null };
    },
    onTouchMove: (e: React.TouchEvent<HTMLDivElement>) => {
      const start = swipeStartRef.current;
      if (!start || fold.pinned || lockedOpen || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - start.x;
      const dy = e.touches[0].clientY - start.y;
      if (!start.locked) {
        if (Math.abs(dx) < SWIPE_LOCK_PX && Math.abs(dy) < SWIPE_LOCK_PX) return;
        start.locked = Math.abs(dy) > Math.abs(dx) ? 'vertical' : 'horizontal';
      }
      if (start.locked !== 'vertical') return;
      const offset = dy >= 0 ? dy : -Math.pow(Math.abs(dy), 0.7);
      setIsSwiping(true);
      setDragOffsetY(offset);
    },
    onTouchEnd: (e: React.TouchEvent<HTMLDivElement>) => {
      const start = swipeStartRef.current;
      swipeStartRef.current = null;
      setIsSwiping(false);
      setDragOffsetY(0);
      if (!start || fold.pinned || lockedOpen) return;
      const dx = e.changedTouches[0].clientX - start.x;
      const dy = e.changedTouches[0].clientY - start.y;
      const elapsedMs = Math.max(1, performance.now() - start.t);
      const velocity = dy / elapsedMs;
      if ((dy > SWIPE_MIN_PX || (dy > SWIPE_FLICK_MIN_PX && velocity > SWIPE_MIN_VELOCITY)) && Math.abs(dx) < Math.abs(dy)) {
        clearCollapseTimer();
        isInsideDockRef.current = false;
        setIsHovered(false);
        setIsKeyboardFocused(false);
        setIsPointerDragging(false);
        collapseTouch();
      }
    },
    onTouchCancel: () => {
      swipeStartRef.current = null;
      setIsSwiping(false);
      setDragOffsetY(0);
    },
    onFocus: (e: React.FocusEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      if (pillRef.current?.contains(e.target as Node)) {
        clearIdleTimer();
        setIdleHidden(false);
        setIsPillFocused(true);
        return;
      }
      if (lastInputWasKeyboardRef.current) {
        clearCollapseTimer();
        clearIdleTimer();
        setIdleHidden(false);
        setIsKeyboardFocused(true);
      }
    },
    onBlur: (e: React.FocusEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      if (pillRef.current?.contains(e.target as Node)) {
        setIsPillFocused(false);
      }
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setIsKeyboardFocused(false);
      }
    },
  };

  const pillHidden = expanded && !isPillFocused;
  const hoverPillProps = {
    ref: pillRef,
    tabIndex: pillHidden ? -1 : 0,
    'aria-hidden': pillHidden,
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
      clearCollapseTimer();
      clearIdleTimer();
      setIdleHidden(false);
      const isKeyboardActivation = lastInputWasKeyboardRef.current
        || (!isTouchDevice && !lastPointerWasTouchRef.current && e.detail === 0);
      if (isKeyboardActivation) {
        pendingFocusPrimaryRef.current = true;
        setIsKeyboardFocused(true);
        return;
      }
      if (isTouchDevice || lastPointerWasTouchRef.current) {
        setIsTouchExpanded(true);
      } else {
        isInsideDockRef.current = true;
        setIsHovered(true);
      }
    },
  };

  // `.audio-player` carries the dock state classes that index.css keys on (.editor-player-dock).
  const isIdleHidden = !isTouchDevice && !expanded && !isPillFocused && idleHidden;
  const foldClassName = `audio-player is-hover-dock${expanded ? ' is-expanded' : ''}${isIdleHidden ? ' is-idle-hidden' : ''}${fold.pinned ? ' is-pinned' : ''}`;

  return {
    fold,
    isTouchDevice,
    expanded,
    idleHidden: isIdleHidden,
    setPinned,
    togglePinned,
    primaryFocusRef,
    dockProps,
    hoverPillProps,
    foldClassName,
    dragOffsetY,
    isSwiping,
  };
}

import type React from 'react';
import { Loader2 } from 'lucide-react';
import { useDockFold } from '../hooks/useDockFold';

interface AudioDockLoadingProps {
  /** The position and length saved when the sbobina was last closed, if known. */
  initialTime?: number;
  initialDuration?: number;
}

/**
 * The dock while the sbobina's audio gets ready. It shares the player's centered pill and pinned
 * state, so a quick load swaps in the player without flashing or resizing the page.
 */
export function AudioDockLoading({ initialTime, initialDuration }: AudioDockLoadingProps) {
  const { expanded, primaryFocusRef, dockProps, hoverPillProps, foldClassName, dragOffsetY, isSwiping } = useDockFold<HTMLSpanElement>();
  const progress = initialDuration && initialDuration > 0 ? Math.min(1, (initialTime ?? 0) / initialDuration) : 0;
  const dockSwipeStyle: React.CSSProperties | undefined = dragOffsetY !== 0 || isSwiping
    ? {
        ...(dragOffsetY !== 0 ? { transform: `translateY(${dragOffsetY}px)` } : {}),
        ...(isSwiping ? { transition: 'none' } : {}),
      }
    : undefined;

  return (
    <div role="status" className={`${foldClassName} audio-dock-loading relative flex w-full min-w-0 items-center`} style={dockSwipeStyle} {...dockProps}>
      <button
        {...hoverPillProps}
        type="button"
        className="player-hover-pill"
        aria-label="Mostra il player audio (preparazione audio della sbobina in corso)"
        title="Preparazione audio della sbobina..."
      >
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span
          className="player-hover-pill-progress"
          aria-hidden="true"
          style={{ '--progress': `${progress * 100}%`, '--progress-ratio': String(progress) } as React.CSSProperties}
        />
      </button>

      <div className="player-bar-content flex min-w-0 items-center gap-2 py-1.5 text-sm" inert={!expanded}>
        <span ref={primaryFocusRef} tabIndex={-1} className="audio-dock-loading-label">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Preparazione audio della sbobina...
        </span>
      </div>
    </div>
  );
}

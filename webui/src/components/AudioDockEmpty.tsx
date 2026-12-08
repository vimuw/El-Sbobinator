import { useEffect, useRef, useState } from 'react';
import { Check, Headphones, Loader2, Pin, Plus } from 'lucide-react';
import { useDockFold } from '../hooks/useDockFold';

interface AudioDockEmptyProps {
  /** `missing`: the sbobina has audio this device cannot play yet; `none`: no audio linked. */
  state: 'missing' | 'none';
  onRelink: () => Promise<boolean | undefined>;
  /** The audio is still being checked: the dock is drawn, its buttons wait. */
  pending?: boolean;
}

/**
 * The audio dock without a player: shares the same centered pill, morphing bar and pin control
 * as AudioPlayer, so a sbobina without audio keeps the text just as clear.
 */
export function AudioDockEmpty({ state, onRelink, pending = false }: AudioDockEmptyProps) {
  const [isRelinking, setIsRelinking] = useState(false);
  const [relinkSuccess, setRelinkSuccess] = useState(false);
  const relinkTimerRef = useRef<number | null>(null);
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
  } = useDockFold();
  useEffect(() => () => {
    if (relinkTimerRef.current) window.clearTimeout(relinkTimerRef.current);
  }, []);

  const missing = state === 'missing';
  const title = missing ? 'Audio non salvato' : 'Nessun audio collegato';
  const hint = missing
    ? 'Scegli il file della lezione per riascoltarla mentre rileggi.'
    : 'Scegli il file della lezione per ascoltarlo mentre rileggi.';
  const actionLabel = 'Scegli il file audio';

  const handleRelink = async () => {
    if (isRelinking || pending) return;
    setIsRelinking(true);
    try {
      const ok = await onRelink();
      if (ok) {
        if (relinkTimerRef.current) window.clearTimeout(relinkTimerRef.current);
        setRelinkSuccess(true);
        relinkTimerRef.current = window.setTimeout(() => setRelinkSuccess(false), 3000);
      }
    } finally {
      setIsRelinking(false);
    }
  };

  const pinButton = (
    <button
      type="button"
      onClick={togglePinned}
      className={`player-control player-pin-control shrink-0${fold.pinned ? ' is-active' : ''}`}
      aria-label={fold.pinned ? 'Sblocca la barra audio (nascondi automaticamente)' : 'Blocca la barra audio aperta'}
      aria-pressed={fold.pinned}
      title={fold.pinned ? 'Nascondi automaticamente' : 'Mantieni la barra sempre visibile'}
    >
      <Pin className="h-3.5 w-3.5" />
    </button>
  );

  const dockSwipeStyle: React.CSSProperties | undefined = dragOffsetY !== 0 || isSwiping
    ? {
        ...(dragOffsetY !== 0 ? { transform: `translateY(${dragOffsetY}px)` } : {}),
        ...(isSwiping ? { transition: 'none' } : {}),
      }
    : undefined;

  return (
    <div className={`${foldClassName} audio-dock-empty relative flex w-full min-w-0 items-center`} style={dockSwipeStyle} {...dockProps}>
      <button
        {...hoverPillProps}
        type="button"
        className="player-hover-pill"
        aria-label={`Mostra la barra audio (${title.toLowerCase()})`}
        title={isTouchDevice ? "Tocca per gestire l'audio" : "Passa sopra per gestire l'audio"}
      >
        <Headphones className="h-4 w-4" />
        <Plus className="h-3 w-3 opacity-75" strokeWidth={2.6} aria-hidden="true" />
      </button>

      <div className="player-bar-content flex min-w-0 items-center gap-2.5 py-1.5" inert={!expanded}>
        <span className="audio-dock-empty-icon" aria-hidden="true">
          <Headphones className="h-4 w-4" />
        </span>
        {/* The hint follows the title on the same row and gives way first; phones keep it in the tooltip. */}
        <p className="min-w-0 truncate text-sm" title={hint}>
          <span className="font-medium" style={{ color: 'var(--text-primary)' }}>{title}</span>
          <span className="audio-dock-empty-hint" style={{ color: 'var(--text-muted)' }}><span aria-hidden="true"> · </span>{hint}</span>
        </p>
        <button
          ref={primaryFocusRef}
          type="button"
          onClick={() => void handleRelink()}
          disabled={isRelinking || pending}
          title={hint}
          className={`${missing ? 'app-button-secondary is-settings-action' : 'settings-pill-button'} audio-dock-empty-action`}
          style={relinkSuccess ? { borderColor: 'var(--success-ring)', color: 'var(--success-text)' } : undefined}
        >
          {relinkSuccess ? (
            <><Check className="w-3.5 h-3.5 icon-check-draw" /> Audio pronto</>
          ) : isRelinking ? (
            <><Loader2 className="w-3.5 h-3.5 animate-spin" /><span>Selezione...</span></>
          ) : (
            <>{!missing && <Plus className="w-3.5 h-3.5" />}<span>{actionLabel}</span></>
          )}
        </button>
        {pinButton}
      </div>
    </div>
  );
}

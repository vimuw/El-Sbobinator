import { useCallback, useSyncExternalStore } from 'react';

// What the web build turns on or off at start-up (web/webHost.ts, monitoring/start.ts); the UI
// follows. Everything else the site always does the same way.
export interface HostCapabilities {
  // Deleting a sbobina removes it at once; without this (builds with Drive sync) it goes to a
  // trash kept 30 days.
  permanentDelete: boolean;
  // "Segnala un problema" writes an email to the developer; builds with a Sentry DSN turn it off
  // for the in-app feedback window (components/modals/FeedbackModal.tsx).
  reportByEmail: boolean;
}

export const DEFAULT_CAPABILITIES: HostCapabilities = {
  permanentDelete: true,
  reportByEmail: true,
};

const COARSE_POINTER_QUERY = '(pointer: coarse)';

let hostCapabilities: HostCapabilities = DEFAULT_CAPABILITIES;

export function getHostCapabilities(): HostCapabilities {
  return hostCapabilities;
}

export function setHostCapabilities(capabilities: Partial<HostCapabilities>): void {
  hostCapabilities = { ...DEFAULT_CAPABILITIES, ...capabilities };
}

/** Whether the active host exposes Google Drive sync endpoints. */
export function hasDriveSync(): boolean {
  return Boolean(typeof window !== 'undefined' && window.pywebview?.api?.get_drive_status);
}

/** Whether the active host exposes the 30-day trash endpoints. */
export function hasTrash(): boolean {
  return Boolean(typeof window !== 'undefined' && window.pywebview?.api?.list_trash);
}

function coarsePointerQuery(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(COARSE_POINTER_QUERY)
    : null;
}

/** The web build on a touch-first device (tablet, phone), where files are picked, not dragged onto the page. */
export function isTouchWeb(): boolean {
  return coarsePointerQuery()?.matches ?? false;
}

/** Reactive coarse-pointer check (touchscreen phone/tablet vs fine pointer desktop). */
export function useCoarsePointer(): boolean {
  const subscribe = useCallback((callback: () => void) => {
    const query = coarsePointerQuery();
    if (!query) return () => {};
    query.addEventListener?.('change', callback);
    return () => query.removeEventListener?.('change', callback);
  }, []);
  return useSyncExternalStore(subscribe, () => coarsePointerQuery()?.matches ?? false, () => false);
}

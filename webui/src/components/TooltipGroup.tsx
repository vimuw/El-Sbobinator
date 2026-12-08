import { createContext, useContext, useMemo, useRef, type ReactNode } from 'react';

const WARM_WINDOW_MS = 250;

export interface TooltipGroupContextValue {
  /** True when another tooltip in the group is open or closed within the warm window. */
  isWarm: (id: string) => boolean;
  /** True when a different tooltip in the group is currently open. */
  hasActivePeer: (id: string) => boolean;
  open: (id: string) => void;
  close: (id: string) => void;
}

const TooltipGroupContext = createContext<TooltipGroupContextValue | null>(null);

export function TooltipGroupProvider({ children }: { children: ReactNode }) {
  const activeIdRef = useRef<string | null>(null);
  const lastClosedAtRef = useRef<number>(-Infinity);

  const value = useMemo<TooltipGroupContextValue>(() => ({
    isWarm: (id: string) => {
      if (activeIdRef.current !== null && activeIdRef.current !== id) return true;
      return performance.now() - lastClosedAtRef.current < WARM_WINDOW_MS;
    },
    hasActivePeer: (id: string) => activeIdRef.current !== null && activeIdRef.current !== id,
    open: (id: string) => {
      activeIdRef.current = id;
    },
    close: (id: string) => {
      if (activeIdRef.current === id) {
        activeIdRef.current = null;
        lastClosedAtRef.current = performance.now();
      }
    },
  }), []);

  return <TooltipGroupContext.Provider value={value}>{children}</TooltipGroupContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useTooltipGroup(): TooltipGroupContextValue | null {
  return useContext(TooltipGroupContext);
}

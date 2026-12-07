import { useEffect } from 'react';

/**
 * Calls `onMount` once the content before it in the same Suspense boundary has committed. Placed
 * after a lazy overlay, it fires only when that overlay's chunk has loaded and the overlay is in
 * the page, after the overlay's own effects (its focus trap has already taken the focus).
 */
export function MountSignal({ onMount }: { onMount: () => void }) {
  useEffect(() => {
    onMount();
  }, [onMount]);
  return null;
}

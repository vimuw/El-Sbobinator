import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const MODAL_SELECTOR = '[aria-modal="true"]';
const INACTIVE_SUBTREE_SELECTOR = '[inert], [hidden], [aria-hidden="true"]';

/**
 * True when another open modal dialog sits above `container`: one rendered inside it, or one
 * later in the document (portaled dialogs are appended to <body> as they open). The trap of a
 * dialog underneath must then leave Tab to the dialog on top. A later modal does not count while
 * the focus is inside `container`: App renders the quota and regenerate prompts before
 * Impostazioni yet shows them above it, and every dialog takes the focus as it opens.
 */
function hasModalAbove(container: HTMLElement): boolean {
  const focusInside = container.contains(document.activeElement);
  for (const modal of document.querySelectorAll<HTMLElement>(MODAL_SELECTOR)) {
    if (modal === container || modal.contains(container)) continue;
    if (modal.closest(INACTIVE_SUBTREE_SELECTOR)) continue;
    if (container.contains(modal)) return true;
    if (!focusInside && container.compareDocumentPosition(modal) & Node.DOCUMENT_POSITION_FOLLOWING) return true;
  }
  return false;
}

/**
 * True when the focus already sits in another open modal dialog, wherever it is in the document:
 * App renders the quota and regenerate prompts before Impostazioni yet shows them above it, so
 * DOM order alone cannot tell which dialog the user is in. A modal that wraps `container` does
 * not count: the focus there has escaped this dialog and belongs back inside it.
 */
function focusIsInOtherModal(container: HTMLElement): boolean {
  const active = document.activeElement;
  if (!(active instanceof Element) || container.contains(active)) return false;
  const modal = active.closest<HTMLElement>(MODAL_SELECTOR);
  if (!modal || modal.contains(container)) return false;
  return !modal.closest(INACTIVE_SUBTREE_SELECTOR);
}

/**
 * Traps Tab focus inside a dialog element while open, moves initial focus if none is inside yet,
 * and restores focus to the triggering control on close. Only the topmost open modal traps:
 * while a dialog opened from this one is on top, the focus is in another modal, or that dialog's
 * own handler already took the Tab, the key is left alone.
 */
export function useDialogFocusTrap(
  dialogRef: RefObject<HTMLElement | null>,
  active: boolean,
  options?: { autoFocus?: boolean },
) {
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const autoFocus = options?.autoFocus ?? true;

  useEffect(() => {
    if (!active) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (autoFocus && dialogRef.current && !dialogRef.current.contains(document.activeElement)) {
      dialogRef.current.focus({ preventScroll: true });
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || !dialogRef.current) return;
      if (hasModalAbove(dialogRef.current) || focusIsInOtherModal(dialogRef.current)) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
        .filter(el => !el.hasAttribute('hidden') && !el.closest('[inert], [aria-hidden="true"]'));

      if (focusable.length === 0) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement;

      if (event.shiftKey && (current === first || !dialogRef.current.contains(current))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (current === last || !dialogRef.current.contains(current))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (previousFocusRef.current?.isConnected) {
        previousFocusRef.current.focus({ preventScroll: true });
      }
      previousFocusRef.current = null;
    };
  }, [active, autoFocus, dialogRef]);
}

import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useDialogFocusTrap } from './useDialogFocusTrap';

function TrapHarness({
  active = true,
  autoFocus,
  overlay,
}: {
  active?: boolean;
  autoFocus?: boolean;
  overlay?: 'none' | 'portaled' | 'nested' | 'hidden' | 'beneath';
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocusTrap(ref, active, autoFocus === undefined ? undefined : { autoFocus });
  const otherModal = (
    <div role="alertdialog" aria-modal="true" aria-label="Sopra">
      <button>Sopra annulla</button>
      <button>Sopra conferma</button>
    </div>
  );
  return (
    <>
      {overlay === 'beneath' && otherModal}
      <button>Fuori</button>
      <div ref={ref} role="dialog" aria-modal="true" aria-label="Trappola" tabIndex={-1}>
        <button>Primo</button>
        <button disabled>Spento</button>
        <button>Ultimo</button>
        {overlay === 'nested' && otherModal}
      </div>
      {overlay === 'portaled' && createPortal(otherModal, document.body)}
      {overlay === 'hidden' && createPortal(<div aria-hidden="true">{otherModal}</div>, document.body)}
    </>
  );
}

/** Fires Tab like a browser: returns whether a handler took the key (prevented its default move). */
function pressTab(target: Element, shiftKey = false): boolean {
  return !fireEvent.keyDown(target, { key: 'Tab', shiftKey });
}

describe('useDialogFocusTrap', () => {
  it('moves the focus into the dialog when it opens, unless asked not to', () => {
    const { unmount } = render(<TrapHarness />);
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Trappola' }));
    unmount();

    render(<TrapHarness autoFocus={false} />);
    expect(document.activeElement).toBe(document.body);
  });

  it('wraps Tab from the last control to the first and Shift+Tab from the first to the last', () => {
    render(<TrapHarness />);
    const first = screen.getByRole('button', { name: 'Primo' });
    const last = screen.getByRole('button', { name: 'Ultimo' });

    last.focus();
    expect(pressTab(last)).toBe(true);
    expect(document.activeElement).toBe(first);

    expect(pressTab(first, true)).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it('leaves Tab between inner controls to the browser', () => {
    render(<TrapHarness />);
    const first = screen.getByRole('button', { name: 'Primo' });
    first.focus();
    expect(pressTab(first)).toBe(false);
    expect(document.activeElement).toBe(first);
  });

  it('brings a focus that escaped the dialog back inside', () => {
    render(<TrapHarness />);
    const outside = screen.getByRole('button', { name: 'Fuori' });

    outside.focus();
    expect(pressTab(outside)).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Primo' }));

    outside.focus();
    expect(pressTab(outside, true)).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ultimo' }));
  });

  it('gives the focus back to the control that opened the dialog when it closes', () => {
    const opener = document.createElement('button');
    opener.textContent = 'Apri';
    document.body.appendChild(opener);
    try {
      opener.focus();
      const { rerender } = render(<TrapHarness />);
      expect(document.activeElement).not.toBe(opener);

      rerender(<TrapHarness active={false} />);
      expect(document.activeElement).toBe(opener);
    } finally {
      opener.remove();
    }
  });

  it('ignores a Tab that a handler already took', () => {
    render(<TrapHarness />);
    const outside = screen.getByRole('button', { name: 'Fuori' });
    outside.focus();
    outside.addEventListener('keydown', event => event.preventDefault(), { once: true });
    pressTab(outside);
    expect(document.activeElement).toBe(outside);
  });

  it.each([
    ['portaled to the page after it', 'portaled'],
    ['rendered inside it', 'nested'],
  ] as const)('leaves Tab to a modal opened on top of it, %s', (_label, overlay) => {
    render(<TrapHarness overlay={overlay} />);
    const cancel = screen.getByRole('button', { name: 'Sopra annulla' });
    const confirm = screen.getByRole('button', { name: 'Sopra conferma' });

    cancel.focus();
    expect(pressTab(cancel)).toBe(false);
    expect(document.activeElement).toBe(cancel);

    confirm.focus();
    expect(pressTab(confirm, true)).toBe(false);
    expect(document.activeElement).toBe(confirm);
  });

  it('traps again once the modal on top has closed', () => {
    function Stacked() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <TrapHarness overlay={open ? 'portaled' : 'none'} />
          <button onClick={() => setOpen(false)}>Chiudi sopra</button>
        </>
      );
    }
    render(<Stacked />);
    const close = screen.getByRole('button', { name: 'Chiudi sopra' });
    act(() => { fireEvent.click(close); });
    close.focus();
    expect(pressTab(close)).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Primo' }));
  });

  it('keeps trapping when the other modal is hidden or lies beneath it', () => {
    const { unmount } = render(<TrapHarness overlay="hidden" />);
    let outside = screen.getByRole('button', { name: 'Fuori' });
    outside.focus();
    expect(pressTab(outside)).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Primo' }));
    unmount();

    render(<TrapHarness overlay="beneath" />);
    outside = screen.getByRole('button', { name: 'Fuori' });
    outside.focus();
    expect(pressTab(outside)).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Primo' }));
  });

  it('leaves Tab to a modal earlier in the page once the focus is inside it', () => {
    // App renders the quota and regenerate prompts before Impostazioni but shows them on top.
    render(<TrapHarness overlay="beneath" />);
    const cancel = screen.getByRole('button', { name: 'Sopra annulla' });
    const confirm = screen.getByRole('button', { name: 'Sopra conferma' });

    cancel.focus();
    expect(pressTab(cancel)).toBe(false);
    expect(pressTab(cancel, true)).toBe(false);
    expect(document.activeElement).toBe(cancel);

    confirm.focus();
    expect(pressTab(confirm)).toBe(false);
    expect(document.activeElement).toBe(confirm);
  });

  it('keeps trapping a modal earlier in the page while the focus is inside it', () => {
    // The quota prompt comes before Impostazioni in the page but is the dialog on top.
    render(<TrapHarness overlay="portaled" />);
    const first = screen.getByRole('button', { name: 'Primo' });
    const last = screen.getByRole('button', { name: 'Ultimo' });

    last.focus();
    expect(pressTab(last)).toBe(true);
    expect(document.activeElement).toBe(first);
    expect(pressTab(first, true)).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it('still pulls the focus back from a modal that wraps the dialog', () => {
    render(
      <div role="dialog" aria-modal="true" aria-label="Esterno">
        <button>Esterno</button>
        <TrapHarness />
      </div>,
    );
    const outer = screen.getByRole('button', { name: 'Esterno' });
    outer.focus();
    expect(pressTab(outer)).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Primo' }));
  });
});

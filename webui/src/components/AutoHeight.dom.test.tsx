import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { AutoHeight } from './AutoHeight';

describe('AutoHeight', () => {
  let report = () => {};
  let contentHeight = 68;
  let slotHeight = 68;

  beforeEach(() => {
    contentHeight = 68;
    slotHeight = 68;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe() { report = () => this.callback([], this as unknown as ResizeObserver); }
      unobserve() {}
      disconnect() {}
    });
    // The slot shows its last height until it is told otherwise; the content reports its own.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'slot' ? slotHeight : contentHeight;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // The browser runs ResizeObserver callbacks after layout and before painting that frame. Taller
  // content swapped in (the console after "Mostra console") must already be clipped then: a frame
  // with it shown whole over the page, then cut to the old height and grown again, read as the
  // panel rising and dropping back.
  it('clips taller content and holds the old height before the browser paints, not a frame later', async () => {
    const onSettled = vi.fn();
    render(<AutoHeight testId="slot" onSettled={onSettled}><div>contenuto</div></AutoHeight>);
    const slot = screen.getByTestId('slot');
    expect(slot.style.overflow).toBe('');

    contentHeight = 148;
    // Called as the browser would, outside React's act: the clip must be on by the time the
    // callback returns.
    report();
    expect(slot.style.overflow).toBe('hidden');
    expect(slot.style.height).toBe('68px');

    // Settled, it is back to `auto` and lets tooltips and focus rings out again.
    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(slot.style.height).toBe('');
    expect(slot.style.overflow).toBe('');
  });

  it('with followInnerResizes, eases a swap of its children but follows content that resizes itself', async () => {
    const Slot = ({ swapped }: { swapped: boolean }) => (
      <AutoHeight testId="slot" followInnerResizes>
        {swapped ? <div key="b">pannello</div> : <div key="a">pulsante</div>}
      </AutoHeight>
    );
    const { rerender } = render(<Slot swapped={false} />);
    const slot = screen.getByTestId('slot');

    // The console expanding its own logs: followed, never clipped or held back.
    contentHeight = 120;
    report();
    expect(slot.style.overflow).toBe('');
    expect(slot.style.height).toBe('');

    // The toggle swapped for the console: eased from the height the slot had followed to.
    rerender(<Slot swapped />);
    await act(async () => {});
    contentHeight = 260;
    report();
    expect(slot.style.overflow).toBe('hidden');
    expect(slot.style.height).toBe('120px');
  });

  // Chromium runs requestAnimationFrame callbacks before ResizeObserver callbacks in the same
  // frame. When a child swaps in (e.g. DropZone -> ProcessingStatusBanner), clamping in a
  // MutationObserver microtask ensures rAF layout readers never see the unclamped final height
  // for a frame, and the subsequent ResizeObserver delivery for the same target does not restart
  // the ease.
  it('clamps swapped children before requestAnimationFrame without restarting on matching ResizeObserver', async () => {
    const onSettled = vi.fn();
    const Slot = ({ swapped }: { swapped: boolean }) => (
      <AutoHeight testId="slot" onSettled={onSettled}>
        {swapped ? <div key="banner">banner</div> : <div key="dropzone">dropzone</div>}
      </AutoHeight>
    );
    const { rerender } = render(<Slot swapped={false} />);
    const slot = screen.getByTestId('slot');

    let observedHeight: string | null = null;
    let observedOverflow: string | null = null;
    let rafFired = false;
    const rafDone = new Promise<void>(resolve => {
      requestAnimationFrame(() => {
        rafFired = true;
        observedHeight = slot.style.height;
        observedOverflow = slot.style.overflow;
        resolve();
      });
    });

    contentHeight = 260;
    rerender(<Slot swapped />);
    await Promise.resolve();

    // MutationObserver clamps to the exact previous height in a microtask before rAF runs.
    expect(rafFired).toBe(false);
    expect(slot.style.overflow).toBe('hidden');
    expect(slot.style.height).toBe('68px');

    await rafDone;

    // Still clamped when rAF callbacks read layout (before ResizeObserver ever fires),
    // allowing motion/react to have already advanced past frame 0 on busy workers.
    expect(observedOverflow).toBe('hidden');
    expect(observedHeight).toMatch(/^\d+(?:\.\d+)?px$/);
    const heightAtRaf = Number.parseFloat(observedHeight!);
    expect(heightAtRaf).toBeGreaterThanOrEqual(68);
    expect(heightAtRaf).toBeLessThan(260);

    // A matching ResizeObserver delivery mid-ease must be a no-op (not restart from slotHeight).
    slotHeight = 150;
    report();
    expect(slot.style.height).not.toBe('150px');

    // A genuine target change mid-ease still retargets smoothly from the slot's current height.
    contentHeight = 320;
    report();
    expect(slot.style.overflow).toBe('hidden');
    expect(slot.style.height).toBe('150px');

    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(slot.style.height).toBe('');
    expect(slot.style.overflow).toBe('');
  });

  it('leaves height and overflow unlocked when swapped children have the same height', async () => {
    const onSettled = vi.fn();
    const Slot = ({ swapped }: { swapped: boolean }) => (
      <AutoHeight testId="slot" onSettled={onSettled}>
        {swapped ? <div key="b">secondo</div> : <div key="a">primo</div>}
      </AutoHeight>
    );
    const { rerender } = render(<Slot swapped={false} />);
    const slot = screen.getByTestId('slot');

    rerender(<Slot swapped />);
    await act(async () => {});

    expect(slot.style.height).toBe('');
    expect(slot.style.overflow).toBe('');
    expect(onSettled).not.toHaveBeenCalled();
  });
});

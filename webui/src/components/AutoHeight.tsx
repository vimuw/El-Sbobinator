import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { animate } from 'motion/react';
import { DURATION, enterTransition } from '../motion';

type Animation = ReturnType<typeof animate>;

// Eases a slot's height toward its content's measured height, so content
// swapped inside it can crossfade in place while the page settles once below.
// At rest the slot is `auto`; while it eases it clips, and only then: tooltips and focus rings
// stay visible. Both start in the frame the content changes size, before the browser paints:
// a frame later, taller content would show whole over the page, then drop to the slot's old
// height and grow again.
//
// `followInnerResizes`: only a swap of the slot's own children (what an AnimatePresence inside
// it shows) is eased. Content that changes size by itself, often because it animates its own
// height, is followed as it goes: eased again, the slot would trail behind it.
// `onSettled` runs once the slot has reached its new height, when the page can scroll to it.
export function AutoHeight({ children, className, testId, onSettled, followInnerResizes = false }: {
  children: ReactNode;
  className?: string;
  testId?: string;
  onSettled?: () => void;
  followInnerResizes?: boolean;
}) {
  const slotRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const onSettledRef = useRef(onSettled);
  useLayoutEffect(() => {
    onSettledRef.current = onSettled;
  });

  useLayoutEffect(() => {
    const slot = slotRef.current;
    const content = contentRef.current;
    if (!slot || !content) return;
    let shown = content.offsetHeight;
    let running: Animation | null = null;
    let target: number | null = null;
    // A swap lands as a child added or removed. Handling it in a MutationObserver clamps the slot
    // in a microtask right after React commits, before the next frame's requestAnimationFrame
    // callbacks run (ResizeObserver runs after rAF). For followInnerResizes, the swap mark is held
    // for two frames so a ResizeObserver delivery for the same swap still eases.
    let swapped = false;
    let swapFrame1 = 0;
    let swapFrame2 = 0;
    const cancelSwapClear = () => {
      cancelAnimationFrame(swapFrame1);
      cancelAnimationFrame(swapFrame2);
      swapFrame1 = 0;
      swapFrame2 = 0;
    };

    const settle = () => {
      slot.style.height = '';
      slot.style.overflow = '';
      onSettledRef.current?.();
    };
    const measure = () => {
      const next = content.offsetHeight;
      if (running && next === target) return;
      // Mid-ease the slot starts from where it is; at rest it is `auto` and already at `next`.
      const from = running ? slot.offsetHeight : shown;
      shown = next;
      if (from === next) {
        if (running) {
          const last = running;
          running = null;
          target = null;
          last.stop();
          settle();
        }
        return;
      }
      if (followInnerResizes && !swapped && !running) {
        onSettledRef.current?.();
        return;
      }
      running?.stop();
      slot.style.overflow = 'hidden';
      slot.style.height = `${from}px`;
      target = next;
      const animation = animate(slot, { height: [`${from}px`, `${next}px`] }, enterTransition(DURATION.slow));
      running = animation;
      void animation.finished.then(() => {
        if (running !== animation) return;
        running = null;
        target = null;
        settle();
      });
    };

    const swaps = new MutationObserver(() => {
      if (followInnerResizes) {
        swapped = true;
        cancelSwapClear();
        swapFrame1 = requestAnimationFrame(() => {
          swapFrame2 = requestAnimationFrame(() => { swapped = false; });
        });
      }
      measure();
    });
    swaps.observe(content, { childList: true });

    const resizes = new ResizeObserver(measure);
    resizes.observe(content);
    return () => {
      cancelSwapClear();
      resizes.disconnect();
      swaps.disconnect();
      const last = running;
      running = null;
      target = null;
      last?.stop();
    };
  }, [followInnerResizes]);

  return (
    <div ref={slotRef} className={className} data-testid={testId}>
      <div ref={contentRef}>{children}</div>
    </div>
  );
}

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DURATION, EASE_OUT, enterTransition, largeModalCard, modalCard, popoverItemVariants, popoverVariants, unfold } from './motion';

describe('console fold', () => {
  it('closes on the curve the console opens on, moving from the first frame', () => {
    // On an ease-in-out the console stood still for about 100 ms after "Chiudi console", then
    // collapsed in a few frames: a jerk next to the opening, which eases out.
    const { transition } = unfold.variants.folded(0);
    expect(transition).toEqual(enterTransition(DURATION.slow));
    expect(transition.ease).toBe(EASE_OUT);
    expect(unfold.variants.open.transition.ease).toBe(EASE_OUT);
  });
});

describe('modal entrances', () => {
  it('opens a window-sized card (Impostazioni) without the blur of the small modals', () => {
    for (const state of [largeModalCard.initial, largeModalCard.animate, largeModalCard.exit]) {
      expect(state).not.toHaveProperty('filter');
    }
    expect(modalCard.initial).toHaveProperty('filter');
    expect(largeModalCard.initial.opacity).toBe(0);
    expect(largeModalCard.animate.opacity).toBe(1);
  });
});

describe('popover entrances', () => {
  it('blur no more, and for no longer, than a modal card', () => {
    // The notification panel opened from an 8px blur over 240ms, then its header and rows blurred
    // on their own staggered beats: soft for about half a second, longer than any modal. The
    // account menu opened from 6px. A frame may blur at most as a modal card does; contents never.
    const componentsDir = new URL('./components/', import.meta.url);
    const sources = readdirSync(componentsDir, { recursive: true, encoding: 'utf8' })
      .filter(file => file.endsWith('.tsx') && !file.includes('.test.'))
      .map(file => ({ file, source: readFileSync(new URL(file.replace(/\\/g, '/'), componentsDir), 'utf8') }));
    const offenders = sources.flatMap(({ file, source }) =>
      [...source.matchAll(/popover(Item)?Variants\(\{[^)]*\}\)/g)].flatMap(([call, item]) => {
        const blur = Number(call.match(/\bblur:\s*(\d+)/)?.[1] ?? (item ? 0 : 4));
        const duration = call.match(/\bduration:\s*([^,}]+)/)?.[1].trim();
        const tooBlurred = blur > (item ? 0 : 4);
        const tooLong = duration !== undefined && !/^DURATION\.(?:fast|state|base)$/.test(duration);
        return tooBlurred || tooLong ? [`${file}: ${call.replace(/\s+/g, ' ')}`] : [];
      }));
    expect(offenders).toEqual([]);
    expect(sources.some(({ file }) => file === 'NotificationDropdown.tsx')).toBe(true);

    const frame = popoverVariants();
    expect(frame.closed.filter).toBe(modalCard.initial.filter);
    expect(frame.open.transition.duration).toBe(modalCard.animate.transition.duration);
    expect(popoverItemVariants().closed.filter).toBe('blur(0px)');
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const index = readFileSync(new URL('./index.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rule = (selector: string, css = index) =>
  css.match(new RegExp(`(?:^|\\n)\\s*${escapeRegExp(selector)} \\{([^}]*)\\}`))?.[1];

describe('editor audio dock width', () => {
  it('fills narrow windows but stops at a fixed width on large monitors', () => {
    const dock = rule('.editor-player-dock');
    expect(dock).toMatch(/width: 100%/);
    expect(dock).toMatch(/max-width: 960px/);
  });

  it('steps an unpinned dock aside while the scroll pill shows, unless pinned or a menu is open', () => {
    const aside = rule(".editor-fullpage:has(.editor-scroll-percent[data-visible='true']) .editor-player-dock:not(:has([aria-expanded='true'])):not(:has(> .audio-player.is-pinned))");
    expect(aside).toMatch(/opacity: 0/);
    expect(aside).toMatch(/pointer-events: none/);
    expect(rule('.editor-player-dock')).toMatch(/transition:[^;]*opacity/);
    // With a menu open the player is in use: the scroll pill waits instead.
    expect(rule(".editor-fullpage:has(.editor-player-dock [aria-expanded='true']) .editor-scroll-percent")).toMatch(/visibility: hidden/);
  });

  it('keeps a stable footer height for the unified centered dock, hides when idle, and sizes the pill for touch', () => {
    const footer = rule('.editor-fullpage-footer:has(.audio-player.is-hover-dock)');
    expect(footer).toMatch(/align-items: flex-end/);
    expect(footer).toMatch(/min-height: 62px/);

    const pill = rule('.editor-player-dock:has(> .audio-player.is-hover-dock:not(.is-expanded))');
    expect(pill).toMatch(/width: 76px/);
    expect(pill).toMatch(/height: 32px/);

    const coarseBlock = index.slice(index.indexOf('@media (pointer: coarse) {\r\n  .editor-player-dock') !== -1
      ? index.indexOf('@media (pointer: coarse) {\r\n  .editor-player-dock')
      : index.indexOf('@media (pointer: coarse) {\n  .editor-player-dock'));
    const touchPill = rule('.editor-player-dock:has(> .audio-player.is-hover-dock:not(.is-expanded))', coarseBlock);
    expect(touchPill).toMatch(/width: 84px/);
    expect(touchPill).toMatch(/height: 44px/);

    const hidden = rule('.editor-player-dock:has(> .audio-player.is-hover-dock.is-idle-hidden)');
    expect(hidden).toMatch(/opacity: 0/);
    expect(hidden).toMatch(/pointer-events: none/);

    // Overflow clips morphing content except while the options menu rises above the bar.
    expect(rule('.editor-player-dock:has(> .audio-player.is-hover-dock):not(:has(.player-more-panel))')).toMatch(/overflow: hidden/);
  });

  it('morphs the dock between pill and bar instead of snapping, in both directions', () => {
    const sized = ['width', 'max-width', 'height', 'padding', 'border-radius'];
    // Closing reads the collapsed state's transition, opening the expanded one's.
    const closing = rule('.editor-player-dock:has(> .audio-player.is-hover-dock)');
    const opening = rule('.editor-player-dock:has(> .audio-player.is-hover-dock.is-expanded)');
    for (const [css, duration] of [[closing, '--dock-fold-close'], [opening, '--dock-fold-open']] as const) {
      const transition = css?.match(/transition:([^;]*);/)?.[1] ?? '';
      for (const property of sized) {
        expect(transition).toMatch(new RegExp(`(?:^|,)\\s*${property} var\\(${duration}\\)`));
      }
    }
    // The content-sized empty dock animates its auto width too.
    expect(closing).toMatch(/interpolate-size: allow-keywords/);
    // The collapsed empty dock has a definite width to morph to, not auto.
    expect(rule('.editor-player-dock:has(> .audio-dock-empty.is-hover-dock:not(.is-expanded))')).not.toMatch(/width: auto/);
    // The controls wait for the bar to open before fading in.
    expect(rule('.audio-player.is-hover-dock.is-expanded > .player-bar-content')).toMatch(/transition: opacity [^;]* var\(--dock-fold-content-delay\);/);
  });

  it('draws the collapsed pill focus ring inside the clipped dock and prevents loading dock height overflow', () => {
    const hoverPill = rule('.player-hover-pill');
    expect(hoverPill).toMatch(/border-radius: var\(--radius-pill\)/);
    expect(rule('.player-hover-pill:focus-visible')).toMatch(/outline-offset: var\(--focus-ring-inset\)/);

    // Loading dock must not force a 44px min-height inside the 32px desktop collapsed pill,
    // which would push .player-hover-pill-progress below the overflow:hidden clip box.
    expect(rule('.audio-dock-loading')).not.toMatch(/min-height:/);
    const hoverDock = rule('.audio-player.is-hover-dock');
    expect(hoverDock).toMatch(/height: 100%/);
    expect(hoverDock).toMatch(/min-height: 0/);
  });
});

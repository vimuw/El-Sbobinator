import { expect, test } from './keyedTest';
import { expectPlaybackAudioReady, writeSilentWav } from '../audioFixture';

test.describe('touchscreen centered dock', () => {
  test.use({ viewport: { width: 820, height: 900 }, hasTouch: true, isMobile: true });

  test('stays reachable as a finger-sized centered pill, expands on tap, collapses on tap outside/swipe/timeout and supports pinning', async ({ page }, info) => {
    const fixture = info.outputPath('pill.mp3');
    writeSilentWav(fixture);
    await page.goto('/?simulazione=rapida');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: /Scegli i file da aggiungere/i }).tap();
    await (await chooser).setFiles(fixture);
    await page.getByRole('button', { name: /Avvia sbobinatura/i }).tap();
    const completed = page.locator('.queue-card.is-completed', { hasText: 'pill' });
    await expect(completed).toBeVisible({ timeout: 15000 });
    await completed.getByRole('heading').tap();
    await expectPlaybackAudioReady(page);

    const dock = page.locator('.editor-player-dock');
    const player = page.locator('.audio-player.is-hover-dock');
    const pill = page.getByRole('button', { name: /Mostra il player audio/ });

    // Centered 84x44 finger-sized pill, never auto-hides when idle on touchscreens.
    await expect(pill).toBeVisible();
    await expect(player).not.toHaveClass(/is-expanded/);
    await dock.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    const pillBox = (await dock.boundingBox())!;
    expect(pillBox.width).toBeCloseTo(84, 0);
    expect(pillBox.height).toBeCloseTo(44, 0);
    expect(Math.abs((pillBox.x + pillBox.width / 2) - 410)).toBeLessThanOrEqual(2);
    await page.waitForTimeout(2100);
    await expect(player).not.toHaveClass(/is-idle-hidden/);
    await expect(dock).toHaveCSS('opacity', '1');
    await page.screenshot({ path: info.outputPath('touch-dock-pill.png') });

    // Tap expands into the full centered bar.
    await pill.tap();
    await expect(player).toHaveClass(/is-expanded/);
    await dock.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    const expandedBox = (await dock.boundingBox())!;
    expect(expandedBox.width).toBeGreaterThan(600);
    expect(expandedBox.height).toBeCloseTo(46, 0);
    await page.screenshot({ path: info.outputPath('touch-dock-expanded.png') });

    // Tapping outside the bar collapses it back into the centered pill.
    await page.touchscreen.tap(410, 220);
    await expect(player).not.toHaveClass(/is-expanded/);

    // Holding a press on the collapsed pill must not prematurely expand or disable the pill before release:
    // dragging off before release keeps it collapsed, and releasing on the pill expands it cleanly.
    await dock.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    const collapsedBox = (await dock.boundingBox())!;
    const cx = collapsedBox.x + collapsedBox.width / 2;
    const cy = collapsedBox.y + collapsedBox.height / 2;

    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.waitForTimeout(80);
    await expect(player).not.toHaveClass(/is-expanded/);
    await page.mouse.move(cx, cy - 120);
    await page.mouse.up();
    await expect(player).not.toHaveClass(/is-expanded/);

    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.waitForTimeout(80);
    await expect(player).not.toHaveClass(/is-expanded/);
    await page.mouse.up();
    await expect(player).toHaveClass(/is-expanded/);

    // Tapping outside collapses it again before checking the inactivity timer.
    await page.touchscreen.tap(410, 220);
    await expect(player).not.toHaveClass(/is-expanded/);

    // Auto-collapses after ~4s of inactivity once expanded.
    await pill.tap();
    await expect(player).toHaveClass(/is-expanded/);
    await expect(player).not.toHaveClass(/is-expanded/, { timeout: 6000 });

    // Pinning keeps it open across outside taps, inactivity and scrolling; unpinning folds it right back.
    await pill.tap();
    await expect(player).toHaveClass(/is-expanded/);
    await page.getByRole('button', { name: 'Blocca la barra audio aperta' }).tap();
    await page.touchscreen.tap(410, 220);
    await page.waitForTimeout(4300);
    await expect(player).toHaveClass(/is-expanded/);
    await page.locator('.editor-page-container').evaluate(el => { el.scrollTop = 200; el.dispatchEvent(new Event('scroll')); });
    await expect(dock).toHaveCSS('opacity', '1');

    await page.getByRole('button', { name: 'Sblocca la barra audio (nascondi automaticamente)' }).tap();
    await expect(player).not.toHaveClass(/is-expanded/);
  });
});

test('desktop hover-dock hides on mouse idle, wakes on move, expands on hover and supports pinning', async ({ page }, info) => {
  const fixture = info.outputPath('hover-dock.mp3');
  writeSilentWav(fixture);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/?simulazione=rapida');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Trascina i file qui o clicca per sfogliare/i }).click();
  await (await chooser).setFiles(fixture);
  await page.getByRole('button', { name: /Avvia sbobinatura/i }).click();
  const completed = page.locator('.queue-card.is-completed', { hasText: 'hover-dock' });
  await expect(completed).toBeVisible({ timeout: 15000 });
  await completed.getByRole('heading').click();
  await expectPlaybackAudioReady(page);

  const footer = page.locator('.editor-fullpage-footer');
  const dock = page.locator('.editor-player-dock');
  const player = page.locator('.audio-player.is-hover-dock');

  // Starts as a centered 76x32 pill, visible briefly before hiding when the mouse is idle.
  await page.mouse.move(640, 300);
  await expect(player).toBeVisible();
  await expect(player).not.toHaveClass(/is-expanded/);
  await dock.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const pillBox = (await dock.boundingBox())!;
  const footerHeightPill = (await footer.boundingBox())!.height;
  expect(pillBox.width).toBeCloseTo(76, 0);
  expect(pillBox.height).toBeCloseTo(32, 0);
  expect(Math.abs((pillBox.x + pillBox.width / 2) - 640)).toBeLessThanOrEqual(2);
  await page.screenshot({ path: info.outputPath('hover-dock-pill.png') });

  // Fades out after ~1.8s with the mouse still.
  await expect(player).toHaveClass(/is-idle-hidden/, { timeout: 4000 });
  await dock.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  expect(await dock.evaluate(el => getComputedStyle(el).opacity)).toBe('0');

  // Moving the mouse wakes the compact pill back up.
  await page.mouse.move(680, 320);
  await expect(player).not.toHaveClass(/is-idle-hidden/);
  await dock.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  expect(await dock.evaluate(el => getComputedStyle(el).opacity)).toBe('1');

  // Hovering the pill expands it into the full centered bar without clicking, keeping footer height stable.
  await dock.hover();
  await expect(player).toHaveClass(/is-expanded/);
  await dock.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const expandedBox = (await dock.boundingBox())!;
  const footerHeightExpanded = (await footer.boundingBox())!.height;
  expect(expandedBox.width).toBeCloseTo(960, 0);
  expect(expandedBox.height).toBeCloseTo(46, 0);
  expect(footerHeightExpanded).toBeCloseTo(footerHeightPill, 0);
  await page.screenshot({ path: info.outputPath('hover-dock-expanded.png') });

  // Leaving collapses it back into the centered pill.
  await page.mouse.move(640, 200);
  await expect(player).not.toHaveClass(/is-expanded/, { timeout: 2000 });

  // Pinning keeps it open even after the mouse leaves, stays idle, or the editor scrolls.
  await dock.hover();
  await expect(player).toHaveClass(/is-expanded/);
  await page.getByRole('button', { name: 'Blocca la barra audio aperta' }).click();
  await page.mouse.move(640, 200);
  await page.waitForTimeout(2100);
  await expect(player).toHaveClass(/is-expanded/);
  await expect(player).not.toHaveClass(/is-idle-hidden/);
  await page.locator('.editor-page-container').evaluate(el => { el.scrollTop = 200; el.dispatchEvent(new Event('scroll')); });
  await expect(dock).toHaveCSS('opacity', '1');
});

test('empty audio dock fits within the collapsed pill and truncates without clipping edges at 680px', async ({ page }, info) => {
  const fixture = info.outputPath('empty-dock.mp3');
  writeSilentWav(fixture);
  await page.setViewportSize({ width: 680, height: 900 });
  await page.goto('/?simulazione=rapida');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Trascina i file qui o clicca per sfogliare/i }).click();
  await (await chooser).setFiles(fixture);
  await page.getByRole('button', { name: /Avvia sbobinatura/i }).click();
  const completed = page.locator('.queue-card.is-completed', { hasText: 'empty-dock' });
  await expect(completed).toBeVisible({ timeout: 15000 });
  await completed.getByRole('heading').click();
  await expectPlaybackAudioReady(page);

  // Reloading drops the unkept audio handle so the editor renders AudioDockEmpty.
  await page.reload();
  const dock = page.locator('.editor-player-dock');
  const emptyDock = dock.locator('> .audio-dock-empty.is-hover-dock');
  await expect(emptyDock).toBeVisible();
  await expect(emptyDock).not.toHaveClass(/is-expanded/);

  // Collapsed: the inner root and hover pill match the 76px pill without horizontal overflow.
  await page.mouse.move(10, 10);
  await page.mouse.move(20, 20);
  await expect(emptyDock).not.toHaveClass(/is-idle-hidden/);
  await dock.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const collapsedDockBox = (await dock.boundingBox())!;
  const collapsedEmptyBox = (await emptyDock.boundingBox())!;
  const collapsedPillBox = (await emptyDock.locator('> .player-hover-pill').boundingBox())!;
  expect(collapsedDockBox.width).toBeCloseTo(76, 0);
  expect(collapsedEmptyBox.width).toBeLessThanOrEqual(collapsedDockBox.width + 1);
  expect(collapsedPillBox.width).toBeLessThanOrEqual(collapsedDockBox.width + 1);

  // Expanded at 680px: both the left Headphones icon and right Pin button stay unclipped inside the dock.
  await dock.hover();
  await expect(emptyDock).toHaveClass(/is-expanded/);
  await dock.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const expandedDockBox = (await dock.boundingBox())!;
  const iconBox = (await emptyDock.locator('.audio-dock-empty-icon').boundingBox())!;
  const pinBox = (await emptyDock.locator('.player-pin-control').boundingBox())!;
  expect(expandedDockBox.width).toBeLessThanOrEqual(680);
  expect(iconBox.x).toBeGreaterThanOrEqual(expandedDockBox.x);
  expect(pinBox.x + pinBox.width).toBeLessThanOrEqual(expandedDockBox.x + expandedDockBox.width + 0.5);
  expect(await emptyDock.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

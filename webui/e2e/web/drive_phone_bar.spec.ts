import { expect, test } from '@playwright/test';

// On a phone the sidebar is a bar at the bottom. Each button used to shrink to its label, so the
// green active/hover box was 35px for "Drive" and 76px for "Impostazioni". jsdom has no layout:
// only a browser can measure it. This runs in the Drive project because the Drive button needs a
// Google client ID, as in production. 360px is the narrowest common Android width.
// Chromium only: not Safari or a real phone.
for (const width of [375, 360]) {
  test(`phone bar gives its five buttons one width and full labels at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.goto('/');
    const items = page.getByRole('navigation', { name: 'Navigazione principale' }).locator('.sidebar-nav-item:visible');
    await expect(items).toHaveCount(5);
    // Measure in Manrope, as users see the bar: before it loads, Linux's wider fallback font
    // cut "Impostazioni" to an ellipsis on CI while Windows' Segoe UI still fit.
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(() => page.evaluate(() => document.fonts.check('600 11px Manrope'))).toBe(true);

    const measured = await items.evaluateAll(buttons => buttons.map(button => {
      const label = button.querySelector<HTMLElement>('.sidebar-phone-label')!;
      return { label: label.textContent, width: button.getBoundingClientRect().width, truncated: label.scrollWidth > label.clientWidth };
    }));
    expect(measured.map(item => item.label)).toEqual(['Dashboard', 'Archivio', 'Notifiche', 'Drive', 'Impostazioni']);
    expect(new Set(measured.map(item => item.width)).size).toBe(1);
    expect(measured.filter(item => item.truncated)).toEqual([]);
  });
}

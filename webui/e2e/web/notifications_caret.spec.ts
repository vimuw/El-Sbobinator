import { expect, test } from './keyedTest';

for (const theme of ['light', 'dark']) {
  test(`notification pointer stays joined to its frame while rows scroll (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 900, height: 720 });
    await page.addInitScript(selectedTheme => {
      localStorage.setItem('el-sbobinator.theme.v1', selectedTheme);
      localStorage.setItem('el-sbobinator.notifications.v1', JSON.stringify(
        Array.from({ length: 9 }, (_, index) => ({
          id: `caret-${index}`,
          title: `Notifica ${index}`,
          message: 'Una notifica di prova con testo abbastanza lungo da occupare piu righe nel pannello.',
          type: ['success', 'error', 'warning'][index % 3],
          category: 'processing',
          timestamp: Date.now() - index * 60_000,
          read: index % 2 === 0,
        }))
      ));
    }, theme);
    await page.goto('/?simulazione=1');
    await expect(page.getByRole('button', { name: 'Apri notifiche', exact: true })).toBeVisible();
    // The browser host clears notifications for a new instance; seed again on reload.
    await page.reload();
    await page.getByRole('button', { name: 'Apri notifiche', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Notifiche' });
    await expect(dialog).toHaveCSS('opacity', '1');
    // Opacity is full at 60% of the opening; the panel, with its pointer, still slides and
    // scales until the end. Measure the pointer once it has settled.
    await expect(dialog).toHaveCSS('transform', 'none');
    await expect(dialog).toHaveCSS('filter', 'none');
    const panel = dialog.locator('.notification-dropdown-panel');
    const list = dialog.locator('.overflow-y-auto');
    await expect(list.locator('[data-notification-id]')).toHaveCount(9);

    // Put a boundary between two differently colored rows at the pointer's center.
    await list.evaluate(element => {
      const pointer = element.closest('[role="dialog"]')!.querySelector('svg')!.getBoundingClientRect();
      const row = element.querySelector('[data-notification-id="caret-3"]')!.getBoundingClientRect();
      element.scrollTop += row.bottom - (pointer.top + pointer.height / 2);
    });
    const pointerBounds = await dialog.locator('[aria-hidden="true"] svg').boundingBox();
    expect(pointerBounds).not.toBeNull();
    const clip = { x: pointerBounds!.x, y: pointerBounds!.y + 2, width: 14, height: 14 };
    const boundary = await page.screenshot({ clip, animations: 'disabled' });
    await page.screenshot({ path: testInfo.outputPath(`notifications-${theme}.png`) });

    await list.evaluate(element => { element.scrollTop = element.scrollHeight; });
    const scrolled = await page.screenshot({ clip, animations: 'disabled' });
    expect(scrolled.equals(boundary)).toBe(true);

    await dialog.getByRole('button', { name: /Non lette/ }).click();
    const unread = await page.screenshot({ clip, animations: 'disabled' });
    expect(unread.equals(boundary)).toBe(true);

    const colors = await panel.evaluate(element => ({
      frame: getComputedStyle(element).backgroundColor,
      pointer: getComputedStyle(element.closest('[role="dialog"]')!.querySelector('polygon')!).fill,
    }));
    expect(colors.pointer).toBe(colors.frame);
  });
}

test('clear-all confirmation stays whole in a phone panel full of notifications', async ({ page }) => {
  // The confirm frame clips its overflow (scrollbar gutter), so as a flex item it could shrink:
  // at 375x812 with 8 notifications the panel cut the 41px card down to a 26px frame.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(() => {
    localStorage.setItem('el-sbobinator.notifications.v1', JSON.stringify(
      Array.from({ length: 8 }, (_, index) => ({
        id: `phone-${index}`,
        title: `Notifica ${index}`,
        message: 'Una notifica di prova con testo abbastanza lungo da occupare piu righe nel pannello.',
        type: ['success', 'error', 'warning'][index % 3],
        category: 'processing',
        timestamp: Date.now() - index * 60_000,
        read: index % 2 === 0,
      }))
    ));
  });
  await page.goto('/?simulazione=1');
  await expect(page.getByRole('button', { name: 'Apri notifiche', exact: true })).toBeVisible();
  // The browser host clears notifications for a new instance; seed again on reload.
  await page.reload();
  await page.getByRole('button', { name: 'Apri notifiche', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Notifiche' });
  await expect(dialog).toHaveCSS('transform', 'none');
  const list = dialog.getByTestId('notification-list');
  await expect(list.locator('[data-notification-id]')).toHaveCount(8);

  await dialog.getByRole('button', { name: 'Cancella tutte le notifiche' }).click();
  const frame = dialog.getByTestId('notification-clear-confirm-frame');
  await expect(frame.getByRole('button', { name: 'Svuota' })).toBeVisible();
  const sizes = await frame.evaluate(element => {
    const card = element.firstElementChild as HTMLElement;
    const padding = parseFloat(getComputedStyle(element).paddingTop) + parseFloat(getComputedStyle(element).paddingBottom);
    const rows = element.parentElement!.querySelector('[data-testid="notification-list"]') as HTMLElement;
    return { inner: element.clientHeight - padding, card: card.offsetHeight, listOverflows: rows.scrollHeight > rows.clientHeight };
  });
  // The panel really is full (otherwise nothing competes for the room) and the card fits its frame.
  expect(sizes.listOverflows).toBe(true);
  expect(sizes.card).toBeGreaterThan(30);
  expect(sizes.inner).toBeGreaterThanOrEqual(sizes.card);
});

import { expect, test } from './keyedTest';
import { writeSilentWav } from '../audioFixture';
import type { Page, TestInfo } from '@playwright/test';
import type { Editor } from '@tiptap/core';

// Chromium with a touch screen emulated: not Safari, an iPad or a phone, whose on-screen
// keyboard moves the page on its own.

async function openLecture(page: Page, testInfo: TestInfo, tap: boolean) {
  const audio = writeSilentWav(testInfo.outputPath('barra.mp3'));
  await page.goto('/?simulazione=rapida');
  const chooser = page.waitForEvent('filechooser');
  const pick = page.getByRole('button', { name: /Trascina i file qui o clicca per sfogliare|Scegli i file da aggiungere/i });
  if (tap) await pick.tap(); else await pick.click();
  await (await chooser).setFiles(audio);
  const start = page.getByRole('button', { name: /Avvia sbobinatura/i });
  if (tap) await start.tap(); else await start.click();
  const completed = page.locator('.queue-card.is-completed', { hasText: 'barra' });
  await expect(completed).toBeVisible({ timeout: 15_000 });
  if (tap) await completed.getByRole('heading').tap(); else await completed.getByRole('heading').click();
  await expect(page.locator('.tiptap-editor')).toBeVisible();
  // A page long enough to scroll, so the text can be seen to stay put.
  await page.locator('.tiptap-editor').evaluate(root => {
    const editor = (root as HTMLElement & { editor: Editor }).editor;
    const paragraphs = Array.from({ length: 60 }, (_, i) => `<p>Paragrafo ${i + 1}: la cellula staminale tumorale si divide e si rinnova.</p>`).join('');
    editor.commands.setContent(`<h1>Lezione</h1>${paragraphs}`);
    editor.commands.blur();
  });
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1680, height: 900 } });

  test('folds the title bar from the toolbar and with Ctrl+Shift+F, and keeps it folded', async ({ page }, testInfo) => {
    await openLecture(page, testInfo, false);
    const header = page.locator('.editor-fullpage-header');
    const pageTop = async () => (await page.locator('.editor-page-container').boundingBox())!.y;
    await expect(header).toBeVisible();
    const before = await pageTop();

    await page.getByRole('button', { name: 'Nascondi la barra del titolo' }).click();
    await expect(header).toBeHidden();
    expect(before - await pageTop()).toBeGreaterThanOrEqual(50);
    // The toolbar heads the page.
    expect((await page.locator('.editor-toolbar').boundingBox())!.y).toBe(0);
    await page.screenshot({ path: testInfo.outputPath('desktop-folded.png') });

    await page.keyboard.press('Control+Shift+F');
    await expect(header).toBeVisible();
    // Not the editor's search, which Ctrl+F opens.
    await expect(page.getByRole('textbox', { name: /Trova/ })).toHaveCount(0);
    await page.keyboard.press('Control+Shift+F');
    await expect(header).toBeHidden();

    // Folded it stays, after a reload too (which reopens the sbobina).
    await page.reload();
    await expect(page.locator('.tiptap-editor')).toBeVisible();
    await expect(page.locator('.editor-fullpage-header')).toBeHidden();
    await page.getByRole('button', { name: 'Mostra la barra del titolo' }).click();
    await expect(page.locator('.editor-fullpage-header')).toBeVisible();
  });
});

test.describe('tablet', () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });

  test('folds the title bar with a tap on the toolbar button', async ({ page }, testInfo) => {
    await openLecture(page, testInfo, true);
    await page.getByRole('button', { name: 'Nascondi la barra del titolo' }).tap();
    await expect(page.locator('.editor-fullpage-header')).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath('tablet-folded.png') });
    await page.getByRole('button', { name: 'Mostra la barra del titolo' }).tap();
    await expect(page.locator('.editor-fullpage-header')).toBeVisible();
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('shows the toolbar only while the text is edited, without moving the text', async ({ page }, testInfo) => {
    await openLecture(page, testInfo, true);
    const toolbar = page.locator('.editor-toolbar-compact');
    const container = page.locator('.editor-page-container');
    await container.evaluate(el => { el.scrollTop = 400; });
    // The header stays: its "…" menu holds the export.
    await expect(page.locator('.editor-fullpage-header')).toBeVisible();
    await expect(page.getByRole('button', { name: /barra del titolo/ })).toHaveCount(0);

    // Reading: no toolbar.
    await expect(toolbar).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath('phone-reading.png') });

    const line = page.locator('.tiptap-editor p', { hasText: 'Paragrafo 20:' });
    const y = async () => (await line.boundingBox())!.y;
    const before = await y();
    await line.tap();
    await expect(toolbar).toBeVisible();
    expect(Math.abs(await y() - before)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath('phone-editing.png') });

    // "A" takes the keyboard's place: the toolbar stays with its sheet.
    await page.getByRole('button', { name: 'Formato' }).tap();
    await expect(page.getByRole('dialog', { name: 'Formato' })).toBeVisible();
    await page.waitForTimeout(400);
    await expect(toolbar).toBeVisible();
    await page.getByRole('button', { name: 'Formato' }).tap();
    await expect(page.getByRole('dialog', { name: 'Formato' })).toHaveCount(0);

    // The keyboard put away: the toolbar goes and the text stays put.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(toolbar).toBeHidden();
    expect(Math.abs(await y() - before)).toBeLessThanOrEqual(1);

    // The header's "…" tapped while editing: the toolbar goes and the page scrolls to keep the
    // text still, which leaves the menu open.
    await line.tap();
    await expect(toolbar).toBeVisible();
    await page.getByRole('button', { name: 'Altre opzioni' }).tap();
    const download = page.getByRole('button', { name: 'Scarica .docx' });
    await expect(download).toBeVisible();
    await expect(toolbar).toBeHidden();
    await page.waitForTimeout(450);
    await expect(download).toBeVisible();
    expect(Math.abs(await y() - before)).toBeLessThanOrEqual(1);
  });
});

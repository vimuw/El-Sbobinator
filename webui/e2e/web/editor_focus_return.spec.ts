import { expect, test } from './keyedTest';
import { writeSilentWav } from '../audioFixture';

// Closing the full-page editor left the focus on <body>: the page behind is inert while the editor
// is open, which blurs the control that opened it, and nothing gave the focus back. The keyboard
// then restarted from the top of the page. Chromium only: jsdom never drops the focus from inert
// elements. Not Safari/iPad, where a click does not focus a button in the first place.
test('closing the editor returns the focus to "Apri" and to the archive card that opened it', async ({ page }, testInfo) => {
  const audio = testInfo.outputPath('ritorno.mp3');
  writeSilentWav(audio);
  await page.goto('/?simulazione=rapida');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Trascina i file qui o clicca per sfogliare/i }).click();
  await (await chooser).setFiles(audio);
  await page.getByRole('button', { name: /Avvia sbobinatura/i }).click();
  const completed = page.locator('.queue-card.is-completed', { hasText: 'ritorno' });
  await expect(completed).toBeVisible({ timeout: 15000 });

  const editor = page.locator('.tiptap-editor');
  const openButton = completed.locator('.completed-open-button');
  await openButton.focus();
  await page.keyboard.press('Enter');
  await expect(editor).toBeVisible();
  await expect(openButton).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(openButton).toBeFocused();

  await page.getByRole('button', { name: 'Archivio', exact: true }).click();
  const card = page.locator('.archive-session-card[role="link"]', { hasText: 'ritorno' }).first();
  await expect(card).toBeVisible();
  await card.focus();
  await page.keyboard.press('Enter');
  await expect(editor).toBeVisible();
  await page.getByRole('button', { name: 'Torna indietro' }).click();
  await expect(editor).toHaveCount(0);
  await expect(card).toBeFocused();
});

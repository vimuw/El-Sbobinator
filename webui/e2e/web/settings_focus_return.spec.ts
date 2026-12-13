import { expect, test } from '@playwright/test';

// Impostazioni is a lazy chunk and the page behind it turns inert while it is open. If the page
// went inert while the chunk was still loading, Chromium dropped the focus from "Apri impostazioni"
// to <body> and the dialog's focus trap took <body> as the place to return to: after Escape on the
// first open the keyboard restarted from the top of the page. Chromium only: jsdom never drops the
// focus from inert elements. Not Safari/iPad.
const DUMMY_KEY = 'AIzaSyE2EDUMMYKEY000000000000000000000';

test('closing Impostazioni returns the focus to its button, first open included @web-smoke', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Chiave API Gemini').fill(DUMMY_KEY);
  await page.getByRole('checkbox', { name: /Ho almeno 18 anni/ }).check();
  await page.getByRole('button', { name: 'Salva e inizia' }).click();
  await expect(page.getByRole('button', { name: /Trascina i file qui o clicca per sfogliare/i })).toBeVisible();

  // Scripts fetched from now on (the Impostazioni chunk) arrive late, as on a slow connection,
  // so the first open always waits for its chunk.
  await page.route('**/*.js', async route => {
    await new Promise(resolve => setTimeout(resolve, 400));
    await route.continue();
  });

  const openSettings = page.getByRole('button', { name: 'Apri impostazioni', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Impostazioni' });

  for (const round of ['first open', 'second open']) {
    await openSettings.focus();
    await expect(openSettings, round).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog, round).toBeVisible();
    await expect(dialog, round).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(dialog, round).toHaveCount(0);
    await expect(openSettings, round).toBeFocused();
  }
});

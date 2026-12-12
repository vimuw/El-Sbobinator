import fs from 'node:fs';
import { expect, test, type Page, type Route } from '@playwright/test';
import { expectAutosaved } from '../autosave';

// The real pipeline in the static build with Gemini answered by page.route: the audio is cut and
// encoded in the worker for real (Chromium WebCodecs), only the network is fake. Not Safari or an iPad.
const DUMMY_KEY = 'AIzaSyE2EDUMMYKEY000000000000000000000';
const GEMINI = 'https://generativelanguage.googleapis.com';

// MPEG-1 Layer III, 128 kbps, 44.1 kHz, mono, no padding: 417 bytes and 1152 samples per frame.
function syntheticMp3(frames: number): Buffer {
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0xc4]);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

type GeminiLog = { generate: Array<{ key: string; audio: 'inline' | 'file' | null }>; other: string[] };

/** holdFirst: the first transcription request never gets an answer (a reload happens meanwhile). */
async function fakeGemini(page: Page, { holdFirst = false } = {}): Promise<GeminiLog> {
  const log: GeminiLog = { generate: [], other: [] };
  let holding = holdFirst;
  const json = (route: Route, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': '*', ...headers }, body: JSON.stringify(body) });
  await page.route(`${GEMINI}/**`, async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    }
    const url = request.url();
    if (url.includes(':generateContent')) {
      if (holding) {
        holding = false;
        log.other.push('held');
        return;
      }
      const body = request.postDataJSON() as { contents: Array<{ parts: Array<{ inlineData?: unknown; fileData?: unknown }> }> };
      const parts = body.contents[0].parts;
      const audio = parts.some(part => part.inlineData) ? 'inline' : parts.some(part => part.fileData) ? 'file' : null;
      log.generate.push({ key: request.headers()['x-goog-api-key'] ?? '', audio });
      const text = audio
        ? '## Il nefrone\n\nIl nefrone è l’unità funzionale del rene: filtra il plasma nel glomerulo e riassorbe acqua e soluti lungo il tubulo.'
        : '## Il nefrone\n\nIl nefrone è l’unità funzionale del rene (testo rivisto).';
      return json(route, { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] });
    }
    log.other.push(`${request.method()} ${url.replace(GEMINI, '')}`);
    if (url.endsWith('/upload/v1beta/files')) return json(route, {}, { 'x-goog-upload-url': `${GEMINI}/upload-session/1` });
    if (url.endsWith('/upload-session/1')) return json(route, { file: { name: 'files/e2e', uri: `${GEMINI}/v1beta/files/e2e`, mimeType: 'audio/mpeg', state: 'ACTIVE' } });
    if (request.method() === 'DELETE') return json(route, {});
    return route.fulfill({ status: 404, body: 'not mocked' });
  });
  return log;
}

test('transcribes a file through the real pipeline and opens it in the editor @web-smoke', async ({ page }) => {
  const log = await fakeGemini(page);
  await page.goto('/');
  await page.getByLabel('Chiave API Gemini').fill(DUMMY_KEY);
  await page.getByRole('checkbox', { name: /Ho almeno 18 anni/ }).check();
  await page.getByRole('button', { name: 'Salva e inizia' }).click();

  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Trascina i file qui o clicca per sfogliare/i }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: 'Fisiologia renale.mp3', mimeType: 'audio/mpeg', buffer: syntheticMp3(400) });
  await page.getByRole('button', { name: /Avvia sbobinatura/i }).click();

  await expect(page.getByText('Sbobinatura completata!')).toBeVisible({ timeout: 40_000 });
  expect(log.generate.map(call => call.key)).toEqual([DUMMY_KEY, DUMMY_KEY]);
  expect(log.generate[0].audio).not.toBeNull();
  expect(log.generate[1].audio).toBeNull();

  await page.locator('.queue-card.is-completed', { hasText: 'Fisiologia renale' }).click();
  await expect(page.locator('.tiptap-editor h1')).toHaveText('Fisiologia renale');
  await expect(page.locator('.tiptap-editor')).toContainText('testo rivisto');

  // The checkpoint and the archive survive a reload.
  await closeEditor(page);
  await page.reload();
  await expect(page.locator('.queue-card.is-completed', { hasText: 'Fisiologia renale' })).toBeVisible();
  expect(await page.evaluate(async () => (await indexedDB.databases()).map(db => db.name))).toContain('el-sbobinator-web');
});

test('reopens an edited sbobina from the archive after a reload and in a new tab', async ({ page, context }) => {
  await fakeGemini(page);
  await page.goto('/');
  await page.getByLabel('Chiave API Gemini').fill(DUMMY_KEY);
  await page.getByRole('checkbox', { name: /Ho almeno 18 anni/ }).check();
  await page.getByRole('button', { name: 'Salva e inizia' }).click();
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Trascina i file qui o clicca per sfogliare/i }).click();
  await (await chooserPromise).setFiles({ name: 'Istologia.mp3', mimeType: 'audio/mpeg', buffer: syntheticMp3(400) });
  await page.getByRole('button', { name: /Avvia sbobinatura/i }).click();
  await expect(page.getByText('Sbobinatura completata!')).toBeVisible({ timeout: 40_000 });

  await page.locator('.queue-card.is-completed', { hasText: 'Istologia' }).click();
  const editor = page.locator('.tiptap-editor');
  await expect(editor.locator('h1')).toHaveText('Istologia');
  await editor.locator('p').last().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Nota aggiunta nel browser.');
  await expectAutosaved(page);

  const reopen = async (target: Page) => {
    await target.getByRole('button', { name: 'Archivio', exact: true }).click();
    await target.locator('.archive-session-card').filter({ has: target.getByRole('button', { name: 'Seleziona Istologia' }) }).click();
    await expect(target.locator('.tiptap-editor')).toContainText('Nota aggiunta nel browser.');
  };
  // The reload keeps the editor open (the screen is in the URL); then the archive reopens it.
  await page.reload();
  await expect(editor).toContainText('Nota aggiunta nel browser.');
  await closeEditor(page);
  await reopen(page);

  // Closing the tab and opening the site again keeps the archive (same browser profile).
  await page.close();
  const again = await context.newPage();
  await again.goto('/');
  await reopen(again);
});

/** Closes the editor and waits for the history step back, which a reload right after would cut short. */
async function closeEditor(page: Page) {
  await page.getByRole('button', { name: 'Torna indietro' }).click();
  await expect(page.locator('.tiptap-editor')).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).hash).toBe('');
}

async function startWithKey(page: Page) {
  await page.goto('/');
  await page.getByLabel('Chiave API Gemini').fill(DUMMY_KEY);
  await page.getByRole('checkbox', { name: /Ho almeno 18 anni/ }).check();
  await page.getByRole('button', { name: 'Salva e inizia' }).click();
}

async function pickFile(page: Page, name: string) {
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Trascina i file qui o clicca per sfogliare/i }).click();
  await (await chooserPromise).setFiles({ name, mimeType: 'audio/mpeg', buffer: syntheticMp3(400) });
}

async function expandAudioDock(page: Page) {
  const dock = page.locator('.editor-player-dock');
  const player = dock.locator('> .audio-player.is-hover-dock');
  await expect(player).toBeVisible();
  if (!(await player.evaluate(el => el.classList.contains('is-expanded')))) {
    await page.mouse.move(10, 10);
    await page.mouse.move(20, 20);
    await expect(player).not.toHaveClass(/is-idle-hidden/);
    await dock.hover();
    await expect(player).toHaveClass(/is-expanded/);
  }
  await dock.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
}

/** Plays the editor's audio and waits until the position moves. */
async function expectAudioPlays(page: Page) {
  const audio = page.locator('.editor-player-dock audio');
  await expect(audio).toHaveAttribute('src', /^blob:/);
  await expandAudioDock(page);
  await page.getByRole('button', { name: 'Avvia riproduzione' }).click();
  await expect.poll(() => audio.evaluate(element => (element as HTMLAudioElement).currentTime), { timeout: 10_000 }).toBeGreaterThan(0.3);
  await page.getByRole('button', { name: 'Metti in pausa' }).click();
}

/** Audio copies in the browser database (queue copies and the ones a sbobina keeps). */
function storedAudio(page: Page): Promise<number> {
  return page.evaluate(() => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open('el-sbobinator-web');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const count = open.result.transaction('media').objectStore('media').count();
      count.onsuccess = () => {
        open.result.close();
        resolve(count.result);
      };
      count.onerror = () => reject(count.error);
    };
  }));
}

async function openFromArchive(page: Page, name: string) {
  await page.getByRole('button', { name: 'Archivio', exact: true }).click();
  await page.locator('.archive-session-card').filter({ has: page.getByRole('button', { name: `Seleziona ${name}` }) }).click();
  await expect(page.locator('.tiptap-editor h1')).toHaveText(name);
}

test('plays the lecture in the editor; after a reload asks for the file and keeps a copy only on request', async ({ page }) => {
  await fakeGemini(page);
  await startWithKey(page);
  await pickFile(page, 'Anatomia.mp3');
  await page.getByRole('button', { name: /Avvia sbobinatura/i }).click();
  await expect(page.getByText('Sbobinatura completata!')).toBeVisible({ timeout: 40_000 });

  // The temporary copy is gone; the file is still in the page, so the editor plays it.
  await page.locator('.queue-card.is-completed', { hasText: 'Anatomia' }).click();
  await expect(page.locator('.tiptap-editor h1')).toHaveText('Anatomia');
  await expectAudioPlays(page);
  expect(await storedAudio(page)).toBe(0);

  await closeEditor(page);
  await page.reload();
  await openFromArchive(page, 'Anatomia');
  // The notification also says "Audio non salvato nel browser.": this is the editor's audio dock.
  await expect(page.locator('.editor-player-dock').getByText('Audio non salvato', { exact: true })).toBeVisible();
  await expandAudioDock(page);
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Scegli il file audio' }).click();
  await (await chooserPromise).setFiles({ name: 'Anatomia.mp3', mimeType: 'audio/mpeg', buffer: syntheticMp3(400) });
  await expectAudioPlays(page);
  await expect(page.getByText(/Sembra un file diverso/)).toHaveCount(0);
  expect(await storedAudio(page)).toBe(0);

  // "Tieni l'audio in questo browser": after the next reload it plays without asking.
  await expandAudioDock(page);
  await page.getByRole('button', { name: 'Opzioni audio collegato' }).click();
  const keep = page.getByRole('switch', { name: /Tieni l’audio in questo browser · \d+ KB/ });
  await expect(keep).toHaveAttribute('aria-checked', 'false');
  await keep.click();
  await expect(keep).toHaveAttribute('aria-checked', 'true');
  expect(await storedAudio(page)).toBe(1);

  // Opened from the archive, the editor goes back to it.
  await page.getByRole('button', { name: 'Torna indietro' }).click();
  await expect(page.locator('.tiptap-editor')).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).hash).toBe('#/archivio');
  await page.reload();
  let asked = 0;
  page.on('filechooser', () => { asked += 1; });
  await openFromArchive(page, 'Anatomia');
  await expectAudioPlays(page);
  expect(asked).toBe(0);
});

// Regression: the site refused .aac files by their extension, though the chunker reads raw AAC (ADTS).
test('accepts a raw AAC (.aac) recording, transcribes it and plays it in the editor', async ({ page }) => {
  const log = await fakeGemini(page);
  await startWithKey(page);
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Trascina i file qui o clicca per sfogliare/i }).click();
  // Chromium on Windows labels .aac as audio/vnd.dlna.adts.
  await (await chooserPromise).setFiles({
    name: 'Registratore.aac', mimeType: 'audio/vnd.dlna.adts',
    buffer: fs.readFileSync(new URL('../fixtures/silence-6s.aac', import.meta.url)),
  });
  await expect(page.locator('.queue-card', { hasText: 'Registratore' })).toBeVisible();
  await page.getByRole('button', { name: /Avvia sbobinatura/i }).click();

  await expect(page.getByText('Sbobinatura completata!')).toBeVisible({ timeout: 40_000 });
  expect(log.generate[0].audio).not.toBeNull();
  await page.locator('.queue-card.is-completed', { hasText: 'Registratore' }).click();
  await expect(page.locator('.tiptap-editor h1')).toHaveText('Registratore');
  await expectAudioPlays(page);
});

test('after a reload during a run, starts again without picking the file', async ({ page }) => {
  const log = await fakeGemini(page, { holdFirst: true });
  await startWithKey(page);
  await pickFile(page, 'Biochimica.mp3');
  await page.getByRole('button', { name: /Avvia sbobinatura/i }).click();
  await expect.poll(() => log.other).toContain('held');

  // The page asks before leaving during a run: the user confirms.
  page.on('dialog', dialog => void dialog.accept());
  await page.reload();
  let asked = 0;
  page.on('filechooser', () => { asked += 1; });
  await expect(page.locator('.queue-card', { hasText: 'Biochimica.mp3' })).toBeVisible();
  await page.getByRole('button', { name: /Avvia sbobinatura/i }).click();
  await expect(page.getByText('Sbobinatura completata!')).toBeVisible({ timeout: 40_000 });
  expect(asked).toBe(0);
});

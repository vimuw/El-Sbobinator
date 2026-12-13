import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RunOutcome } from '../appState';
import { CircuitBreakerExhaustedError, InvalidKeyError, ModelNotFoundError } from '../web/pipeline/retry';
import type { SessionState } from '../web/pipeline/session';
import { LOST_FILE_MESSAGE, failurePayload } from '../web/webRun';
import { RunOutcomeBanner, type RunOutcomeActions } from './RunOutcomeBanner';

function actions(): RunOutcomeActions {
  return { onRemove: vi.fn(), onOpenSettings: vi.fn(), onOpenStorage: vi.fn(), onOpenSbobina: vi.fn(), onReviseSections: vi.fn(), onDismiss: vi.fn() };
}

const stopped = (overrides: Partial<RunOutcome>): RunOutcome => ({ kind: 'error', fileId: 'f1', fileName: 'Lezione 4.mp3', warnings: [], ...overrides });

// Every control in the banner but its X: the actions, links inside the text.
const links = () => screen.queryAllByRole('button').filter(button => button.getAttribute('aria-label') !== 'Chiudi avviso');

/** The one link of the banner, after checking it sits inside the sentence it completes. */
function onlyLink(name: string): HTMLElement {
  expect(links().map(link => link.textContent)).toEqual([name]);
  const link = screen.getByRole('button', { name });
  expect(link.className).toBe('run-outcome-link');
  expect(link.closest('.run-outcome-message')).toBeTruthy();
  return link;
}

describe('RunOutcomeBanner', () => {
  it('pauses on a busy Gemini with the saved progress and "riprova più tardi" without a clock time', () => {
    const handlers = actions();
    const retryAt = new Date(Date.now() + 30 * 60_000);
    render(
      <RunOutcomeBanner
        outcome={stopped({ kind: 'paused', error: 'phase1_chunk_failed_2', errorDetail: 'CircuitBreakerExhaustedError: Gemini non risponde dopo vari tentativi (server occupato). Progressi salvati.', retryReason: 'circuit_breaker_paused', recommendedRetryAt: retryAt.toISOString(), warnings: [{ code: 'fallback_key_invalid', message: 'La chiave di riserva 2 non è valida: l’ho saltata' }] })}
        actions={handlers}
        canRevise
      />,
    );
    const banner = screen.getByTestId('run-outcome-banner');
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.className).toContain('is-warning');
    expect(screen.getByRole('heading').textContent).toBe('Sbobina in pausa: Gemini è sovraccarico');
    expect(screen.getByText('Lezione 4.mp3')).toBeTruthy();
    const time = retryAt.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
    expect(banner.textContent).toContain('I server di Google non hanno risposto dopo 4 tentativi. I blocchi già fatti sono salvati: riprova più tardi.');
    // The recommended time is a fixed guess, not when Google recovers: never shown as a clock time.
    expect(banner.textContent).not.toContain(time);
    expect(banner.textContent).not.toContain('meglio dopo');
    expect(screen.getByRole('list', { name: 'Avvisi' }).textContent).toBe('La chiave di riserva 2 non è valida: l’ho saltata');
  });

  it('pauses on a busy Gemini at block 1 without claiming saved blocks', () => {
    const payload = failurePayload(new CircuitBreakerExhaustedError('503 unavailable the model is overloaded'), { stage: 'phase1', chunkTexts: [] } as unknown as SessionState, { index: 0, id: 'f1' });
    render(<RunOutcomeBanner outcome={stopped({ kind: 'paused', error: payload.error, errorDetail: payload.error_detail, retryReason: payload.retry_reason, recommendedRetryAt: payload.recommended_retry_at ?? undefined })} actions={actions()} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Sbobina in pausa: Gemini è sovraccarico');
    const banner = screen.getByTestId('run-outcome-banner');
    expect(banner.textContent).toContain('Riprova più tardi.');
    expect(banner.textContent).not.toContain('salvati');
  });

  it('pauses on requests that kept timing out as Gemini not answering in time, not as an overloaded Gemini', () => {
    const at = Date.now();
    const payload = failurePayload(new CircuitBreakerExhaustedError('networkerror: timeout: signal timed out'), { stage: 'phase1', chunkTexts: ['t', 't'] } as unknown as SessionState, { index: 0, id: 'f1' }, at);
    render(<RunOutcomeBanner outcome={stopped({ kind: 'paused', error: payload.error, errorDetail: payload.error_detail, retryReason: payload.retry_reason, recommendedRetryAt: payload.recommended_retry_at ?? undefined })} actions={actions()} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Sbobina in pausa: Gemini non risponde in tempo');
    const banner = screen.getByTestId('run-outcome-banner');
    expect(banner.textContent).toContain('Gemini non ha risposto in tempo dopo 4 tentativi. I blocchi già fatti sono salvati: riprova tra qualche minuto');
    expect(banner.textContent).not.toContain('sovraccarico');
  });

  it('pauses on a per-minute quota with its own words, not as an overloaded Gemini', () => {
    const at = Date.now();
    const pause = (chunks: number) => {
      const payload = failurePayload(new CircuitBreakerExhaustedError('429 resource_exhausted requests per minute'), { stage: 'phase1', chunkTexts: Array(chunks).fill('t') } as unknown as SessionState, { index: 0, id: 'f1' }, at);
      return stopped({ kind: 'paused', error: payload.error, errorDetail: payload.error_detail, retryReason: payload.retry_reason, recommendedRetryAt: payload.recommended_retry_at ?? undefined });
    };
    const { unmount } = render(<RunOutcomeBanner outcome={pause(2)} actions={actions()} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Sbobina in pausa: limite di richieste al minuto');
    const banner = screen.getByTestId('run-outcome-banner');
    expect(banner.textContent).toContain('I blocchi già fatti sono salvati: riprova tra un minuto.');
    expect(banner.textContent).not.toContain('sovraccarico');
    unmount();
    // Stopped on block 1: nothing transcribed to call saved.
    render(<RunOutcomeBanner outcome={pause(0)} actions={actions()} canRevise />);
    expect(screen.getByTestId('run-outcome-banner').textContent).not.toContain('salvati');
  });

  it('sends the daily quota to the keys from the sentence that suggests a reserve key', () => {
    const handlers = actions();
    render(<RunOutcomeBanner outcome={stopped({ error: 'quota_daily_limit_phase1' })} actions={handlers} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Quota giornaliera esaurita');
    const banner = screen.getByTestId('run-outcome-banner');
    expect(banner.textContent).toContain('La quota di oggi è esaurita su tutte le chiavi. I progressi sono salvati: riprendi domani dopo le 09:00, oppure aggiungi una chiave di riserva.');
    // Any key's plan, not only a free one: the copy promises no free quota.
    expect(banner.textContent).not.toMatch(/gratuit|gratis/i);
    fireEvent.click(onlyLink('aggiungi una chiave di riserva'));
    expect(handlers.onOpenSettings).toHaveBeenCalled();
  });

  it('says every key ran out for today when no new key was typed in time, not just a pause', () => {
    const handlers = actions();
    render(<RunOutcomeBanner outcome={stopped({ kind: 'paused', error: 'quota_daily_limit_phase1', errorDetail: 'api_key_prompt_timeout' })} actions={handlers} canRevise />);
    // It read "Sbobina in pausa: Attesa chiave API scaduta", without the cause or the way out.
    expect(screen.getByRole('heading').textContent).toBe('Quota giornaliera esaurita');
    expect(screen.getByTestId('run-outcome-banner').textContent).toContain('esaurita su tutte le chiavi');
    fireEvent.click(onlyLink('aggiungi una chiave di riserva'));
    expect(handlers.onOpenSettings).toHaveBeenCalled();
  });

  it('shows a key problem as an error that opens the settings, as a sentence of its own when the text names none', () => {
    const handlers = actions();
    render(<RunOutcomeBanner outcome={stopped({ error: 'Chiave API non valida: controlla di averla copiata per intero.' })} actions={handlers} canRevise />);
    const banner = screen.getByTestId('run-outcome-banner');
    expect(banner.getAttribute('role')).toBe('alert');
    expect(banner.className).toContain('is-error');
    expect(screen.getByRole('heading').textContent).toBe('Chiave API da controllare');
    expect(banner.textContent).toContain('copiata per intero. Apri le impostazioni.');
    fireEvent.click(onlyLink('Apri le impostazioni'));
    expect(handlers.onOpenSettings).toHaveBeenCalled();
  });

  it.each([
    ['an invalid key', new InvalidKeyError('401'), [], 'Impostazioni → Chiave API'],
    ['a model missing for the key', new ModelNotFoundError('models/x is not found'), [], 'impostazioni'],
    ['2.5 Flash missing', new ModelNotFoundError('models/x is not found'), ['gemini-2.5-flash'], 'impostazioni'],
    ['every model tried missing', new ModelNotFoundError('models/x is not found'), ['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-3.6-flash'], 'impostazioni'],
  ])('recognises the web run failure for %s as a key problem, linking the settings it names', (_case, error, missingModels, link) => {
    const handlers = actions();
    const { error: text } = failurePayload(error, null, { index: 0, id: 'f1' }, Date.now(), missingModels);
    render(<RunOutcomeBanner outcome={stopped({ error: text })} actions={handlers} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Chiave API da controllare');
    // The text reads as before: only its mention of the settings became the link.
    expect(screen.getByTestId('run-outcome-banner').textContent).toContain(text);
    fireEvent.click(onlyLink(link));
    expect(handlers.onOpenSettings).toHaveBeenCalled();
  });

  it('names the failed block', () => {
    render(<RunOutcomeBanner outcome={stopped({ error: 'phase1_chunk_failed_3', errorDetail: 'Error: boom' })} actions={actions()} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Sbobina interrotta al blocco 3');
    expect(screen.getByTestId('run-outcome-banner').textContent).toContain('Errore al blocco 3 dopo 4 tentativi');
  });

  // The queue under the banner always holds the stopped file with its own Riprendi (or Avvia,
  // which resumes it too): a second one here made three ways to do one thing.
  it.each<[string, Partial<RunOutcome>]>([
    ['a busy Gemini', { kind: 'paused', error: 'phase1_chunk_failed_2', errorDetail: 'Gemini non risponde (server occupato). Progressi salvati.', retryReason: 'circuit_breaker_paused' }],
    ['a pause', { kind: 'paused', error: 'Elaborazione messa in pausa.' }],
    ['a failed block', { error: 'phase1_chunk_failed_3', errorDetail: 'Error: boom' }],
    ['a lost connection', { error: 'processing_failed', errorDetail: 'NetworkError: connessione di rete non disponibile' }],
    ['a degenerate output', { error: 'phase1_degenerate_output' }],
    ['a rejected request', { error: 'bad_request_phase1' }],
    ['an unknown failure', { error: 'processing_failed' }],
  ])('leaves resuming %s to the queue: no action in the banner', (_case, outcome) => {
    render(<RunOutcomeBanner outcome={stopped(outcome)} actions={actions()} canRevise />);
    expect(links()).toEqual([]);
  });

  it('lists what to check in a finished sbobina and opens it or revises the sections from the text', () => {
    const handlers = actions();
    render(
      <RunOutcomeBanner
        outcome={{
          kind: 'warning',
          fileId: 'f1',
          fileName: 'Lezione 4',
          htmlPath: 'web-session://s1/sbobina.html',
          sessionDir: 'web-session://s1',
          revisionFailedBlocks: [2, 5],
          warnings: [{ code: 'truncated_output', message: 'Gemini ha troncato il testo del blocco 1' }],
        }}
        actions={handlers}
        canRevise
      />,
    );
    expect(screen.getByRole('heading').textContent).toBe('Sbobina pronta, con avvisi');
    // Without the host's own warning, the sections come from fileDone.
    expect(Array.from(screen.getByRole('list', { name: 'Avvisi' }).querySelectorAll('li'), li => li.textContent)).toEqual([
      'Gemini ha troncato il testo del blocco 1',
      '2 sezioni incluse senza revisione (sezioni 2, 5)',
    ]);
    const banner = screen.getByTestId('run-outcome-banner');
    expect(banner.textContent).toContain('Il testo è salvato: apri la sbobina e, prima di studiarla, controlla questi punti:');
    expect(banner.textContent).toContain('Se vuoi, rivedi con Gemini le 2 sezioni senza revisione.');
    expect(links().map(link => link.textContent)).toEqual(['apri la sbobina', 'rivedi con Gemini le 2 sezioni']);
    expect(links().every(link => link.className === 'run-outcome-link')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'apri la sbobina' }));
    expect(handlers.onOpenSbobina).toHaveBeenCalledWith('web-session://s1/sbobina.html', 'Lezione 4', 'web-session://s1');
    fireEvent.click(screen.getByRole('button', { name: 'rivedi con Gemini le 2 sezioni' }));
    expect(handlers.onReviseSections).toHaveBeenCalledWith('web-session://s1', 'f1');
  });

  it('names a single section to revise, and offers no revision while the app cannot run', () => {
    const outcome: RunOutcome = { kind: 'warning', fileId: 'f1', fileName: 'Lezione 4', htmlPath: 'web-session://s1/sbobina.html', sessionDir: 'web-session://s1', revisionFailedBlocks: [3], warnings: [] };
    const { rerender } = render(<RunOutcomeBanner outcome={outcome} actions={actions()} canRevise />);
    expect(screen.getByRole('button', { name: 'rivedi con Gemini la sezione 3' })).toBeTruthy();
    rerender(<RunOutcomeBanner outcome={outcome} actions={actions()} canRevise={false} />);
    expect(links().map(link => link.textContent)).toEqual(['apri la sbobina']);
    expect(screen.getByTestId('run-outcome-banner').textContent).not.toContain('Se vuoi');
  });

  it('offers to remove a file that retrying cannot fix, from the sentence that says so', () => {
    const handlers = actions();
    const { rerender } = render(<RunOutcomeBanner outcome={stopped({ error: LOST_FILE_MESSAGE })} actions={handlers} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('File audio non più leggibile');
    expect(screen.getByTestId('run-outcome-banner').textContent).toContain(LOST_FILE_MESSAGE);
    fireEvent.click(onlyLink('Rimuovilo dalla coda'));
    expect(handlers.onRemove).toHaveBeenCalledWith('f1');

    rerender(<RunOutcomeBanner outcome={stopped({ error: 'Il file ha prodotto 5 blocchi invece di 6: non è lo stesso audio.' })} actions={handlers} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Non è lo stesso file audio');
    expect(screen.getByTestId('run-outcome-banner').textContent).toContain('non è lo stesso audio. Rimuovilo dalla coda.');
    onlyLink('Rimuovilo dalla coda');
  });

  it('names an unsupported format without blocks, attempts or Riprendi (regression: "dopo 4 tentativi" on the first click)', () => {
    // The worker sends the chunker's error as a plain Error with its name (audioPort).
    const workerError = Object.assign(new Error('Formato non riconosciuto: il contenuto non è audio MP3 né AAC in M4A/MP4'), { name: 'UnsupportedFormatError' });
    const payload = failurePayload(workerError, null, { index: 0, id: 'f1' });
    render(<RunOutcomeBanner outcome={stopped({ error: payload.error, errorDetail: payload.error_detail })} actions={actions()} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Audio non leggibile');
    const text = screen.getByTestId('run-outcome-banner').textContent ?? '';
    expect(text).not.toMatch(/tentativi|blocco/);
    onlyLink('Rimuovilo dalla coda');
  });

  // Regression: an interrupted M4A recording (no moov) was titled "Formato audio non supportato" and
  // told to convert a file that no converter can read.
  it('names a damaged or incomplete recording among the unreadable audio, with the same way out', () => {
    const handlers = actions();
    const workerError = Object.assign(new Error('Nessuna traccia audio nel file'), { name: 'UnsupportedFormatError' });
    const payload = failurePayload(workerError, null, { index: 0, id: 'f1' });
    render(<RunOutcomeBanner outcome={stopped({ error: payload.error, errorDetail: payload.error_detail })} actions={handlers} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Audio non leggibile');
    const text = screen.getByTestId('run-outcome-banner').textContent ?? '';
    expect(text).toMatch(/incompleta o danneggiata/);
    expect(text).not.toMatch(/non supportato|tentativi|blocco/);
    fireEvent.click(onlyLink('Rimuovilo dalla coda'));
    expect(handlers.onRemove).toHaveBeenCalledWith('f1');
  });

  it('sends a full browser storage to Archiviazione from the sentence that names it', () => {
    const handlers = actions();
    render(<RunOutcomeBanner outcome={stopped({ error: 'Spazio del browser esaurito: libera spazio (o elimina sbobine vecchie) e riprendi.' })} actions={handlers} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Spazio del browser esaurito');
    expect(screen.getByTestId('run-outcome-banner').textContent).toContain('Libera spazio in Archiviazione, eliminando le sbobine');
    fireEvent.click(onlyLink('Archiviazione'));
    expect(handlers.onOpenStorage).toHaveBeenCalled();
  });

  it('gives the common failures their own title', () => {
    const { rerender } = render(<RunOutcomeBanner outcome={stopped({ error: 'processing_failed', errorDetail: 'NetworkError: connessione di rete non disponibile' })} actions={actions()} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Connessione persa');
    rerender(<RunOutcomeBanner outcome={stopped({ error: 'phase1_degenerate_output' })} actions={actions()} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Testo non valido da Gemini');
    rerender(<RunOutcomeBanner outcome={stopped({ error: 'bad_request_phase1' })} actions={actions()} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Richiesta rifiutata da Gemini');
  });

  it('closes on the X', () => {
    const handlers = actions();
    render(<RunOutcomeBanner outcome={stopped({ error: 'processing_failed' })} actions={handlers} canRevise />);
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi avviso' }));
    expect(handlers.onDismiss).toHaveBeenCalled();
  });

  it('prefers structured pauseCause, hasProgress and error codes even without matching errorDetail prose', () => {
    const handlers = actions();
    const { rerender } = render(
      <RunOutcomeBanner
        outcome={stopped({
          kind: 'paused',
          error: 'phase1_chunk_failed_2',
          errorDetail: 'custom detail without legacy marker',
          retryReason: 'circuit_breaker_paused',
          pauseCause: 'timeout',
          hasProgress: true,
        })}
        actions={handlers}
        canRevise
      />,
    );
    expect(screen.getByRole('heading').textContent).toBe('Sbobina in pausa: Gemini non risponde in tempo');
    expect(screen.getByTestId('run-outcome-banner').textContent).toContain('I blocchi già fatti sono salvati: riprova tra qualche minuto.');

    rerender(<RunOutcomeBanner outcome={stopped({ error: 'lost_file' })} actions={handlers} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('File audio non più leggibile');
    onlyLink('Rimuovilo dalla coda');

    rerender(<RunOutcomeBanner outcome={stopped({ error: 'storage_full' })} actions={handlers} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Spazio del browser esaurito');
    onlyLink('Archiviazione');

    rerender(<RunOutcomeBanner outcome={stopped({ error: 'file_mismatch', errorDetail: 'Audio diverso.' })} actions={handlers} canRevise />);
    expect(screen.getByRole('heading').textContent).toBe('Non è lo stesso file audio');
    expect(screen.getByTestId('run-outcome-banner').textContent).toContain('Audio diverso.');
    onlyLink('Rimuovilo dalla coda');
  });

  it('pairs each outcome kind with the matching mascot mood (reading warning, coffee pause, sober error)', () => {
    const handlers = actions();
    const { rerender } = render(
      <RunOutcomeBanner
        outcome={{ kind: 'warning', fileId: 'f1', fileName: 'Lezione 4', warnings: [] }}
        actions={handlers}
        canRevise
      />,
    );
    expect(screen.getByTestId('run-outcome-mascot').getAttribute('data-mood')).toBe('alert-warning');

    rerender(<RunOutcomeBanner outcome={stopped({ kind: 'paused', error: 'quota_daily_limit_phase1' })} actions={handlers} canRevise />);
    expect(screen.getByTestId('run-outcome-mascot').getAttribute('data-mood')).toBe('waiting');

    rerender(<RunOutcomeBanner outcome={stopped({ error: 'processing_failed', errorDetail: 'NetworkError: connessione di rete non disponibile' })} actions={handlers} canRevise />);
    expect(screen.getByTestId('run-outcome-mascot').getAttribute('data-mood')).toBe('waiting');

    rerender(<RunOutcomeBanner outcome={stopped({ error: 'lost_file' })} actions={handlers} canRevise />);
    expect(screen.getByTestId('run-outcome-mascot').getAttribute('data-mood')).toBe('alert-error');
  });
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SetupPage } from './SetupPage';
import { GEMINI_KEY_PATTERN } from '../utils';

const baseProps = {
  onSaved: vi.fn(),
  preferredModel: 'gemini-2.5-flash',
  fallbackKeys: [],

};

function setPywebview(api: Record<string, unknown> | undefined) {
  Object.defineProperty(window, 'pywebview', {
    value: api === undefined ? undefined : { api },
    writable: true,
    configurable: true,
  });
}

// The age and terms confirmation every first save needs.
function acceptTerms() {
  fireEvent.click(screen.getByRole('checkbox', { name: /Ho almeno 18 anni/ }));
}

beforeEach(() => setPywebview(undefined));
afterEach(() => setPywebview(undefined));

describe('SetupPage', () => {
  it('uses the shared page title, pill field, pill save action and sentence-case guide card', () => {
    const { container } = render(<SetupPage {...baseProps} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Dalle lezioni registrate alle sbobine' }).classList.contains('page-title')).toBe(true);
    expect(screen.getByRole('heading', { level: 2, name: 'Configura la tua API Key' }).classList.contains('dashboard-section-title')).toBe(true);
    const input = screen.getByLabelText('Chiave API Gemini');
    expect(input.classList.contains('is-settings-input')).toBe(true);
    expect(screen.getByRole('button', { name: 'Salva e inizia' }).classList.contains('settings-pill-button')).toBe(true);
    const guide = screen.getByRole('region', { name: 'Come ottenere la chiave in 1 minuto' });
    expect(guide.classList.contains('setup-guide')).toBe(true);
    expect(guide.querySelectorAll('li')).toHaveLength(3);
    expect(container.querySelector('.uppercase, .rounded-xl')).toBeNull();
    fireEvent.change(input, { target: { value: 'bad-key' } });
    expect(input.classList.contains('is-warning')).toBe(true);
    fireEvent.change(input, { target: { value: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' } });
    expect(input.classList.contains('is-valid')).toBe(true);
  });

  it('greets with the dashboard mascot: wave on arrival, cocktail toast on click', () => {
    render(<SetupPage {...baseProps} />);
    const mascot = screen.getByRole('button', { name: 'Saluta El Sbobinator' });
    expect(mascot.classList.contains('is-home')).toBe(true);
    fireEvent.click(mascot);
    expect(mascot.classList.contains('is-toasting')).toBe(true);
  });

  it('shows "Configura la tua API Key"', () => {
    render(<SetupPage {...baseProps} />);
    expect(screen.getByText('Configura la tua API Key')).toBeTruthy();
  });

  it('says what the app does before asking for the key, the text a new visitor and a search engine read', () => {
    render(<SetupPage {...baseProps} />);
    const intro = screen.getByTestId('setup-intro').textContent ?? '';
    for (const fact of ['El Sbobinator', 'lezione', 'sbobina dettagliata e fedele all’audio', 'capitoli', 'chiave API', 'progetto Google']) {
      expect(intro).toContain(fact);
    }
    // Before the field, a word on what the key it asks for is.
    const explainer = screen.getByTestId('setup-key-explainer').textContent ?? '';
    expect(explainer).toContain('codice personale');
    expect(explainer).toContain('progetto Google');
    // The app is free, the key is not promised as free: Gemini's terms ask for paid services in
    // the EEA, Switzerland and the UK, and the key's plan is its owner's.
    for (const text of [intro, explainer]) expect(text).not.toMatch(/chiave[^.]*gratuit|gratis|quota gratuita/i);
    // The intro comes before the key section in the page.
    const keySection = screen.getByRole('region', { name: 'Configura la tua API Key' });
    expect(screen.getByTestId('setup-intro').compareDocumentPosition(keySection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(keySection.contains(screen.getByLabelText('Chiave API Gemini'))).toBe(true);
  });

  it('masks input by default with obscured-text', () => {
    render(<SetupPage {...baseProps} />);
    const input = screen.getByPlaceholderText(/Incolla qui la tua API Key/);
    expect(input.classList.contains('obscured-text')).toBe(true);
    expect(input.getAttribute('data-masked')).toBe('true');
  });

  it('toggles input visibility on eye button click', () => {
    render(<SetupPage {...baseProps} />);
    const input = screen.getByPlaceholderText(/Incolla qui la tua API Key/) as HTMLInputElement;
    expect(input.classList.contains('obscured-text')).toBe(true);
    expect(input.getAttribute('data-masked')).toBe('true');
    fireEvent.click(screen.getByLabelText('Mostra chiave'));
    expect(input.classList.contains('obscured-text')).toBe(false);
    expect(input.getAttribute('data-masked')).toBe('false');
    fireEvent.click(screen.getByLabelText('Nascondi chiave'));
    expect(input.classList.contains('obscured-text')).toBe(true);
    expect(input.getAttribute('data-masked')).toBe('true');
  });

  it('draws the eye as the key field in Impostazioni: round, reachable with Tab', () => {
    render(<SetupPage {...baseProps} />);
    const input = screen.getByLabelText('Chiave API Gemini');
    expect(input.getAttribute('placeholder')).toBe('Incolla qui la tua API Key (AIzaSy… o AQ.…)');
    const eye = screen.getByRole('button', { name: 'Mostra chiave' });
    expect(eye.hasAttribute('tabindex')).toBe(false);
    expect(eye.getAttribute('title')).toBe('Mostra chiave');
    for (const token of ['w-9', 'h-9', 'rounded-full', 'hover:bg-[var(--bg-hover)]']) expect(eye.className).toContain(token);
    expect(eye.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('keeps the eye inside the key field right padding, clear of the typed key', () => {
    render(<SetupPage {...baseProps} />);
    const input = screen.getByLabelText('Chiave API Gemini');
    const eye = screen.getByRole('button', { name: 'Mostra chiave' });
    // The field's padding comes from unlayered rules in index.css, which beat Tailwind's layered
    // utilities: a pr-* class on the input would be dead, so the stylesheet is the contract.
    expect(input.className).not.toMatch(/(?:^|\s)pr-/);
    const css = readFileSync(resolve(import.meta.dirname, '../index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (selector: string) =>
      css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
    const rem = (value: string | undefined) => Number(value?.match(/^([\d.]+)rem$/)?.[1]) * 16;
    const paddingRight = (block: string) =>
      block.match(/padding-right:\s*([^;]+);/)?.[1].trim() ?? block.match(/padding:\s*([^;]+);/)?.[1].trim().split(/\s+/)[1];
    const padding = rem(paddingRight(rule('.app-input.is-settings-input.setup-key-input')) ?? paddingRight(rule('.app-input.is-settings-input')));
    expect(padding).toBeGreaterThan(0);
    // Tailwind spacing is 0.25rem (4px) a step: right-1 + w-9 = 4 + 36 px from the field's edge.
    const step = (prefix: string) => Number(eye.className.match(new RegExp(`(?:^|\\s)${prefix}-([\\d.]+)(?:\\s|$)`))?.[1]) * 4;
    expect(step('right') + step('w')).toBeLessThanOrEqual(padding);
  });

  it('names every key prefix the format check accepts, in the placeholder and in the invalid-format hint', () => {
    // Both prefixes are real keys: AIzaSy is the classic AI Studio key, AQ. the newer one.
    const accepted = [
      { prefix: 'AIzaSy', key: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' },
      { prefix: 'AQ.', key: 'AQ.abcdefghijklmnopqrstuvwxyz012345' },
    ];
    render(<SetupPage {...baseProps} />);
    const input = screen.getByLabelText('Chiave API Gemini');
    fireEvent.change(input, { target: { value: 'bad-key' } });
    const hint = screen.getByText(/Formato non valido/).textContent ?? '';
    for (const { prefix, key } of accepted) {
      expect(GEMINI_KEY_PATTERN.test(key)).toBe(true);
      expect(input.getAttribute('placeholder')).toContain(`${prefix}…`);
      expect(hint).toContain(`${prefix}…`);
    }
  });

  it('shows valid format hint for a valid AIzaSy key', () => {
    render(<SetupPage {...baseProps} />);
    fireEvent.change(screen.getByPlaceholderText(/Incolla qui la tua API Key/), {
      target: { value: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' },
    });
    expect(screen.getByText(/Formato valido/)).toBeTruthy();
  });

  it('shows invalid format warning for a bad key', () => {
    render(<SetupPage {...baseProps} />);
    fireEvent.change(screen.getByPlaceholderText(/Incolla qui la tua API Key/), {
      target: { value: 'bad-key' },
    });
    expect(screen.getByText(/Formato non valido/)).toBeTruthy();
  });

  it('wraps the format hint instead of cutting it, so a phone still shows both key prefixes', () => {
    render(<SetupPage {...baseProps} />);
    fireEvent.change(screen.getByLabelText('Chiave API Gemini'), { target: { value: 'bad-key' } });
    const text = screen.getByTestId('setup-key-status-text');
    expect(text.textContent).toBe('Formato non valido — le chiavi iniziano con AIzaSy… o AQ.…');
    expect(text.className).not.toMatch(/\btruncate\b/);
  });

  it('names the confirmation in the guide step that ends on Salva e inizia', () => {
    render(<SetupPage {...baseProps} />);
    const step = screen.getByText(/Incollala nel campo qui sopra/);
    expect(step.textContent).toBe('Incollala nel campo qui sopra, spunta la conferma e premi Salva e inizia');
  });

  it('Save button is disabled when key is empty', () => {
    render(<SetupPage {...baseProps} />);
    const btn = screen.getAllByText('Salva e inizia').find(
      el => el.closest('button') !== null,
    )?.closest('button') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.disabled).toBe(true);
  });

  it('shows error when bridge is unavailable on save', async () => {
    render(<SetupPage {...baseProps} />);
    fireEvent.change(screen.getByPlaceholderText(/Incolla qui la tua API Key/), {
      target: { value: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' },
    });
    acceptTerms();
    const saveBtn = screen.getAllByText('Salva e inizia').find(
      el => el.closest('button') !== null,
    )?.closest('button') as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(saveBtn);
    });
    await vi.waitFor(() =>
      expect(screen.getByText(/Salvataggio non disponibile/)).toBeTruthy(),
    );
  });

  it('calls open_url when AI Studio link is clicked', () => {
    const openUrl = vi.fn();
    setPywebview({ open_url: openUrl });
    render(<SetupPage {...baseProps} />);
    fireEvent.click(screen.getByText('aistudio.google.com/apikey'));
    expect(openUrl).toHaveBeenCalledWith('https://aistudio.google.com/apikey');
  });

  it('shows error when save_settings returns {ok:false}', async () => {
    const mockSave = vi.fn().mockResolvedValue({ ok: false, error: 'quota esaurita' });
    setPywebview({ save_settings: mockSave });
    render(<SetupPage {...baseProps} />);
    fireEvent.change(screen.getByPlaceholderText(/Incolla qui la tua API Key/), {
      target: { value: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' },
    });
    acceptTerms();
    const saveBtn = screen.getAllByText('Salva e inizia').find(
      el => el.closest('button') !== null,
    )?.closest('button') as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(saveBtn);
    });
    await vi.waitFor(() =>
      expect(screen.getByText(/quota esaurita/)).toBeTruthy(),
    );
  });

  it('calls onSaved when save_settings succeeds', async () => {
    const onSaved = vi.fn();
    const mockSave = vi.fn().mockResolvedValue({ ok: true });
    setPywebview({ save_settings: mockSave });
    render(<SetupPage {...baseProps} onSaved={onSaved} />);
    fireEvent.change(screen.getByPlaceholderText(/Incolla qui la tua API Key/), {
      target: { value: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' },
    });
    acceptTerms();
    const saveBtn = screen.getAllByText('Salva e inizia').find(
      el => el.closest('button') !== null,
    )?.closest('button') as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(saveBtn);
    });
    await vi.waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith(
        'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345',
        'gemini-2.5-flash',
      ),
    );
  });

  it('Enter key on valid input triggers save', async () => {
    const mockSave = vi.fn().mockResolvedValue({ ok: true });
    setPywebview({ save_settings: mockSave });
    render(<SetupPage {...baseProps} />);
    const input = screen.getByPlaceholderText(/Incolla qui la tua API Key/);
    fireEvent.change(input, { target: { value: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' } });
    acceptTerms();
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    await vi.waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
  });

  it('Enter key on invalid input does NOT trigger save', async () => {
    const mockSave = vi.fn().mockResolvedValue({ ok: true });
    setPywebview({ save_settings: mockSave });
    render(<SetupPage {...baseProps} />);
    const input = screen.getByPlaceholderText(/Incolla qui la tua API Key/);
    fireEvent.change(input, { target: { value: 'bad-key' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await vi.waitFor(() => expect(mockSave).not.toHaveBeenCalled());
  });

  it('shows throw error when save_settings throws', async () => {
    const mockSave = vi.fn().mockRejectedValue(new Error('network error'));
    setPywebview({ save_settings: mockSave });
    render(<SetupPage {...baseProps} />);
    fireEvent.change(screen.getByPlaceholderText(/Incolla qui la tua API Key/), {
      target: { value: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' },
    });
    acceptTerms();
    const saveBtn = screen.getAllByText('Salva e inizia').find(
      el => el.closest('button') !== null,
    )?.closest('button') as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(saveBtn);
    });
    await vi.waitFor(() =>
      expect(screen.getByText(/network error/)).toBeTruthy(),
    );
  });

  it('finishes setup without remote verification even when the selected model is inaccessible', async () => {
    const onSaved = vi.fn();
    const save = vi.fn().mockResolvedValue({ ok: true });
    const verify = vi.fn().mockRejectedValue(new Error('404 NOT_FOUND'));
    const validate = vi.fn().mockResolvedValue({ ok: true, result: { ok: false, checks: [] } });
    setPywebview({ save_settings: save, verify_model_access: verify });
    render(<SetupPage {...baseProps} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText('Chiave API Gemini'), { target: { value: 'AQ.abcdefghijklmnopqrstuvwxyz012345' } });
    acceptTerms();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Salva e inizia' })); });
    expect(save).toHaveBeenCalledExactlyOnceWith('AQ.abcdefghijklmnopqrstuvwxyz012345', [], 'gemini-2.5-flash');
    expect(onSaved).toHaveBeenCalledExactlyOnceWith('AQ.abcdefghijklmnopqrstuvwxyz012345', 'gemini-2.5-flash');
    expect(verify).not.toHaveBeenCalled();
    expect(validate).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Accesso ai modelli' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continua' })).toBeNull();
  });

  it('keeps a failed save in setup and clears the compact error when the key is edited', async () => {
    const onSaved = vi.fn();
    setPywebview({ save_settings: vi.fn().mockResolvedValue({ ok: false, error: 'Disco non disponibile' }) });
    render(<SetupPage {...baseProps} onSaved={onSaved} />);
    const input = screen.getByLabelText('Chiave API Gemini');
    fireEvent.change(input, { target: { value: 'AQ.abcdefghijklmnopqrstuvwxyz012345' } });
    acceptTerms();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Salva e inizia' })); });
    expect(screen.getByRole('alert').textContent).toContain('Disco non disponibile');
    expect(screen.getByRole('img', { name: 'El Sbobinator' }).classList.contains('mascot-mood-alert-error')).toBe(true);
    expect(screen.queryByText(/Formato valido/)).toBeNull();
    expect(onSaved).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'AQ.abcdefghijklmnopqrstuvwxyz012346' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('img', { name: 'El Sbobinator' }).classList.contains('mascot-mood-alert-error')).toBe(false);
    expect(screen.getByText(/Formato valido/)).toBeTruthy();
  });
  it('saves only once the user confirms age and terms, by button or by Enter', async () => {
    const mockSave = vi.fn().mockResolvedValue({ ok: true });
    setPywebview({ save_settings: mockSave });
    render(<SetupPage {...baseProps} />);
    const input = screen.getByLabelText('Chiave API Gemini');
    fireEvent.change(input, { target: { value: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' } });
    const save = screen.getByRole('button', { name: 'Salva e inizia' }) as HTMLButtonElement;
    const box = screen.getByRole('checkbox', { name: /Ho almeno 18 anni/ }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(save.disabled).toBe(true);
    // Short enough for the truncated status line on a 320 px phone.
    expect(screen.getByText('Formato valido — spunta la conferma')).toBeTruthy();
    // The disabled button says why: its description is the status line.
    const status = document.getElementById(save.getAttribute('aria-describedby') ?? '');
    expect(status?.textContent).toBe('Formato valido — spunta la conferma');
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    expect(mockSave).not.toHaveBeenCalled();

    fireEvent.click(box);
    expect(save.disabled).toBe(false);
    expect(screen.getByText('Formato valido — premi Salva per continuare')).toBeTruthy();
    expect(document.getElementById(save.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Formato valido — premi Salva per continuare');
    // Unticked again, the save is off again.
    fireEvent.click(box);
    expect(save.disabled).toBe(true);
    fireEvent.click(box);
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    await vi.waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
  });

  it('links the confirmation to the terms on the privacy page, in a new tab', () => {
    render(<SetupPage {...baseProps} />);
    const check = screen.getByTestId('setup-terms-check');
    expect(check.textContent).toContain('Ho almeno 18 anni e accetto le condizioni d’uso, comprese quelle di Google per la mia chiave.');
    const link = screen.getByRole('link', { name: 'condizioni d’uso' });
    expect(link.getAttribute('href')).toBe('/privacy#condizioni');
    expect(link.getAttribute('target')).toBe('_blank');
    // The box sits in the key section, before the save happens.
    expect(screen.getByRole('region', { name: 'Configura la tua API Key' }).contains(check)).toBe(true);
    // ...and before the field and the button it unlocks, in reading and Tab order.
    const following = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(check.compareDocumentPosition(screen.getByLabelText('Chiave API Gemini')) & following).toBe(following);
    expect(check.compareDocumentPosition(screen.getByRole('button', { name: 'Salva e inizia' })) & following).toBe(following);
  });

  it('describes the save button with the status line only while that line is shown', () => {
    render(<SetupPage {...baseProps} />);
    const save = screen.getByRole('button', { name: 'Salva e inizia' });
    expect(save.hasAttribute('aria-describedby')).toBe(false);
    fireEvent.change(screen.getByLabelText('Chiave API Gemini'), { target: { value: 'bad-key' } });
    expect(document.getElementById(save.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Formato non valido — le chiavi iniziano con AIzaSy… o AQ.…');
  });
});

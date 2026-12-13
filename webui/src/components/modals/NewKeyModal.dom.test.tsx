import { render, screen, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CAPABILITIES, setHostCapabilities } from '../../hostCapabilities';
import { NewKeyModal } from './NewKeyModal';

function setPywebview(api: Record<string, unknown> | undefined) {
  Object.defineProperty(window, 'pywebview', {
    value: api === undefined ? undefined : { api },
    writable: true,
    configurable: true,
  });
}

beforeEach(() => setPywebview(undefined));
afterEach(() => setPywebview(undefined));

describe('NewKeyModal', () => {
  it('renders nothing when isOpen is false', () => {
    render(<NewKeyModal isOpen={false} onClose={vi.fn()} />);
    expect(screen.queryByText('Esaurimento quota')).toBeNull();
  });

  it('shows modal content when isOpen is true', () => {
    render(<NewKeyModal isOpen onClose={vi.fn()} />);
    expect(screen.getByText('Esaurimento quota')).toBeTruthy();
    expect(screen.getByPlaceholderText('Incolla qui la nuova API Key...')).toBeTruthy();
  });

  it('shows the waiting mascot (coffee pause) while the quota is exhausted', () => {
    render(<NewKeyModal isOpen onClose={vi.fn()} />);
    const svg = screen.getByTestId('new-key-mascot').querySelector('.mascot-svg')!;
    expect(svg.classList.contains('mascot-mood-waiting')).toBe(true);
  });

  it('shows initial hint text when input is empty', () => {
    render(<NewKeyModal isOpen onClose={vi.fn()} />);
    expect(screen.getByText('Inserisci una chiave Gemini valida per continuare.')).toBeTruthy();
  });

  it('shows valid format message for valid key', () => {
    render(<NewKeyModal isOpen onClose={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('Incolla qui la nuova API Key...'), {
      target: { value: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' },
    });
    expect(screen.getByText('Formato chiave valido.')).toBeTruthy();
  });

  it('shows invalid format message for bad key', () => {
    render(<NewKeyModal isOpen onClose={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('Incolla qui la nuova API Key...'), {
      target: { value: 'bad-key' },
    });
    expect(screen.getByText(/La chiave non sembra valida/)).toBeTruthy();
  });

  it('Continua button is disabled when key is invalid', () => {
    render(<NewKeyModal isOpen onClose={vi.fn()} />);
    const btn = screen.getByText('Continua').closest('button') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('calls onClose and answer_new_key(null) when Sospendi elaborazione is clicked', () => {
    const onClose = vi.fn();
    const answerNewKey = vi.fn();
    setPywebview({ answer_new_key: answerNewKey });
    render(<NewKeyModal isOpen onClose={onClose} />);
    fireEvent.click(screen.getByText('Sospendi elaborazione'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(answerNewKey).toHaveBeenCalledWith(null);
  });

  it('shows clear quota exhausted message and direct input on open', () => {
    render(<NewKeyModal isOpen onClose={vi.fn()} />);
    expect(screen.getByText(/Tutte le chiavi API configurate hanno esaurito la quota/)).toBeTruthy();
    expect(screen.getByPlaceholderText('Incolla qui la nuova API Key...')).toBeTruthy();
  });

  it('calls answer_new_key with key and onClose when valid key is submitted', () => {
    const onClose = vi.fn();
    const answerNewKey = vi.fn();
    setPywebview({ answer_new_key: answerNewKey });
    render(<NewKeyModal isOpen onClose={onClose} />);
    fireEvent.change(screen.getByPlaceholderText('Incolla qui la nuova API Key...'), {
      target: { value: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' },
    });
    fireEvent.click(screen.getByText('Continua'));
    expect(answerNewKey).toHaveBeenCalledWith('AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when X button is clicked', () => {
    const onClose = vi.fn();
    render(<NewKeyModal isOpen onClose={onClose} />);
    fireEvent.click(screen.getByLabelText('Chiudi finestra'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close when backdrop overlay is clicked', () => {
    const onClose = vi.fn();
    const { container } = render(<NewKeyModal isOpen onClose={onClose} />);
    const backdrop = container.querySelector('.modal-overlay') as HTMLElement;
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on Escape key press', () => {
    const onClose = vi.fn();
    render(<NewKeyModal isOpen onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // Regression: the prompt had no Tab trap of its own, so Tab past "Continua" reached the page
  // behind, and the input's autoFocus hid the control to return to on close.
  it('keeps Tab inside the prompt and gives the focus back to the control it came from', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    try {
      opener.focus();
      const { rerender } = render(<NewKeyModal isOpen onClose={vi.fn()} />);
      const input = screen.getByPlaceholderText('Incolla qui la nuova API Key...');
      expect(document.activeElement).toBe(input);

      fireEvent.change(input, { target: { value: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' } });
      const close = screen.getByLabelText('Chiudi finestra');
      const proceed = screen.getByRole('button', { name: 'Continua' });
      proceed.focus();
      expect(fireEvent.keyDown(proceed, { key: 'Tab' })).toBe(false);
      expect(document.activeElement).toBe(close);
      expect(fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })).toBe(false);
      expect(document.activeElement).toBe(proceed);

      rerender(<NewKeyModal isOpen={false} onClose={vi.fn()} />);
      expect(document.activeElement).toBe(opener);
    } finally {
      opener.remove();
    }
  });

  // Regression: Impostazioni also closes on a window-level Escape, so one Escape on the prompt
  // shown above it closed both.
  it('takes Escape for itself, leaving the dialog beneath open', () => {
    const onClose = vi.fn();
    const beneath = vi.fn();
    window.addEventListener('keydown', beneath);
    try {
      render(<NewKeyModal isOpen onClose={onClose} />);
      fireEvent.keyDown(screen.getByPlaceholderText('Incolla qui la nuova API Key...'), { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(beneath).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', beneath);
    }
  });

  it('resets input when modal reopens', () => {
    const { rerender } = render(<NewKeyModal isOpen onClose={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('Incolla qui la nuova API Key...'), {
      target: { value: 'some-key' },
    });
    rerender(<NewKeyModal isOpen={false} onClose={vi.fn()} />);
    rerender(<NewKeyModal isOpen onClose={vi.fn()} />);
    expect((screen.getByPlaceholderText('Incolla qui la nuova API Key...') as HTMLInputElement).value).toBe('');
  });

  it('on the web says progress stays in the browser and the key is for this run only', () => {
    try {
      render(<NewKeyModal isOpen onClose={vi.fn()} />);
      expect(screen.getByText(/salvato in questo browser/)).toBeTruthy();
      expect(screen.getByText(/Vale solo per questa elaborazione: non viene salvata nelle impostazioni/)).toBeTruthy();
      expect(screen.queryByText(/su disco/)).toBeNull();
      expect(screen.getByText('Sospendi elaborazione').getAttribute('title')).toContain('in questo browser');
    } finally {
      setHostCapabilities(DEFAULT_CAPABILITIES);
    }
  });

});

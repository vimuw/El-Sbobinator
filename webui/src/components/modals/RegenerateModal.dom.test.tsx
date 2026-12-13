import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RegenerateModal } from './RegenerateModal';

describe('RegenerateModal', () => {
  it('renders nothing when prompt is null', () => {
    render(<RegenerateModal prompt={null} onAnswer={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.queryByText('Versione già pronta')).toBeNull();
  });

  it('shows "Versione già pronta" title for completed mode', () => {
    render(
      <RegenerateModal
        prompt={{ filename: 'lezione.mp3', mode: 'completed' }}
        onAnswer={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByText('Versione già pronta')).toBeTruthy();
    expect(screen.getByText(/lezione\.mp3/)).toBeTruthy();
  });

  it('shows "Ripresa disponibile" title for resume mode', () => {
    render(
      <RegenerateModal
        prompt={{ filename: 'lezione.mp3', mode: 'resume' }}
        onAnswer={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByText('Ripresa disponibile')).toBeTruthy();
  });

  it('shows the reading warning mascot for a ready version and the coffee pause for a resume', () => {
    const moodOf = () => screen.getByTestId('regenerate-modal-mascot').querySelector('.mascot-svg')!.classList;
    const { unmount } = render(
      <RegenerateModal prompt={{ filename: 'x.mp3', mode: 'completed' }} onAnswer={vi.fn()} onDismiss={vi.fn()} />,
    );
    expect(moodOf().contains('mascot-mood-alert-warning')).toBe(true);
    unmount();

    render(<RegenerateModal prompt={{ filename: 'x.mp3', mode: 'resume' }} onAnswer={vi.fn()} onDismiss={vi.fn()} />);
    expect(moodOf().contains('mascot-mood-waiting')).toBe(true);
  });

  it('calls onAnswer(false) for "Usa versione pronta" button in completed mode', () => {
    const onAnswer = vi.fn();
    render(
      <RegenerateModal
        prompt={{ filename: 'x.mp3', mode: 'completed' }}
        onAnswer={onAnswer}
        onDismiss={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText('Usa versione pronta'));
    expect(onAnswer).toHaveBeenCalledWith(false);
  });

  it('calls onAnswer(true) for "Rigenera da zero" button', () => {
    const onAnswer = vi.fn();
    render(
      <RegenerateModal
        prompt={{ filename: 'x.mp3', mode: 'completed' }}
        onAnswer={onAnswer}
        onDismiss={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText('Rigenera da zero'));
    expect(onAnswer).toHaveBeenCalledWith(true);
  });

  it('calls onAnswer(false) for "Riprendi" in resume mode', () => {
    const onAnswer = vi.fn();
    render(
      <RegenerateModal
        prompt={{ filename: 'x.mp3', mode: 'resume' }}
        onAnswer={onAnswer}
        onDismiss={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText('Riprendi'));
    expect(onAnswer).toHaveBeenCalledWith(false);
  });

  // Regression: the prompt had no Tab trap of its own, so Tab past its last button reached the
  // page behind, and closing it left the focus nowhere.
  it('keeps Tab inside the prompt and gives the focus back to the control it came from', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    try {
      opener.focus();
      const prompt = { filename: 'x.mp3', mode: 'completed' as const };
      const { rerender } = render(<RegenerateModal prompt={prompt} onAnswer={vi.fn()} onDismiss={vi.fn()} />);
      expect(document.activeElement).toBe(screen.getByRole('alertdialog'));

      const close = screen.getByLabelText('Chiudi finestra');
      const regenerate = screen.getByRole('button', { name: 'Rigenera da zero' });
      regenerate.focus();
      expect(fireEvent.keyDown(regenerate, { key: 'Tab' })).toBe(false);
      expect(document.activeElement).toBe(close);
      expect(fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })).toBe(false);
      expect(document.activeElement).toBe(regenerate);

      rerender(<RegenerateModal prompt={null} onAnswer={vi.fn()} onDismiss={vi.fn()} />);
      expect(document.activeElement).toBe(opener);
    } finally {
      opener.remove();
    }
  });

  // Regression: Impostazioni also closes on a window-level Escape, so one Escape on the prompt
  // shown above it closed both.
  it('takes Escape for itself, leaving the dialog beneath open', () => {
    const onDismiss = vi.fn();
    const beneath = vi.fn();
    window.addEventListener('keydown', beneath);
    try {
      render(<RegenerateModal prompt={{ filename: 'x.mp3', mode: 'resume' }} onAnswer={vi.fn()} onDismiss={onDismiss} />);
      fireEvent.keyDown(screen.getByRole('button', { name: 'Riprendi' }), { key: 'Escape' });
      expect(onDismiss).toHaveBeenCalledTimes(1);
      expect(beneath).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', beneath);
    }
  });

  it('calls onDismiss when X button is clicked', () => {
    const onDismiss = vi.fn();
    render(
      <RegenerateModal
        prompt={{ filename: 'x.mp3', mode: 'completed' }}
        onAnswer={vi.fn()}
        onDismiss={onDismiss}
      />,
    );
    fireEvent.click(screen.getByLabelText('Chiudi finestra'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

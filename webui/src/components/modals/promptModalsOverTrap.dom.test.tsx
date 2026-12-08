import { useRef } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { AddSessionsToFolderModal } from '../archive/AddSessionsToFolderModal';
import { DuplicateFileModal } from './DuplicateFileModal';
import { NewKeyModal } from './NewKeyModal';
import { RegenerateModal } from './RegenerateModal';

/** Stands in for Impostazioni: a trapped dialog that App renders after the prompt modals. */
function TrappedSettings() {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocusTrap(ref, true, { autoFocus: false });
  return (
    <div ref={ref} role="dialog" aria-modal="true" aria-label="Impostazioni" tabIndex={-1}>
      <button>Impostazioni primo</button>
      <button>Impostazioni ultimo</button>
    </div>
  );
}

/** Fires Tab like a browser: returns whether a handler took the key (prevented its default move). */
function pressTab(target: Element, shiftKey = false): boolean {
  return !fireEvent.keyDown(target, { key: 'Tab', shiftKey });
}

/**
 * Tabbing from each control must stay with the prompt, not be pulled into Impostazioni behind it:
 * the key is left to the browser (the focus stays put here) or the prompt's own trap wraps it.
 */
function expectTabStaysIn(prompt: HTMLElement, controls: HTMLElement[]) {
  for (const control of controls) {
    for (const shiftKey of [false, true]) {
      control.focus();
      pressTab(control, shiftKey);
      expect(prompt.contains(document.activeElement)).toBe(true);
    }
  }
}

describe('prompt modals over a trapped dialog (App renders them first, shows them on top)', () => {
  it('leaves Tab in the quota prompt: the key field, Sospendi elaborazione and Continua stay reachable', () => {
    render(
      <>
        <NewKeyModal isOpen onClose={vi.fn()} />
        <TrappedSettings />
      </>,
    );
    const prompt = screen.getByRole('alertdialog', { name: 'Esaurimento quota' });
    expect(prompt.getAttribute('aria-modal')).toBe('true');

    const keyField = within(prompt).getByPlaceholderText('Incolla qui la nuova API Key...');
    fireEvent.change(keyField, { target: { value: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345' } });
    expectTabStaysIn(prompt, [
      keyField,
      within(prompt).getByRole('button', { name: 'Sospendi elaborazione' }),
      within(prompt).getByRole('button', { name: 'Continua' }),
    ]);
  });

  it('leaves Tab in the regenerate prompt', () => {
    render(
      <>
        <RegenerateModal prompt={{ filename: 'lezione.mp3', mode: 'resume' }} onAnswer={vi.fn()} onDismiss={vi.fn()} />
        <TrappedSettings />
      </>,
    );
    const prompt = screen.getByRole('alertdialog', { name: 'Ripresa disponibile' });
    expect(prompt.getAttribute('aria-modal')).toBe('true');
    expectTabStaysIn(prompt, [
      within(prompt).getByRole('button', { name: 'Riprendi' }),
      within(prompt).getByRole('button', { name: 'Ricomincia da zero' }),
    ]);
  });

  it('leaves Tab in the duplicate-file prompt', () => {
    render(
      <>
        <DuplicateFileModal prompt={{ kind: 'in-queue', filenames: ['lezione.mp3'] }} onDismiss={vi.fn()} onAddAgain={vi.fn()} />
        <TrappedSettings />
      </>,
    );
    const prompt = screen.getByRole('dialog', { name: '1 file già in coda' });
    expect(prompt.getAttribute('aria-modal')).toBe('true');
    expectTabStaysIn(prompt, [within(prompt).getByRole('button', { name: 'Chiudi' })]);
  });

  it('gives the add-lessons picker dialog semantics too', () => {
    render(
      <AddSessionsToFolderModal
        folder={{ id: 'f1', name: 'Cardiologia', color: '', session_dirs: [] }}
        availableSessions={[]}
        onClose={vi.fn()}
        onAdd={vi.fn()}
      />,
    );
    const picker = screen.getByRole('dialog', { name: 'Aggiungi lezioni a Cardiologia' });
    expect(picker.getAttribute('aria-modal')).toBe('true');
  });
});

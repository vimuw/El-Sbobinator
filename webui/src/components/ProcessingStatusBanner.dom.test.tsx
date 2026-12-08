import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProcessingStatusBanner, SLOW_BLOCK_SECS } from './ProcessingStatusBanner';

describe('ProcessingStatusBanner', () => {
  it('shows the active revision section instead of 0/x', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="Fase 2/2: revisione"
        currentModel="gemini-3.6-flash"
        activeProgress={86}
        workDone={{ chunks: 8, macro: 0 }}
        workTotals={{ chunks: 11, macro: 11 }}
        currentFileIndex={0}
        currentBatchTotal={1}
        currentFileName="FISIOLOGIA 2, LEZIONE 5.mp3"
        startedAt={Date.now() - 90_000}
      />,
    );

    expect(screen.getByTestId('progress-percent').textContent).toBe('86%');
    expect(screen.queryByTestId('progress-caption')).toBeNull();
    expect(screen.getByText('Sezione 1 di 11')).toBeTruthy();
    expect(screen.queryByText(/ETA/i)).toBeNull();
  });

  it('renders explanatory tooltips for each step', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="Fase 1/2: trascrizione (chunk 2/6)"
        currentModel="gemini-3.6-flash"
        activeProgress={34}
        workDone={{ chunks: 1, macro: 0 }}
        workTotals={{ chunks: 6, macro: 3 }}
        currentFileIndex={0}
        currentBatchTotal={1}
        currentFileName="lesson.mp3"
      />,
    );

    // Cutting the audio is too short for a step of its own.
    expect(screen.queryByText(/Normalizza l'audio/i)).toBeNull();
    expect(screen.getByText(/Invia i blocchi audio a Gemini/i)).toBeTruthy();
    expect(screen.getByText(/Elimina ripetizioni e sovrapposizioni/i)).toBeTruthy();
  });

  it('shows file counter chip when currentBatchTotal > 1', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="Fase 1/2: trascrizione (chunk 1/3)"
        currentModel="gemini-2.5-flash"
        activeProgress={20}
        workDone={{ chunks: 0, macro: 0 }}
        workTotals={{ chunks: 3, macro: 3 }}
        currentFileIndex={1}
        currentBatchTotal={3}
        currentFileName="lesson.mp3"
        startedAt={Date.now() - 30_000}
      />,
    );
    expect(screen.getByText('File 2 di 3')).toBeTruthy();
  });

  it('lists the block counter with the run details, not beside the file name', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="Fase 1/2: trascrizione (chunk 3/12)"
        currentModel="gemini-2.5-flash"
        activeProgress={20}
        workDone={{ chunks: 2, macro: 0 }}
        workTotals={{ chunks: 12, macro: 0 }}
        currentFileIndex={0}
        currentBatchTotal={5}
        currentFileName="Fisiologia II Lezione 3 pt 2.m4a"
        startedAt={Date.now() - 30_000}
      />,
    );
    expect(screen.getByTestId('processing-file-name').textContent).toBe('Fisiologia II Lezione 3 pt 2.m4a');
    const meta = screen.getByTestId('processing-meta').textContent ?? '';
    expect(meta).toMatch(/^File 1 di 5Blocco 3 di 122\.5-flash/);
  });

  it('fills the transcription segment as chunks complete', () => {
    const props = {
      appState: 'processing' as const,
      currentPhase: 'Fase 1/2: trascrizione (chunk 5/10)',
      currentModel: 'gemini-2.5-flash',
      workTotals: { chunks: 10, macro: 0 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
    };
    const { rerender } = render(<ProcessingStatusBanner {...props} activeProgress={5} workDone={{ chunks: 0, macro: 0 }} />);
    const segment = screen.getByTestId('phase-segment-trascrizione');
    expect(segment.getAttribute('data-state')).toBe('active');
    rerender(<ProcessingStatusBanner {...props} activeProgress={31} workDone={{ chunks: 4, macro: 0 }} />);
    return waitFor(() => {
      const fill = segment.firstElementChild as HTMLElement;
      const match = fill.style.transform.match(/scaleX\(([\d.e-]+)\)/);
      const pct = fill.style.transform === 'none' ? 100 : (match ? parseFloat(match[1]) * 100 : 0);
      expect(pct).toBeGreaterThan(20);
    });
  });

  describe('percent hero with concrete progress caption', () => {
    // A 2h 10m lecture in 10 chunks of 15 min that overlap by one minute, revised in 6 sections.
    const props = {
      appState: 'processing' as const,
      currentModel: 'gemini-3.6-flash',
      workTotals: { chunks: 10, macro: 6, audioSec: 7800 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
      currentFileName: 'Fisiologia L5.mp3',
    };
    const percent = () => screen.getByTestId('progress-percent').textContent;
    const caption = () => screen.queryByTestId('progress-caption')?.textContent;
    const fill = (key: string) => {
      const transform = (screen.getByTestId(`phase-segment-${key}`).firstElementChild as HTMLElement).style.transform;
      if (transform === 'none') return 100;
      const match = transform.match(/scaleX\(([\d.e-]+)\)/);
      return match ? parseFloat(match[1]) * 100 : 0;
    };

    it('shows the overall percent and transcribed minutes in the details row, and fills the bar by minutes', async () => {
      render(<ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 4/10)" activeProgress={24} workDone={{ chunks: 3, macro: 0, audioSec: 2580 }} />);
      expect(percent()).toBe('24%');
      expect(caption()).toBeUndefined();
      expect(screen.getByText('43 min / 2h 10m')).toBeTruthy();
      expect(screen.queryByText('Blocco 4 di 10')).toBeNull();
      expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toBe('24% — 43 min su 2h 10m trascritti');
      await waitFor(() => expect(fill('trascrizione')).toBeCloseTo(2580 / 7800 * 100, 0));
    });

    it('stays true through a server error: percent and minutes wait, never moving back', () => {
      const { rerender } = render(<ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 4/10)" activeProgress={24} workDone={{ chunks: 3, macro: 0, audioSec: 2580 }} />);
      rerender(<ProcessingStatusBanner {...props} currentPhase="Server Gemini occupato (503). Nuovo tentativo tra 30s" activeProgress={24} workDone={{ chunks: 3, macro: 0, audioSec: 2580 }} />);
      expect(percent()).toBe('24%');
      expect(screen.getByText('43 min / 2h 10m')).toBeTruthy();
      expect(screen.getByText('Server Gemini sovraccarico')).toBeTruthy();
    });

    it('lists the active section once in the details row during revision, and fills the revision segment by completed sections', async () => {
      render(<ProcessingStatusBanner {...props} currentPhase="Fase 2/2: revisione (blocco 3/6)" activeProgress={78} workDone={{ chunks: 10, macro: 2, audioSec: 7800 }} />);
      expect(percent()).toBe('78%');
      expect(caption()).toBeUndefined();
      expect(screen.getByText('Sezione 3 di 6')).toBeTruthy();
      expect(screen.getByTestId('phase-segment-trascrizione').getAttribute('data-state')).toBe('done');
      await waitFor(() => expect(fill('revisione')).toBeCloseTo(2 / 6 * 100, 0));
    });

    it('ends at 100% with the whole lecture length', () => {
      render(<ProcessingStatusBanner {...props} currentPhase="__completed__" activeProgress={100} workDone={{ chunks: 10, macro: 6, audioSec: 7800 }} />);
      expect(percent()).toBe('100%');
      expect(caption()).toBe('2h 10m di lezione sbobinati');
    });

    it('keeps the caption empty while the file is prepared, without showing 0 min transcribed', () => {
      render(<ProcessingStatusBanner {...props} workTotals={{ chunks: 0, macro: 0 }} workDone={{ chunks: 0, macro: 0 }} currentPhase="Fase: divisione audio in blocchi" activeProgress={1} />);
      expect(screen.getByText('Divisione audio in blocchi')).toBeTruthy();
      expect(percent()).toBe('1%');
      expect(caption()).toBeUndefined();
      expect(screen.getByTestId('phase-segment-trascrizione').getAttribute('data-state')).toBe('pending');
    });

    it('sizes the two segments by their share of the run', () => {
      render(<ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 1/10)" activeProgress={0} workDone={{ chunks: 0, macro: 0, audioSec: 0 }} />);
      expect(screen.queryByTestId('phase-segment-preconversione')).toBeNull();
      expect(screen.getByTestId('phase-segment-trascrizione').style.flexGrow).toBe('70');
      expect(screen.getByTestId('phase-segment-revisione').style.flexGrow).toBe('30');
    });

    it('keeps the active segment empty at 0% until the first block or section finishes', async () => {
      const { rerender } = render(
        <ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 1/10)" activeProgress={0} workDone={{ chunks: 0, macro: 0, audioSec: 0 }} />,
      );
      expect(percent()).toBe('0%');
      await waitFor(() => expect(fill('trascrizione')).toBe(0));

      rerender(
        <ProcessingStatusBanner {...props} currentPhase="Fase 2/2: revisione (blocco 1/6)" activeProgress={70} workDone={{ chunks: 10, macro: 0, audioSec: 7800 }} />,
      );
      await waitFor(() => expect(fill('revisione')).toBe(0));
    });
  });

  it('shows all-done stepper for __completed__ phase', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="__completed__"
        currentModel="gemini-2.5-flash"
        activeProgress={100}
        workDone={{ chunks: 6, macro: 6 }}
        workTotals={{ chunks: 6, macro: 6 }}
        currentFileIndex={0}
        currentBatchTotal={1}
        currentFileName="lesson.mp3"
      />,
    );
    expect(screen.getByText('Sbobinatura completata!')).toBeTruthy();
  });

  it('shows revision progress from parallel (X/Y completate) phase text', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="Fase 2/2: revisione (1/3 completate)"
        currentModel="gemini-2.5-flash"
        activeProgress={80}
        workDone={{ chunks: 6, macro: 1 }}
        workTotals={{ chunks: 6, macro: 3 }}
        currentFileIndex={0}
        currentBatchTotal={1}
        currentFileName="lesson.mp3"
      />,
    );
    expect(screen.getByText('Sezione 2 di 3')).toBeTruthy();
  });

  it('shows macro progress from (blocco X/Y) regex in Fase 2/2', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="Fase 2/2: revisione (blocco 3/8)"
        currentModel="gemini-2.5-flash"
        activeProgress={40}
        workDone={{ chunks: 6, macro: 3 }}
        workTotals={{ chunks: 6, macro: 8 }}
        currentFileIndex={0}
        currentBatchTotal={1}
        currentFileName="lesson.mp3"
      />,
    );
    expect(screen.getByText('Sezione 3 di 8')).toBeTruthy();
  });

  it('shows preconversione as active step during preconversione', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="Fase: divisione audio in blocchi"
        currentModel="gemini-2.5-flash"
        activeProgress={5}
        workDone={{ chunks: 0, macro: 0 }}
        workTotals={{ chunks: 0, macro: 0 }}
        currentFileIndex={0}
        currentBatchTotal={1}
        currentFileName="lesson.mp3"
      />,
    );
    expect(screen.getByText('Divisione audio in blocchi')).toBeTruthy();
  });

  it('renders without progress label when phase does not match any known pattern', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="In attesa"
        currentModel="gemini-2.5-flash"
        activeProgress={0}
        workDone={{ chunks: 0, macro: 0 }}
        workTotals={{ chunks: 0, macro: 0 }}
        currentFileIndex={0}
        currentBatchTotal={1}
        currentFileName="lesson.mp3"
      />,
    );
    expect(screen.queryByText(/Blocco|Sezione/)).toBeNull();
  });

  it('shows Fase 1/2 progress label when no chunk number in phase', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="Fase 1/2: preconversione"
        currentModel="gemini-2.5-flash"
        activeProgress={10}
        workDone={{ chunks: 0, macro: 0 }}
        workTotals={{ chunks: 5, macro: 5 }}
        currentFileIndex={0}
        currentBatchTotal={1}
        currentFileName="lesson.mp3"
      />,
    );
    expect(screen.getByText(/Blocco \d+ di 5/)).toBeTruthy();
  });

  it('shows hours in elapsed chip when startedAt is > 1 hour ago', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="Fase 2/2: revisione"
        currentModel="gemini-2.5-flash"
        activeProgress={50}
        workDone={{ chunks: 10, macro: 5 }}
        workTotals={{ chunks: 10, macro: 10 }}
        currentFileIndex={0}
        currentBatchTotal={1}
        currentFileName="long.mp3"
        startedAt={Date.now() - 4_000_000}
      />,
    );
    expect(screen.getByText(/\d+h \d+m/)).toBeTruthy();
  });

  it('titles the banner with the step and shows the file underneath', () => {
    const props = {
      appState: 'processing' as const,
      currentModel: 'gemini-3.6-flash',
      activeProgress: 0,
      workDone: { chunks: 0, macro: 0 },
      workTotals: { chunks: 6, macro: 5 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
      currentFileName: 'lesson.mp3',
    };
    const { rerender } = render(<ProcessingStatusBanner {...props} currentPhase="" />);
    expect(screen.getByRole('heading', { name: 'Preparazione...' })).toBeTruthy();
    expect(screen.getByText('lesson.mp3')).toBeTruthy();

    // The next step shows immediately instead of leaving the title empty.
    rerender(<ProcessingStatusBanner {...props} activeProgress={2} currentPhase="Fase: divisione audio in blocchi" />);
    expect(screen.getByText('Divisione audio in blocchi')).toBeTruthy();
  });

  it('keeps the step as heading when the file name is unknown', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="Fase 1/2: trascrizione (chunk 2/6)"
        currentModel="gemini-2.5-flash"
        activeProgress={20}
        workDone={{ chunks: 1, macro: 0 }}
        workTotals={{ chunks: 6, macro: 3 }}
        currentFileIndex={0}
        currentBatchTotal={1}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Trascrizione dei blocchi audio' })).toBeTruthy();
    expect(screen.getByText('Blocco 2 di 6')).toBeTruthy();
  });

  it('animates only while a step runs and draws the check on success', () => {
    const props = {
      appState: 'processing' as const,
      currentModel: 'gemini-2.5-flash',
      workDone: { chunks: 1, macro: 0 },
      workTotals: { chunks: 4, macro: 2 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
      currentFileName: 'lesson.mp3',
    };
    const { container, rerender } = render(
      <ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 2/4)" activeProgress={40} />,
    );
    expect(screen.getByTestId('processing-ping')).toBeTruthy();
    expect(screen.getByTestId('processing-mascot').getAttribute('data-mood')).toBe('transcribing');
    expect(screen.getByTestId('mascot-prop-writing')).toBeTruthy();
    expect(container.querySelector('.processing-hero-phase-badge')).toBeNull();
    expect(screen.getByTestId('step-live-dot')).toBeTruthy();
    expect(screen.getByTestId('phase-segment-trascrizione').querySelector('.phase-segment-fill.is-live')).toBeTruthy();
    expect(screen.getByTestId('phase-segment-revisione').querySelector('.is-live')).toBeNull();
    // Without a known lecture length, only the percent shows above the bar.
    expect(screen.getByTestId('progress-percent').textContent).toBe('40%');
    expect(screen.queryByTestId('progress-caption')).toBeNull();

    // A wait puts the mascot into a calm coffee break (steaming mug, no writing prop) and stops live motion.
    rerender(<ProcessingStatusBanner {...props} currentPhase="Server Gemini occupato (503). Nuovo tentativo tra 20s" activeProgress={40} />);
    expect(screen.getByTestId('processing-mascot').getAttribute('data-mood')).toBe('waiting');
    expect(screen.getByTestId('mascot-prop-coffee')).toBeTruthy();
    expect(screen.queryByTestId('mascot-prop-writing')).toBeNull();
    expect(screen.queryByTestId('processing-ping')).toBeNull();
    expect(container.querySelector('.phase-segment-fill.is-live')).toBeNull();

    // Revision switches the mascot to reading the sbobina sheet and clears the coffee mug.
    rerender(<ProcessingStatusBanner {...props} currentPhase="Fase 2/2: revisione (blocco 1/3)" activeProgress={75} />);
    expect(screen.getByTestId('processing-mascot').getAttribute('data-mood')).toBe('revising');
    expect(screen.getByTestId('mascot-prop-reading')).toBeTruthy();
    expect(screen.queryByTestId('mascot-prop-coffee')).toBeNull();

    rerender(<ProcessingStatusBanner {...props} appState="canceling" currentPhase="Fase 1/2: trascrizione (chunk 2/4)" activeProgress={40} />);
    expect(screen.queryByTestId('processing-mascot')).toBeNull();
    expect(screen.queryByTestId('processing-ping')).toBeNull();
    expect(screen.queryByTestId('step-live-dot')).toBeNull();

    rerender(<ProcessingStatusBanner {...props} currentPhase="__completed__" activeProgress={100} />);
    expect(screen.getByTestId('processing-mascot').getAttribute('data-mood')).toBe('celebrate');
    expect(screen.getByTestId('mascot-prop-cocktail')).toBeTruthy();
    expect(screen.getByTestId('mascot-confetti')).toBeTruthy();
    expect(screen.getByTestId('drawn-check')).toBeTruthy();
    expect(screen.queryByTestId('processing-ping')).toBeNull();
    expect(container.querySelector('.is-live')).toBeNull();
  });

  it('settles only the step that finishes while the banner is on screen', () => {
    const props = {
      appState: 'processing' as const,
      currentModel: 'gemini-2.5-flash',
      workDone: { chunks: 0, macro: 0 },
      workTotals: { chunks: 4, macro: 2 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
      currentFileName: 'lesson.mp3',
    };
    const { container, rerender } = render(
      <ProcessingStatusBanner {...props} currentPhase="Fase: divisione audio in blocchi" activeProgress={1} />,
    );
    expect(container.querySelector('.is-settled')).toBeNull();

    // Preparing is not a step: starting the first block settles nothing.
    rerender(<ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 4/4)" activeProgress={54} />);
    expect(container.querySelector('.is-settled')).toBeNull();
    expect(screen.queryByTestId('step-drawn-check')).toBeNull();

    rerender(<ProcessingStatusBanner {...props} currentPhase="Fase 2/2: revisione (blocco 1/2)" activeProgress={70} />);
    const trascrizione = screen.getByTestId('phase-segment-trascrizione');
    expect(trascrizione.classList.contains('is-settled')).toBe(true);
    expect(trascrizione.querySelector('.phase-segment-fill.is-settled')).toBeTruthy();
    expect(screen.getAllByTestId('step-drawn-check')).toHaveLength(1);
    // The check, not the label, carries the step accent.
    expect(screen.getByTestId('step-drawn-check').getAttribute('style')).toContain('var(--processing-text)');

    // A wait in between keeps the same steps, so nothing settles again.
    rerender(<ProcessingStatusBanner {...props} currentPhase="Server Gemini occupato (503). Nuovo tentativo tra 20s" activeProgress={70} />);
    expect(container.querySelectorAll('.phase-segment.is-settled')).toHaveLength(1);
    expect(screen.getByTestId('phase-segment-revisione').querySelector('.is-settled')).toBeNull();
  });

  it('starts filling the next step only after the finished one has closed', async () => {
    const props = {
      appState: 'processing' as const,
      currentModel: 'gemini-2.5-flash',
      workTotals: { chunks: 4, macro: 2 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
    };
    const { rerender } = render(
      <ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 4/4)" activeProgress={54} workDone={{ chunks: 3, macro: 0 }} />,
    );
    expect(screen.getByTestId('phase-segment-revisione').getAttribute('data-waiting')).toBeNull();

    rerender(<ProcessingStatusBanner {...props} currentPhase="Fase 2/2: revisione (blocco 1/2)" activeProgress={70} workDone={{ chunks: 4, macro: 0 }} />);
    expect(screen.getByTestId('phase-segment-revisione').getAttribute('data-waiting')).toBe('true');
    expect(screen.getByTestId('phase-segment-trascrizione').getAttribute('data-waiting')).toBeNull();

    // Once the handoff is over, later progress fills right away.
    await waitFor(() => expect(screen.getByTestId('phase-segment-revisione').getAttribute('data-waiting')).toBeNull());
  });

  it('keeps steps already done at mount still', () => {
    const { container } = render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="Fase 2/2: revisione (blocco 1/2)"
        currentModel="gemini-2.5-flash"
        activeProgress={72}
        workDone={{ chunks: 4, macro: 0 }}
        workTotals={{ chunks: 4, macro: 2 }}
        currentFileIndex={0}
        currentBatchTotal={1}
      />,
    );
    expect(container.querySelector('.is-settled')).toBeNull();
    expect(screen.queryByTestId('step-drawn-check')).toBeNull();
  });

  it('rounds the leading-edge glow like the fill, so its corners leave no square cut over the track', () => {
    // jsdom computes no pseudo-element styles: the stylesheet is the contract.
    const css = readFileSync(resolve(import.meta.dirname, '../index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const glow = css.match(/\n\.phase-segment\.is-live::before \{([^}]*)\}/)?.[1] ?? '';
    expect(glow).toMatch(/width:\s*\d+px;/);
    expect(glow).toMatch(/border-radius:\s*0 var\(--radius-pill\) var\(--radius-pill\) 0;/);
  });

  describe('segmented phase track', () => {
    const base = {
      appState: 'processing' as const,
      currentModel: 'gemini-2.5-flash',
      activeProgress: 35,
      workDone: { chunks: 3, macro: 0 },
      workTotals: { chunks: 6, macro: 4 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
      currentFileName: 'lesson.mp3',
    };
    const states = () => ['trascrizione', 'revisione'].map(
      key => screen.getByTestId(`phase-segment-${key}`).getAttribute('data-state'),
    );

    it('fills completed steps and marks the running one active', () => {
      const { rerender } = render(<ProcessingStatusBanner {...base} currentPhase="Fase 1/2: trascrizione (chunk 4/6)" />);
      expect(states()).toEqual(['active', 'pending']);
      expect(screen.getByRole('progressbar', { name: 'Avanzamento' }).getAttribute('aria-valuenow')).toBe('35');

      rerender(<ProcessingStatusBanner {...base} currentPhase="Fase 2/2: revisione (blocco 1/4)" activeProgress={72} />);
      expect(states()).toEqual(['done', 'active']);

      rerender(<ProcessingStatusBanner {...base} currentPhase="__completed__" activeProgress={100} />);
      expect(states()).toEqual(['done', 'done']);
    });

    it('keeps the step labels focusable with their explanation', () => {
      render(<ProcessingStatusBanner {...base} currentPhase="Fase: divisione audio in blocchi" activeProgress={0} />);
      expect(states()).toEqual(['pending', 'pending']);
      const label = screen.getByLabelText(/^Trascrizione\. Invia i blocchi audio/);
      expect(label.getAttribute('tabindex')).toBe('0');
    });

    it('shows the next step tooltip at once when the pointer moves over from another, and fades again after a pause', () => {
      let now = 10_000;
      const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
      try {
        render(<ProcessingStatusBanner {...base} currentPhase="Fase 1/2: trascrizione (chunk 4/6)" />);
        const transcription = screen.getByLabelText(/^Trascrizione\./);
        const revision = screen.getByLabelText(/^Revisione\./);
        const tooltipOf = (label: HTMLElement) => label.querySelector<HTMLElement>('[role="tooltip"]')!;

        // The first tooltip of the row fades in.
        fireEvent.mouseEnter(transcription);
        expect(tooltipOf(transcription).style.transitionDuration).toBe('');

        // Sliding to the neighbour: the first closes, the second appears without a fade.
        fireEvent.mouseLeave(transcription);
        now += 100;
        fireEvent.mouseEnter(revision);
        expect(tooltipOf(revision).style.transitionDuration).toBe('0ms');

        // After a pause the row is cold again.
        fireEvent.mouseLeave(revision);
        now += 1_000;
        fireEvent.mouseEnter(transcription);
        expect(tooltipOf(transcription).style.transitionDuration).toBe('');
      } finally {
        clock.mockRestore();
      }
    });

    it('keeps the last steps while waiting for the server', () => {
      const { rerender } = render(<ProcessingStatusBanner {...base} currentPhase="Fase 1/2: trascrizione (chunk 4/6)" />);
      rerender(<ProcessingStatusBanner {...base} currentPhase="⏳ Rate limit: attesa 60s prima della sonda..." />);
      expect(screen.getByText('Limite di richieste al minuto raggiunto')).toBeTruthy();
      expect(states()).toEqual(['active', 'pending']);
    });
  });

  describe('elapsed time', () => {
    it('shows only the time spent, never an estimate of what is left', () => {
      render(
        <ProcessingStatusBanner
          appState="processing"
          currentPhase="Fase 1/2: trascrizione (chunk 3/6)"
          currentModel="gemini-2.5-flash"
          activeProgress={50}
          workDone={{ chunks: 2, macro: 0 }}
          workTotals={{ chunks: 6, macro: 4 }}
          currentFileIndex={0}
          currentBatchTotal={1}
          currentFileName="lesson.mp3"
          startedAt={Date.now() - 120_000}
        />,
      );
      expect(screen.getByText('2m 00s trascorsi')).toBeTruthy();
      expect(screen.queryByText(/rimanent/i)).toBeNull();
    });
  });

  describe('lasting warnings', () => {
    const base = {
      appState: 'processing' as const,
      currentPhase: 'Fase 2/2: revisione (2/4)',
      currentModel: 'gemini-3.8-flash',
      activeProgress: 80,
      workDone: { chunks: 7, macro: 1 },
      workTotals: { chunks: 7, macro: 4 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
      currentFileName: 'lesson.mp3',
    };

    it('lists every warning of the run alongside a live notice', () => {
      render(
        <ProcessingStatusBanner
          {...base}
          currentPhase="Server Gemini occupato — riprovo tra 15s (tentativo 2/5)"
          warnings={[
            { code: 'preconversion_failed', message: 'Pre-conversione audio non riuscita: continuo con il file originale' },
            { code: 'fallback_key_in_use', message: 'Quota della chiave principale esaurita: continuo con una chiave di riserva' },
          ]}
        />,
      );
      const list = screen.getByRole('list', { name: 'Avvisi elaborazione' });
      expect(Array.from(list.querySelectorAll('li')).map(item => item.textContent)).toEqual([
        'Pre-conversione audio non riuscita: continuo con il file originale',
        'Quota della chiave principale esaurita: continuo con una chiave di riserva',
      ]);
      expect(screen.getByTestId('processing-notice')).toBeTruthy();
    });

    it('keeps warnings visible on completion and hides the list when there are none', () => {
      const { rerender } = render(<ProcessingStatusBanner {...base} />);
      expect(screen.queryByTestId('processing-warnings')).toBeNull();

      rerender(
        <ProcessingStatusBanner
          {...base}
          currentPhase="__completed__"
          activeProgress={100}
          warnings={[{ code: 'unrevised_blocks', message: '1 sezione inclusa senza revisione (sezione 2)' }]}
        />,
      );
      expect(screen.getByText('1 sezione inclusa senza revisione (sezione 2)')).toBeTruthy();
    });
  });

  describe('recoverable problems', () => {
    const base = {
      appState: 'processing' as const,
      currentModel: 'gemini-3.8-flash',
      activeProgress: 60,
      workDone: { chunks: 6, macro: 0 },
      workTotals: { chunks: 7, macro: 4 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
      currentFileName: 'IMMUNOLOGIA 1, LEZIONE 4.mp3',
    };
    const step = 'Fase 1/2: trascrizione (chunk 7/7)';

    afterEach(() => { vi.useRealTimers(); });

    it.each([
      ['Risposta vuota da Gemini — riprovo tra 30s (tentativo 2/4)', 'Gemini ha restituito una risposta vuota', 'nuovo tentativo tra 30s · tentativo 2 di 4'],
      ['Errore temporaneo di Gemini — riprovo tra 30s (tentativo 3/4)', 'Errore temporaneo di Gemini', 'nuovo tentativo tra 30s · tentativo 3 di 4'],
      ['Server Gemini occupato — riprovo tra 15s (tentativo 2/5)', 'Server Gemini sovraccarico', 'nuovo tentativo tra 15s · tentativo 2 di 5'],
      ['⏳ Rate limit: attesa 65s prima della sonda...', 'Limite di richieste al minuto raggiunto', 'ripresa tra 65s'],
      ['Connessione assente — verifica rete in corso (riprovo ogni 10s)...', 'Connessione internet assente', 'riprendo appena torna la rete'],
      ['Output non valido nel blocco 7 — rigenero il blocco', 'Output non valido nel blocco 7', 'rigenero il blocco'],
    ])('explains "%s" without losing the interrupted step', async (phase, label, detail) => {
      const { rerender } = render(<ProcessingStatusBanner {...base} currentPhase={step} />);
      expect(screen.queryByTestId('processing-notice')).toBeNull();

      rerender(<ProcessingStatusBanner {...base} currentPhase={phase} />);
      expect(screen.getByRole('status').textContent).toBe(label);
      expect(screen.getByTestId('processing-notice').textContent).toBe(`${label} — ${detail}`);
      expect(screen.getByText('Trascrizione dei blocchi audio')).toBeTruthy();
      expect(screen.getByText('Blocco 7 di 7')).toBeTruthy();

      rerender(<ProcessingStatusBanner {...base} currentPhase={step} />);
      await waitFor(() => expect(screen.queryByTestId('processing-notice')).toBeNull());
    });

    it('still names the interrupted step when it mounts during a problem', () => {
      render(<ProcessingStatusBanner {...base} currentPhase="Server Gemini occupato — riprovo tra 15s (tentativo 2/5)" />);
      expect(screen.getByText('Trascrizione dei blocchi audio')).toBeTruthy();
      expect(screen.getByText('Blocco 7 di 7')).toBeTruthy();
      expect(screen.getByTestId('phase-segment-trascrizione').getAttribute('data-state')).toBe('active');
    });

    it('counts down the wait and says when the retry starts', () => {
      vi.useFakeTimers();
      const { rerender } = render(<ProcessingStatusBanner {...base} currentPhase={step} />);
      rerender(<ProcessingStatusBanner {...base} currentPhase="Risposta vuota da Gemini — riprovo tra 3s (tentativo 2/4)" />);
      expect(screen.getByTestId('processing-notice').textContent).toContain('nuovo tentativo tra 3s');

      act(() => { vi.advanceTimersByTime(2_000); });
      expect(screen.getByTestId('processing-notice').textContent).toContain('nuovo tentativo tra 1s');

      act(() => { vi.advanceTimersByTime(2_000); });
      expect(screen.getByTestId('processing-notice').textContent).toContain('nuovo tentativo in corso…');
    });

    it('restarts the countdown for the next attempt', () => {
      vi.useFakeTimers();
      const { rerender } = render(<ProcessingStatusBanner {...base} currentPhase="Server Gemini occupato — riprovo tra 15s (tentativo 2/5)" />);
      act(() => { vi.advanceTimersByTime(10_000); });
      rerender(<ProcessingStatusBanner {...base} currentPhase="Server Gemini occupato — riprovo tra 30s (tentativo 3/5)" />);
      expect(screen.getByTestId('processing-notice').textContent).toBe(
        'Server Gemini sovraccarico — nuovo tentativo tra 30s · tentativo 3 di 5',
      );
    });

    it('dims the progress only while the run is actually waiting', () => {
      const { container, rerender } = render(<ProcessingStatusBanner {...base} currentPhase={step} />);
      rerender(<ProcessingStatusBanner {...base} currentPhase="Errore temporaneo di Gemini — riprovo tra 30s (tentativo 2/4)" />);
      expect(container.querySelector('[data-waiting]')).toBeTruthy();

      rerender(<ProcessingStatusBanner {...base} currentPhase="Output non valido nel blocco 7 — rigenero il blocco" />);
      expect(container.querySelector('[data-waiting]')).toBeNull();
    });

    it('hides the notice while canceling', async () => {
      const phase = 'Errore temporaneo di Gemini — riprovo tra 30s (tentativo 2/4)';
      const { rerender } = render(<ProcessingStatusBanner {...base} currentPhase={phase} />);
      rerender(<ProcessingStatusBanner {...base} appState="canceling" currentPhase={phase} />);
      await waitFor(() => expect(screen.queryByTestId('processing-notice')).toBeNull());
      expect(screen.getByText('Interruzione in corso...')).toBeTruthy();
    });
  });

  describe('slow block', () => {
    // Each test runs its own file, so the block clock of one never carries into the next.
    let runStart = 1_000;
    const props = () => ({
      appState: 'processing' as const,
      currentModel: 'gemini-3.8-flash',
      activeProgress: 20,
      workDone: { chunks: 0, macro: 0 },
      workTotals: { chunks: 14, macro: 0 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
      currentFileName: 'Patologia Generale II Lezione 6.m4a',
      startedAt: runStart,
    });
    const notice = () => screen.queryByTestId('processing-notice');
    const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

    beforeEach(() => {
      runStart += 1;
      vi.useFakeTimers();
    });
    afterEach(() => { vi.useRealTimers(); });

    it('says a block is taking longer than usual after three minutes, and why', () => {
      render(<ProcessingStatusBanner {...props()} currentPhase="Fase 1/2: trascrizione (chunk 1/14)" />);
      pass(SLOW_BLOCK_SECS * 1000 - 1000);
      expect(notice()).toBeNull();

      pass(1000);
      expect(notice()?.getAttribute('data-notice-kind')).toBe('slow');
      expect(screen.getByRole('status').textContent).toBe('Questo blocco sta richiedendo più del solito');
      expect(notice()?.textContent).toContain('in corso da 3 min');
      expect(notice()?.textContent).toContain('server di Google');
      expect(notice()?.textContent).toContain('il lavoro già fatto resta salvato');
      // Slow is not stuck: the step stays live.
      expect(document.querySelector('[data-waiting]')).toBeNull();

      pass(60_000);
      expect(notice()?.textContent).toContain('in corso da 4 min');
    });

    it('starts counting again with the next block', async () => {
      const { rerender } = render(<ProcessingStatusBanner {...props()} currentPhase="Fase 1/2: trascrizione (chunk 1/14)" />);
      pass(SLOW_BLOCK_SECS * 1000);
      expect(notice()).not.toBeNull();

      rerender(<ProcessingStatusBanner {...props()} currentPhase="Fase 1/2: trascrizione (chunk 2/14)" />);
      pass(1000);
      await vi.waitFor(() => expect(notice()).toBeNull());
      pass(SLOW_BLOCK_SECS * 1000 - 5000);
      expect(notice()).toBeNull();
    });

    it('lets a retry notice speak first, and keeps the block count across the retry', () => {
      const step = 'Fase 1/2: trascrizione (chunk 1/14)';
      const { rerender } = render(<ProcessingStatusBanner {...props()} currentPhase={step} />);
      pass(170_000);
      rerender(<ProcessingStatusBanner {...props()} currentPhase="Server Gemini occupato — riprovo tra 16s (tentativo 2/4)" />);
      pass(16_000);
      expect(notice()?.textContent).toContain('Server Gemini sovraccarico');

      // The same block again: its three minutes are already gone.
      rerender(<ProcessingStatusBanner {...props()} currentPhase={step} />);
      expect(notice()?.getAttribute('data-notice-kind')).toBe('slow');
    });

    it('names the section during revision', () => {
      render(<ProcessingStatusBanner {...props()} workTotals={{ chunks: 14, macro: 6 }} workDone={{ chunks: 14, macro: 2 }} currentPhase="Fase 2/2: revisione (3/6)" />);
      pass(SLOW_BLOCK_SECS * 1000);
      expect(screen.getByRole('status').textContent).toBe('Questa sezione sta richiedendo più del solito');
    });

    it('keeps the count when the banner mounts again for the same run', () => {
      const step = 'Fase 1/2: trascrizione (chunk 1/14)';
      const { unmount } = render(<ProcessingStatusBanner {...props()} currentPhase={step} />);
      pass(120_000);
      unmount();
      render(<ProcessingStatusBanner {...props()} currentPhase={step} />);
      pass(60_000);
      expect(notice()?.getAttribute('data-notice-kind')).toBe('slow');
    });

    it('does not carry the count into a new run of the same file', () => {
      const step = 'Fase 1/2: trascrizione (chunk 1/14)';
      const { unmount } = render(<ProcessingStatusBanner {...props()} currentPhase={step} />);
      pass(170_000);
      unmount();
      render(<ProcessingStatusBanner {...props()} startedAt={runStart + 0.5} currentPhase={step} />);
      pass(60_000);
      expect(notice()).toBeNull();
    });

    it('stays quiet while canceling', () => {
      const { rerender } = render(<ProcessingStatusBanner {...props()} currentPhase="Fase 1/2: trascrizione (chunk 1/14)" />);
      pass(SLOW_BLOCK_SECS * 1000);
      rerender(<ProcessingStatusBanner {...props()} appState="canceling" currentPhase="Fase 1/2: trascrizione (chunk 1/14)" />);
      return vi.waitFor(() => expect(notice()).toBeNull());
    });
  });

  describe('stop action', () => {
    const base = {
      currentModel: 'gemini-2.5-flash',
      activeProgress: 30,
      workDone: { chunks: 1, macro: 0 },
      workTotals: { chunks: 4, macro: 2 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
      currentFileName: 'lesson.mp3',
    };

    it('stops the run from the banner while processing', () => {
      const onStop = vi.fn();
      render(<ProcessingStatusBanner {...base} appState="processing" currentPhase="Fase 1/2: trascrizione (chunk 2/4)" onStop={onStop} />);
      fireEvent.click(screen.getByRole('button', { name: 'Interrompi' }));
      expect(onStop).toHaveBeenCalledTimes(1);
    });

    it('shows a disabled pending state while canceling', () => {
      render(<ProcessingStatusBanner {...base} appState="canceling" currentPhase="Fase 1/2: trascrizione (chunk 2/4)" onStop={vi.fn()} />);
      expect(screen.queryByRole('button', { name: 'Interrompi' })).toBeNull();
      expect((screen.getByRole('button', { name: 'Annullamento in corso...' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('offers no stop once the file is completed', () => {
      render(<ProcessingStatusBanner {...base} appState="processing" currentPhase="__completed__" activeProgress={100} onStop={vi.fn()} />);
      expect(screen.queryByRole('button', { name: 'Interrompi' })).toBeNull();
    });
  });
});

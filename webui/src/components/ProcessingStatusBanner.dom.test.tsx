import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHASE_DONE_HOLD_MS, ProcessingStatusBanner, SLOW_BLOCK_SECS } from './ProcessingStatusBanner';

// Reads the fill's visible percentage from its compositor transform: translateX(-100%) is 0%,
// translateX(-30%) is 70%, translateX(0%) or none is 100%.
function readFillPercent(element: HTMLElement): number {
  const transform = element.style.transform;
  if (!transform || transform === 'none') return 100;
  const match = transform.match(/translateX\(\s*(-?[\d.]+)%\s*\)/);
  if (!match) return 0;
  return 100 + parseFloat(match[1]);
}

// Reads the share of the track the fill's gradient spans from its scaleX: none is the whole track.
function readGradientSpan(element: HTMLElement): number {
  const match = element.style.transform.match(/scaleX\(\s*([\d.]+)\s*\)/);
  return match ? parseFloat(match[1]) * 100 : 100;
}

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

  it('explains the phase under way in its tooltip', () => {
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
    // Only the running phase is named under the bar, so only its explanation is there.
    expect(screen.queryByText(/Elimina ripetizioni e sovrapposizioni/i)).toBeNull();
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

  it('puts the run details right under the phase line, above the warnings and the stop button', () => {
    render(
      <ProcessingStatusBanner
        appState="processing"
        currentPhase="Fase 1/2: trascrizione (chunk 3/12)"
        currentModel="gemini-2.5-flash"
        activeProgress={20}
        workDone={{ chunks: 2, macro: 0 }}
        workTotals={{ chunks: 12, macro: 0 }}
        currentFileIndex={0}
        currentBatchTotal={1}
        warnings={[{ code: 'background', message: 'Tieni questa pagina aperta' }]}
        onStop={() => {}}
        startedAt={Date.now() - 30_000}
      />,
    );
    const phaseLine = screen.getByTestId('phase-line');
    const meta = screen.getByTestId('processing-meta');
    const follows = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(phaseLine.closest('div')?.nextElementSibling).toBe(meta);
    expect(follows(meta, screen.getByTestId('processing-warnings'))).toBe(true);
    expect(follows(meta, screen.getByRole('button', { name: 'Interrompi' }))).toBe(true);
  });

  it('fills the bar as chunks complete', () => {
    const props = {
      appState: 'processing' as const,
      currentPhase: 'Fase 1/2: trascrizione (chunk 5/10)',
      currentModel: 'gemini-2.5-flash',
      workTotals: { chunks: 10, macro: 0 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
    };
    const { rerender } = render(<ProcessingStatusBanner {...props} activeProgress={5} workDone={{ chunks: 0, macro: 0 }} />);
    expect(screen.getByTestId('phase-track').getAttribute('data-phase')).toBe('trascrizione');
    rerender(<ProcessingStatusBanner {...props} activeProgress={31} workDone={{ chunks: 4, macro: 0 }} />);
    return waitFor(() => expect(readFillPercent(screen.getByTestId('phase-track-fill'))).toBeGreaterThan(20));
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
    const fill = () => readFillPercent(screen.getByTestId('phase-track-fill'));
    const phase = () => screen.getByTestId('phase-track').getAttribute('data-phase');

    it('shows the overall percent and transcribed minutes in the details row, and fills the bar by minutes', async () => {
      render(<ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 4/10)" activeProgress={24} workDone={{ chunks: 3, macro: 0, audioSec: 2580 }} />);
      expect(percent()).toBe('24%');
      expect(caption()).toBeUndefined();
      expect(screen.getByText('43 min / 2h 10m')).toBeTruthy();
      expect(screen.queryByText('Blocco 4 di 10')).toBeNull();
      expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toBe('24% — 43 min su 2h 10m trascritti');
      // Transcription spans the first 70% of the bar.
      await waitFor(() => expect(fill()).toBeCloseTo(70 * 2580 / 7800, 0));
    });

    it('stays true through a server error: percent and minutes wait, never moving back', () => {
      const { rerender } = render(<ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 4/10)" activeProgress={24} workDone={{ chunks: 3, macro: 0, audioSec: 2580 }} />);
      rerender(<ProcessingStatusBanner {...props} currentPhase="Server Gemini occupato (503). Nuovo tentativo tra 30s" activeProgress={24} workDone={{ chunks: 3, macro: 0, audioSec: 2580 }} />);
      expect(percent()).toBe('24%');
      expect(screen.getByText('43 min / 2h 10m')).toBeTruthy();
      expect(screen.getByText('Server Gemini sovraccarico')).toBeTruthy();
    });

    it('lists the active section once in the details row during revision, and fills the last 30% of the bar by completed sections', async () => {
      render(<ProcessingStatusBanner {...props} currentPhase="Fase 2/2: revisione (blocco 3/6)" activeProgress={78} workDone={{ chunks: 10, macro: 2, audioSec: 7800 }} />);
      expect(percent()).toBe('78%');
      expect(caption()).toBeUndefined();
      expect(screen.getByText('Sezione 3 di 6')).toBeTruthy();
      expect(phase()).toBe('revisione');
      await waitFor(() => expect(fill()).toBeCloseTo(70 + 30 * 2 / 6, 0));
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
      expect(phase()).toBe('preparazione');
      expect(screen.getByTestId('phase-label').textContent).toBe('Fase 1 di 2 · Trascrizione');
    });

    it('draws one bar for the whole run, which carries on into revision instead of starting over', async () => {
      const { container, rerender } = render(<ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 10/10)" activeProgress={63} workDone={{ chunks: 9, macro: 0, audioSec: 7020 }} />);
      expect(screen.getAllByRole('progressbar')).toHaveLength(1);
      expect(container.querySelectorAll('.phase-track-fill')).toHaveLength(1);
      await waitFor(() => expect(fill()).toBeCloseTo(70 * 7020 / 7800, 0));

      rerender(<ProcessingStatusBanner {...props} currentPhase="Fase 2/2: revisione (blocco 1/6)" activeProgress={70} workDone={{ chunks: 10, macro: 0, audioSec: 7800 }} />);
      await waitFor(() => expect(fill()).toBeCloseTo(70, 0));
    });

    it('fills nothing for a phase until its first block or section finishes', async () => {
      const { rerender } = render(
        <ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 1/10)" activeProgress={0} workDone={{ chunks: 0, macro: 0, audioSec: 0 }} />,
      );
      expect(percent()).toBe('0%');
      await waitFor(() => expect(fill()).toBe(0));

      rerender(
        <ProcessingStatusBanner {...props} currentPhase="Fase 2/2: revisione (blocco 1/6)" activeProgress={70} workDone={{ chunks: 10, macro: 0, audioSec: 7800 }} />,
      );
      // Revision starts where transcription ended; the spring takes a moment to cross the bar from 0.
      await waitFor(() => expect(fill()).toBeCloseTo(70, 0), { timeout: 3000 });
    });

    it('spreads the whole gradient over the filled part, not over the track', async () => {
      // The fill is as wide as the track and slides in from the left: an unscaled gradient showed
      // only its last slice, so at 23% the bar was almost the flat end colour.
      const gradient = () => readGradientSpan(screen.getByTestId('phase-track-fill-gradient'));
      const { rerender } = render(<ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 4/10)" activeProgress={24} workDone={{ chunks: 3, macro: 0, audioSec: 2580 }} />);
      await waitFor(() => expect(fill()).toBeCloseTo(70 * 2580 / 7800, 0));
      expect(gradient()).toBeCloseTo(fill(), 0);

      rerender(<ProcessingStatusBanner {...props} currentPhase="Fase 2/2: revisione (blocco 3/6)" activeProgress={78} workDone={{ chunks: 10, macro: 2, audioSec: 7800 }} />);
      await waitFor(() => expect(fill()).toBeCloseTo(70 + 30 * 2 / 6, 0), { timeout: 3000 });
      expect(gradient()).toBeCloseTo(fill(), 0);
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
    expect(screen.getByTestId('phase-track-fill').classList.contains('is-live')).toBe(true);
    expect(screen.getByTestId('phase-label').textContent).toBe('Fase 1 di 2 · Trascrizione');
    // Without a known lecture length, only the percent shows above the bar.
    expect(screen.getByTestId('progress-percent').textContent).toBe('40%');
    expect(screen.queryByTestId('progress-caption')).toBeNull();

    // A wait puts the mascot into a calm coffee break (steaming mug, no writing prop) and stops live motion.
    rerender(<ProcessingStatusBanner {...props} currentPhase="Server Gemini occupato (503). Nuovo tentativo tra 20s" activeProgress={40} />);
    expect(screen.getByTestId('processing-mascot').getAttribute('data-mood')).toBe('waiting');
    expect(screen.getByTestId('mascot-prop-coffee')).toBeTruthy();
    expect(screen.queryByTestId('mascot-prop-writing')).toBeNull();
    expect(screen.queryByTestId('processing-ping')).toBeNull();
    expect(container.querySelector('.phase-track-fill.is-live')).toBeNull();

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

  describe('phase line under the bar', () => {
    const props = {
      appState: 'processing' as const,
      currentModel: 'gemini-2.5-flash',
      workDone: { chunks: 0, macro: 0 },
      workTotals: { chunks: 4, macro: 2 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
      currentFileName: 'lesson.mp3',
    };
    const label = () => screen.getByTestId('phase-label').textContent;

    it('says when transcription ends, then names the revision, drawing the check once', async () => {
      const { rerender } = render(<ProcessingStatusBanner {...props} currentPhase="Fase: divisione audio in blocchi" activeProgress={1} />);
      expect(label()).toBe('Fase 1 di 2 · Trascrizione');

      // Preparing is not a phase: starting the first block marks nothing as done.
      rerender(<ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 4/4)" activeProgress={54} />);
      expect(label()).toBe('Fase 1 di 2 · Trascrizione');
      expect(screen.queryByTestId('step-drawn-check')).toBeNull();

      rerender(<ProcessingStatusBanner {...props} currentPhase="Fase 2/2: revisione (blocco 1/2)" activeProgress={70} />);
      expect(screen.getByText('Trascrizione completata')).toBeTruthy();
      expect(screen.getAllByTestId('step-drawn-check')).toHaveLength(1);
      // The check, not the label, carries the step accent.
      expect(screen.getByTestId('step-drawn-check').getAttribute('style')).toContain('var(--processing-text)');

      await waitFor(
        () => expect(screen.getByLabelText(/^Fase 2 di 2 · Revisione\. Elimina ripetizioni/)).toBeTruthy(),
        { timeout: PHASE_DONE_HOLD_MS + 2000 },
      );
      await waitFor(() => expect(screen.queryByText('Trascrizione completata')).toBeNull());

      // A wait in between keeps the same phases, so nothing is marked done again.
      rerender(<ProcessingStatusBanner {...props} currentPhase="Server Gemini occupato (503). Nuovo tentativo tra 20s" activeProgress={70} />);
      expect(label()).toBe('Fase 2 di 2 · Revisione');
      expect(screen.queryByTestId('step-drawn-check')).toBeNull();
    });

    it('names the revision straight away when the banner mounts during it', () => {
      render(<ProcessingStatusBanner {...props} currentPhase="Fase 2/2: revisione (blocco 1/2)" activeProgress={72} workDone={{ chunks: 4, macro: 0 }} />);
      expect(label()).toBe('Fase 2 di 2 · Revisione');
      expect(screen.queryByText('Trascrizione completata')).toBeNull();
      expect(screen.queryByTestId('step-drawn-check')).toBeNull();
    });

    it('marks both phases done once the sbobina is exported', () => {
      render(<ProcessingStatusBanner {...props} currentPhase="__completed__" activeProgress={100} />);
      expect(label()).toBe('Trascrizione e revisione completate');
      expect(screen.getByTestId('step-check')).toBeTruthy();
      expect(screen.getByTestId('phase-track').getAttribute('data-phase')).toBe('completata');
    });

    it('keeps the phase line focusable with its explanation', () => {
      render(<ProcessingStatusBanner {...props} currentPhase="Fase: divisione audio in blocchi" activeProgress={0} />);
      const line = screen.getByLabelText(/^Fase 1 di 2 · Trascrizione\. Invia i blocchi audio/);
      expect(line.getAttribute('tabindex')).toBe('0');
    });

    it('keeps keyboard focus on the phase line while the phases change', async () => {
      // Keyed by phase, the whole focusable line unmounted when the run moved on: focus fell to the
      // page and the open tooltip closed; the "completata" line had no tooltip and no focus at all.
      const { rerender } = render(<ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 4/4)" activeProgress={54} />);
      const line = screen.getByLabelText(/^Fase 1 di 2 · Trascrizione\. Invia i blocchi audio/);
      act(() => { line.focus(); });
      expect(document.activeElement).toBe(line);
      // Waits for the crossfade too, so the old text is gone and only the line is left holding focus.
      const settlesOn = async (name: RegExp, timeout?: number) => {
        await waitFor(() => expect(line.getAttribute('aria-label')).toMatch(name), { timeout });
        await waitFor(() => expect(screen.getAllByTestId('phase-label')).toHaveLength(1));
        expect(line.isConnected).toBe(true);
        expect(document.activeElement).toBe(line);
      };

      rerender(<ProcessingStatusBanner {...props} currentPhase="Fase 2/2: revisione (blocco 1/2)" activeProgress={70} />);
      await settlesOn(/^Trascrizione completata\. Tutti i blocchi audio sono trascritti/);
      expect(line.getAttribute('tabindex')).toBe('0');

      await settlesOn(/^Fase 2 di 2 · Revisione\. Elimina ripetizioni/, PHASE_DONE_HOLD_MS + 2000);

      rerender(<ProcessingStatusBanner {...props} currentPhase="__completed__" activeProgress={100} />);
      await settlesOn(/^Trascrizione e revisione completate\. La lezione è trascritta e rivista/);
    });

    it('keeps the phase while waiting for the server', () => {
      const { rerender } = render(<ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 4/4)" activeProgress={35} />);
      rerender(<ProcessingStatusBanner {...props} currentPhase="⏳ Rate limit: attesa 60s prima della sonda..." activeProgress={35} />);
      expect(screen.getByText('Limite di richieste al minuto raggiunto')).toBeTruthy();
      expect(label()).toBe('Fase 1 di 2 · Trascrizione');
      expect(screen.getByTestId('phase-track').getAttribute('data-phase')).toBe('trascrizione');
    });
  });

  it('keeps the sheen and the edge light inside the fill, so they never cross the empty track', () => {
    // The sheen was drawn on the whole track: at 12% it spent most of each pass over work not yet done.
    // jsdom computes no pseudo-element styles: the stylesheet is the contract.
    const css = readFileSync(resolve(import.meta.dirname, '../index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const block = (selector: string) => css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
    expect(block('.phase-track-fill')).toMatch(/overflow:\s*hidden;/);
    // The sheen rides the gradient overlay, which is scaled from the leading edge to the work done:
    // on the track-wide fill a 40% sheen flashed over the whole track at low progress.
    expect(block('.phase-track-fill.is-live .phase-track-fill-gradient::after')).toMatch(/animation:\s*processing-progress-sheen/);
    expect(css).not.toMatch(/\.phase-track-fill(\.is-live)?::after/);
    expect(block('.phase-track-fill-gradient')).toMatch(/transform-origin:\s*right center;/);
    expect(css).not.toMatch(/\.phase-track(\.is-live)?::(after|before)/);
    // The edge light sits at the fill's end and is rounded like it.
    const glow = block('.phase-track-fill.is-live::before');
    expect(glow).toMatch(/right:\s*0;/);
    expect(glow).toMatch(/width:\s*\d+px;/);
    expect(glow).toMatch(/border-radius:\s*0 var\(--radius-pill\) var\(--radius-pill\) 0;/);
    // Smooth state color changes use a separate gradient overlay instead of transitioning background.
    expect(block('.phase-track-fill')).toMatch(/transition:\s*background-color /);
    expect(block('.phase-track-fill-gradient')).toMatch(/transition:\s*opacity /);
  });

  it('shows a quiet origin pulse at 0% while live, and hides it once work advances or pauses', async () => {
    const props = {
      appState: 'processing' as const,
      currentModel: 'gemini-2.5-flash',
      workTotals: { chunks: 6, macro: 3, audioSec: 3600 },
      currentFileIndex: 0,
      currentBatchTotal: 1,
      currentFileName: 'lesson.mp3',
    };
    const { rerender } = render(
      <ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 1/6)" activeProgress={0} workDone={{ chunks: 0, macro: 0, audioSec: 0 }} />,
    );
    expect(screen.getByTestId('phase-track-pulse')).toBeTruthy();

    rerender(
      <ProcessingStatusBanner {...props} currentPhase="Server Gemini occupato (503). Nuovo tentativo tra 20s" activeProgress={0} workDone={{ chunks: 0, macro: 0, audioSec: 0 }} />,
    );
    await waitFor(() => expect(screen.queryByTestId('phase-track-pulse')).toBeNull());

    rerender(
      <ProcessingStatusBanner {...props} currentPhase="Fase 1/2: trascrizione (chunk 2/6)" activeProgress={12} workDone={{ chunks: 1, macro: 0, audioSec: 600 }} />,
    );
    expect(screen.queryByTestId('phase-track-pulse')).toBeNull();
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
      expect(screen.getByTestId('phase-track').getAttribute('data-phase')).toBe('trascrizione');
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
    // Unmount and let motion's pending frame run before the real timers return: a fake
    // requestAnimationFrame dropped mid-loop leaves motion's frame loop waiting for good, and the
    // next test's notice never plays its exit (seen with jsdom 31.1).
    afterEach(() => {
      cleanup();
      pass(1000);
      vi.useRealTimers();
    });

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

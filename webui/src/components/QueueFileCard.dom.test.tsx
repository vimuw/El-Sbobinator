import { act, render, screen, fireEvent } from '@testing-library/react';
import { DndContext } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { describe, expect, it, vi } from 'vitest';
import type { FileItem } from '../appState';
import { LOST_FILE_MESSAGE, STORAGE_FULL_MESSAGE } from '../utils';
import { CompletedFileCard, QueueFileCard } from './QueueFileCard';

function makeFile(overrides: Partial<FileItem> = {}): FileItem {
  return {
    id: 'f1',
    name: 'lezione.mp3',
    size: 1024 * 1024,
    duration: 3600,
    status: 'queued',
    progress: 0,
    phase: 0,
    ...overrides,
  };
}

function QueueWrapper({ children }: { children: React.ReactNode }) {
  return (
    <DndContext>
      <SortableContext items={['f1']} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}

describe('QueueFileCard', () => {
  it('renders file name', () => {
    render(
      <QueueWrapper>
        <QueueFileCard file={makeFile()} appState="idle" onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()} />
      </QueueWrapper>,
    );
    expect(screen.getByText('lezione.mp3')).toBeTruthy();
  });

  it('shows drag handle when idle+queued', () => {
    render(
      <QueueWrapper>
        <QueueFileCard file={makeFile()} appState="idle" onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()} />
      </QueueWrapper>,
    );
    expect(screen.getByLabelText('Trascina per riordinare')).toBeTruthy();
  });

  it('shows drag handle for error file when idle and showDragHandle is true', () => {
    render(
      <QueueWrapper>
        <QueueFileCard file={makeFile({ status: 'error', errorText: 'timeout' })} appState="idle" onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()} showDragHandle={true} />
      </QueueWrapper>,
    );
    expect(screen.getByLabelText('Trascina per riordinare')).toBeTruthy();
  });

  it('shows drag handle for paused file when idle and showDragHandle is true', () => {
    render(
      <QueueWrapper>
        <QueueFileCard file={makeFile({ status: 'paused', errorText: 'circuit_breaker_paused' })} appState="idle" onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()} showDragHandle={true} />
      </QueueWrapper>,
    );
    expect(screen.getByLabelText('Trascina per riordinare')).toBeTruthy();
  });

  it('hides drag handle when showDragHandle is false', () => {
    render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile()}
          appState="idle"
          onRemove={vi.fn()}
          onRetry={vi.fn()}
          onPreview={vi.fn()}
          showDragHandle={false}
        />
      </QueueWrapper>,
    );
    expect(screen.queryByLabelText('Trascina per riordinare')).toBeNull();
  });

  it('shows remove button when idle', () => {
    const onRemove = vi.fn();
    render(
      <QueueWrapper>
        <QueueFileCard file={makeFile()} appState="idle" onRemove={onRemove} onRetry={vi.fn()} onPreview={vi.fn()} />
      </QueueWrapper>,
    );
    const btns = screen.getAllByRole('button');
    const removeBtn = btns.find(b => b.querySelector('svg'));
    expect(removeBtn).toBeTruthy();
  });

  it('shows "In elaborazione" chip and is-processing class when processing', () => {
    const { container } = render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile({ status: 'processing' })}
          appState="processing"
          onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );
    expect(screen.getByText('In elaborazione')).toBeTruthy();
    expect(container.querySelector('.is-processing')).toBeTruthy();
  });

  it('shows "Annullamento in corso" chip and is-canceling class when canceling', () => {
    const { container } = render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile({ status: 'processing' })}
          appState="canceling"
          onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );
    expect(screen.getByText('Annullamento in corso')).toBeTruthy();
    expect(container.querySelector('.is-canceling')).toBeTruthy();
  });

  it('marks the processing file with a static indicator, leaving progress to the banner', () => {
    const { container } = render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile({ status: 'processing', isRetryingBlocks: true })}
          appState="processing"
          onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );
    expect(container.querySelector('.animate-pulse, .animate-spin')).toBeNull();
  });

  it('shows the active file with the transcription icon and waiting files with a clock', () => {
    render(
      <QueueWrapper>
        <QueueFileCard file={makeFile({ id: 'f1', status: 'processing' })} appState="processing" onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()} />
        <QueueFileCard file={makeFile({ id: 'f2' })} appState="processing" onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()} />
      </QueueWrapper>,
    );
    expect(screen.getAllByTestId('queue-icon-active')).toHaveLength(1);
    expect(screen.getAllByTestId('queue-icon-waiting')).toHaveLength(1);
  });

  it('puts the drag handle in the status icon slot instead of reserving a column for it', () => {
    const { container } = render(
      <QueueWrapper>
        <QueueFileCard file={makeFile({ id: 'f1', status: 'processing' })} appState="processing" onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()} showDragHandle />
        <QueueFileCard file={makeFile({ id: 'f2' })} appState="processing" onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()} showDragHandle />
      </QueueWrapper>,
    );
    expect(container.querySelector('.drag-handle-spacer')).toBeNull();
    const [activeSlot, queuedSlot] = Array.from(container.querySelectorAll('.queue-icon-slot'));
    expect(activeSlot.classList.contains('has-handle')).toBe(false);
    expect(activeSlot.querySelector('.drag-handle-btn')).toBeNull();
    expect(queuedSlot.classList.contains('has-handle')).toBe(true);
    const handle = screen.getByLabelText('Trascina per riordinare');
    expect(handle.parentElement).toBe(queuedSlot);
    expect(queuedSlot.querySelector('[data-testid="queue-icon-waiting"]')).toBeTruthy();
  });

  it('keeps the drag handle inside the queue item so it can stay hidden until hover or focus', () => {
    const { container } = render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile()}
          appState="idle"
          onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );
    const handle = screen.getByLabelText('Trascina per riordinare');
    expect(handle.closest('.queue-item')).toBe(container.querySelector('.queue-item'));
    expect(handle.classList.contains('drag-handle-btn')).toBe(true);
  });

  it('puts size and duration in a meta line under the file name', () => {
    render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile()}
          appState="idle"
          onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );
    const name = screen.getByRole('heading', { name: 'lezione.mp3' });
    const meta = name.nextElementSibling as HTMLElement;
    expect(meta.classList.contains('queue-card-meta')).toBe(true);
    expect(meta.textContent).toContain('1h 0m');
  });

  it('shows Riprendi CTA for resumable error (quota) when idle', () => {
    const onRetry = vi.fn();
    render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile({ status: 'error', errorText: 'quota_daily_limit_phase1' })}
          appState="idle"
          onRemove={vi.fn()} onRetry={onRetry} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );
    expect(screen.getByLabelText('Riprendi')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Riprendi'));
    expect(onRetry).toHaveBeenCalledWith('f1');
  });

  it('shows Riprendi CTA for a circuit-breaker paused file', () => {
    const onRetry = vi.fn();
    render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile({ status: 'paused', retryable: true, retryReason: 'circuit_breaker_paused' })}
          appState="idle"
          onRemove={vi.fn()} onRetry={onRetry} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );

    fireEvent.click(screen.getByLabelText('Riprendi'));
    expect(onRetry).toHaveBeenCalledWith('f1');
  });

  it('shows Riprendi CTA and warning badge styling for regenerate prompt timeout when idle', () => {
    const onRetry = vi.fn();
    const { container } = render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile({ status: 'error', errorText: 'regenerate_prompt_timeout' })}
          appState="idle"
          onRemove={vi.fn()} onRetry={onRetry} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );
    expect(screen.getByText(/Nessuna scelta/)).toBeTruthy();
    expect(container.querySelector('.is-warning')).toBeTruthy();
    expect(container.querySelector('.is-error')).toBeNull();
    fireEvent.click(screen.getByLabelText('Riprendi'));
    expect(onRetry).toHaveBeenCalledWith('f1');
  });

  it('shows Riprendi CTA for chunk_failed error when idle', () => {
    const onRetry = vi.fn();
    render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile({ status: 'error', errorText: 'phase1_chunk_failed_3', errorDetail: 'FFmpeg error: disk full' })}
          appState="idle"
          onRemove={vi.fn()} onRetry={onRetry} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );
    expect(screen.getByText(/FFmpeg error: disk full/)).toBeTruthy();
    expect(screen.getByLabelText('Riprendi')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Riprendi'));
    expect(onRetry).toHaveBeenCalledWith('f1');
    expect(screen.queryByLabelText('Riprova')).toBeNull();
  });

  it('shows Riprova icon button for non-resumable error when idle', () => {
    const onRetry = vi.fn();
    render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile({ status: 'error', errorText: 'html_export_failed' })}
          appState="idle"
          onRemove={vi.fn()} onRetry={onRetry} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );
    fireEvent.click(screen.getByLabelText('Riprova'));
    expect(onRetry).toHaveBeenCalledWith('f1');
    expect(screen.queryByLabelText('Riprendi')).toBeNull();
  });

  it('calls onRemove when remove button is clicked', () => {
    const onRemove = vi.fn();
    render(
      <QueueWrapper>
        <QueueFileCard file={makeFile()} appState="idle" onRemove={onRemove} onRetry={vi.fn()} onPreview={vi.fn()} />
      </QueueWrapper>,
    );
    fireEvent.click(screen.getByLabelText('Rimuovi'));
    expect(onRemove).toHaveBeenCalledWith('f1');
  });

  it('shows drag handle and remove button for queued file during processing', () => {
    const onRemove = vi.fn();
    render(
      <QueueWrapper>
        <QueueFileCard file={makeFile({ status: 'queued' })} appState="processing" onRemove={onRemove} onRetry={vi.fn()} onPreview={vi.fn()} showDragHandle={true} />
      </QueueWrapper>,
    );
    expect(screen.getByLabelText('Trascina per riordinare')).toBeTruthy();
    expect(screen.getByLabelText('Rimuovi')).toBeTruthy();
  });

  it('does not show drag handle or remove button for actively processing file', () => {
    render(
      <QueueWrapper>
        <QueueFileCard file={makeFile({ status: 'processing' })} appState="processing" onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()} showDragHandle={true} />
      </QueueWrapper>,
    );
    expect(screen.queryByLabelText('Trascina per riordinare')).toBeNull();
    expect(screen.queryByLabelText('Rimuovi')).toBeNull();
  });

  it('formats size and duration', () => {
    render(
      <QueueWrapper>
        <QueueFileCard file={makeFile()} appState="idle" onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()} />
      </QueueWrapper>,
    );
    expect(screen.getByText('1,0 MB')).toBeTruthy();
    expect(screen.getByText('1h 0m')).toBeTruthy();
  });

  it('shows the localized Italian message in both text and tooltip for structured error codes without errorDetail', () => {
    const { rerender } = render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile({ status: 'error', errorText: 'lost_file' })}
          appState="idle"
          onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );
    const lostSpan = screen.getByText(LOST_FILE_MESSAGE);
    expect(lostSpan.getAttribute('title')).toBe(LOST_FILE_MESSAGE);

    rerender(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile({ status: 'error', errorText: 'storage_full' })}
          appState="idle"
          onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );
    const storageSpan = screen.getByText(STORAGE_FULL_MESSAGE);
    expect(storageSpan.getAttribute('title')).toBe(STORAGE_FULL_MESSAGE);
  });

  it('keeps errorDetail in the tooltip when present', () => {
    render(
      <QueueWrapper>
        <QueueFileCard
          file={makeFile({ status: 'error', errorText: 'phase1_chunk_failed_3', errorDetail: 'FFmpeg error: disk full' })}
          appState="idle"
          onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()}
        />
      </QueueWrapper>,
    );
    const errorSpan = screen.getByText(/FFmpeg error: disk full/);
    expect(errorSpan.getAttribute('title')).toBe('FFmpeg error: disk full');
  });
});

describe('CompletedFileCard', () => {
  it('shows and opens the archive title when the session was renamed', () => {
    const onPreview = vi.fn();
    render(
      <CompletedFileCard
        file={makeFile({ status: 'done', outputHtml: '/out/file.html', title: 'Cardio 1' })}
        onRemove={vi.fn()} onPreview={onPreview}
      />,
    );
    expect(screen.getByText('Cardio 1')).toBeTruthy();
    expect(screen.queryByText('lezione.mp3')).toBeNull();
    fireEvent.click(screen.getByLabelText("Apri Cardio 1 nell'editor"));
    expect(onPreview.mock.calls[0][1]).toBe('Cardio 1');
  });

  it('shows and opens a completion saved without a title under the audio name minus its extension', () => {
    const onPreview = vi.fn();
    render(
      <CompletedFileCard
        file={makeFile({ status: 'done', outputHtml: '/out/file.html' })}
        onRemove={vi.fn()} onPreview={onPreview}
      />,
    );
    expect(screen.getByText('lezione')).toBeTruthy();
    expect(screen.queryByText('lezione.mp3')).toBeNull();
    fireEvent.click(screen.getByLabelText("Apri lezione nell'editor"));
    expect(onPreview.mock.calls[0][1]).toBe('lezione');
  });

  it('puts its secondary actions on the card instead of a ⋮ menu', () => {
    render(
      <CompletedFileCard
        file={makeFile({ status: 'done', outputHtml: '/out/file.html' })}
        isNewest={false}
        onRemove={vi.fn()} onPreview={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText('Altre opzioni')).toBeNull();
    expect(screen.getByRole('button', { name: 'Rimuovi dai Recenti' })).toBeTruthy();
  });

  it('opens the editor from Apri', () => {
    const onPreview = vi.fn();
    render(
      <CompletedFileCard
        file={makeFile({ status: 'done', outputHtml: '/out/file.html' })}
        isNewest={false}
        onRemove={vi.fn()} onPreview={onPreview}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Apri' }));
    expect(onPreview).toHaveBeenCalledWith('/out/file.html', 'lezione', undefined, 'f1', undefined);
  });

  it('removes from Recenti with a plain ✕, not a red delete that reads as losing the sbobina', () => {
    const onRemove = vi.fn();
    const onPreview = vi.fn();
    render(
      <CompletedFileCard
        file={makeFile({ status: 'done', outputHtml: '/out/file.html' })}
        isNewest={false}
        onRemove={onRemove} onPreview={onPreview}
      />,
    );
    const remove = screen.getByRole('button', { name: 'Rimuovi dai Recenti' });
    expect(remove.getAttribute('title')).toContain("resta nell'Archivio");
    expect(remove.className).not.toContain('is-danger');
    fireEvent.click(remove);
    expect(onRemove).toHaveBeenCalledWith('f1');
    expect(onPreview).not.toHaveBeenCalled();
  });

  it('calls onPreview when card is clicked (isClickable)', () => {
    const onPreview = vi.fn();
    render(
      <CompletedFileCard
        file={makeFile({ status: 'done', outputHtml: '/out/file.html', path: '/src/f.mp3' })}
        isNewest={false}
        onRemove={vi.fn()} onPreview={onPreview}
      />,
    );
    fireEvent.click(screen.getByText('lezione'));
    expect(onPreview).toHaveBeenCalledWith('/out/file.html', 'lezione', '/src/f.mp3', 'f1', undefined);
  });

  it('passes outputDir as sessionDir when previewing a completed file', () => {
    const onPreview = vi.fn();
    render(
      <CompletedFileCard
        file={makeFile({ status: 'done', outputHtml: '/out/file.html', outputDir: '/sessions/s1', path: '/src/f.mp3' })}
        isNewest={false}
        onRemove={vi.fn()} onPreview={onPreview}
      />,
    );
    fireEvent.click(screen.getByText('lezione'));
    expect(onPreview).toHaveBeenCalledWith('/out/file.html', 'lezione', '/src/f.mp3', 'f1', '/sessions/s1');
  });

  it('renders the collection indicator for completed files', () => {
    render(
      <CompletedFileCard
        file={makeFile({ status: 'done', outputHtml: '/out/file.html' })}
        isNewest={false}
        onRemove={vi.fn()} onPreview={vi.fn()}
        currentFolder={{ name: 'Corso A', color: '#4D96FF' }}
      />,
    );
    expect(screen.getByTitle('Raccolta: Corso A')).toBeTruthy();
  });

  it('offers no Apri cartella: the sbobine are in the browser, not in a folder', () => {
    render(
      <CompletedFileCard
        file={makeFile({ status: 'done', outputHtml: '/out/file.html', outputDir: '/out' })}
        isNewest={false}
        onRemove={vi.fn()} onPreview={vi.fn()}
      />,
    );
    expect(screen.queryByText('Apri nel browser')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apri cartella' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Rimuovi dai Recenti' })).toBeTruthy();
  });

  it('shows the effective model for a regenerated legacy queue entry without a fallback badge', () => {
    render(
      <CompletedFileCard
        file={makeFile({ status: 'done', effectiveModel: 'gemini-2.5-flash' })}
        isNewest={false}
        onRemove={vi.fn()} onPreview={vi.fn()}
      />,
    );
    expect(screen.getByText('2.5-flash')).toBeTruthy();
    expect(screen.queryByText('3.6-flash')).toBeNull();
    expect(screen.queryByText(/fallback/i)).toBeNull();
  });
});

describe('CompletedFileCard fresh highlight', () => {
  it('highlights a sbobina that has just finished', () => {
    const { container } = render(
      <CompletedFileCard
        file={makeFile({ status: 'done', outputHtml: '/out/file.html', completedAt: Date.now() })}
        onRemove={vi.fn()} onPreview={vi.fn()}
      />,
    );
    expect(container.querySelector('.queue-card.is-fresh')).toBeTruthy();
  });

  it('does not highlight completions restored from an earlier run', () => {
    const { container } = render(
      <CompletedFileCard
        file={makeFile({ status: 'done', outputHtml: '/out/file.html', completedAt: Date.now() - 60_000 })}
        onRemove={vi.fn()} onPreview={vi.fn()}
      />,
    );
    expect(container.querySelector('.queue-card.is-fresh')).toBeNull();
  });
});

describe('CompletedFileCard open affordance', () => {
  const openableFile = () => makeFile({ status: 'done', outputHtml: '/out/file.html', path: '/src/f.mp3', outputDir: '/sessions/s1' });

  it('shows an Apri button that opens the editor once, next to the remove icon', () => {
    const onPreview = vi.fn();
    render(<CompletedFileCard file={openableFile()} onRemove={vi.fn()} onPreview={onPreview} />);
    const openButton = screen.getByRole('button', { name: 'Apri' });
    expect(openButton.className).toContain('completed-open-button');
    // Its arrow moves the way it points on hover (index.css).
    expect(openButton.querySelector('svg.lucide-arrow-up-right')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Rimuovi dai Recenti' })).toBeTruthy();
    fireEvent.click(openButton);
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(onPreview).toHaveBeenCalledWith('/out/file.html', 'lezione', '/src/f.mp3', 'f1', '/sessions/s1');
  });

  it('makes the card focusable and opens the editor with Enter or Space', () => {
    const onPreview = vi.fn();
    const { container } = render(<CompletedFileCard file={openableFile()} onRemove={vi.fn()} onPreview={onPreview} />);
    const card = container.querySelector('.queue-card') as HTMLElement;
    expect(card.tabIndex).toBe(0);
    expect(card.getAttribute('aria-label')).toBe("Apri lezione nell'editor");
    fireEvent.keyDown(card, { key: 'Enter' });
    fireEvent.keyDown(card, { key: ' ' });
    expect(onPreview).toHaveBeenCalledTimes(2);
  });

  it('leaves Enter on inner buttons to their own action', () => {
    const onPreview = vi.fn();
    render(<CompletedFileCard file={openableFile()} onRemove={vi.fn()} onPreview={onPreview} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Rimuovi dai Recenti' }), { key: 'Enter' });
    expect(onPreview).not.toHaveBeenCalled();
  });

  it('offers no open affordance or focus stop without an output', () => {
    const { container } = render(<CompletedFileCard file={makeFile({ status: 'done' })} onRemove={vi.fn()} onPreview={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Apri' })).toBeNull();
    expect((container.querySelector('.queue-card') as HTMLElement).hasAttribute('tabindex')).toBe(false);
  });

  it('keeps the meta line quiet and the warning prominent', () => {
    const { container, rerender } = render(
      <CompletedFileCard file={makeFile({ status: 'done', outputHtml: '/out/file.html', completedAt: Date.now() - 3_600_000 })} onRemove={vi.fn()} onPreview={vi.fn()} />,
    );
    const meta = container.querySelector('.queue-card-meta') as HTMLElement;
    expect(meta).toBeTruthy();
    expect(meta.innerHTML).not.toContain('--success-text');
    rerender(
      <CompletedFileCard file={makeFile({ status: 'done', outputHtml: '/out/file.html', completionStatus: 'completed_with_warnings', revisionFailedBlocks: [2] })} onRemove={vi.fn()} onPreview={vi.fn()} />,
    );
    expect(screen.getByText('Completata con avvisi').className).toContain('--warning-text');
    expect(screen.getByText(/1 blocco non revisionato/).className).toContain('--warning-text');
  });

  // A retry the hook already explained must end at the button, not as an unhandled rejection.
  it('retries the failed revision blocks once and settles a failure the user was told about', async () => {
    const { RevisionRetryError } = await import('../hooks/useRevisionRetry');
    let reject!: (error: Error) => void;
    const retry = vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail; }));
    render(
      <CompletedFileCard
        file={makeFile({ status: 'done', outputHtml: '/out/file.html', outputDir: '/out/session', completionStatus: 'completed_with_warnings', revisionFailedBlocks: [2] })}
        onRemove={vi.fn()} onPreview={vi.fn()} onRetryFailedRevisionBlocks={retry}
      />,
    );
    const button = screen.getByRole('button', { name: 'Riprova revisione' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledWith('/out/session', expect.any(String));

    await act(async () => { reject(new RevisionRetryError('Retry non riuscito.')); });
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it('labels "Chiavi di riserva" on wider screens and shows it as an icon on a phone', () => {
    const file = makeFile({ status: 'error', errorText: 'quota_daily_limit_phase1', size: 293_400_000 });
    const card = () => (
      <QueueWrapper>
        <QueueFileCard file={file} appState="idle" onRemove={vi.fn()} onRetry={vi.fn()} onPreview={vi.fn()} onOpenSettings={vi.fn()} />
      </QueueWrapper>
    );
    const { unmount } = render(card());
    expect(screen.getByRole('button', { name: 'Chiavi di riserva' }).textContent).toBe('Chiavi di riserva');
    unmount();

    // The labelled pill squeezed the name to nothing and let the size run under it.
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      render(card());
      const button = screen.getByRole('button', { name: 'Chiavi di riserva' });
      expect(button.textContent).toBe('');
      expect(button.classList.contains('compact-icon-button')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('wraps the meta line on wider screens instead of cutting "6 ore fa" to "6 ore f"', () => {
    const { container } = render(
      <CompletedFileCard file={makeFile({ status: 'done', outputHtml: '/out/file.html', size: 293_400_000, effectiveModel: 'gemini-2.5-flash', completedAt: Date.now() - 6 * 3_600_000 })} onRemove={vi.fn()} onPreview={vi.fn()} />,
    );
    const meta = container.querySelector('.queue-card-meta') as HTMLElement;
    expect(meta.textContent).toContain('6 ore fa');
    expect(meta.classList.contains('flex-wrap')).toBe(true);
    expect(meta.classList.contains('overflow-hidden')).toBe(false);
  });

  it('keeps the meta line to one line on a phone, the time whole and the rest shortened', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      const { container } = render(
        <CompletedFileCard file={makeFile({ status: 'done', outputHtml: '/out/file.html', size: 293_400_000, effectiveModel: 'gemini-2.5-flash', completedAt: Date.now() - 6 * 3_600_000 })} onRemove={vi.fn()} onPreview={vi.fn()} />,
      );
      const meta = container.querySelector('.queue-card-meta') as HTMLElement;
      expect(meta.classList.contains('flex-nowrap')).toBe(true);
      expect(screen.getByText('6 ore fa').classList.contains('shrink-0')).toBe(true);
      expect(screen.getByText('279,8 MB').classList.contains('truncate')).toBe(true);
      expect(screen.getByText('2.5-flash').classList.contains('truncate')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

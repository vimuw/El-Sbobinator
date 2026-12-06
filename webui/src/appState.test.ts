import { describe, expect, it } from 'vitest';

import { createInitialProcessingState, doneFileTitle, getDoneFiles, getPendingFiles, initialProcessingState, isSuccessfulProcessDone, processingReducer, type FileItem, type ProcessingAction } from './appState';


function makeFile(overrides: Partial<FileItem> = {}): FileItem {
  return {
    id: 'file-1',
    name: 'lesson.mp3',
    size: 1024,
    duration: 60,
    status: 'queued',
    progress: 0,
    phase: 0,
    ...overrides,
  };
}


describe('getPendingFiles / getDoneFiles selectors', () => {
  const queued = makeFile({ id: 'q', status: 'queued' });
  const processing = makeFile({ id: 'p', status: 'processing' });
  const error = makeFile({ id: 'e', status: 'error' });
  const done1 = makeFile({ id: 'd1', status: 'done', progress: 100, phase: 3, completedAt: 1000 });
  const done2 = makeFile({ id: 'd2', status: 'done', progress: 100, phase: 3, completedAt: 3000 });
  const done3 = makeFile({ id: 'd3', status: 'done', progress: 100, phase: 3, completedAt: 2000 });
  const mixed = [queued, processing, error, done1, done2, done3];

  it('getPendingFiles excludes all done files', () => {
    const result = getPendingFiles(mixed);
    expect(result.every(f => f.status !== 'done')).toBe(true);
    expect(result.map(f => f.id)).toEqual(['q', 'p', 'e']);
  });

  it('getPendingFiles returns an empty array when all files are done', () => {
    expect(getPendingFiles([done1, done2])).toEqual([]);
  });

  it('getDoneFiles includes only done files sorted by completedAt descending', () => {
    const result = getDoneFiles(mixed);
    expect(result.map(f => f.id)).toEqual(['d2', 'd3', 'd1']); // 3000, 2000, 1000
  });

  it('getDoneFiles treats missing completedAt as 0 (sorts last)', () => {
    const legacy = makeFile({ id: 'leg', status: 'done', progress: 100, phase: 3 }); // no completedAt
    const result = getDoneFiles([legacy, done1]);
    expect(result.map(f => f.id)).toEqual(['d1', 'leg']); // 1000 > 0
  });

  it('isSuccessfulProcessDone only returns true for all-success completions', () => {
    expect(isSuccessfulProcessDone({ completed: 1, failed: 0, total: 1 })).toBe(true);
    expect(isSuccessfulProcessDone({ completed: 0, completed_with_warnings: 1, failed: 0, total: 1 })).toBe(false);
    expect(isSuccessfulProcessDone({ completed: 1, completed_with_warnings: 1, failed: 0, total: 2 })).toBe(false);
    expect(isSuccessfulProcessDone({ completed: 0, failed: 1, total: 1 })).toBe(false);
    expect(isSuccessfulProcessDone({ completed: 1, failed: 1, total: 2 })).toBe(false);
    expect(isSuccessfulProcessDone({ cancelled: true, completed: 1, failed: 0, total: 1 })).toBe(false);
    expect(isSuccessfulProcessDone(undefined)).toBe(false);
  });
});

describe('processingReducer', () => {
  it('adds and reorders queued files', () => {
    const first = makeFile({ id: 'a', name: 'a.mp3' });
    const second = makeFile({ id: 'b', name: 'b.mp3' });

    let state = processingReducer(initialProcessingState, { type: 'queue/add', files: [first, second] });
    state = processingReducer(state, { type: 'queue/reorder', fromIndex: 1, toIndex: 0 });

    expect(state.files.map(file => file.id)).toEqual(['b', 'a']);
  });

  it('marks current file as processing and completes it', () => {
    const file = makeFile({ id: 'abc' });
    let state = processingReducer(initialProcessingState, { type: 'queue/add', files: [file] });

    state = processingReducer(state, {
      type: 'bridge/set_current_file',
      data: { id: 'abc', index: 0, total: 1 },
    });
    expect(state.appState).toBe('processing');
    expect(state.files[0].status).toBe('processing');

    state = processingReducer(state, {
      type: 'bridge/file_done',
      data: { id: 'abc', index: 0, output_html: 'out.html', output_dir: 'dir' },
    });
    expect(state.files[0].status).toBe('done');
    expect(state.files[0].outputHtml).toBe('out.html');
  });

  it('bridge/file_done records completed_with_warnings status', () => {
    const file = makeFile({ id: 'abc' });
    const state = processingReducer(
      { ...initialProcessingState, files: [file] },
      {
        type: 'bridge/file_done',
        data: {
          id: 'abc',
          index: 0,
          output_html: 'out.html',
          output_dir: 'dir',
          completion_status: 'completed_with_warnings',
          revision_failed_blocks: [2],
        },
      },
    );
    expect(state.files[0].completionStatus).toBe('completed_with_warnings');
    expect(state.files[0].revisionFailedBlocks).toEqual([2]);
  });

  it('resets error files to queued on retry_failed', () => {
    const failed = makeFile({ id: 'f1', status: 'error', progress: 0, phase: 0, errorText: 'timeout' });
    const done = makeFile({ id: 'f2', status: 'done', progress: 100, phase: 3 });
    const queued = makeFile({ id: 'f3', status: 'queued' });
    const state = processingReducer(
      { ...initialProcessingState, files: [failed, done, queued] },
      { type: 'queue/retry_failed' },
    );
    expect(state.files[0].status).toBe('queued');
    expect(state.files[0].progress).toBe(0);
    expect(state.files[0].phase).toBe(0);
    expect(state.files[0].errorText).toBeUndefined();
    expect(state.files[1].status).toBe('done');
    expect(state.files[2].status).toBe('queued');
  });

  it('bridge/update_progress updates activeProgress without mutating files identity', () => {
    const file = makeFile({ id: 'x', status: 'processing' });
    const s0 = processingReducer(initialProcessingState, { type: 'queue/add', files: [file] });
    const s1 = processingReducer(s0, { type: 'bridge/update_progress', value: 0.55 });
    expect(s1.activeProgress).toBe(55);
    expect(s1.files).toBe(s0.files); // same array reference
  });

  it('bridge/file_done takes the archive title, unless the sbobina already has one', () => {
    const files = [makeFile({ id: 'a', name: 'Fisiologia - lezione 3.mp3' }), makeFile({ id: 'b', name: 'b.mp3', title: 'Rinominata' })];
    let state = processingReducer({ ...initialProcessingState, files }, { type: 'bridge/file_done', data: { id: 'a', index: 0, output_dir: 'a', title: 'Fisiologia - lezione 3' } });
    state = processingReducer(state, { type: 'bridge/file_done', data: { id: 'b', index: 0, output_dir: 'b', title: 'b' } });
    expect(state.files.map(file => file.title)).toEqual(['Fisiologia - lezione 3', 'Rinominata']);
    // The audio file's name stays as it is: duplicate checks compare it.
    expect(state.files[0].name).toBe('Fisiologia - lezione 3.mp3');
  });

  it('doneFileTitle drops only the last extension of an untitled completion', () => {
    expect(doneFileTitle({ name: 'Fisiologia - lezione 3.mp3' })).toBe('Fisiologia - lezione 3');
    expect(doneFileTitle({ name: 'Cap. 2.1 ripasso.m4a' })).toBe('Cap. 2.1 ripasso');
    expect(doneFileTitle({ name: 'senza-estensione' })).toBe('senza-estensione');
    expect(doneFileTitle({ name: 'lezione.mp3', title: 'Cardio 1' })).toBe('Cardio 1');
  });

  it('bridge/file_done sets completedAt to a current timestamp', () => {
    const before = Date.now();
    const file = makeFile({ id: 'x' });
    const state = processingReducer(
      { ...initialProcessingState, files: [file] },
      { type: 'bridge/file_done', data: { id: 'x', index: 0, output_html: 'out.html', output_dir: 'dir' } },
    );
    const after = Date.now();
    const { completedAt } = state.files[0];
    expect(typeof completedAt).toBe('number');
    expect(completedAt!).toBeGreaterThanOrEqual(before);
    expect(completedAt!).toBeLessThanOrEqual(after);
  });

  it('queue/update_revision_failed_blocks matches by fileId first', () => {
    const files = [
      makeFile({ id: 'target', status: 'done', outputDir: 'C:/sessions/new', revisionFailedBlocks: [1, 2] }),
      makeFile({ id: 'other', status: 'done', outputDir: 'C:/sessions/old', revisionFailedBlocks: [3] }),
    ];
    const state = { ...initialProcessingState, structuralVersion: 2, files };
    const next = processingReducer(state, {
      type: 'queue/update_revision_failed_blocks',
      fileId: 'target',
      sessionDir: 'C:/sessions/old',
      blocks: [],
      htmlPath: 'out.html',
      effectiveModel: 'gemini-test',
    });

    expect(next.structuralVersion).toBe(3);
    expect(next.files[0].revisionFailedBlocks).toEqual([]);
    expect(next.files[0].outputHtml).toBe('out.html');
    expect(next.files[0].effectiveModel).toBe('gemini-test');
    expect(next.files[1].revisionFailedBlocks).toEqual([3]);
  });

  it('queue/update_revision_failed_blocks falls back to normalized outputDir when fileId is missing', () => {
    const file = makeFile({ id: 'target', status: 'done', outputDir: 'C:\\Sessions\\Done\\', revisionFailedBlocks: [1] });
    const state = { ...initialProcessingState, structuralVersion: 5, files: [file] };
    const next = processingReducer(state, {
      type: 'queue/update_revision_failed_blocks',
      sessionDir: 'c:/sessions/done',
      blocks: [],
    });

    expect(next.structuralVersion).toBe(6);
    expect(next.files[0].revisionFailedBlocks).toEqual([]);
  });

  it('queue/update_revision_failed_blocks leaves state unchanged when no file matches', () => {
    const file = makeFile({ id: 'target', status: 'done', outputDir: 'C:/sessions/done', revisionFailedBlocks: [1] });
    const state = { ...initialProcessingState, structuralVersion: 5, files: [file] };
    const next = processingReducer(state, {
      type: 'queue/update_revision_failed_blocks',
      fileId: 'missing',
      sessionDir: 'C:/sessions/missing',
      blocks: [],
    });

    expect(next).toBe(state);
  });

  it('queue/prepend prepends files to the front of the queue', () => {
    const existing = [makeFile({ id: 'file-1' }), makeFile({ id: 'file-2' })];
    const newFile = makeFile({ id: 'file-prepended' });
    const state = { ...initialProcessingState, files: existing, structuralVersion: 1 };
    const next = processingReducer(state, { type: 'queue/prepend', files: [newFile] });
    expect(next.structuralVersion).toBe(2);
    expect(next.files.map(f => f.id)).toEqual(['file-prepended', 'file-1', 'file-2']);
  });

  it('queue/set_retrying_blocks moves retrying file to front with processing status and resets to done on false', () => {
    const files = [
      makeFile({ id: 'q1', status: 'queued' }),
      makeFile({ id: 'done-1', status: 'done', isRetryingBlocks: false }),
    ];
    const state = { ...initialProcessingState, files, structuralVersion: 1 };
    const retrying = processingReducer(state, {
      type: 'queue/set_retrying_blocks',
      id: 'done-1',
      value: true,
    });
    expect(retrying.structuralVersion).toBe(2);
    expect(retrying.files[0].id).toBe('done-1');
    expect(retrying.files[0].status).toBe('processing');
    expect(retrying.files[0].isRetryingBlocks).toBe(true);
    expect(retrying.files[1].id).toBe('q1');

    const finished = processingReducer(retrying, {
      type: 'queue/set_retrying_blocks',
      id: 'done-1',
      value: false,
    });
    expect(finished.structuralVersion).toBe(3);
    expect(finished.files[0].id).toBe('done-1');
    expect(finished.files[0].status).toBe('done');
    expect(finished.files[0].isRetryingBlocks).toBe(false);
  });

  it('keeps an old archive session in Recenti once its retry finishes, even with three newer completions', () => {
    const recent = [4000, 5000, 6000].map((completedAt, i) => makeFile({ id: `recent-${i}`, status: 'done', completedAt }));
    const old = makeFile({ id: 'archive-old', status: 'processing', isRetryingBlocks: true, completedAt: 1000 });
    const state = { ...initialProcessingState, files: [old, ...recent], structuralVersion: 1 };

    const finished = processingReducer(state, { type: 'queue/set_retrying_blocks', id: 'archive-old', value: false });

    const done = getDoneFiles(finished.files);
    expect(done).toHaveLength(3);
    expect(done[0].id).toBe('archive-old');
    expect(done[0].completedAt).toBeGreaterThan(6000);
  });

  it('does not refresh completedAt when a file that is not retrying is reset again', () => {
    const file = makeFile({ id: 'done-1', status: 'done', isRetryingBlocks: false, completedAt: 1000 });
    const state = { ...initialProcessingState, files: [file], structuralVersion: 1 };
    const next = processingReducer(state, { type: 'queue/set_retrying_blocks', id: 'done-1', value: false });
    expect(next.files[0].completedAt).toBe(1000);
  });

  it('keeps only the three latest completions when a new file finishes', () => {
    const files = [
      makeFile({ id: 'q1', status: 'queued' }),
      makeFile({ id: 'd1', status: 'done', progress: 100, phase: 3, completedAt: 1 }),
      makeFile({ id: 'd2', status: 'done', progress: 100, phase: 3, completedAt: 2 }),
      makeFile({ id: 'e1', status: 'error', progress: 0, phase: 0 }),
      makeFile({ id: 'd3', status: 'done', progress: 100, phase: 3, completedAt: 3 }),
      makeFile({ id: 'p1', status: 'processing' }),
    ];
    const state = processingReducer(
      { ...initialProcessingState, files },
      { type: 'bridge/file_done', data: { id: 'p1', output_html: '/s/p1/out.html', output_dir: '/s/p1' } } as ProcessingAction,
    );
    // The oldest completion leaves Recenti; queued and failed files are untouched.
    expect(state.files.map(f => f.id)).toEqual(['q1', 'd2', 'e1', 'd3', 'p1']);
    expect(state.structuralVersion).toBe(initialProcessingState.structuralVersion + 1);
  });

  it('drops a deleted archive session from Recenti but never queued work for it', () => {
    const files = [
      makeFile({ id: 'd1', status: 'done', progress: 100, phase: 3, completedAt: 1, outputDir: 'C:\\S\\one' }),
      makeFile({ id: 'd2', status: 'done', progress: 100, phase: 3, completedAt: 2, outputDir: 'C:\\S\\two' }),
      makeFile({ id: 'q1', status: 'queued', outputDir: 'C:\\S\\one' }),
    ];
    const state = processingReducer(
      { ...initialProcessingState, files },
      { type: 'queue/remove_sessions', sessionDirs: ['c:/s/one/'] },
    );
    expect(state.files.map(f => f.id)).toEqual(['d2', 'q1']);
    const unchanged = { ...initialProcessingState, files };
    expect(processingReducer(unchanged, { type: 'queue/remove_sessions', sessionDirs: ['c:/s/other'] })).toBe(unchanged);
  });

  it('shows an archive rename in Recenti while keeping the audio name for duplicate checks', () => {
    const files = [
      makeFile({ id: 'd1', name: 'lezione.mp3', status: 'done', progress: 100, phase: 3, completedAt: 1, outputDir: '/s/one' }),
    ];
    const state = processingReducer(
      { ...initialProcessingState, files },
      { type: 'queue/rename_session', sessionDir: '/s/one/', title: 'Cardio 1' },
    );
    expect(state.files[0]).toMatchObject({ name: 'lezione.mp3', title: 'Cardio 1' });
  });

  it('caps completions restored from an older, longer queue', () => {
    const restored = Array.from({ length: 5 }, (_, i) =>
      makeFile({ id: `d${i}`, status: 'done', progress: 100, phase: 3, completedAt: i }),
    );
    const state = processingReducer(initialProcessingState, { type: 'queue/add', files: restored });
    expect(state.files.map(f => f.id)).toEqual(['d2', 'd3', 'd4']);
  });

  it('queue/reorder returns same state when fromIndex equals toIndex', () => {
    const files = [makeFile({ id: 'a' }), makeFile({ id: 'b' })];
    const state = { ...initialProcessingState, files };
    const next = processingReducer(state, { type: 'queue/reorder', fromIndex: 0, toIndex: 0 });
    expect(next).toBe(state);
  });

  it('queue/reorder returns same state when fromIndex is out of bounds', () => {
    const files = [makeFile({ id: 'a' })];
    const state = { ...initialProcessingState, files };
    const next = processingReducer(state, { type: 'queue/reorder', fromIndex: 5, toIndex: 0 });
    expect(next).toBe(state);
  });

  it('queue/update_source does not alter non-matching files', () => {
    const files = [makeFile({ id: 'x' }), makeFile({ id: 'y' })];
    const state = processingReducer(
      { ...initialProcessingState, files },
      { type: 'queue/update_source', id: 'x', path: '/new.mp3', name: 'new.mp3' },
    );
    expect(state.files[1].id).toBe('y');
  });

  it('queue/remove removes the targeted file', () => {
    const files = [makeFile({ id: 'del' }), makeFile({ id: 'keep' })];
    const state = processingReducer(
      { ...initialProcessingState, files },
      { type: 'queue/remove', id: 'del' },
    );
    expect(state.files.map(f => f.id)).toEqual(['keep']);
  });

  it('queue/update_source updates path/name/size/duration for matching file', () => {
    const file = makeFile({ id: 'src1', path: '/old.mp3', name: 'old.mp3', size: 100, duration: 10 });
    const state = processingReducer(
      { ...initialProcessingState, files: [file] },
      { type: 'queue/update_source', id: 'src1', path: '/new.mp3', name: 'new.mp3', size: 200, duration: 20 },
    );
    expect(state.files[0].path).toBe('/new.mp3');
    expect(state.files[0].name).toBe('new.mp3');
    expect(state.files[0].size).toBe(200);
  });

  it('queue/update_source can match completed files by sessionDir', () => {
    const file = makeFile({ id: 'done1', outputDir: '/sessions/s1', path: '/old.mp3', name: 'old.mp3' });
    const state = processingReducer(
      { ...initialProcessingState, files: [file] },
      { type: 'queue/update_source', sessionDir: '/sessions/s1', path: '/new.mp3', name: 'new.mp3' },
    );
    expect(state.files[0].path).toBe('/new.mp3');
    expect(state.files[0].name).toBe('new.mp3');
  });

  it('queue/retry_one resets only the targeted error file', () => {
    const files = [
      makeFile({ id: 'a', status: 'error', errorText: 'fail', progress: 0, phase: 0 }),
      makeFile({ id: 'b', status: 'error', errorText: 'fail2', progress: 0, phase: 0 }),
    ];
    const state = processingReducer(
      { ...initialProcessingState, files },
      { type: 'queue/retry_one', id: 'a' },
    );
    expect(state.files[0].status).toBe('queued');
    expect(state.files[0].errorText).toBeUndefined();
    expect(state.files[1].status).toBe('error');
  });

  it('queue/retry_one preserves an explicit force retry for paused files', () => {
    const file = makeFile({
      id: 'paused',
      status: 'paused',
      retryable: true,
      retryReason: 'circuit_breaker_paused',
    });
    const queued = processingReducer(
      { ...initialProcessingState, files: [file] },
      { type: 'queue/retry_one', id: 'paused' },
    );

    expect(queued.files[0].status).toBe('queued');
    expect(queued.files[0].forceRetry).toBe(true);

    const processing = processingReducer(queued, {
      type: 'bridge/set_current_file',
      data: { id: 'paused', index: 0, total: 1 },
    });
    expect(processing.files[0].forceRetry).toBeUndefined();
  });

  it('queue/clear_all removes non-done files', () => {
    const state = processingReducer(
      { ...initialProcessingState, files: [makeFile()] },
      { type: 'queue/clear_all' },
    );
    expect(state.files).toEqual([]);
  });

  it('queue/clear_all preserves done files', () => {
    const done = makeFile({ id: 'd1', status: 'done', progress: 100, phase: 3, completedAt: 1000 });
    const queued = makeFile({ id: 'q1', status: 'queued' });
    const error = makeFile({ id: 'e1', status: 'error', errorText: 'fail' });
    const state = processingReducer(
      { ...initialProcessingState, files: [done, queued, error] },
      { type: 'queue/clear_all' },
    );
    expect(state.files).toEqual([done]);
  });

  it('app/set_status changes appState', () => {
    const state = processingReducer(initialProcessingState, { type: 'app/set_status', status: 'canceling' });
    expect(state.appState).toBe('canceling');
  });

  it('default case returns same state for unknown action', () => {
    // @ts-expect-error testing unknown action type
    const state = processingReducer(initialProcessingState, { type: 'unknown/action' });
    expect(state).toBe(initialProcessingState);
  });

  it('queue/update_source falls back to existing duration when not provided', () => {
    const file = makeFile({ id: 'u', duration: 60 });
    const state = processingReducer(
      { ...initialProcessingState, files: [file] },
      { type: 'queue/update_source', id: 'u', path: '/new.mp3', name: 'new.mp3' },
    );
    expect(state.files[0].duration).toBe(60);
  });

  it('bridge/update_progress returns same state when progress value is unchanged', () => {
    const base = { ...initialProcessingState, activeProgress: 55 };
    const next = processingReducer(base, { type: 'bridge/update_progress', value: 0.55 });
    expect(next).toBe(base);
  });

  it('bridge/set_work_totals falls back to existing values when data fields are null', () => {
    const base = { ...initialProcessingState, workTotals: { chunks: 5, macro: 4 } };
    const state = processingReducer(
      base,
      { type: 'bridge/set_work_totals', data: { chunks: null, macro: null } },
    );
    expect(state.workTotals).toEqual({ chunks: 5, macro: 4 });
  });

  it('bridge/set_work_totals updates workTotals', () => {
    const state = processingReducer(
      initialProcessingState,
      { type: 'bridge/set_work_totals', data: { chunks: 10, macro: 8 } },
    );
    expect(state.workTotals).toEqual({ chunks: 10, macro: 8 });
  });

  it('bridge/update_work_done updates workDone for a kind', () => {
    const state = processingReducer(
      initialProcessingState,
      { type: 'bridge/update_work_done', data: { kind: 'chunks', done: 5 } },
    );
    expect(state.workDone.chunks).toBe(5);
  });

  it('keeps the lecture length and the minutes covered, for the banner headline', () => {
    let state = processingReducer(initialProcessingState, { type: 'bridge/set_work_totals', data: { chunks: 10, macro: null, audio_sec: 7800 } });
    // The revision totals come without the length: it stays.
    state = processingReducer(state, { type: 'bridge/set_work_totals', data: { chunks: 10, macro: 6, audio_sec: null } });
    expect(state.workTotals).toEqual({ chunks: 10, macro: 6, audioSec: 7800 });

    state = processingReducer(state, { type: 'bridge/update_work_done', data: { kind: 'chunks', done: 3, audio_sec: 2580 } });
    expect(state.workDone).toEqual({ chunks: 3, macro: 0, audioSec: 2580 });
    // Sections do not move the minutes.
    state = processingReducer(state, { type: 'bridge/update_work_done', data: { kind: 'macro', done: 1, audio_sec: 99 } });
    expect(state.workDone).toEqual({ chunks: 3, macro: 1, audioSec: 2580 });
  });

  it('starts each file with no counters, so the last file length does not show', () => {
    const base = { ...initialProcessingState, workTotals: { chunks: 10, macro: 6, audioSec: 7800 }, workDone: { chunks: 10, macro: 6, audioSec: 7800 } };
    const state = processingReducer(base, { type: 'bridge/set_current_file', data: { id: 'next', index: 1, total: 2 } });
    expect(state.workTotals).toEqual({ chunks: 0, macro: 0 });
    expect(state.workDone).toEqual({ chunks: 0, macro: 0 });
  });

  it('bridge/update_work_done returns same state when value is unchanged', () => {
    const base = { ...initialProcessingState, workDone: { chunks: 5, macro: 0 } };
    const next = processingReducer(base, { type: 'bridge/update_work_done', data: { kind: 'chunks', done: 5 } });
    expect(next).toBe(base);
  });

  it('bridge/process_done with cancelled=true does not touch queued files', () => {
    const files = [
      makeFile({ id: 'p1', status: 'processing' }),
      makeFile({ id: 'q1', status: 'queued' }),
    ];
    const state = processingReducer(
      { ...initialProcessingState, files },
      { type: 'bridge/process_done', data: { cancelled: true, total: 1 } },
    );
    expect(state.files[1].status).toBe('queued');
  });

  it('bridge/set_current_file does not alter non-matching files', () => {
    const files = [makeFile({ id: 'active' }), makeFile({ id: 'other' })];
    const state = processingReducer(
      { ...initialProcessingState, files },
      { type: 'bridge/set_current_file', data: { id: 'active', index: 0, total: 2 } },
    );
    expect(state.files[1].status).toBe('queued');
  });

  it('bridge/file_failed uses fallback message when error is undefined', () => {
    const file = makeFile({ id: 'f', status: 'processing' });
    const state = processingReducer(
      { ...initialProcessingState, files: [file] },
      { type: 'bridge/file_failed', data: { id: 'f', index: 0, error: undefined } },
    );
    expect(state.files[0].errorText).toBe('Elaborazione non completata.');
  });


  it('bridge/file_done does not alter non-matching files', () => {
    const files = [makeFile({ id: 'target' }), makeFile({ id: 'other' })];
    const state = processingReducer(
      { ...initialProcessingState, files },
      { type: 'bridge/file_done', data: { id: 'target', index: 0, output_html: 'out.html', output_dir: 'dir' } },
    );
    expect(state.files[1].status).toBe('queued');
  });

  it('bridge/file_failed does not alter non-matching files', () => {
    const files = [makeFile({ id: 'fail1', status: 'processing' }), makeFile({ id: 'ok', status: 'queued' })];
    const state = processingReducer(
      { ...initialProcessingState, files },
      { type: 'bridge/file_failed', data: { id: 'fail1', index: 0, error: 'timeout' } },
    );
    expect(state.files[1].status).toBe('queued');
  });

  it('bridge/update_phase returns same state when phase unchanged (early return)', () => {
    const state = { ...initialProcessingState, currentPhase: 'Fase 1/2' };
    const next = processingReducer(state, { type: 'bridge/update_phase', text: 'Fase 1/2' });
    expect(next).toBe(state);
  });

  it('bridge/update_phase updates currentPhase when changed', () => {
    const state = { ...initialProcessingState, currentPhase: 'Fase 1/2' };
    const next = processingReducer(state, { type: 'bridge/update_phase', text: 'Fase 2/2' });
    expect(next.currentPhase).toBe('Fase 2/2');
  });

  it('bridge/update_model returns same state when model unchanged', () => {
    const state = { ...initialProcessingState, currentModel: 'gemini-2.5-flash' };
    const next = processingReducer(state, { type: 'bridge/update_model', model: 'gemini-2.5-flash' });
    expect(next).toBe(state);
  });

  it('bridge/update_model updates currentModel when changed', () => {
    const state = { ...initialProcessingState, currentModel: 'gemini-2.5-flash' };
    const next = processingReducer(state, { type: 'bridge/update_model', model: 'gemini-2.5-pro' });
    expect(next.currentModel).toBe('gemini-2.5-pro');
  });

  it('bridge/file_failed marks file as error with errorText', () => {
    const file = makeFile({ id: 'err1', status: 'processing' });
    const state = processingReducer(
      { ...initialProcessingState, files: [file] },
      { type: 'bridge/file_failed', data: { id: 'err1', index: 0, error: 'quota_daily_limit_phase1', error_detail: 'api_key_prompt_timeout' } },
    );
    expect(state.files[0].status).toBe('error');
    expect(state.files[0].errorText).toBe('quota_daily_limit_phase1');
    expect(state.files[0].errorDetail).toBe('api_key_prompt_timeout');
    expect(state.files[0].progress).toBe(0);
  });

  it('queue/retry_one clears errorDetail', () => {
    const file = makeFile({ id: 'err1', status: 'error', errorText: 'quota_daily_limit_phase1', errorDetail: 'api_key_prompt_timeout' });
    const state = processingReducer(
      { ...initialProcessingState, files: [file] },
      { type: 'queue/retry_one', id: 'err1' },
    );
    expect(state.files[0].status).toBe('queued');
    expect(state.files[0].errorText).toBeUndefined();
    expect(state.files[0].errorDetail).toBeUndefined();
  });

  it('resets processing files to queued on cancelled batch completion', () => {
    const file = makeFile({ status: 'processing', progress: 50, phase: 1 });
    const state = processingReducer(
      { ...initialProcessingState, appState: 'processing', currentPhase: 'Fase 1', files: [file] },
      { type: 'bridge/process_done', data: { cancelled: true, total: 1 } },
    );

    expect(state.appState).toBe('idle');
    expect(state.currentPhase).toBe('');
    expect(state.files[0].status).toBe('queued');
    expect(state.files[0].progress).toBe(0);
  });

  describe('processing warnings', () => {
    const warn = (state: ReturnType<typeof createInitialProcessingState>, code: string, message: string | null) =>
      processingReducer(state, { type: 'bridge/processing_warning', data: { code, message } });

    it('adds, updates in place and clears warnings by code', () => {
      let state = warn(initialProcessingState, 'low_disk_space', 'Spazio su disco quasi esaurito');
      state = warn(state, 'unrevised_blocks', '1 sezione inclusa senza revisione (sezione 2)');
      state = warn(state, 'low_disk_space', 'Spazio su disco quasi esaurito: liberi 10 MB');
      expect(state.processingWarnings).toEqual([
        { code: 'low_disk_space', message: 'Spazio su disco quasi esaurito: liberi 10 MB' },
        { code: 'unrevised_blocks', message: '1 sezione inclusa senza revisione (sezione 2)' },
      ]);

      state = warn(state, 'low_disk_space', null);
      expect(state.processingWarnings.map(warning => warning.code)).toEqual(['unrevised_blocks']);
    });

    it('keeps the same state for repeated or empty events', () => {
      const once = warn(initialProcessingState, 'autosave_failed', 'Salvataggio automatico non riuscito');
      expect(warn(once, 'autosave_failed', 'Salvataggio automatico non riuscito')).toBe(once);
      expect(warn(once, 'preconversion_failed', null)).toBe(once);
      expect(warn(once, '  ', 'senza codice')).toBe(once);
    });

    it('starts each file with a clean list', () => {
      let state = processingReducer(initialProcessingState, { type: 'queue/add', files: [makeFile({ id: 'next' })] });
      state = warn(state, 'fallback_key_in_use', 'Quota della chiave principale esaurita');
      state = processingReducer(state, { type: 'bridge/set_current_file', data: { id: 'next', index: 0, total: 1 } });
      expect(state.processingWarnings).toEqual([]);
    });
  });

  describe('run outcome', () => {
    type State = ReturnType<typeof createInitialProcessingState>;
    const run = (state: State, ...actions: ProcessingAction[]) => actions.reduce(processingReducer, state);
    const start = (id: string): ProcessingAction => ({ type: 'bridge/set_current_file', data: { id, index: 0, total: 1 } });
    const warn = (code: string, message: string): ProcessingAction => ({ type: 'bridge/processing_warning', data: { code, message } });
    const busy: ProcessingAction = { type: 'bridge/file_failed', data: { id: 'a', index: 0, error: 'phase1_chunk_failed_2', retryable: true, retry_reason: 'circuit_breaker_paused' } };
    const queued = () => createInitialProcessingState([makeFile({ id: 'a', name: 'a.mp3' }), makeFile({ id: 'b', name: 'b.mp3' })]);

    it('keeps a stopped file with only the warnings still to fix, not how the run went', () => {
      const state = run(
        queued(),
        start('a'),
        warn('web_keep_page_open', 'Tieni la pagina aperta'),
        // "On with key 6" read as if the run went on, under a banner saying it stopped.
        warn('fallback_key_in_use', 'Quota giornaliera della chiave 5 esaurita: continuo con la chiave 6 di 6'),
        warn('fallback_key_invalid', 'La chiave di riserva 3 non è valida: l’ho saltata. Controllala nelle impostazioni'),
        warn('fallback_key_model_missing', 'La chiave di riserva 4 non può usare Gemini 3.6 Flash: l’ho saltata'),
        // Checked on the finished sbobina, where the run carries it after a resume.
        warn('truncated_output', 'Gemini ha troncato il testo del blocco 2'),
        busy,
      );
      expect(state.runOutcome).toMatchObject({
        kind: 'paused',
        fileId: 'a',
        fileName: 'a.mp3',
        error: 'phase1_chunk_failed_2',
        retryReason: 'circuit_breaker_paused',
        warnings: [
          { code: 'fallback_key_invalid', message: 'La chiave di riserva 3 non è valida: l’ho saltata. Controllala nelle impostazioni' },
          { code: 'fallback_key_model_missing', message: 'La chiave di riserva 4 non può usare Gemini 3.6 Flash: l’ho saltata' },
        ],
      });
      const failed = run(queued(), start('a'), warn('fallback_key_in_use', 'Quota della chiave 1 esaurita'), { type: 'bridge/file_failed', data: { id: 'a', index: 0, error: 'Chiave API non valida' } });
      expect(failed.runOutcome).toMatchObject({ kind: 'error', warnings: [] });
    });

    it('treats the timeouts that keep the session as a pause', () => {
      const state = run(queued(), start('a'), { type: 'bridge/file_failed', data: { id: 'a', index: 0, error: 'regenerate_prompt_timeout' } });
      expect(state.runOutcome?.kind).toBe('paused');
    });

    it('keeps the most serious outcome of the batch and survives a later clean file', () => {
      const failed: ProcessingAction = { type: 'bridge/file_failed', data: { id: 'b', index: 1, error: 'Chiave API non valida' } };
      let state = run(queued(), start('a'), busy, start('b'), failed);
      expect(state.runOutcome).toMatchObject({ kind: 'error', fileId: 'b' });
      state = run(state, { type: 'queue/add', files: [makeFile({ id: 'c' })] }, start('c'), { type: 'bridge/file_done', data: { id: 'c', index: 2 } });
      expect(state.runOutcome).toMatchObject({ kind: 'error', fileId: 'b' });
    });

    it('drops the outcome when its file is retried, restarted or removed, or when dismissed', () => {
      const stopped = run(queued(), start('a'), busy);
      expect(run(stopped, { type: 'queue/retry_one', id: 'a' }).runOutcome).toBeNull();
      expect(run(stopped, { type: 'queue/retry_failed' }).runOutcome).toBeNull();
      expect(run(stopped, start('a')).runOutcome).toBeNull();
      expect(run(stopped, { type: 'queue/remove', id: 'a' }).runOutcome).toBeNull();
      expect(run(stopped, { type: 'outcome/clear' }).runOutcome).toBeNull();
      expect(run(stopped, { type: 'queue/retry_one', id: 'b' }).runOutcome).not.toBeNull();
    });

    it('keeps a finished sbobina only when it left something to check', () => {
      const done = (blocks: number[]): ProcessingAction => ({ type: 'bridge/file_done', data: { id: 'a', index: 0, html_path: 'web-session://s1/sbobina.html', session_dir: 'web-session://s1', revision_failed_blocks: blocks } });
      expect(run(queued(), start('a'), warn('fallback_key_in_use', 'Quota esaurita'), done([])).runOutcome).toBeNull();

      const truncated = run(queued(), start('a'), warn('truncated_output', 'Gemini ha troncato il testo del blocco 2'), warn('fallback_key_in_use', 'Quota esaurita'), done([]));
      expect(truncated.runOutcome).toMatchObject({
        kind: 'warning',
        fileName: 'a',
        htmlPath: 'web-session://s1/sbobina.html',
        sessionDir: 'web-session://s1',
        warnings: [{ code: 'truncated_output', message: 'Gemini ha troncato il testo del blocco 2' }],
      });

      const unrevised = run(queued(), start('a'), warn('unrevised_blocks', '1 sezione inclusa senza revisione (sezione 3)'), done([2]));
      expect(unrevised.runOutcome).toMatchObject({ kind: 'warning', revisionFailedBlocks: [2] });
      // The sections revised again later: nothing left to check.
      const revisedAgain = run(unrevised, { type: 'queue/update_revision_failed_blocks', fileId: 'a', sessionDir: 'web-session://s1', blocks: [] });
      expect(revisedAgain.runOutcome).toBeNull();
    });
  });

  describe('createInitialProcessingState', () => {
    it('initializes with default empty files when no arguments provided', () => {
      const state = createInitialProcessingState();
      expect(state.files).toEqual([]);
      expect(state.structuralVersion).toBe(0);
      expect(state.appState).toBe('idle');
    });

    it('initializes with passed files and default state', () => {
      const customFiles = [makeFile({ id: 'f-init', name: 'init.mp3' })];
      const state = createInitialProcessingState(customFiles);
      expect(state.files).toEqual(customFiles);
      expect(state.structuralVersion).toBe(0);
      expect(state.appState).toBe('idle');
    });

    it('caps a restored queue to the latest three completions, keeping pending files', () => {
      const done = [1000, 2000, 3000, 4000, 5000].map((completedAt, i) => makeFile({ id: `d${i}`, status: 'done', completedAt }));
      const queued = makeFile({ id: 'q', status: 'queued' });
      const state = createInitialProcessingState([queued, ...done]);
      expect(state.files.map(f => f.id)).toEqual(['q', 'd2', 'd3', 'd4']);
    });
  });
});

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SearchSessionResult } from '../../bridge';
import { FullTextResultList } from './FullTextResults';

const result: SearchSessionResult = {
  session_dir: 'session-1',
  name: 'Lezione 1',
  html_path: '/path/1.html',
  completed_at_iso: '2026-01-01T10:00:00Z',
  match_count: 2,
  snippets: [{ before: 'il nervo', match: 'vago', after: 'innerva' }],
};

describe('FullTextResultList', () => {
  it('draws each match as a plain button card with the quiet count pill of the archive', () => {
    const onPreview = vi.fn();
    const { container } = render(<FullTextResultList query="vago" results={[result]} isSearching={false} onPreview={onPreview} />);
    const card = screen.getByRole('button', { name: /Lezione 1/ });
    // Never a form submit, and themed by classes rather than inline colours.
    expect(card.getAttribute('type')).toBe('button');
    expect(container.querySelector('[style]')).toBeNull();
    const count = screen.getByText('2 occorrenze');
    expect(count.className).toContain('status-pill');
    expect(count.className).toContain('is-quiet');
    expect(card.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(card);
    expect(onPreview).toHaveBeenCalledWith(result);
  });

  it('says it is searching with a hidden spinner, and stays out of the way under three characters', () => {
    const { rerender, container } = render(<FullTextResultList query="vago" results={null} isSearching onPreview={vi.fn()} />);
    expect(screen.getByText('Ricerca in corso…')).toBeTruthy();
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    rerender(<FullTextResultList query="va" results={[result]} isSearching={false} onPreview={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });
});

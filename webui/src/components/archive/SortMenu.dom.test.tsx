import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { SortMenu } from './SortMenu';

describe('SortMenu component', () => {
  it('opens sort menu on click, displays options, and selects an option', async () => {
    const handleSortChange = vi.fn();
    render(<SortMenu sort="newest" onSortChange={handleSortChange} />);

    const button = screen.getByRole('button', { name: 'Cambia ordinamento' });
    expect(screen.queryByRole('menu')).toBeNull();
    // index.css parts the two arrows on hover and while the menu is open.
    expect(button.classList.contains('sort-menu-button')).toBe(true);
    expect(button.querySelector('svg.lucide-arrow-up-down')).not.toBeNull();
    expect(button.classList.contains('is-open')).toBe(false);

    fireEvent.click(button);
    expect(button.classList.contains('is-open')).toBe(true);
    const menu = screen.getByRole('menu');
    expect(Array.from(menu.querySelectorAll('.kebab-item'), item => item.textContent?.trim())).toEqual([
      'Create di recente',
      'Aperte di recente',
      'Nome (A-Z)',
    ]);
    expect(within(menu).queryByText('Meno recenti')).toBeNull();

    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Nome (A-Z)' }));
    expect(handleSortChange).toHaveBeenCalledWith('name');
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
  });

  it('frames the options with the shared menu panel', () => {
    render(<SortMenu sort="newest" onSortChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cambia ordinamento' }));

    const panel = screen.getByRole('menu').closest('.kebab-panel') as HTMLElement | null;
    expect(panel).toBeTruthy();
    expect(panel?.style.borderRadius).toBe('');
  });

  it('closes sort menu on outside click', async () => {
    render(
      <div>
        <button type="button">Outside Button</button>
        <SortMenu sort="newest" onSortChange={vi.fn()} />
      </div>,
    );

    const sortButton = screen.getByRole('button', { name: 'Cambia ordinamento' });
    fireEvent.click(sortButton);
    expect(screen.getByRole('menu')).toBeTruthy();

    const outsideButton = screen.getByRole('button', { name: 'Outside Button' });
    fireEvent.pointerDown(outsideButton);
    fireEvent.mouseDown(outsideButton);

    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
  });

  it('closes sort menu when pressing Escape key', async () => {
    render(<SortMenu sort="newest" onSortChange={vi.fn()} />);

    const sortButton = screen.getByRole('button', { name: 'Cambia ordinamento' });
    fireEvent.click(sortButton);
    expect(screen.getByRole('menu')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
  });

  it('renders custom options such as relevance for full-text mode', () => {
    const handleSortChange = vi.fn();
    const customOptions = [
      { id: 'relevance' as const, label: 'Più occorrenze' },
      { id: 'newest' as const, label: 'Create di recente' },
    ];
    render(<SortMenu sort="relevance" onSortChange={handleSortChange} options={customOptions} />);

    const button = screen.getByRole('button', { name: 'Cambia ordinamento' });
    fireEvent.click(button);

    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitemradio', { name: 'Più occorrenze' })).toBeTruthy();
    expect(within(menu).getByRole('menuitemradio', { name: 'Create di recente' })).toBeTruthy();
    expect(within(menu).queryByRole('menuitemradio', { name: 'Nome (A-Z)' })).toBeNull();
  });

  describe('keyboard', () => {
    const openMenu = (onSortChange = vi.fn()) => {
      render(<SortMenu sort="newest" onSortChange={onSortChange} />);
      const button = screen.getByRole('button', { name: 'Cambia ordinamento' });
      expect(button.getAttribute('aria-haspopup')).toBe('menu');
      expect(button.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(button);
      button.focus();
      expect(button.getAttribute('aria-expanded')).toBe('true');
      const items = within(screen.getByRole('menu', { name: 'Ordinamento sbobine' })).getAllByRole('menuitemradio');
      return { button, items, onSortChange };
    };

    it('marks the current order as the checked item', () => {
      const { items } = openMenu();
      expect(items.map(item => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    });

    it('moves through the items with the arrows, wrapping, and jumps with Home and End', () => {
      const { items } = openMenu();
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(items[0]);
      fireEvent.keyDown(items[0], { key: 'ArrowDown' });
      expect(document.activeElement).toBe(items[1]);
      fireEvent.keyDown(items[1], { key: 'End' });
      expect(document.activeElement).toBe(items[2]);
      fireEvent.keyDown(items[2], { key: 'ArrowDown' });
      expect(document.activeElement).toBe(items[0]);
      fireEvent.keyDown(items[0], { key: 'ArrowUp' });
      expect(document.activeElement).toBe(items[2]);
      fireEvent.keyDown(items[2], { key: 'Home' });
      expect(document.activeElement).toBe(items[0]);
    });

    it('enters the menu from the button with ArrowUp on the last item', () => {
      const { button, items } = openMenu();
      fireEvent.keyDown(button, { key: 'ArrowUp' });
      expect(document.activeElement).toBe(items[2]);
    });

    it('gives the focus back to the button on Escape and after choosing', async () => {
      const { button, items, onSortChange } = openMenu();
      fireEvent.keyDown(button, { key: 'ArrowDown' });
      fireEvent.keyDown(items[0], { key: 'Escape' });
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(button);
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

      fireEvent.click(button);
      const name = within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'Nome (A-Z)' });
      name.focus();
      fireEvent.click(name);
      expect(onSortChange).toHaveBeenCalledWith('name');
      expect(document.activeElement).toBe(button);
    });
  });
});

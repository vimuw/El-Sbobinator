import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CustomSelect, type CustomSelectOption } from './CustomSelect';

afterEach(() => { vi.restoreAllMocks(); });

describe('CustomSelect', () => {
  const options: CustomSelectOption[] = [
    { value: 'm1', label: 'Model One', sublabel: 'gemini-1.5-flash' },
    { value: 'm2', label: 'Model Two', sublabel: 'gemini-1.5-pro' },
    { value: 'm3', label: 'Disabled Model', disabled: true },
  ];

  it.each([
    { triggerTop: 600, boundaryBottom: 700, direction: 'bottom-full', height: 240 },
    { triggerTop: 200, boundaryBottom: 700, direction: 'top-full', height: 240 },
    { triggerTop: 200, boundaryBottom: 300, direction: 'bottom-full', height: 94 },
  ])('fits the menu inside the scroll area: $direction, $height pixels', ({ triggerTop, boundaryBottom, direction, height }) => {
    const { getByTestId, unmount } = render(
      <div data-testid="scroll-area" style={{ overflowY: 'auto' }}>
        <CustomSelect value="m1" onChange={vi.fn()} options={options} />
      </div>,
    );
    const boundary = getByTestId('scroll-area');
    const trigger = screen.getByRole('button', { name: /Model One/i });
    const container = trigger.parentElement!;
    vi.spyOn(boundary, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: boundaryBottom } as DOMRect);
    vi.spyOn(boundary, 'clientHeight', 'get').mockReturnValue(boundaryBottom - 100);
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({ top: triggerTop, bottom: triggerTop + 40 } as DOMRect);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    fireEvent.click(trigger);
    const menu = screen.getByRole('listbox');
    expect(menu.classList.contains(direction)).toBe(true);
    expect(menu.style.maxHeight).toBe(`${height}px`);
    // Reposition the open menu when its scroll container moves the trigger.
    vi.mocked(container.getBoundingClientRect).mockReturnValue({ top: 110, bottom: 150 } as DOMRect);
    fireEvent.scroll(boundary);
    expect(menu.classList.contains('top-full')).toBe(true);
    unmount();
  });

  it('renders selected option and sublabel', () => {
    render(
      <CustomSelect
        value="m1"
        onChange={vi.fn()}
        options={options}
      />,
    );

    expect(screen.getAllByText('Model One').length).toBeGreaterThan(0);
    expect(screen.getByText('(gemini-1.5-flash)')).toBeTruthy();
  });

  it('opens overlay on click and selects an option', () => {
    const onChange = vi.fn();
    render(
      <CustomSelect
        value="m1"
        onChange={onChange}
        options={options}
      />,
    );

    const trigger = screen.getByRole('button', { name: /Model One/i });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    // Listbox should now be visible
    expect(screen.getByRole('listbox')).toBeTruthy();

    // Click on 'Model Two'
    const optionTwo = screen.getByRole('option', { name: /Model Two/i });
    fireEvent.click(optionTwo);

    expect(onChange).toHaveBeenCalledWith('m2');
  });

  it('closes with an interruptible Motion exit before unmounting', async () => {
    render(<CustomSelect value="m1" onChange={vi.fn()} options={options} />);
    const trigger = screen.getByRole('button', { name: /Model One/i });
    fireEvent.click(trigger);
    const listbox = screen.getByRole('listbox');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(listbox.isConnected).toBe(false));
  });

  it('closes dropdown on Escape keydown', async () => {
    render(
      <CustomSelect
        value="m1"
        onChange={vi.fn()}
        options={options}
      />,
    );

    const trigger = screen.getByRole('button', { name: /Model One/i });
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  });

  it('does not select disabled options', () => {
    const onChange = vi.fn();
    render(
      <CustomSelect
        value="m1"
        onChange={onChange}
        options={options}
      />,
    );

    const trigger = screen.getByRole('button', { name: /Model One/i });
    fireEvent.click(trigger);

    const disabledOpt = screen.getByRole('option', { name: /Disabled Model/i });
    fireEvent.click(disabledOpt);

    expect(onChange).not.toHaveBeenCalled();
  });

  it('renders the badge pill only in the open dropdown', () => {
    const optionsWithBadge: CustomSelectOption[] = [
      { value: 'm1', label: 'Model One', badge: 'Default' },
      { value: 'm2', label: 'Model Two' },
    ];
    render(
      <CustomSelect
        value="m1"
        onChange={vi.fn()}
        options={optionsWithBadge}
      />,
    );

    expect(screen.queryByText('Default')).toBeNull();

    const trigger = screen.getByRole('button', { name: /Model One/i });
    fireEvent.click(trigger);

    expect(screen.getAllByText('Default').length).toBe(1);
  });

  describe('keyboard', () => {
    const enabledOption = (name: RegExp) => screen.getByRole('option', { name });

    it('opens with ArrowDown on the closed trigger and focuses the selected option', async () => {
      render(<CustomSelect value="m2" onChange={vi.fn()} options={options} />);
      const trigger = screen.getByRole('button', { name: /Model Two/i });
      trigger.focus();
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      await waitFor(() => expect(document.activeElement).toBe(enabledOption(/Model Two/i)));
    });

    it('opens with ArrowUp too, on the first option when none is selected', async () => {
      render(<CustomSelect value="missing" onChange={vi.fn()} options={options} />);
      const trigger = screen.getAllByRole('button')[0];
      trigger.focus();
      fireEvent.keyDown(trigger, { key: 'ArrowUp' });
      await waitFor(() => expect(document.activeElement).toBe(enabledOption(/Model One/i)));
    });

    it('moves between enabled options with the arrows, wrapping, and jumps with Home and End', () => {
      render(<CustomSelect value="m1" onChange={vi.fn()} options={options} />);
      fireEvent.click(screen.getByRole('button', { name: /Model One/i }));
      const one = enabledOption(/Model One/i);
      const two = enabledOption(/Model Two/i);

      one.focus();
      fireEvent.keyDown(one, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(two);
      // "Disabled Model" is skipped: from the last enabled option the focus wraps to the first.
      fireEvent.keyDown(two, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(one);
      fireEvent.keyDown(one, { key: 'ArrowUp' });
      expect(document.activeElement).toBe(two);
      fireEvent.keyDown(two, { key: 'Home' });
      expect(document.activeElement).toBe(one);
      fireEvent.keyDown(one, { key: 'End' });
      expect(document.activeElement).toBe(two);
    });

    it('enters an open menu from the trigger: ArrowDown on the first option, ArrowUp on the last', () => {
      render(<CustomSelect value="m1" onChange={vi.fn()} options={options} />);
      const trigger = screen.getByRole('button', { name: /Model One/i });
      fireEvent.click(trigger);
      trigger.focus();
      fireEvent.keyDown(trigger, { key: 'ArrowUp' });
      expect(document.activeElement).toBe(enabledOption(/Model Two/i));

      trigger.focus();
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(enabledOption(/Model One/i));
    });

    it('closes on Escape from an option, gives the focus back to the trigger and keeps the key from the dialog around it', async () => {
      const outer = vi.fn();
      render(
        <div onKeyDown={outer}>
          <CustomSelect value="m1" onChange={vi.fn()} options={options} />
        </div>,
      );
      const trigger = screen.getByRole('button', { name: /Model One/i });
      fireEvent.click(trigger);
      const one = enabledOption(/Model One/i);
      one.focus();
      fireEvent.keyDown(one, { key: 'Escape' });
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);
      expect(outer).not.toHaveBeenCalled();
    });

    it('ignores the arrows while disabled', () => {
      render(<CustomSelect value="m1" onChange={vi.fn()} options={options} disabled />);
      const trigger = screen.getByRole('button', { name: /Model One/i });
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByRole('listbox')).toBeNull();
    });
  });
});

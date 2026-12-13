import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { NotificationDropdown, type NotificationMessage } from './NotificationDropdown';

describe('NotificationDropdown component', () => {
  const mockNotifications: NotificationMessage[] = [
    {
      id: 'notif-1',
      title: 'Sbobina completata',
      message: 'Lezione di Istologia elaborata con successo.',
      type: 'success',
      category: 'processing',
      timestamp: Date.now() - 5 * 60_000,
      read: false,
    },
    {
      id: 'notif-2',
      title: 'Aggiornamento disponibile',
      message: 'Nuova versione v1.4 pronta per il download.',
      type: 'info',
      category: 'update',
      timestamp: Date.now() - 60 * 60_000,
      read: true,
      action: {
        label: 'Aggiorna ora',
        type: 'open_settings',
        onAction: vi.fn().mockResolvedValue(undefined),
      },
    },
    {
      id: 'notif-3',
      title: 'Errore di connessione',
      message: 'Impossibile contattare le API di Gemini.',
      type: 'error',
      category: 'system',
      timestamp: Date.now() - 2 * 3600_000,
      read: false,
    },
  ];

  it('is hidden with pointer-events-none when closed', () => {
    render(
      <NotificationDropdown
        isOpen={false}
        onClose={vi.fn()}
        notifications={mockNotifications}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    const titleEl = screen.getByText('Notifiche');
    const container = titleEl.closest('[role="dialog"]');
    expect(container?.className).toContain('pointer-events-none');
  });

  it('keeps the closed panel out of the Tab order and away from screen readers', async () => {
    // Closed at opacity 0, its buttons still took Tab focus and screen readers still read it.
    const props = {
      onClose: vi.fn(),
      notifications: mockNotifications,
      onMarkAsRead: vi.fn(),
      onMarkAllAsRead: vi.fn(),
      onDelete: vi.fn(),
    };
    const { rerender } = render(<NotificationDropdown isOpen={false} {...props} />);
    const panel = () => screen.getByText('Notifiche').closest<HTMLElement>('[role="dialog"]')!;
    expect(panel().hasAttribute('inert')).toBe(true);
    expect(panel().style.visibility).toBe('hidden');
    expect(screen.queryByRole('dialog', { name: 'Notifiche' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Segna tutte come lette' })).toBeNull();

    rerender(<NotificationDropdown isOpen {...props} />);
    expect(panel().hasAttribute('inert')).toBe(false);
    expect(panel().style.visibility).not.toBe('hidden');
    expect(screen.getByRole('dialog', { name: 'Notifiche' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Segna tutte come lette' })).toBeTruthy();

    // Closing takes it out at once; it hides only once the exit has played.
    rerender(<NotificationDropdown isOpen={false} {...props} />);
    expect(panel().hasAttribute('inert')).toBe(true);
    await waitFor(() => expect(panel().style.visibility).toBe('hidden'));
  });

  it('closes on Escape and gives focus back to the button that opened it', () => {
    // Esc did nothing: only a click outside closed the panel.
    const onClose = vi.fn();
    const props = { onClose, notifications: mockNotifications, onMarkAsRead: vi.fn(), onMarkAllAsRead: vi.fn(), onDelete: vi.fn() };
    const { rerender } = render(<><button type="button">Apri notifiche</button><NotificationDropdown isOpen={false} {...props} /></>);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    const bell = screen.getByRole('button', { name: 'Apri notifiche' });
    bell.focus();
    rerender(<><button type="button">Apri notifiche</button><NotificationDropdown isOpen {...props} /></>);
    screen.getByRole('button', { name: 'Segna tutte come lette' }).focus();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(bell);
  });

  it('renders notifications, unread badge, and handles tab switching', async () => {
    const handleMarkAsRead = vi.fn();
    const handleNotificationClick = vi.fn();

    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={mockNotifications}
        onMarkAsRead={handleMarkAsRead}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
        onNotificationClick={handleNotificationClick}
      />
    );

    // Title and unread count badge (2 unread)
    expect(screen.getByText('Notifiche')).toBeTruthy();
    expect(screen.getAllByText('2').length).toBeGreaterThanOrEqual(1);

    // Both all and unread notifications appear initially in 'all' tab
    expect(screen.getByText('Sbobina completata')).toBeTruthy();
    expect(screen.getByText('Aggiornamento disponibile')).toBeTruthy();
    expect(screen.getByText('Errore di connessione')).toBeTruthy();

    // Click on unread notification item triggers mark as read and click callback
    fireEvent.click(screen.getByText('Sbobina completata'));
    expect(handleMarkAsRead).toHaveBeenCalledWith('notif-1');
    expect(handleNotificationClick).toHaveBeenCalledWith(mockNotifications[0]);

    // Switch to "Non lette" tab
    fireEvent.click(screen.getByRole('button', { name: /Non lette/i }));

    // Only unread notifications should be visible
    expect(screen.getByText('Sbobina completata')).toBeTruthy();
    expect(screen.getByText('Errore di connessione')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText('Aggiornamento disponibile')).toBeNull();
    });
  });

  it('shows the unread count once on the Non lette filter pill without duplicating it beside the title', () => {
    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={mockNotifications}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    expect(screen.getByText('Notifiche').nextElementSibling).toBeNull();
    const unreadBtn = screen.getByRole('button', { name: /Non lette/ });
    expect(unreadBtn.querySelector('.notification-filter-count')?.textContent).toBe('2');
  });

  it('offers Tutte and Non lette as pill filters and lists notifications as flat rows', () => {
    const { container } = render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={mockNotifications}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    const all = screen.getByRole('button', { name: 'Tutte' });
    const unread = screen.getByRole('button', { name: /Non lette/ });
    expect(all.className).toContain('notification-filter');
    expect(all.getAttribute('aria-pressed')).toBe('true');
    expect(unread.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(unread);
    expect(all.getAttribute('aria-pressed')).toBe('false');
    expect(unread.className).toContain('is-active');

    fireEvent.click(all);
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.notification-item'));
    expect(rows.length).toBe(mockNotifications.length);
    for (const row of rows) {
      expect(row.style.background).toBe('');
      expect(row.className).not.toContain('border-b');
    }
  });

  it('tints only unread rows, in the colour of their type, and names them for screen readers', () => {
    const { container } = render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={mockNotifications}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    const row = (id: string) =>
      container.querySelector<HTMLElement>(`[data-notification-id="${id}"]`)!;

    expect(row('notif-1').className).toContain('is-unread');
    expect(row('notif-1').dataset.tone).toBe('success');
    expect(row('notif-3').className).toContain('is-unread');
    expect(row('notif-3').dataset.tone).toBe('error');
    expect(row('notif-2').className).not.toContain('is-unread');
    expect(row('notif-2').dataset.tone).toBe('accent');

    expect(screen.getAllByText('Non letta')).toHaveLength(2);
    expect(container.querySelector('.animate-pulse')).toBeNull();
  });

  it('renders update notifications with accent sparkles badge', () => {
    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={[mockNotifications[1]]}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    const updateItem = screen.getByText('Aggiornamento disponibile').closest('[data-notification-id="notif-2"]');
    expect(updateItem).toBeTruthy();
    const badge = updateItem?.querySelector('.lucide-sparkles');
    expect(badge).toBeTruthy();
  });

  it('handles "Segna come già lette" action', () => {
    const handleMarkAllAsRead = vi.fn();

    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={mockNotifications}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={handleMarkAllAsRead}
        onDelete={vi.fn()}
      />
    );

    const markAllBtn = screen.getByRole('button', { name: /Segna tutte come lette/i });
    fireEvent.click(markAllBtn);
    expect(handleMarkAllAsRead).toHaveBeenCalledTimes(1);
  });

  it('handles archiving / dismissing an individual notification', () => {
    const handleDelete = vi.fn();
    const onDismiss = vi.fn();
    const notifsWithDismiss: NotificationMessage[] = [
      {
        ...mockNotifications[0],
        onDismiss,
      },
    ];

    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={notifsWithDismiss}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={handleDelete}
      />
    );

    const deleteBtn = screen.getByLabelText('Elimina notifica');
    // Hidden until hover with a mouse; touch screens have no hover, so it stays visible there.
    expect(deleteBtn.className).toContain('[@media(hover:none)]:opacity-100');
    fireEvent.click(deleteBtn);

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(handleDelete).toHaveBeenCalledWith('notif-1');
  });

  it('handles action button click on notification with action', async () => {
    const onAction = vi.fn().mockResolvedValue(undefined);
    const handleDelete = vi.fn();
    const onDismiss = vi.fn();
    const actionNotif: NotificationMessage[] = [
      {
        id: 'action-notif',
        title: 'Aggiornamento',
        message: 'Aggiornamento pronto.',
        type: 'info',
        category: 'update',
        timestamp: Date.now(),
        read: false,
        onDismiss,
        action: {
          label: 'Scarica ora',
          type: 'open_settings',
          onAction,
        },
      },
    ];

    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={actionNotif}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={handleDelete}
      />
    );

    const actionBtn = screen.getByRole('button', { name: 'Scarica ora' });
    fireEvent.click(actionBtn);

    await waitFor(() => {
      expect(onAction).toHaveBeenCalledTimes(1);
      expect(onDismiss).toHaveBeenCalledTimes(1);
      expect(handleDelete).toHaveBeenCalledWith('action-notif');
    });
  });

  it('handles action button error state gracefully', async () => {
    const onAction = vi.fn().mockRejectedValue(new Error('Rete non disponibile'));
    const actionNotif: NotificationMessage[] = [
      {
        id: 'error-action-notif',
        title: 'Azione fallita',
        message: 'Tentativo di download.',
        type: 'warning',
        category: 'system',
        timestamp: Date.now(),
        read: false,
        action: {
          label: 'Esegui',
          type: 'retry_failed_revision_blocks',
          errorSuffix: 'riprova più tardi',
          onAction,
        },
      },
    ];

    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={actionNotif}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    const actionBtn = screen.getByRole('button', { name: 'Esegui' });
    fireEvent.click(actionBtn);

    await waitFor(() => {
      expect(screen.getByText(/Rete non disponibile — riprova più tardi/)).toBeTruthy();
    });
  });

  it('renders clean empty state when there are no notifications', () => {
    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={[]}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.getByText('Nessuna notifica')).toBeTruthy();
    expect(screen.getByText(/Qui troverai gli avvisi su elaborazioni/i)).toBeTruthy();
  });

  it('greets from the empty unread tab and rests in the sidebar pose on the empty all tab', () => {
    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={[]}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    const moodOf = () => screen.getByTestId('notifications-empty-mascot').querySelector('.mascot-svg')!.classList;
    expect(moodOf().contains('mascot-mood-sidebar-home')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Non lette/ }));
    expect(moodOf().contains('mascot-mood-greet')).toBe(true);
  });

  it('handles "Cancella tutte le notifiche" action', () => {
    const handleClearAll = vi.fn();

    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={mockNotifications}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
        onClearAll={handleClearAll}
      />
    );

    const clearAllBtn = screen.getByRole('button', { name: /Cancella tutte le notifiche/i });
    fireEvent.click(clearAllBtn);
    // Requires explicit inline confirmation to prevent accidental one-tap wipes.
    expect(handleClearAll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Svuota' }));
    expect(handleClearAll).toHaveBeenCalledTimes(1);
  });

  it('insets the clear-all confirmation as a rounded card instead of an edge strip', () => {
    // A square, full-width strip stopped short at the caret frame's 6px padding and looked cut off.
    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={mockNotifications}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
        onClearAll={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Cancella tutte le notifiche/i }));
    const confirm = screen.getByTestId('notification-clear-confirm');
    expect(confirm.getAttribute('role')).toBe('alert');
    expect(confirm.className).toContain('rounded-[var(--radius-lg)]');
    expect(confirm.className).not.toContain('border-b');
  });

  it('frames the clear-all confirmation like the rows: padded all round and short of the scrollbar', () => {
    // With only mt-1 the card's bottom edge touched the filters band, and it ran 10px past the rows
    // on the right, where the list keeps its thin scrollbar.
    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={mockNotifications}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
        onClearAll={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Cancella tutte le notifiche/i }));
    const frame = screen.getByTestId('notification-clear-confirm-frame');
    const list = screen.getByTestId('notification-list');
    expect(frame.contains(screen.getByTestId('notification-clear-confirm'))).toBe(true);
    const classesOf = (el: HTMLElement) => el.className.split(/\s+/);
    // Same padding on every side as the list gives its rows, and the same reserved gutter.
    for (const shared of ['p-1', 'scrollbar-thin', '[scrollbar-gutter:stable]']) {
      expect(classesOf(frame)).toContain(shared);
      expect(classesOf(list)).toContain(shared);
    }
    expect(screen.getByTestId('notification-clear-confirm').className).not.toMatch(/\bm[xytb]?-/);
  });

  it('keeps the clear-all confirmation whole when a long list fills the panel', () => {
    // The frame clips its overflow for the scrollbar gutter, which drops a flex item's minimum
    // height to 0: on a 375x812 phone with 8 notifications the panel squeezed the frame to 26px
    // around a 41px card, cutting "Svuotare tutte le notifiche?" and its buttons in half.
    render(
      <NotificationDropdown
        isOpen={true}
        onClose={vi.fn()}
        notifications={mockNotifications}
        onMarkAsRead={vi.fn()}
        onMarkAllAsRead={vi.fn()}
        onDelete={vi.fn()}
        onClearAll={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Cancella tutte le notifiche/i }));
    const classesOf = (el: HTMLElement) => el.className.split(/\s+/);
    const frame = screen.getByTestId('notification-clear-confirm-frame');
    expect(classesOf(frame)).toContain('overflow-hidden');
    expect(classesOf(frame)).toContain('shrink-0');
    // The list is the one that gives up the room, scrolling its rows.
    const list = screen.getByTestId('notification-list');
    expect(classesOf(list)).toContain('flex-1');
    expect(classesOf(list)).toContain('overflow-y-auto');
    expect(classesOf(list)).not.toContain('shrink-0');
  });

  it('keeps the header as tall once clearing all removes its buttons', () => {
    // Emptied, the header keeps its 36px min-height so the filters never shift.
    const props = {
      isOpen: true,
      onClose: vi.fn(),
      onMarkAsRead: vi.fn(),
      onMarkAllAsRead: vi.fn(),
      onDelete: vi.fn(),
      onClearAll: vi.fn(),
    };
    const { rerender } = render(<NotificationDropdown {...props} notifications={mockNotifications} />);
    const actions = () => screen.getByTestId('notification-header-actions');
    expect(actions().className).toContain('min-h-[var(--icon-button-md)]');
    expect(screen.getByRole('button', { name: /Cancella tutte le notifiche/i }).className).toContain('h-[var(--icon-button-md)]');

    rerender(<NotificationDropdown {...props} notifications={[]} />);
    expect(actions().children).toHaveLength(0);
    expect(actions().className).toContain('min-h-[var(--icon-button-md)]');
  });

  it('shows the decorative pointer only for a sidebar-aligned panel', () => {
    const props = {
      isOpen: true,
      onClose: vi.fn(),
      notifications: mockNotifications,
      onMarkAsRead: vi.fn(),
      onMarkAllAsRead: vi.fn(),
      onDelete: vi.fn(),
    };
    const { container, rerender } = render(
      <NotificationDropdown {...props} align="left" valign="bottom" />
    );
    expect(container.querySelector('[aria-hidden="true"] svg polygon')).toBeTruthy();

    rerender(<NotificationDropdown {...props} align="right" valign="bottom" />);
    expect(container.querySelector('svg polygon')).toBeNull();

    rerender(<NotificationDropdown {...props} align="left" valign="top" />);
    expect(container.querySelector('svg polygon')).toBeNull();

    // Phone: above the bottom bar, no pointer, never wider than the screen.
    rerender(<NotificationDropdown {...props} align="left" valign="bottom" leftOffset={8} bottomOffset={64} showCaret={false} />);
    expect(container.querySelector('svg polygon')).toBeNull();
    const panel = screen.getByRole('dialog', { name: 'Notifiche' });
    // jsdom rewrites calc(100vw - 16px) as -16px + 100vw.
    expect(panel.style.width.startsWith('min(380px, ')).toBe(true);
    expect(panel.style.width).toContain('16px');
    expect(panel.style.bottom).toBe('64px');
  });

  it('on a phone grows with its rows up to 60% of the screen, instead of a fixed frame', () => {
    const props = {
      isOpen: true,
      onClose: vi.fn(),
      notifications: mockNotifications.slice(0, 1),
      onMarkAsRead: vi.fn(),
      onMarkAllAsRead: vi.fn(),
      onDelete: vi.fn(),
      align: 'left' as const,
      valign: 'bottom' as const,
    };
    const { rerender } = render(<NotificationDropdown {...props} />);
    const panel = screen.getByRole('dialog', { name: 'Notifiche' });
    expect(panel.style.height.startsWith('clamp(320px, 52vh')).toBe(true);

    rerender(<NotificationDropdown {...props} leftOffset={8} bottomOffset={64} showCaret={false} fitContent />);
    expect(panel.style.height).toBe('');
    expect(panel.style.maxHeight.startsWith('min(60vh, ')).toBe(true);
    expect(panel.style.maxHeight).toContain('80px');
  });

  it('points the caret at the sidebar bell wherever the buttons below it put it', () => {
    // The buttons below the bell vary by build (the Drive account sits at the foot).
    const bell = document.createElement('button');
    bell.setAttribute('data-sidebar-anchor', 'notifications');
    bell.getBoundingClientRect = () => ({ top: window.innerHeight - 140, height: 36, bottom: window.innerHeight - 104, left: 9, right: 45, width: 36, x: 9, y: 0, toJSON: () => ({}) });
    document.body.appendChild(bell);
    try {
      render(
        <NotificationDropdown isOpen onClose={vi.fn()} notifications={mockNotifications} onMarkAsRead={vi.fn()} onMarkAllAsRead={vi.fn()} onDelete={vi.fn()} align="left" valign="bottom" bottomOffset={16} />
      );
      // Bell middle 122px above the viewport bottom, panel bottom at 16px: tip 106px up, caret 18px tall.
      expect(screen.getByTestId('popover-caret').style.bottom).toBe('97px');
    } finally {
      bell.remove();
    }
  });
});

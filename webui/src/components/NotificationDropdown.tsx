import React, { useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  BellOff,
  CheckCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { NotificationItem } from './notifications/NotificationItem';
import { DURATION, enterTransition, popoverCaretVariants, popoverItemVariants, popoverVariants } from '../motion';
import { PopoverCaret } from './sidebarParts';
import { caretCenterFromBottom } from './sidebarCaret';
import { useEscapeToClose } from '../hooks/useEscapeToClose';

export interface NotificationAction {
  label: string;
  type: 'retry_failed_revision_blocks' | 'open_settings' | 'open_session';
  data?: unknown;
  loadingLabel?: string;
  errorSuffix?: string;
}

export interface NotificationMessage {
  id: string;
  title: string;
  message: string;
  type: 'info' | 'warning' | 'error' | 'success';
  category: 'processing' | 'update' | 'system';
  timestamp: number;
  read: boolean;
  persistent?: boolean;
  dedupeKey?: string;
  action?: NotificationAction & {
    onAction: () => Promise<void>;
  };
  onDismiss?: () => void;
}

export interface NotificationDropdownProps {
  isOpen: boolean;
  onClose: () => void;
  notifications: NotificationMessage[];
  onMarkAsRead: (id: string) => void;
  onMarkAllAsRead: () => void;
  onDelete: (id: string) => void;
  onClearAll?: () => void;
  onNotificationClick?: (notification: NotificationMessage) => void;
  align?: 'left' | 'right';
  leftOffset?: number;
  valign?: 'top' | 'bottom';
  bottomOffset?: number;
  /** The pointer towards the sidebar bell; off when the panel is not beside it. */
  showCaret?: boolean;
  /** Phone: as tall as its rows, up to 60% of the screen, instead of a fixed half-screen frame. */
  fitContent?: boolean;
}

// The caret points at the sidebar bell (data-sidebar-anchor="notifications"), measured on open since
// the buttons below it vary by build; the open animation scales from its tip.
const CARET_FALLBACK_CENTER = 57;
const CARET_ANCHOR = '[data-sidebar-anchor="notifications"]';

// The content lands in three beats after the frame: header, filters, then rows. Only the frame
// blurs, as a modal card does: blurred rows on their own staggered beats kept the panel soft for
// half a second after it opened.
const HEADER_VARIANTS = popoverItemVariants({ y: -4 });
const ROW_VARIANTS = popoverItemVariants({ x: -4 });

export function NotificationDropdown({
  isOpen,
  onClose,
  notifications,
  onMarkAsRead,
  onMarkAllAsRead,
  onDelete,
  onClearAll,
  onNotificationClick,
  align = 'right',
  leftOffset = 72,
  valign = 'top',
  bottomOffset = 16,
  showCaret = true,
  fitContent = false,
}: NotificationDropdownProps) {
  const [activeTab, setActiveTab] = useState<'all' | 'unread'>('all');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const unreadCount = notifications.filter((n) => !n.read).length;
  // The panel stays mounted so it can animate out, but at opacity 0 its buttons still took Tab
  // focus and screen readers still read it. Closed, it is inert at once (the exit keeps playing)
  // and hidden once the exit has finished; opening shows it again before the entrance starts.
  const [exitDone, setExitDone] = useState(!isOpen);
  const concealed = !isOpen && exitDone;

  // Esc closes the panel like the other menus. Focus goes back to whatever opened it (the bell),
  // since the panel turns inert as it closes and would otherwise drop focus on the page.
  const openerRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!isOpen) {
      setConfirmClearAll(false);
      return;
    }
    const active = document.activeElement;
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    panelRef.current?.focus({ preventScroll: true });
  }, [isOpen]);
  useEscapeToClose(isOpen, () => {
    if (confirmClearAll) {
      setConfirmClearAll(false);
      return;
    }
    onClose();
    if (openerRef.current?.isConnected) openerRef.current.focus();
  });

  const filteredNotifications = [...notifications]
    .sort((a, b) => b.timestamp - a.timestamp)
    .filter((n) => {
      if (activeTab === 'unread') return !n.read;
      return true;
    });

  // The room left above (or below) the panel; a desktop panel keeps a steady frame within it.
  const roomStyle = `calc(var(--app-height) - ${valign === 'bottom' ? bottomOffset + 16 : 88}px)`;
  const dynamicHeightStyle = fitContent ? undefined : `clamp(320px, 52vh, min(480px, ${roomStyle}))`;

  const hasCaret = showCaret && align === 'left' && valign === 'bottom';
  const [caretCenter, setCaretCenter] = useState(CARET_FALLBACK_CENTER);

  useLayoutEffect(() => {
    if (!isOpen || !hasCaret) return;
    const measure = () => setCaretCenter(caretCenterFromBottom(document.querySelector(CARET_ANCHOR), bottomOffset, CARET_FALLBACK_CENTER));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [isOpen, hasCaret, bottomOffset]);

  return (
    <>
      {/* Backdrop to close on click outside */}
      <motion.div
        key="notification-backdrop"
        initial={false}
        animate={{
          opacity: isOpen ? 1 : 0,
          pointerEvents: isOpen ? 'auto' : 'none',
        }}
        transition={enterTransition(DURATION.fast)}
        onClick={onClose}
        className="fixed inset-0 z-[var(--z-dismiss-layer)]"
        style={{ background: 'transparent' }}
      />

      {/* The panel materialises out of its caret, so it reads as coming from the bell it points
          at. It is the app's largest popover, so it opens from further back than a menu, but its
          blur is a modal card's: 4px, gone within the usual 200ms. */}
      <motion.div
        ref={panelRef}
        key="notification-popover"
        role="dialog"
        aria-label="Notifiche"
        tabIndex={-1}
        initial={false}
        animate={isOpen ? 'open' : 'closed'}
        inert={!isOpen}
        onAnimationStart={(definition) => { if (definition === 'open') setExitDone(false); }}
        onAnimationComplete={(definition) => { if (definition === 'closed') setExitDone(true); }}
        variants={popoverVariants({
          x: hasCaret ? -6 : 0,
          y: hasCaret ? 0 : valign === 'bottom' ? 4 : -4,
          scale: 0.9,
        })}
        className={`fixed z-[var(--z-dialog)] flex flex-col ${
          isOpen ? 'pointer-events-auto' : 'pointer-events-none'
        }`}
        style={{
          visibility: concealed ? 'hidden' : undefined,
          transformOrigin: hasCaret
            ? `left calc(100% - ${caretCenter}px)`
            : `${valign === 'bottom' ? 'bottom' : 'top'} ${align === 'left' ? 'left' : 'right'}`,
          // A phone is narrower than the panel: it fills the room beside the sidebar instead.
          width: `min(380px, calc(100vw - ${(align === 'left' ? leftOffset : 72) + 8}px))`,
          height: dynamicHeightStyle,
          maxHeight: fitContent ? `min(60vh, ${roomStyle})` : roomStyle,
          top: valign === 'bottom' ? undefined : 64,
          bottom: valign === 'bottom' ? bottomOffset : undefined,
          left: align === 'left' ? leftOffset : undefined,
          right: align === 'right' ? 72 : undefined,
        }}
      >
        {/* Left pointer triangle pointing towards the sidebar trigger */}
        {hasCaret && <PopoverCaret centerFromBottom={caretCenter} variants={popoverCaretVariants} />}

        {/* Inner bordered panel matching design system .notification-dropdown-panel */}
        <div
          className={`notification-dropdown-panel relative flex flex-col flex-1 min-h-0 overflow-hidden${hasCaret ? ' has-caret' : ''}`}
        >
          <div className="notification-dropdown-content flex flex-col flex-1 min-h-0 overflow-hidden">
            {/* Header Row: Title & Action Buttons */}
            <motion.div
              variants={HEADER_VARIANTS}
              custom={0}
              className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-floating)]"
            >
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold tracking-tight text-[var(--text-primary)]">
                  Notifiche
                </h3>
              </div>

              {/* Generous 36px touch-safe targets with spacing to prevent accidental destructive taps. */}
              <div data-testid="notification-header-actions" className="flex items-center gap-2 min-h-[var(--icon-button-md)]">
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={onMarkAllAsRead}
                    className="relative touch-hit w-[var(--icon-button-md)] h-[var(--icon-button-md)] rounded-lg transition-colors hover:bg-[var(--bg-selected-floating)] flex items-center justify-center text-[var(--accent-text)] hover:text-[var(--text-primary)]"
                    style={{ cursor: 'pointer' }}
                    title="Segna tutte come lette"
                    aria-label="Segna tutte come lette"
                  >
                    <CheckCheck className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
                {notifications.length > 0 && onClearAll && (
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(prev => !prev)}
                    className={`relative touch-hit w-[var(--icon-button-md)] h-[var(--icon-button-md)] rounded-lg transition-colors hover:bg-[var(--error-subtle)] flex items-center justify-center ${confirmClearAll ? 'bg-[var(--error-subtle)] text-[var(--error-text)]' : 'text-[var(--text-muted)] hover:text-[var(--error-text)]'}`}
                    style={{ cursor: 'pointer' }}
                    title="Cancella tutte le notifiche"
                    aria-label="Cancella tutte le notifiche"
                    aria-expanded={confirmClearAll}
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
                {fitContent && (
                  <button
                    type="button"
                    onClick={onClose}
                    className="relative touch-hit w-[var(--icon-button-md)] h-[var(--icon-button-md)] rounded-lg transition-colors hover:bg-[var(--bg-hover-floating)] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    style={{ cursor: 'pointer' }}
                    title="Chiudi notifiche"
                    aria-label="Chiudi notifiche"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            </motion.div>

            {/* Inset like the rows below (same radius, text on the title's 16px line), so it reads as a
                card hanging off the trash button rather than a strip cut short by the frame. Its frame
                pads it as the list pads its rows (4px all round, so it never touches the filters band)
                and reserves the same thin scrollbar gutter, so its right edge meets the rows' too.
                The gutter needs overflow, and overflow lets a flex item shrink below its content: on a
                phone the panel only has a max-height, so a long list squeezed the frame and cut the
                card in half. shrink-0 keeps it whole and leaves the list to give up the room. */}
            {confirmClearAll && onClearAll && (
              <div
                data-testid="notification-clear-confirm-frame"
                className="shrink-0 p-1 overflow-hidden scrollbar-thin [scrollbar-gutter:stable]"
              >
                <div
                  role="alert"
                  data-testid="notification-clear-confirm"
                  className="flex items-center justify-between gap-2 rounded-[var(--radius-lg)] px-3 py-2 bg-[var(--error-subtle)] text-xs"
                >
                  <span className="font-medium text-[var(--error-text)]">Svuotare tutte le notifiche?</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setConfirmClearAll(false)}
                      className="px-2.5 py-1 rounded-md font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      Annulla
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmClearAll(false);
                        onClearAll();
                      }}
                      className="px-2.5 py-1 rounded-md font-semibold bg-[var(--btn-danger-bg)] text-[var(--btn-danger-text)] hover:bg-[var(--btn-danger-hover)] cursor-pointer"
                    >
                      Svuota
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Filters: Tutte & Non lette as pills, like the toolbar chips */}
            <motion.div
              variants={HEADER_VARIANTS}
              custom={1}
              className="flex items-center gap-1.5 px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-floating)]"
            >
              <button
                type="button"
                onClick={() => setActiveTab('all')}
                aria-pressed={activeTab === 'all'}
                className={`notification-filter${activeTab === 'all' ? ' is-active' : ''}`}
              >
                Tutte
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('unread')}
                aria-pressed={activeTab === 'unread'}
                className={`notification-filter${activeTab === 'unread' ? ' is-active' : ''}`}
              >
                <span>Non lette</span>
                {unreadCount > 0 && <span className="notification-filter-count">{unreadCount}</span>}
              </button>
            </motion.div>

            {/* Notification items list. Its gutter is always reserved, so the rows keep one width as the
                list fills up and line up with the clear-all confirmation above. */}
            <div
              data-testid="notification-list"
              className="flex-1 overflow-y-auto flex flex-col gap-0.5 p-1 scrollbar-thin [scrollbar-gutter:stable]"
            >
              {filteredNotifications.length === 0 ? (
                <div
                  key={`empty-${activeTab}`}
                  className="flex flex-col items-center justify-center gap-2.5 py-12 px-6 text-center h-full"
                >
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center"
                    style={{
                      background: 'var(--accent-subtle)',
                      color: 'var(--accent-text)',
                    }}
                  >
                    {activeTab === 'unread' ? (
                      <Sparkles className="w-4 h-4" />
                    ) : (
                      <BellOff className="w-4 h-4 opacity-70" />
                    )}
                  </div>
                  <h4 className="text-xs font-semibold text-[var(--text-primary)]">
                    {activeTab === 'unread' ? 'Nessuna notifica non letta' : 'Nessuna notifica'}
                  </h4>
                  <p className="text-caption leading-relaxed text-[var(--text-muted)] max-w-[240px]">
                    {activeTab === 'unread'
                      ? 'Tutte le notifiche sono state lette.'
                      : 'Qui troverai gli avvisi su elaborazioni, aggiornamenti e stato del sistema.'}
                  </p>
                </div>
              ) : (
                filteredNotifications.map((n, index) => (
                  <motion.div key={n.id} variants={ROW_VARIANTS} custom={index + 2}>
                    <NotificationItem
                      notification={n}
                      onMarkAsRead={onMarkAsRead}
                      onDelete={onDelete}
                      onNotificationClick={onNotificationClick}
                    />
                  </motion.div>
                ))
              )}
            </div>
          </div>
        </div>
      </motion.div>
    </>
  );
}

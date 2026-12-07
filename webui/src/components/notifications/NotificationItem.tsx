import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Info,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import type { NotificationMessage } from '../NotificationDropdown';
import { formatRelativeTime } from '../../utils';
import {
  getActionColor,
  getCategoryBadgeStyle,
  getCategoryLabel,
  getItemTone,
} from './notificationTheme';

export interface NotificationItemProps {
  notification: NotificationMessage;
  onMarkAsRead: (id: string) => void;
  onDelete: (id: string) => void;
  onNotificationClick?: (notification: NotificationMessage) => void;
}

export function NotificationItem({
  notification,
  onMarkAsRead,
  onDelete,
  onNotificationClick,
}: NotificationItemProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const handleAction = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isLoading || !notification.action) return;
    setIsLoading(true);
    setErrorText(null);
    try {
      await notification.action.onAction();
      notification.onDismiss?.();
      onDelete(notification.id);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
      setIsLoading(false);
    }
  };

  const getIconBadge = () => {
    if (notification.category === 'update') {
      return (
        <div
          className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
          style={{
            background: 'var(--accent-subtle)',
            color: 'var(--accent-text)',
          }}
        >
          <Sparkles className="w-4 h-4" />
        </div>
      );
    }

    if (notification.type === 'info') {
      return (
        <div
          className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
          style={{
            background: 'var(--accent-subtle)',
            color: 'var(--accent-text)',
          }}
        >
          <Info className="w-4 h-4" />
        </div>
      );
    }

    switch (notification.type) {
      case 'success':
        return (
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
            style={{
              background: 'var(--success-subtle)',
              color: 'var(--success-text)',
            }}
          >
            <CheckCircle2 className="w-4 h-4" />
          </div>
        );
      case 'warning':
        return (
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
            style={{
              background: 'var(--warning-subtle)',
              color: 'var(--warning-text)',
            }}
          >
            <AlertTriangle className="w-4 h-4" />
          </div>
        );
      case 'error':
        return (
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
            style={{
              background: 'var(--error-subtle)',
              color: 'var(--error-text)',
            }}
          >
            <AlertCircle className="w-4 h-4" />
          </div>
        );
      default:
        return (
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
            style={{
              background: 'var(--accent-subtle)',
              color: 'var(--accent-text)',
            }}
          >
            <Info className="w-4 h-4" />
          </div>
        );
    }
  };

  const actionColor = getActionColor(notification.category, notification.type);

  const handleActivate = () => {
    if (!notification.read) onMarkAsRead(notification.id);
    onNotificationClick?.(notification);
  };

  return (
    <div
      data-notification-id={notification.id}
      onClick={handleActivate}
      data-tone={getItemTone(notification.category, notification.type)}
      className={`notification-item ${!notification.read ? 'is-unread ' : ''}group`}
    >
      {/* Type icon in soft squircle badge */}
      {getIconBadge()}

      {/* Main content body */}
      <div className="flex flex-1 flex-col gap-1 min-w-0 pr-7">
        {/* Top line: title + category; unread rows are marked by their tinted gradient */}
        <div className="flex items-center gap-1.5 min-w-0">
          {!notification.read && <span className="sr-only">Non letta</span>}
          <h4 className="text-xs leading-snug truncate font-semibold text-[var(--text-primary)]">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleActivate();
              }}
              className="text-left max-w-full truncate hover:underline focus-visible:underline bg-transparent border-0 p-0 text-inherit font-inherit cursor-pointer"
            >
              {notification.title}
            </button>
          </h4>
          <span
            className="notification-category-badge text-caption font-medium px-1.5 py-0.2 rounded-full shrink-0"
            style={getCategoryBadgeStyle(notification.category, notification.type)}
          >
            {getCategoryLabel(notification.category)}
          </span>
        </div>

        {/* Message body */}
        <p className="text-xs leading-relaxed break-words" style={{ color: 'var(--text-secondary)' }}>
          {notification.message}
        </p>

        {/* Inline error feedback if action failed */}
        {errorText && (
          <div className="flex items-center gap-1 text-micro mt-0.5" style={{ color: 'var(--error-text)' }}>
            <AlertCircle className="w-3 h-3 shrink-0" />
            <span>
              {errorText}
              {notification.action?.errorSuffix ? ` — ${notification.action.errorSuffix}` : ''}
            </span>
          </div>
        )}

        {/* Bottom line: Action link on Left, Timestamp aligned on Right */}
        <div className="flex items-center justify-between mt-1 text-caption gap-2">
          {notification.action ? (
            <button
              type="button"
              onClick={handleAction}
              disabled={isLoading}
              className="relative touch-hit text-caption font-medium inline-flex items-center gap-1 py-1 hover:underline transition-opacity duration-[var(--duration-state)] ease-[var(--ease-out)]"
              style={{
                color: actionColor,
                background: 'none',
                border: 'none',
                cursor: isLoading ? 'default' : 'pointer',
                opacity: isLoading ? 0.7 : 1,
              }}
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-2.5 h-2.5 animate-spin" aria-hidden="true" />
                  <span>{notification.action.loadingLabel ?? 'Caricamento…'}</span>
                </>
              ) : (
                <>
                  <span>{notification.action.label}</span>
                  <ArrowRight className="w-2.5 h-2.5 opacity-70" aria-hidden="true" />
                </>
              )}
            </button>
          ) : (
            <div />
          )}

          {/* Timestamp aligned on the right */}
          <span className="text-caption shrink-0 ml-auto" style={{ color: 'var(--text-faint)' }}>
            {formatRelativeTime(notification.timestamp)}
          </span>
        </div>
      </div>

      {/* Explicit delete button (X): replaces misleading Check/"Archivia" icon. */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          notification.onDismiss?.();
          onDelete(notification.id);
        }}
        disabled={isLoading}
        className="touch-hit absolute top-2 right-2 p-1.5 rounded-full opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-[var(--bg-hover)] transition-[opacity,background-color,color] duration-[var(--duration-state)] ease-[var(--ease-out)] text-[var(--text-muted)] hover:text-[var(--error-text)]"
        title="Elimina notifica"
        aria-label="Elimina notifica"
        style={{ cursor: isLoading ? 'default' : 'pointer' }}
      >
        <X className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

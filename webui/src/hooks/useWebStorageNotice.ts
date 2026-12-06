import { useEffect, useRef } from 'react';
import { hasDriveSync } from '../hostCapabilities';
import { STORAGE_KEYS } from '../storageKeys';
import type { AddNotificationOptions, NotificationCategory, NotificationType } from './useNotifications';

type AddNotification = (title: string, message: string, type?: NotificationType, category?: NotificationCategory, opts?: AddNotificationOptions) => void;

export const WEB_STORAGE_NOTICE_TITLE = 'Le sbobine restano solo in questo browser';
const WEB_STORAGE_RISK = 'Il browser può cancellarle se non apri il sito per qualche giorno (Safari dopo circa 7) o se manca spazio. ';
export const WEB_STORAGE_NOTICE_MESSAGE = `${WEB_STORAGE_RISK}Scarica ogni tanto un backup da Impostazioni → Archiviazione.`;
/** Builds with the Drive sync: the notice is also how the user hears of it, with no question asked. */
export const WEB_STORAGE_NOTICE_MESSAGE_DRIVE = `${WEB_STORAGE_RISK}Da Impostazioni → Archiviazione puoi collegare Google Drive o scaricare un backup.`;

function alreadyShown(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEYS.WEB_STORAGE_NOTICE_V1) !== null;
  } catch {
    return true;
  }
}

function markShown(): void {
  try {
    window.localStorage.setItem(STORAGE_KEYS.WEB_STORAGE_NOTICE_V1, new Date().toISOString());
  } catch {
    // Without storage the notice could repeat; alreadyShown() then says true anyway.
  }
}

async function driveConnected(): Promise<boolean> {
  const status = await window.pywebview?.api?.get_drive_status?.().catch(() => null);
  return Boolean(status?.connected);
}

/**
 * Web build: once there is a sbobina worth keeping, tells the user once (a notification, not a
 * dialog) that the browser may clear the site's data, unless it promised to keep it.
 * With Drive connected the sbobine have a copy there: no notice, and it stays unshown for later.
 */
export function useWebStorageNotice({ apiReady, sessionCount, addNotification }: {
  apiReady: boolean;
  sessionCount: number;
  addNotification: AddNotification;
}): void {
  const checkingRef = useRef(false);
  useEffect(() => {
    if (!apiReady || sessionCount === 0 || checkingRef.current) return;
    if (alreadyShown()) return;
    const check = window.pywebview?.api?.get_storage_protection;
    if (!check) return;
    checkingRef.current = true;
    void Promise.all([check(), driveConnected()]).then(([result, onDrive]) => {
      if (onDrive) {
        checkingRef.current = false;
        return;
      }
      if (alreadyShown()) return;
      markShown();
      if (result?.ok && !result.persisted) {
        const message = hasDriveSync() ? WEB_STORAGE_NOTICE_MESSAGE_DRIVE : WEB_STORAGE_NOTICE_MESSAGE;
        addNotification(WEB_STORAGE_NOTICE_TITLE, message, 'warning', 'system', {
          dedupeKey: 'web-storage-notice',
          actionType: 'open_settings',
          actionData: { tab: 'storage' },
        });
      }
    }).catch(() => {
      checkingRef.current = false;
    });
  }, [apiReady, sessionCount, addNotification]);
}

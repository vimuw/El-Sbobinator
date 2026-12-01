import { STORAGE_KEYS } from '../../../storageKeys';

// Web builds with Drive sync: where this browser keeps the sbobine, set by linking or leaving Drive
// (no question asks it). There is no "Drive only": the browser always keeps the working copy.
// Not a secret, so localStorage.

export type WebStorageChoice = 'browser' | 'drive';

export function loadStorageChoice(): WebStorageChoice | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEYS.WEB_STORAGE_CHOICE_V1);
    return value === 'browser' || value === 'drive' ? value : null;
  } catch {
    return null;
  }
}

export function saveStorageChoice(choice: WebStorageChoice): void {
  try {
    window.localStorage.setItem(STORAGE_KEYS.WEB_STORAGE_CHOICE_V1, choice);
  } catch {
    // Storage blocked: the question comes back on the next visit.
  }
}

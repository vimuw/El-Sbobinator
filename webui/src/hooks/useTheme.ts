import { useCallback, useEffect, useState, useSyncExternalStore, type SetStateAction } from 'react';
import { STORAGE_KEYS } from '../storageKeys';

const THEME_STORAGE_KEY = STORAGE_KEYS.THEME_V1;
const DARK_QUERY = '(prefers-color-scheme: dark)';

export type ThemeMode = 'light' | 'dark';
/** What the user chose: a fixed theme, or the device's, followed while the app is open. */
export type ThemePreference = ThemeMode | 'system';

function readSystemMode(): ThemeMode {
  try {
    return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light';
  } catch (_) {
    return 'dark';
  }
}

function subscribeSystemMode(onChange: () => void) {
  let query: MediaQueryList;
  try {
    query = window.matchMedia(DARK_QUERY);
  } catch (_) {
    return () => {};
  }
  try {
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    }
    // Safari before 14 only has the deprecated listener API.
    query.addListener?.(onChange);
    return () => query.removeListener?.(onChange);
  } catch (_) {
    return () => {};
  }
}

function readPreference(): ThemePreference {
  try {
    const persisted = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (persisted === 'light' || persisted === 'dark' || persisted === 'system') return persisted;
  } catch (_) {}
  return 'system';
}

/**
 * `owner: false` reads the theme without applying or saving it: a component that only falls back
 * to its own copy (the editor, outside App) must not repaint the page from a choice that went
 * stale, e.g. on Sistema when the device flips after App fixed Scuro.
 */
export function useTheme({ owner = true }: { owner?: boolean } = {}) {
  const [themePreference, setThemePreference] = useState<ThemePreference>(readPreference);
  const systemMode = useSyncExternalStore(subscribeSystemMode, readSystemMode, () => 'dark' as const);
  const themeMode: ThemeMode = themePreference === 'system' ? systemMode : themePreference;

  useEffect(() => {
    if (!owner) return;
    try {
      document.documentElement.dataset.theme = themeMode;
      document.documentElement.style.colorScheme = themeMode;
    } catch (_) {}
  }, [owner, themeMode]);

  useEffect(() => {
    if (!owner) return;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, themePreference);
    } catch (_) {}
  }, [owner, themePreference]);

  // The quick toggles (sidebar, editor) flip what is on screen and fix that theme as the choice.
  const setThemeMode = useCallback((action: SetStateAction<ThemeMode>) => {
    setThemePreference(typeof action === 'function' ? action(themeMode) : action);
  }, [themeMode]);

  return { themeMode, setThemeMode, themePreference, setThemePreference };
}

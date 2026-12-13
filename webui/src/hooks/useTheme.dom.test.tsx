import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTheme } from './useTheme';

const THEME_KEY = 'el-sbobinator.theme.v1';

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('useTheme', () => {
  // jsdom has matchMedia since 31.1 (never matching): take it away to test the browser without one.
  it('defaults to dark mode without matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined);
    try {
      const { result } = renderHook(() => useTheme());
      expect(result.current.themeMode).toBe('dark');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('restores persisted light theme from localStorage', async () => {
    localStorage.setItem(THEME_KEY, 'light');
    const { result } = renderHook(() => useTheme());
    await act(async () => {});
    expect(result.current.themeMode).toBe('light');
  });

  it('restores persisted dark theme from localStorage', async () => {
    localStorage.setItem(THEME_KEY, 'dark');
    const { result } = renderHook(() => useTheme());
    await act(async () => {});
    expect(result.current.themeMode).toBe('dark');
  });

  it('persists theme change to localStorage', async () => {
    const { result } = renderHook(() => useTheme());
    await act(async () => {
      result.current.setThemeMode('light');
    });
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
  });

  it('sets data-theme on documentElement', async () => {
    const { result } = renderHook(() => useTheme());
    await act(async () => {
      result.current.setThemeMode('light');
    });
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('setThemeMode toggles between light and dark', async () => {
    const { result } = renderHook(() => useTheme());
    await act(async () => { result.current.setThemeMode('light'); });
    expect(result.current.themeMode).toBe('light');
    await act(async () => { result.current.setThemeMode('dark'); });
    expect(result.current.themeMode).toBe('dark');
  });

  it('defaults to dark mode when matchMedia throws', () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: () => { throw new Error('matchMedia not supported'); }
    });

    try {
      const { result } = renderHook(() => useTheme());
      expect(result.current.themeMode).toBe('dark');
    } finally {
      if (originalMatchMedia) {
        window.matchMedia = originalMatchMedia;
      } else {
        delete (window as Partial<Window>).matchMedia;
      }
    }
  });

  it('defaults to light mode when prefers-color-scheme: dark matches false', () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }) as unknown as MediaQueryList);

    try {
      const { result } = renderHook(() => useTheme());
      expect(result.current.themeMode).toBe('light');
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('defaults to dark mode when prefers-color-scheme: dark matches true', () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }) as unknown as MediaQueryList);

    try {
      const { result } = renderHook(() => useTheme());
      expect(result.current.themeMode).toBe('dark');
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('falls back to matchMedia when localStorage.getItem throws', () => {
    const originalGetItem = Storage.prototype.getItem;
    Storage.prototype.getItem = vi.fn().mockImplementation(() => {
      throw new Error('Storage error');
    });

    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
    }) as unknown as MediaQueryList);

    try {
      const { result } = renderHook(() => useTheme());
      expect(result.current.themeMode).toBe('light');
    } finally {
      Storage.prototype.getItem = originalGetItem;
      window.matchMedia = originalMatchMedia;
    }
  });

  describe('system preference', () => {
    let systemDark = false;
    const listeners = new Set<() => void>();
    let originalMatchMedia: typeof window.matchMedia;

    const flipSystem = (dark: boolean) => {
      systemDark = dark;
      listeners.forEach(listener => listener());
    };

    beforeEach(() => {
      systemDark = false;
      listeners.clear();
      originalMatchMedia = window.matchMedia;
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        get matches() { return systemDark; },
        media: query,
        addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
      }) as unknown as MediaQueryList);
    });

    afterEach(() => {
      window.matchMedia = originalMatchMedia;
    });

    it('starts on Sistema with no saved choice and follows the device while open', async () => {
      const { result } = renderHook(() => useTheme());
      expect(result.current.themePreference).toBe('system');
      expect(result.current.themeMode).toBe('light');

      await act(async () => { flipSystem(true); });
      expect(result.current.themeMode).toBe('dark');
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(localStorage.getItem(THEME_KEY)).toBe('system');
    });

    it('restores a saved Sistema choice instead of fixing the theme it resolved to', async () => {
      localStorage.setItem(THEME_KEY, 'system');
      systemDark = true;
      const { result } = renderHook(() => useTheme());
      expect(result.current.themePreference).toBe('system');
      expect(result.current.themeMode).toBe('dark');
      await act(async () => { flipSystem(false); });
      expect(result.current.themeMode).toBe('light');
    });

    it('fixes the flipped theme when a quick toggle is used on Sistema, and stops following the device', async () => {
      const { result } = renderHook(() => useTheme());
      await act(async () => { result.current.setThemeMode(prev => prev === 'dark' ? 'light' : 'dark'); });
      expect(result.current.themePreference).toBe('dark');
      expect(result.current.themeMode).toBe('dark');

      await act(async () => { flipSystem(false); });
      expect(result.current.themeMode).toBe('dark');
      expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    });

    it('leaves the page to the owner when a second, passive copy (the editor fallback) sees the device flip', async () => {
      const app = renderHook(() => useTheme());
      const editorFallback = renderHook(() => useTheme({ owner: false }));
      await act(async () => { app.result.current.setThemeMode('dark'); });
      expect(document.documentElement.dataset.theme).toBe('dark');

      // The fallback still holds the Sistema it read on mount: it must not repaint the page.
      await act(async () => { flipSystem(true); });
      await act(async () => { flipSystem(false); });
      expect(editorFallback.result.current.themeMode).toBe('light');
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    });

    it('goes back to the device theme when Sistema is chosen again', async () => {
      localStorage.setItem(THEME_KEY, 'dark');
      const { result } = renderHook(() => useTheme());
      expect(result.current.themeMode).toBe('dark');
      await act(async () => { result.current.setThemePreference('system'); });
      expect(result.current.themeMode).toBe('light');
      expect(localStorage.getItem(THEME_KEY)).toBe('system');
    });
  });

  it('tolerates localStorage.setItem throwing errors when setting theme', async () => {
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = vi.fn().mockImplementation(() => {
      throw new Error('Storage quota exceeded');
    });

    try {
      const { result } = renderHook(() => useTheme());
      await act(async () => {
        result.current.setThemeMode('light');
      });
      expect(result.current.themeMode).toBe('light');
    } finally {
      Storage.prototype.setItem = originalSetItem;
    }
  });
});

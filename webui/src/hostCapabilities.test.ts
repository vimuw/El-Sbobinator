import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CAPABILITIES, getHostCapabilities, hasDriveSync, hasTrash, setHostCapabilities } from './hostCapabilities';

describe('host capabilities', () => {
  afterEach(() => {
    setHostCapabilities(DEFAULT_CAPABILITIES);
    if (typeof window !== 'undefined') {
      delete (window as unknown as { pywebview?: unknown }).pywebview;
    }
  });

  it('defaults to permanent deletion and the email report', () => {
    expect(getHostCapabilities()).toEqual({ permanentDelete: true, reportByEmail: true });
  });

  it('lets the web build turn features off while keeping the rest', () => {
    setHostCapabilities({ permanentDelete: false });
    expect(getHostCapabilities()).toEqual({ permanentDelete: false, reportByEmail: true });
  });

  it('detects Drive sync and trash support from the active host bridge', () => {
    expect(hasDriveSync()).toBe(false);
    expect(hasTrash()).toBe(false);

    const g = globalThis as unknown as { window?: { pywebview?: { api?: Record<string, unknown> } } };
    const hadWindow = 'window' in g;
    const prevWindow = g.window;
    if (!hadWindow) {
      g.window = {};
    }
    try {
      g.window!.pywebview = {
        api: {
          get_drive_status: vi.fn(),
          list_trash: vi.fn(),
        },
      };
      expect(hasDriveSync()).toBe(true);
      expect(hasTrash()).toBe(true);
    } finally {
      if (!hadWindow) {
        delete g.window;
      } else {
        g.window = prevWindow;
      }
    }
  });
});

import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MountSignal } from './MountSignal';

// App makes the page behind Impostazioni inert only on this signal: going inert while the lazy
// chunk still loads dropped the focus to <body>, and the dialog then restored it there.
describe('MountSignal', () => {
  it('fires only once the lazy overlay before it is in the page, after its effects', async () => {
    const calls: string[] = [];
    let resolveChunk!: (module: { default: ComponentType }) => void;
    function Overlay() {
      useEffect(() => { calls.push('overlay effect'); }, []);
      return <div role="dialog" aria-label="Impostazioni" />;
    }
    const LazyOverlay = lazy(() => new Promise<{ default: ComponentType }>(resolve => { resolveChunk = resolve; }));
    const onMount = vi.fn(() => { calls.push('mounted'); });

    act(() => {
      render(
        <Suspense fallback={null}>
          <LazyOverlay />
          <MountSignal onMount={onMount} />
        </Suspense>,
      );
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onMount).not.toHaveBeenCalled();

    await act(async () => { resolveChunk({ default: Overlay }); });

    expect(screen.getByRole('dialog', { name: 'Impostazioni' })).toBeTruthy();
    expect(calls).toEqual(['overlay effect', 'mounted']);
  });
});

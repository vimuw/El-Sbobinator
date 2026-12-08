import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipGroupProvider, useTooltipGroup } from './TooltipGroup';

const wrapper = ({ children }: { children: ReactNode }) => <TooltipGroupProvider>{children}</TooltipGroupProvider>;

function groupAt(clock: { now: number }) {
  vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
  const { result } = renderHook(() => useTooltipGroup(), { wrapper });
  return result.current!;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('TooltipGroup', () => {
  it('is absent outside a provider, so a lone tooltip keeps its own timing', () => {
    const { result } = renderHook(() => useTooltipGroup());
    expect(result.current).toBeNull();
  });

  it('starts cold: the first tooltip of the group animates in', () => {
    const group = groupAt({ now: 10_000 });
    expect(group.isWarm('a')).toBe(false);
    expect(group.hasActivePeer('a')).toBe(false);
  });

  it('warms the others while one tooltip is open, but not the open one itself', () => {
    const group = groupAt({ now: 10_000 });
    group.open('a');
    expect(group.isWarm('b')).toBe(true);
    expect(group.hasActivePeer('b')).toBe(true);
    expect(group.hasActivePeer('a')).toBe(false);
  });

  it('stays warm for a short window after the open tooltip closes, then cools down', () => {
    const clock = { now: 10_000 };
    const group = groupAt(clock);
    group.open('a');
    group.close('a');
    expect(group.hasActivePeer('b')).toBe(false);

    clock.now += 200;
    expect(group.isWarm('b')).toBe(true);
    clock.now += 100;
    expect(group.isWarm('b')).toBe(false);
  });

  it('ignores the close of a tooltip that is no longer the open one', () => {
    const clock = { now: 10_000 };
    const group = groupAt(clock);
    group.open('a');
    group.open('b');
    // "a" leaves after "b" took over (enter of b before leave of a): "b" stays the open one.
    group.close('a');
    expect(group.hasActivePeer('c')).toBe(true);
    clock.now += 5_000;
    expect(group.isWarm('c')).toBe(true);
  });
});

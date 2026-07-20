import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';
import { useRenderAssets } from './useRenderAssets';
import { DEFAULT_THEME } from '../../core/slideTheme';
import type { ResolvedIcon } from '../../core/slideIcons';

// REGRESSION GUARD. `useRenderAssets` calls setState from an effect, so if that
// effect keys on the icon Map's IDENTITY, any caller passing a freshly built map
// (`build?.icons ?? new Map()`) spins forever: render → effect → setState →
// render. That shipped once and froze the whole side panel the instant the
// Generate Presentation tab was clicked — a hang, not an error, so nothing in a
// pure-logic suite caught it. These tests mount the hook the way a careless
// caller would and assert it settles.

function harness(iconsFor: () => Map<string, ResolvedIcon | null>) {
  let renders = 0;
  function Probe() {
    renders++;
    useRenderAssets(iconsFor(), DEFAULT_THEME);
    return null;
  }
  return { Probe, count: () => renders };
}

describe('useRenderAssets — render stability', () => {
  afterEach(() => cleanup());

  it('settles when the caller allocates a NEW empty Map every render', async () => {
    const { Probe, count } = harness(() => new Map());
    render(<Probe />);

    // Give any runaway effect loop plenty of chances to explode.
    await new Promise((r) => setTimeout(r, 60));
    expect(count()).toBeLessThan(5);
  });

  it('settles when the caller allocates a NEW populated Map every render', async () => {
    const icon: ResolvedIcon = { name: 'circle', svg: '<svg stroke="currentColor"></svg>' };
    const { Probe, count } = harness(() => new Map([['circle', icon]]));
    render(<Probe />);

    await new Promise((r) => setTimeout(r, 80));
    // One initial render plus at most a couple for the rasterised bitmaps.
    expect(count()).toBeLessThan(6);
  });

  it('exposes the theme straight through', async () => {
    let seen: { accent: string } | null = null;
    function Probe() {
      const assets = useRenderAssets(new Map(), DEFAULT_THEME);
      seen = { accent: assets.theme.accent };
      return null;
    }
    render(<Probe />);
    await waitFor(() => expect(seen).not.toBeNull());
    expect(seen!.accent).toBe(DEFAULT_THEME.accent);
  });
});

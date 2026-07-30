import { describe, it, expect } from 'vitest';
import {
  DEFAULT_CUSTOM_SPEC,
  ICON_MAX,
  ICON_MIN,
  MAX_COLUMNS,
  MAX_LINES,
  PRESET_SPECS,
  SHARE_MAX,
  SHARE_MIN,
  contentBandBelow,
  customFrames,
  describeCustomSpec,
  effectiveColumns,
  normalizeCustomSpec,
  patchCustomSpec,
  pointGap,
  specFromPreset,
  type CustomLayoutSpec,
} from './slideCustomLayout';
import { SLIDE_LAYOUTS } from './presentation';
import { SAFE } from './slideDesignSystem';

const FRAME = { ...SAFE };

describe('normalizeCustomSpec — total by construction', () => {
  it('returns the default for anything unusable', () => {
    for (const junk of [undefined, null, 0, 'nope', [], { header: 5, points: 'x' }]) {
      expect(normalizeCustomSpec(junk)).toEqual(DEFAULT_CUSTOM_SPEC);
    }
  });

  it('keeps the fields it understands and defaults the rest', () => {
    const spec = normalizeCustomSpec({ points: { arrange: 'grid', columns: 3, container: 'card' } });
    expect(spec.points).toMatchObject({ arrange: 'grid', columns: 3, container: 'card' });
    expect(spec.points.marker).toBe(DEFAULT_CUSTOM_SPEC.points.marker);
    expect(spec.header).toEqual(DEFAULT_CUSTOM_SPEC.header);
  });

  it('rejects values it has never heard of rather than passing them to the renderer', () => {
    const spec = normalizeCustomSpec({
      header: { place: 'diagonal', align: 'justify', icon: 'behind' },
      points: { arrange: 'spiral', marker: 'emoji', emphasis: 'huge', connector: 'wormhole' },
    });
    expect(spec.header.place).toBe('top');
    expect(spec.header.align).toBe('left');
    expect(spec.header.icon).toBe('none');
    expect(spec.points.arrange).toBe('stack');
    expect(spec.points.marker).toBe('dot');
    expect(spec.points.emphasis).toBe('body');
    expect(spec.points.connector).toBe('none');
  });

  it('clamps every number into its range', () => {
    const big = normalizeCustomSpec({
      header: { iconSize: 9999, share: 4 },
      points: { arrange: 'grid', columns: 99, maxLines: 99 },
    });
    expect(big.header.iconSize).toBe(ICON_MAX);
    expect(big.header.share).toBe(SHARE_MAX);
    expect(big.points.columns).toBe(MAX_COLUMNS);
    expect(big.points.maxLines).toBe(MAX_LINES);

    const small = normalizeCustomSpec({
      header: { iconSize: -3, share: 0 },
      points: { arrange: 'grid', columns: 0, maxLines: 0 },
    });
    expect(small.header.iconSize).toBe(ICON_MIN);
    expect(small.header.share).toBe(SHARE_MIN);
    expect(small.points.columns).toBe(1);
    expect(small.points.maxLines).toBe(1);
  });

  it('forces a stack to one column, so geometry and drawing cannot disagree', () => {
    expect(normalizeCustomSpec({ points: { arrange: 'stack', columns: 4 } }).points.columns).toBe(1);
  });

  it('survives NaN and non-finite numbers', () => {
    const spec = normalizeCustomSpec({ header: { iconSize: NaN, share: Infinity }, points: { columns: NaN } });
    expect(Number.isFinite(spec.header.iconSize)).toBe(true);
    expect(Number.isFinite(spec.header.share)).toBe(true);
    expect(Number.isFinite(spec.points.columns)).toBe(true);
  });

  it('is idempotent — normalising a normalised spec changes nothing', () => {
    const once = normalizeCustomSpec({ header: { place: 'left' }, points: { arrange: 'grid', columns: 3 } });
    expect(normalizeCustomSpec(once)).toEqual(once);
  });
});

describe('patchCustomSpec', () => {
  it('changes ONE field and leaves the rest alone', () => {
    const base = normalizeCustomSpec({});
    const next = patchCustomSpec(base, { points: { marker: 'number' } });
    expect(next.points.marker).toBe('number');
    expect({ ...next.points, marker: base.points.marker }).toEqual(base.points);
    expect(next.header).toEqual(base.header);
  });

  it('normalises the result, so no control can produce an invalid spec', () => {
    const next = patchCustomSpec(undefined, { points: { columns: 42 } as never });
    expect(next.points.columns).toBeLessThanOrEqual(MAX_COLUMNS);
  });

  it('names a spec, trimmed and bounded', () => {
    expect(patchCustomSpec(undefined, { name: '  Two-up cards  ' }).name).toBe('Two-up cards');
    expect(patchCustomSpec(undefined, { name: 'x'.repeat(200) }).name?.length).toBe(60);
  });
});

describe('specFromPreset — every built-in layout is expressible', () => {
  it('covers every layout in the catalogue', () => {
    for (const layout of SLIDE_LAYOUTS) {
      expect(PRESET_SPECS[layout], `${layout} has no spec`).toBeTruthy();
      const spec = specFromPreset(layout);
      expect(spec.v).toBe(1);
      // Round-trips through normalisation, i.e. every value in the table is legal.
      expect(normalizeCustomSpec(spec)).toEqual(spec);
    }
  });

  it('distinguishes the layouts it is seeded from', () => {
    // Not all fourteen are distinct (quote and spotlight really are the same
    // composition at different emphases), but the seeds must not collapse to one.
    const shapes = new Set(SLIDE_LAYOUTS.map((l) => JSON.stringify(specFromPreset(l))));
    expect(shapes.size).toBeGreaterThanOrEqual(9);
  });

  it('keeps the presets it names recognisable', () => {
    expect(specFromPreset('feature-grid').points).toMatchObject({ arrange: 'grid', container: 'card', marker: 'icon' });
    expect(specFromPreset('bullet-list').points).toMatchObject({ arrange: 'stack', marker: 'dot', container: 'none' });
    expect(specFromPreset('split-columns').header.place).toBe('left');
    expect(specFromPreset('big-stat').points.figure).toBe(true);
    expect(specFromPreset('timeline').points.connector).toBe('rail');
    expect(specFromPreset('process-flow').points.connector).toBe('arrow');
    expect(specFromPreset('quote').points.emphasis).toBe('display');
  });
});

describe('customFrames — dividing the frame', () => {
  const spec = (over: Partial<CustomLayoutSpec['header']>): CustomLayoutSpec =>
    normalizeCustomSpec({ header: { ...DEFAULT_CUSTOM_SPEC.header, ...over } });

  it('gives a top-placed header the whole frame and defers the content band', () => {
    const f = customFrames(spec({ place: 'top' }), FRAME, true);
    expect(f.header).toEqual(FRAME);
    expect(f.content).toBeNull();
  });

  it('splits the frame into two columns for a side-placed header', () => {
    for (const place of ['left', 'right'] as const) {
      const f = customFrames(spec({ place, share: 0.4 }), FRAME, true);
      expect(f.header).toBeTruthy();
      expect(f.content).toBeTruthy();
      const h = f.header!;
      const c = f.content!;
      // Both full height, inside the frame, and separated by a real gutter.
      expect(h.y).toBe(FRAME.y);
      expect(c.y).toBe(FRAME.y);
      expect(h.h).toBe(FRAME.h);
      expect(Math.min(h.x, c.x)).toBeGreaterThanOrEqual(FRAME.x);
      expect(Math.max(h.x + h.w, c.x + c.w)).toBeLessThanOrEqual(FRAME.x + FRAME.w + 0.001);
      const gap = place === 'left' ? c.x - (h.x + h.w) : h.x - (c.x + c.w);
      expect(gap).toBeGreaterThan(20);
      // The share is honoured (within the gutter's rounding).
      expect(h.w / (FRAME.w - gap)).toBeCloseTo(0.4, 1);
      // …and the header really is on the side it says.
      if (place === 'left') expect(h.x).toBeLessThan(c.x);
      else expect(h.x).toBeGreaterThan(c.x);
    }
  });

  it('gives a side-placed header the WHOLE frame when there are no points beside it', () => {
    const f = customFrames(spec({ place: 'left' }), FRAME, false);
    expect(f.header).toEqual(FRAME);
    expect(f.content).toBeNull();
  });

  it('gives the points everything when every tier is switched off', () => {
    const f = customFrames(spec({ title: false, headline: false, subhead: false }), FRAME, true);
    expect(f.header).toBeNull();
    expect(f.content).toEqual(FRAME);
  });
});

describe('contentBandBelow', () => {
  it('runs from the header to the foot of the frame', () => {
    const band = contentBandBelow(FRAME, FRAME.y + 200);
    expect(band.y).toBe(FRAME.y + 200);
    expect(band.y + band.h).toBeCloseTo(FRAME.y + FRAME.h, 6);
    expect(band.x).toBe(FRAME.x);
    expect(band.w).toBe(FRAME.w);
  });

  it('never returns a negative height', () => {
    expect(contentBandBelow(FRAME, FRAME.y + FRAME.h + 400).h).toBe(0);
  });
});

describe('effectiveColumns', () => {
  it('is 1 for a stack, whatever the spec says', () => {
    expect(effectiveColumns(normalizeCustomSpec({ points: { arrange: 'stack', columns: 4 } }), 8)).toBe(1);
  });

  it('never exceeds the number of points', () => {
    const spec = normalizeCustomSpec({ points: { arrange: 'grid', columns: 4 } });
    expect(effectiveColumns(spec, 2)).toBe(2);
    expect(effectiveColumns(spec, 12)).toBe(4);
  });

  it('is at least 1 even with no points', () => {
    expect(effectiveColumns(normalizeCustomSpec({ points: { arrange: 'grid', columns: 3 } }), 0)).toBe(1);
  });
});

describe('pointGap', () => {
  it('is tighter for bare rows than for containers', () => {
    expect(pointGap('none')).toBeLessThan(pointGap('panel'));
    expect(pointGap('panel')).toBe(pointGap('card'));
  });
});

describe('describeCustomSpec', () => {
  it('describes the default in English', () => {
    expect(describeCustomSpec(DEFAULT_CUSTOM_SPEC)).toMatch(/title \+ headline \+ subhead above a stacked list/);
  });

  it('names the parts a composition actually uses', () => {
    const spec = normalizeCustomSpec({
      header: { place: 'left', title: true, headline: false, subhead: false },
      points: { arrange: 'grid', columns: 3, container: 'card', marker: 'number', connector: 'arrow' },
    });
    const text = describeCustomSpec(spec);
    expect(text).toMatch(/to the left of/);
    expect(text).toMatch(/3-column grid/);
    expect(text).toMatch(/cards/);
    expect(text).toMatch(/number markers/);
    expect(text).toMatch(/arrows/);
    expect(text).not.toMatch(/headline/);
  });

  it('says so when there is no header at all', () => {
    const spec = normalizeCustomSpec({ header: { title: false, headline: false, subhead: false } });
    expect(describeCustomSpec(spec)).toMatch(/^no header,/);
  });
});

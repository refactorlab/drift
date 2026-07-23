import { describe, it, expect } from 'vitest';
import {
  COLOR_EFFECTS,
  DEFAULT_COLOR_EFFECT_ID,
  getColorEffect,
  effectAngle,
  gradientLine,
  washStops,
} from './slideColorFx';

describe('the colour-effect catalogue', () => {
  it('leads with a real "none" that overlays nothing', () => {
    expect(COLOR_EFFECTS[0].id).toBe(DEFAULT_COLOR_EFFECT_ID);
    expect(COLOR_EFFECTS[0].intensity).toBe(0);
  });

  it('has unique ids and names', () => {
    expect(new Set(COLOR_EFFECTS.map((e) => e.id)).size).toBe(COLOR_EFFECTS.length);
    expect(new Set(COLOR_EFFECTS.map((e) => e.name)).size).toBe(COLOR_EFFECTS.length);
  });

  it('offers direction choices — the "different directions" the brief asked for', () => {
    const dirs = new Set(COLOR_EFFECTS.map((e) => e.direction));
    for (const d of ['diagonal', 'horizontal', 'vertical', 'radial', 'conic']) expect(dirs).toContain(d);
  });

  it('offers at least two animated effects', () => {
    expect(COLOR_EFFECTS.filter((e) => e.animate).length).toBeGreaterThanOrEqual(2);
  });

  it('keeps every intensity in the alpha range the painter assumes', () => {
    for (const e of COLOR_EFFECTS) {
      expect(e.intensity, e.id).toBeGreaterThanOrEqual(0);
      expect(e.intensity, e.id).toBeLessThanOrEqual(1);
    }
  });

  it('falls back to none for an unknown id, never undefined', () => {
    expect(getColorEffect('does-not-exist').id).toBe('none');
    expect(getColorEffect(undefined).id).toBe('none');
  });
});

describe('effectAngle — where the animation lives', () => {
  const drift = COLOR_EFFECTS.find((e) => e.id === 'drift')!;
  const diagonal = COLOR_EFFECTS.find((e) => e.id === 'diagonal')!;

  it('is CONSTANT over time for a static effect', () => {
    expect(effectAngle(diagonal, 0)).toBe(effectAngle(diagonal, 99));
    expect(effectAngle(diagonal, 5)).toBe(45);
  });

  it('advances with time for an animated effect', () => {
    expect(effectAngle(drift, 10)).toBeGreaterThan(effectAngle(drift, 0));
  });

  it('is DETERMINISTIC — the same timestamp always gives the same angle', () => {
    // The property the exported video depends on: no wall clock, no randomness.
    expect(effectAngle(drift, 7.5)).toBe(effectAngle(drift, 7.5));
  });

  it('advances by exactly `speed` turns per minute', () => {
    // drift.speed turns in 60s ⇒ speed*360 degrees added at t=60.
    const at0 = effectAngle(drift, 0);
    const at60 = effectAngle(drift, 60);
    expect(at60 - at0).toBeCloseTo(drift.speed * 360, 4);
  });

  it('treats negative time as 0 rather than winding backwards', () => {
    expect(effectAngle(drift, -5)).toBe(effectAngle(drift, 0));
  });
});

describe('washStops — the accent blend', () => {
  const A = '#111111';
  const B = '#222222';
  const C = '#333333';
  const BG = '#000000';
  const I = 0.3;

  it('paints nothing with no accents or zero intensity', () => {
    expect(washStops('linear', [], BG, I)).toEqual([]);
    expect(washStops('linear', [A], BG, 0)).toEqual([]);
    // A falsy/empty hex is filtered out, not painted as black.
    expect(washStops('linear', ['', ''], BG, I)).toEqual([]);
  });

  // BACKWARD COMPAT: a single accent must reproduce the original one-colour wash
  // byte-for-byte, per shape — this is what keeps pre-existing decks (and the
  // render snapshots) identical.
  it('reproduces the original single-accent LINEAR wash (accent → transparent accent)', () => {
    expect(washStops('linear', [A], BG, I)).toEqual([
      { offset: 0, hex: A, alpha: I },
      { offset: 1, hex: A, alpha: 0 },
    ]);
  });

  it('reproduces the original single-accent RADIAL wash (accent → transparent background)', () => {
    expect(washStops('radial', [A], BG, I)).toEqual([
      { offset: 0, hex: A, alpha: I },
      { offset: 1, hex: BG, alpha: 0 },
    ]);
  });

  it('reproduces the original single-accent CONIC sweep (accent → clear → accent)', () => {
    expect(washStops('conic', [A], BG, I)).toEqual([
      { offset: 0, hex: A, alpha: I },
      { offset: 0.5, hex: A, alpha: 0 },
      { offset: 1, hex: A, alpha: I },
    ]);
  });

  it('spreads multiple accents across a linear wash, fading out at the far edge', () => {
    const stops = washStops('linear', [A, B], BG, I);
    expect(stops).toEqual([
      { offset: 0, hex: A, alpha: I },
      { offset: 0.5, hex: B, alpha: I },
      { offset: 1, hex: B, alpha: 0 },
    ]);
    // Every real accent is present at full intensity; only the trailing stop fades.
    expect(stops.filter((s) => s.alpha === I).map((s) => s.hex)).toEqual([A, B]);
  });

  it('places three accents evenly then fades, for linear', () => {
    const stops = washStops('linear', [A, B, C], BG, I);
    expect(stops.map((s) => s.offset)).toEqual([0, 1 / 3, 2 / 3, 1]);
    expect(stops.map((s) => s.hex)).toEqual([A, B, C, C]);
    expect(stops.at(-1)!.alpha).toBe(0);
  });

  it('loops a multi-accent conic back to the first colour so the seam is invisible', () => {
    const stops = washStops('conic', [A, B, C], BG, I);
    expect(stops.at(0)).toEqual({ offset: 0, hex: A, alpha: I });
    expect(stops.at(-1)).toEqual({ offset: 1, hex: A, alpha: I });
    // No transparent gap once there are real colours to travel between.
    expect(stops.every((s) => s.alpha === I)).toBe(true);
  });

  it('keeps every offset within [0,1] and ascending', () => {
    for (const mode of ['linear', 'radial', 'conic'] as const) {
      for (const accents of [[A], [A, B], [A, B, C]]) {
        const stops = washStops(mode, accents, BG, I);
        const offs = stops.map((s) => s.offset);
        expect(Math.min(...offs), mode).toBeGreaterThanOrEqual(0);
        expect(Math.max(...offs), mode).toBeLessThanOrEqual(1);
        expect([...offs].sort((a, b) => a - b), mode).toEqual(offs);
      }
    }
  });
});

describe('gradientLine — angle → endpoints', () => {
  const W = 1280;
  const H = 720;

  it('runs left→right at 0°', () => {
    const l = gradientLine(0, W, H);
    expect(l.x0).toBeLessThan(l.x1);
    expect(l.y0).toBeCloseTo(l.y1, 4); // horizontal
  });

  it('runs top→bottom at 90°', () => {
    const l = gradientLine(90, W, H);
    expect(l.y0).toBeLessThan(l.y1);
    expect(l.x0).toBeCloseTo(l.x1, 4); // vertical
  });

  it('always passes through the stage centre', () => {
    for (const angle of [0, 45, 90, 137, 200]) {
      const l = gradientLine(angle, W, H);
      expect((l.x0 + l.x1) / 2).toBeCloseTo(W / 2, 4);
      expect((l.y0 + l.y1) / 2).toBeCloseTo(H / 2, 4);
    }
  });

  it('spans the full stage at any angle (line length ≥ the diagonal)', () => {
    for (const angle of [0, 30, 45, 90, 180]) {
      const l = gradientLine(angle, W, H);
      const len = Math.hypot(l.x1 - l.x0, l.y1 - l.y0);
      expect(len, `${angle}°`).toBeCloseTo(Math.hypot(W, H), 0);
    }
  });
});

import { describe, it, expect } from 'vitest';
import {
  COLOR_EFFECTS,
  DEFAULT_COLOR_EFFECT_ID,
  getColorEffect,
  effectAngle,
  gradientLine,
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

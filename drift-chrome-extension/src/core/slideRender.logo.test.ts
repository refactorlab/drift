import { describe, it, expect } from 'vitest';
import { logoBox, LOGO_PAD, STAGE_WIDTH, STAGE_HEIGHT } from './slideRender';
import { DEFAULT_THEME, LOGO_ANCHOR_GRID, type LogoPosition } from './slideTheme';

// The logo box is the one bit of placement shared by the renderer and the design
// modal's drag overlay, so it gets tested directly: if these two disagree the
// grab handle floats off the logo it's supposed to move.

const W = 200;
const H = 48;
const theme = (pos: LogoPosition, extra: Partial<typeof DEFAULT_THEME> = {}) => ({
  ...DEFAULT_THEME,
  logoPosition: pos,
  ...extra,
});

describe('logoBox — named anchors', () => {
  it('pins the four corners inside the pad', () => {
    expect(logoBox(theme('top-left'), W, H)).toMatchObject({ x: LOGO_PAD, y: LOGO_PAD });
    expect(logoBox(theme('top-right'), W, H)).toMatchObject({ x: STAGE_WIDTH - LOGO_PAD - W, y: LOGO_PAD });
    expect(logoBox(theme('bottom-left'), W, H)).toMatchObject({ x: LOGO_PAD, y: STAGE_HEIGHT - LOGO_PAD - H });
    expect(logoBox(theme('bottom-right'), W, H)).toMatchObject({
      x: STAGE_WIDTH - LOGO_PAD - W,
      y: STAGE_HEIGHT - LOGO_PAD - H,
    });
  });

  it('centres the four new edge mid-points on their free axis', () => {
    expect(logoBox(theme('top-center'), W, H)).toMatchObject({ x: (STAGE_WIDTH - W) / 2, y: LOGO_PAD });
    expect(logoBox(theme('bottom-center'), W, H)).toMatchObject({
      x: (STAGE_WIDTH - W) / 2,
      y: STAGE_HEIGHT - LOGO_PAD - H,
    });
    expect(logoBox(theme('center-left'), W, H)).toMatchObject({ x: LOGO_PAD, y: (STAGE_HEIGHT - H) / 2 });
    expect(logoBox(theme('center-right'), W, H)).toMatchObject({
      x: STAGE_WIDTH - LOGO_PAD - W,
      y: (STAGE_HEIGHT - H) / 2,
    });
  });

  it('every grid anchor produces a fully on-stage box', () => {
    for (const anchor of LOGO_ANCHOR_GRID) {
      if (!anchor) continue;
      const b = logoBox(theme(anchor), W, H);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.x + b.w).toBeLessThanOrEqual(STAGE_WIDTH);
      expect(b.y + b.h).toBeLessThanOrEqual(STAGE_HEIGHT);
    }
  });
});

describe('logoBox — custom placement', () => {
  it('treats logoCustom as the box centre', () => {
    const b = logoBox(theme('custom', { logoCustom: { x: 0.5, y: 0.5 } }), W, H);
    expect(b.x).toBeCloseTo(STAGE_WIDTH / 2 - W / 2);
    expect(b.y).toBeCloseTo(STAGE_HEIGHT / 2 - H / 2);
  });

  it('clamps the box on stage when the centre is pushed to a corner', () => {
    const b = logoBox(theme('custom', { logoCustom: { x: 1, y: 1 } }), W, H);
    expect(b.x).toBe(STAGE_WIDTH - W);
    expect(b.y).toBe(STAGE_HEIGHT - H);
    const b0 = logoBox(theme('custom', { logoCustom: { x: 0, y: 0 } }), W, H);
    expect(b0.x).toBe(0);
    expect(b0.y).toBe(0);
  });

  it('falls back to a sensible centre when logoCustom is absent (old decks)', () => {
    const legacy = { ...DEFAULT_THEME, logoPosition: 'custom' as const };
    delete (legacy as { logoCustom?: unknown }).logoCustom;
    expect(() => logoBox(legacy, W, H)).not.toThrow();
  });
});

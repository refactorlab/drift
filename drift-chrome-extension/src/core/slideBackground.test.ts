import { describe, it, expect } from 'vitest';
import { validateBackgroundImage, coverRect, STAGE_ASPECT } from './slideBackground';
import { STAGE_WIDTH, STAGE_HEIGHT } from './slideRender';

describe('validateBackgroundImage — the pixel × pixel check the user asked for', () => {
  it('passes an exact-size 16:9 image with a clean message', () => {
    const v = validateBackgroundImage(1280, 720);
    expect(v).toMatchObject({ ok: true, level: 'good', aspectMatches: true, highEnoughRes: true });
    expect(v.message).toContain('1280×720');
    expect(v.message).toMatch(/matches/i);
  });

  it('passes a larger 16:9 image (1920×1080) as good', () => {
    expect(validateBackgroundImage(1920, 1080).level).toBe('good');
  });

  it('warns — never rejects — a wrong-aspect image, because cover-fit still works', () => {
    const v = validateBackgroundImage(1600, 1200); // 4:3
    expect(v.ok).toBe(true);
    expect(v.level).toBe('warn');
    expect(v.aspectMatches).toBe(false);
    expect(v.message).toMatch(/cropped/i);
  });

  it('warns that a too-small image will look soft, and names the minimum', () => {
    const v = validateBackgroundImage(640, 360); // right shape, half resolution
    expect(v.level).toBe('warn');
    expect(v.aspectMatches).toBe(true);
    expect(v.highEnoughRes).toBe(false);
    expect(v.message).toContain(`${STAGE_WIDTH}×${STAGE_HEIGHT}`);
    expect(v.message).toMatch(/soft/i);
  });

  it('reports BOTH problems when an image is small AND wrong-shaped', () => {
    const v = validateBackgroundImage(400, 400); // square and tiny
    expect(v.message).toMatch(/cropped/i);
    expect(v.message).toMatch(/soft/i);
  });

  it('forgives a pixel or two off exact 16:9 (a 1920×1081 export)', () => {
    expect(validateBackgroundImage(1920, 1081).aspectMatches).toBe(true);
  });

  it('rejects an unreadable / zero-dimension file as bad', () => {
    for (const [w, h] of [[0, 0], [-1, 100], [100, 0], [NaN, 720]]) {
      const v = validateBackgroundImage(w, h);
      expect(v.ok, `${w}×${h}`).toBe(false);
      expect(v.level).toBe('bad');
    }
  });

  it('exposes 16:9 as the stage aspect', () => {
    expect(STAGE_ASPECT).toBeCloseTo(16 / 9, 4);
  });
});

describe('coverRect — object-fit: cover, as pure geometry', () => {
  it('fills the stage exactly for a matching-aspect image', () => {
    const r = coverRect(1920, 1080);
    expect(r).toMatchObject({ dx: 0, dy: 0 });
    expect(r.dw).toBeCloseTo(STAGE_WIDTH, 4);
    expect(r.dh).toBeCloseTo(STAGE_HEIGHT, 4);
  });

  it('covers with no gaps for ANY aspect — the drawn rect always spans the stage', () => {
    for (const [w, h] of [[1600, 1200], [400, 400], [3000, 500], [720, 1280]]) {
      const r = coverRect(w, h);
      // Cover ⇒ the destination rect reaches or passes every stage edge.
      expect(r.dx, `${w}×${h} left`).toBeLessThanOrEqual(0.01);
      expect(r.dy, `${w}×${h} top`).toBeLessThanOrEqual(0.01);
      expect(r.dx + r.dw, `${w}×${h} right`).toBeGreaterThanOrEqual(STAGE_WIDTH - 0.01);
      expect(r.dy + r.dh, `${w}×${h} bottom`).toBeGreaterThanOrEqual(STAGE_HEIGHT - 0.01);
    }
  });

  it('preserves the image aspect ratio — never stretches', () => {
    const r = coverRect(1600, 1200); // 4:3
    expect(r.dw / r.dh).toBeCloseTo(1600 / 1200, 3);
  });

  it('centres the overflow (equal crop on both sides of the long axis)', () => {
    const r = coverRect(3000, 500); // very wide → crops left+right
    expect(r.dx).toBeLessThan(0);
    expect(r.dx).toBeCloseTo(STAGE_WIDTH - (r.dx + r.dw), 4); // symmetric
  });

  it('degrades to the full stage for a degenerate image rather than dividing by zero', () => {
    expect(coverRect(0, 0)).toEqual({ dx: 0, dy: 0, dw: STAGE_WIDTH, dh: STAGE_HEIGHT });
  });
});

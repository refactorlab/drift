import { describe, it, expect } from 'vitest';
import { STAGE_WIDTH, STAGE_HEIGHT } from './slideRender';
import {
  defaultImagePlacement,
  clampImageRect,
  containRect,
  imageStageRect,
  resizeFromCorner,
  SLIDE_IMAGE_MIN_FRAC,
} from './slideImages';
import type { SlideImage } from './presentation';

const img = (over: Partial<SlideImage> = {}): SlideImage => ({
  id: 'i',
  src: 'data:image/png;base64,AA',
  x: 0.25,
  y: 0.25,
  w: 0.5,
  h: 0.5,
  aspect: 1,
  ...over,
});

const onStage = (r: { x: number; y: number; w: number; h: number }) =>
  r.x >= -1e-9 && r.y >= -1e-9 && r.x + r.w <= 1 + 1e-9 && r.y + r.h <= 1 + 1e-9;

describe('defaultImagePlacement', () => {
  it('centres the image on the stage', () => {
    const p = defaultImagePlacement(1600, 900);
    expect(p.x).toBeCloseTo((1 - p.w) / 2);
    expect(p.y).toBeCloseTo((1 - p.h) / 2);
  });

  it('preserves the natural pixel aspect', () => {
    const p = defaultImagePlacement(1600, 900); // 16:9
    expect(p.aspect).toBeCloseTo(1600 / 900);
    // normalised w/h span different axes, so pixel aspect = (w·W)/(h·H)
    expect((p.w * STAGE_WIDTH) / (p.h * STAGE_HEIGHT)).toBeCloseTo(1600 / 900);
  });

  it('caps a tall image by height so it never overflows the stage', () => {
    const p = defaultImagePlacement(400, 1600); // portrait
    expect(p.h).toBeLessThanOrEqual(0.7 + 1e-9);
    expect(onStage(p)).toBe(true);
  });

  it('falls back to a square for an unreadable (zero-dimension) probe', () => {
    const p = defaultImagePlacement(0, 0);
    expect(p.aspect).toBe(1);
    expect(onStage(p)).toBe(true);
  });

  it('always produces a fully on-stage box', () => {
    for (const [w, h] of [
      [1920, 1080],
      [100, 1000],
      [1000, 100],
      [512, 512],
    ]) {
      expect(onStage(defaultImagePlacement(w, h))).toBe(true);
    }
  });
});

describe('clampImageRect', () => {
  it('pulls a box that ran off the left/top back on stage', () => {
    const r = clampImageRect(img({ x: -0.3, y: -0.5, w: 0.4, h: 0.4 }));
    expect(r.x).toBe(0);
    expect(r.y).toBe(0);
  });

  it('pulls a box that ran off the right/bottom back in, keeping its size', () => {
    const r = clampImageRect(img({ x: 0.9, y: 0.95, w: 0.3, h: 0.2 }));
    expect(r.w).toBeCloseTo(0.3);
    expect(r.x).toBeCloseTo(0.7);
    expect(r.y).toBeCloseTo(0.8);
    expect(onStage(r)).toBe(true);
  });

  it('clamps an oversized box to the stage and a tiny box to the minimum', () => {
    expect(clampImageRect(img({ x: 0, y: 0, w: 5, h: 5 })).w).toBe(1);
    expect(clampImageRect(img({ w: 0.001, h: 0.001 })).w).toBe(SLIDE_IMAGE_MIN_FRAC);
  });
});

describe('containRect', () => {
  it('fits a wide image with letterbox top/bottom, centred, no distortion', () => {
    // 2:1 image into a 100×100 box → 100×50, offset down by 25.
    const r = containRect(200, 100, 100, 100);
    expect(r.dw).toBeCloseTo(100);
    expect(r.dh).toBeCloseTo(50);
    expect(r.dx).toBeCloseTo(0);
    expect(r.dy).toBeCloseTo(25);
  });

  it('fits a tall image with pillarbox left/right', () => {
    const r = containRect(100, 200, 100, 100);
    expect(r.dw).toBeCloseTo(50);
    expect(r.dh).toBeCloseTo(100);
    expect(r.dx).toBeCloseTo(25);
    expect(r.dy).toBeCloseTo(0);
  });

  it('returns the whole box for a degenerate (zero-size) image', () => {
    expect(containRect(0, 0, 80, 40)).toEqual({ dx: 0, dy: 0, dw: 80, dh: 40 });
  });
});

describe('imageStageRect', () => {
  it('maps a normalised rect into 1280×720 stage pixels', () => {
    expect(imageStageRect({ x: 0.5, y: 0.25, w: 0.25, h: 0.5 })).toEqual({
      x: 640,
      y: 180,
      w: 320,
      h: 360,
    });
  });
});

describe('resizeFromCorner', () => {
  it('resizes from the pinned top-left, keeping the aspect locked', () => {
    // Corner on the aspect line (640 across ↔ 320 down for a 2:1 box), so both
    // axes agree on the size.
    const r = resizeFromCorner(img({ x: 0, y: 0, aspect: 2 }), 640, 320);
    expect(r.w * STAGE_WIDTH).toBeCloseTo(640);
    expect(r.h * STAGE_HEIGHT).toBeCloseTo(320); // 640 / aspect(2)
    expect((r.w * STAGE_WIDTH) / (r.h * STAGE_HEIGHT)).toBeCloseTo(2);
  });

  it('grows to reach the cursor on whichever axis is pulled further', () => {
    // Pull mostly downward: the vertical drag (400·aspect) wins over the small
    // horizontal one, and the box still keeps its 2:1 aspect.
    const r = resizeFromCorner(img({ x: 0, y: 0, aspect: 2 }), 100, 400);
    expect(r.h * STAGE_HEIGHT).toBeCloseTo(400);
    expect(r.w * STAGE_WIDTH).toBeCloseTo(800);
  });

  it('never grows past the stage edge', () => {
    const r = resizeFromCorner(img({ x: 0.5, y: 0, aspect: 1 }), 5000, 5000);
    expect(onStage(r)).toBe(true);
  });

  it('stops shrinking at the minimum side', () => {
    const r = resizeFromCorner(img({ x: 0, y: 0, aspect: 1 }), -100, -100);
    expect(r.w).toBeCloseTo(SLIDE_IMAGE_MIN_FRAC);
  });
});

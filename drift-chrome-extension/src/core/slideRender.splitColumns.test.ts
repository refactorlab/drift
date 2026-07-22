// split-columns: the right-hand bullet cards live in a fixed band and the stack
// is CENTRED in it, so a short stack does not cluster at the top with a ragged
// gap underneath (the preview defect). This pins that the stack's vertical centre
// is the same for 2, 3, or 4 bullets — i.e. the column reads as deliberate for any
// count — and that it sits at the band's centre, not its top.
//
// It uses a measuring context (real font metrics → real wrapping) rather than the
// recording one in slideRender.bullets.test.ts, because the property under test is
// a Y coordinate, not just "was this drawn".

import { describe, it, expect } from 'vitest';
import { renderFrame, STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';

/** Parse the pixel size out of a CSS font shorthand, e.g. "700 17px ...". */
function fontPx(font: string): number {
  return Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
}

/** A canvas stub that records the vertical span of every real text draw. Width is
 *  proportional to font size so wrapping matches a real canvas. textBaseline is
 *  'top' during the render (slideRender sets it), so a draw at y spans [y, y+px]. */
function measuringCtx() {
  const spans: { top: number; bottom: number }[] = [];
  let font = '16px sans';
  const noop = () => {};
  const ctx = {
    canvas: { width: STAGE_WIDTH, height: STAGE_HEIGHT },
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    textAlign: 'left' as CanvasTextAlign,
    textBaseline: 'top' as CanvasTextBaseline,
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    set font(v: string) {
      font = v;
    },
    get font() {
      return font;
    },
    measureText: (s: string) => ({ width: s.length * fontPx(font) * 0.52 }),
    fillText: (text: string, _x: number, y: number) => {
      // Only the bullet body is 3+ chars of real text; the accent dot is an arc.
      if (String(text).replace(/\s/g, '').length >= 3) spans.push({ top: y, bottom: y + fontPx(font) });
    },
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    arcTo: noop,
    quadraticCurveTo: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    resetTransform: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    drawImage: noop,
    strokeText: noop,
  } as unknown as CanvasRenderingContext2D;
  return { ctx, spans };
}

function splitColumnsSlide(bullets: string[]): TimedSlide {
  return {
    layout: 'split-columns',
    title: 'A deliberately long title that wraps to several lines',
    headline: 'A supporting headline for the split layout',
    bullets,
    iconKeywords: bullets.map(() => 'star'),
    start: 0,
    end: 30,
  } as unknown as TimedSlide;
}

/** Vertical centre of all bullet text drawn on the slide, well past the entrance. */
function bulletBandCentre(bullets: string[]): number {
  const { ctx, spans } = measuringCtx();
  renderFrame(ctx, [splitColumnsSlide(bullets)], 30, { theme: DEFAULT_THEME, icons: new Map(), logo: null });
  // Keep only the right-column body cards (x is fixed at 626; the left title/headline
  // wrap too). Every bullet card is single-line here, so span count === bullet count.
  expect(spans.length).toBeGreaterThanOrEqual(bullets.length);
  const cards = spans.slice(-bullets.length);
  const top = Math.min(...cards.map((s) => s.top));
  const bottom = Math.max(...cards.map((s) => s.bottom));
  return (top + bottom) / 2;
}

describe('split-columns bullet stack', () => {
  it('centres the stack in its band regardless of bullet count (2, 3, 4)', () => {
    const two = bulletBandCentre(['Knowledge', 'Service']);
    const three = bulletBandCentre(['Knowledge', 'Service', 'Community']);
    const four = bulletBandCentre(['Knowledge', 'Service', 'Community', 'Education']);
    // Same centre for every count — a short stack no longer clusters at the top.
    expect(Math.abs(two - three)).toBeLessThan(3);
    expect(Math.abs(three - four)).toBeLessThan(3);
    // And that centre is the STAGE's vertical middle (720 / 2 = 360): the whole
    // composition sits truly centred with equal margins, not riding low.
    expect(three).toBeGreaterThan(340);
    expect(three).toBeLessThan(380);
  });
});

import { describe, it, expect } from 'vitest';
import { renderFrame, STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { SLIDE_LAYOUTS, type SlideLayout } from './presentation';

// TEXT MUST NOT OVERLAP TEXT. A slide is unreadable the instant two blocks share
// the same pixels, and it is invisible in a unit test that uses a flat-width
// measureText — the block only collides once the title WRAPS, and wrapping
// depends on real font metrics. So the fake here scales measured width with the
// current font size (see measureText below); that is what lets a long title wrap
// to two lines exactly as it does on a real canvas, which is the condition that
// used to drop the headline on top of the title's second line.

interface TextDraw {
  text: string;
  x: number;
  y: number;
  px: number;
  align: CanvasTextAlign;
}

/** Parse the pixel size out of a CSS font shorthand, e.g. "700 58px ...". */
function fontPx(font: string): number {
  return Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
}

function measuringContext() {
  const draws: TextDraw[] = [];
  let font = '16px sans';
  let align: CanvasTextAlign = 'left';
  const noop = () => {};
  const ctx = {
    canvas: { width: STAGE_WIDTH, height: STAGE_HEIGHT },
    set font(v: string) {
      font = v;
    },
    get font() {
      return font;
    },
    set textAlign(v: CanvasTextAlign) {
      align = v;
    },
    get textAlign() {
      return align;
    },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    globalAlpha: 1,
    textBaseline: 'alphabetic',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetY: 0,
    // Width proportional to font size — ~0.52 em/char is a fair mean for the
    // sans/serif stacks used here. This is what makes wrapping realistic.
    measureText: (s: string) => ({ width: s.length * fontPx(font) * 0.52 }),
    fillText: (text: string, x: number, y: number) => {
      if (String(text).trim()) draws.push({ text: String(text), x, y, px: fontPx(font), align });
    },
    createRadialGradient: () => ({ addColorStop: noop }),
    createLinearGradient: () => ({ addColorStop: noop }),
    drawImage: noop,
    fillRect: noop,
    fill: noop,
    stroke: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    arcTo: noop,
    quadraticCurveTo: noop,
    rect: noop,
    clip: noop,
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, draws };
}

// Long, word-disjoint strings so a drawn line can be attributed to exactly one
// block, and long enough that the title genuinely wraps to two lines.
const TITLE = 'Exit With Error Message When No Label Arguments Supplied Correctly Today';
const HEADLINE = 'Documentation thoroughly covers silent behaviour everywhere across systems reliably';
const BULLETS = [
  'Rotate encryption keys frequently maintaining airtight boundaries',
  'Audit privileged sessions continuously without gaps',
  'Segment untrusted traffic aggressively everywhere',
];

function longSlide(layout: SlideLayout): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title: TITLE,
    headline: HEADLINE,
    bullets: BULLETS,
    iconKeywords: ['shield', 'clock', 'lock'],
    layout,
    headingPath: ['Section'],
    sourceText: '## Section\n',
    fromBrain: true,
    overrides: {},
    start: 0,
    end: 10,
    duration: 10,
    segmentIndices: [0],
    narrated: true,
  };
}

/** Vertical band a drawn line occupies: alphabetic baseline, so text rises ~0.75em
 *  above y and descends ~0.25em below. */
function band(d: TextDraw): [number, number] {
  return [d.y - d.px * 0.75, d.y + d.px * 0.25];
}

/** Horizontal extent of a drawn line, honouring its text-align. Getting this
 *  right is what lets the test tell a two-column layout's side-by-side text
 *  (fine) from a single column's stacked text landing on itself (the bug). */
function xExtent(d: TextDraw): [number, number] {
  const w = d.text.length * d.px * 0.52;
  if (d.align === 'center') return [d.x - w / 2, d.x + w / 2];
  if (d.align === 'right') return [d.x - w, d.x];
  return [d.x, d.x + w];
}

/** Do two lines share horizontal space? A pure vertical test would flag
 *  legitimately side-by-side columns as overlapping — hence the x-gate. */
function horizontallyNear(a: TextDraw, b: TextDraw): boolean {
  const [aL, aR] = xExtent(a);
  const [bL, bR] = xExtent(b);
  return Math.min(aR, bR) - Math.max(aL, bL) > 4;
}

describe('layouts never draw text on top of other text', () => {
  // Rendered well past the entrance so every block is at its resting position;
  // overlap here is a real layout defect, not an animation frame.
  const at = 30;

  it.each([...SLIDE_LAYOUTS])('%s keeps every text block clear of the others', (layout) => {
    const { ctx, draws } = measuringContext();
    renderFrame(ctx, [longSlide(layout)], at, { theme: DEFAULT_THEME, icons: new Map(), logo: null });

    expect(draws.length, `${layout} drew no text`).toBeGreaterThan(0);

    // Decorative single glyphs — the process-flow "→", a step-number badge, a
    // bullet dot, a quote mark — sit next to body text ON PURPOSE. Testing them
    // for overlap flags every one of those intentional placements. The bug this
    // guards is two blocks of ACTUAL TEXT colliding, so only compare runs of a
    // few real characters.
    const isBody = (d: TextDraw) => d.text.replace(/\s/g, '').length >= 3;
    const body = draws.filter(isBody);

    for (let i = 0; i < body.length; i++) {
      for (let j = i + 1; j < body.length; j++) {
        const [aTop, aBot] = band(body[i]);
        const [bTop, bBot] = band(body[j]);
        const verticalOverlap = Math.min(aBot, bBot) - Math.max(aTop, bTop);
        if (verticalOverlap > 4 && horizontallyNear(body[i], body[j])) {
          throw new Error(
            `${layout}: "${body[i].text}" (y=${body[i].y}) overlaps "${body[j].text}" (y=${body[j].y}) by ${verticalOverlap.toFixed(0)}px`,
          );
        }
      }
    }
  });
});

// The responsive-fit contract at MAX density: twelve points in EVERY layout must
// (a) all be drawn, (b) stay inside the 1280×720 stage, and (c) still not overlap.
// Uses the same font-aware measure, so the wrapping/fitting that fitFont performs
// here matches a real canvas.
const BULLETS_12 = Array.from(
  { length: 12 },
  (_, i) => `Point ${i + 1} covers a distinct control the deck must keep legible densely`,
);

function denseSlide(layout: SlideLayout): TimedSlide {
  return { ...longSlide(layout), bullets: BULLETS_12, iconKeywords: ['shield'] };
}

describe('every layout fits twelve points inside the stage without overlap', () => {
  const at = 60;

  it.each([...SLIDE_LAYOUTS])('%s keeps all twelve points on-stage and clear', (layout) => {
    const { ctx, draws } = measuringContext();
    renderFrame(ctx, [denseSlide(layout)], at, { theme: DEFAULT_THEME, icons: new Map(), logo: null });

    const isBody = (d: TextDraw) => d.text.replace(/\s/g, '').length >= 3;
    const body = draws.filter(isBody);
    expect(body.length, `${layout} drew no body text at 12 points`).toBeGreaterThan(0);

    // (b) Nothing drawn outside the stage. A generous 6px tolerance absorbs the
    // baseline/descent approximation; a card marching off the bottom or a cell
    // collapsing past the right edge blows well past it.
    for (const d of body) {
      const [l, r] = xExtent(d);
      const [top, bot] = band(d);
      expect(l, `${layout}: "${d.text.slice(0, 24)}…" runs off the left (x=${l.toFixed(0)})`).toBeGreaterThan(-6);
      expect(r, `${layout}: "${d.text.slice(0, 24)}…" runs off the right (x=${r.toFixed(0)})`).toBeLessThan(STAGE_WIDTH + 6);
      expect(top, `${layout}: "${d.text.slice(0, 24)}…" runs off the top (y=${top.toFixed(0)})`).toBeGreaterThan(-6);
      expect(bot, `${layout}: "${d.text.slice(0, 24)}…" runs off the bottom (y=${bot.toFixed(0)})`).toBeLessThan(STAGE_HEIGHT + 6);
    }

    // (c) No two body blocks collide.
    for (let i = 0; i < body.length; i++) {
      for (let j = i + 1; j < body.length; j++) {
        const [aTop, aBot] = band(body[i]);
        const [bTop, bBot] = band(body[j]);
        const verticalOverlap = Math.min(aBot, bBot) - Math.max(aTop, bTop);
        if (verticalOverlap > 4 && horizontallyNear(body[i], body[j])) {
          throw new Error(
            `${layout}: "${body[i].text}" (y=${body[i].y}) overlaps "${body[j].text}" (y=${body[j].y}) at 12 points`,
          );
        }
      }
    }
  });
});

import { describe, it, expect } from 'vitest';
import { renderFrame, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { SLIDE_LAYOUTS, type SlideLayout } from './presentation';

// THE AUTHORED HEADLINE MUST APPEAR ON THE SLIDE.
//
// Every slide carries a `headline` and the editor gives the author a field for
// it, but four layouts — process-flow, timeline, icon-row and stat-trio — drew
// the title and jumped straight to their content band. Typing into the field
// changed nothing, and nothing in the suite noticed, because the overlap test
// only asks whether text COLLIDES: a block that is never drawn collides with
// nothing and passes.
//
// So this file asserts the two things a header has to be: PRESENT, and ABOVE
// the content it introduces. Same font-aware fake canvas as the overlap suite
// (width scales with the type size, so wrapping is realistic), plus an ordered
// op log — a badge is an `arc`, a card is the `moveTo` that opens its trace —
// which is what lets the last test measure the spacing INSIDE a card.

type Op =
  | { op: 'text'; text: string; x: number; y: number; px: number; align: CanvasTextAlign }
  | { op: 'arc'; x: number; y: number; r: number }
  | { op: 'moveTo'; x: number; y: number };

function fontPx(font: string): number {
  return Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
}

function recordingContext() {
  const ops: Op[] = [];
  let font = '16px sans';
  let align: CanvasTextAlign = 'left';
  const noop = () => {};
  const ctx = {
    canvas: { width: 1280, height: 720 },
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
    measureText: (s: string) => ({ width: s.length * fontPx(font) * 0.52 }),
    fillText: (text: string, x: number, y: number) => {
      if (String(text).trim()) ops.push({ op: 'text', text: String(text), x, y, px: fontPx(font), align });
    },
    arc: (x: number, y: number, r: number) => ops.push({ op: 'arc', x, y, r }),
    moveTo: (x: number, y: number) => ops.push({ op: 'moveTo', x, y }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createLinearGradient: () => ({ addColorStop: noop }),
    drawImage: noop,
    fillRect: noop,
    fill: noop,
    stroke: noop,
    beginPath: noop,
    closePath: noop,
    lineTo: noop,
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
  return { ctx: ctx as unknown as CanvasRenderingContext2D, ops };
}

const TITLE = 'Pillar One Customer Experience';
/** Short and distinctive: it survives the layouts that clip a headline to a
 *  label (data-focus slices at 64 chars), so a miss is a missing headline and
 *  never an elision. */
const HEADLINE = 'Every visit should feel unhurried';
const BULLETS = [
  'Greet every customer with warmth and professionalism',
  'Identify their needs quickly and confidently',
  'Match products to their goals using informed guidance',
  'Execute the read-back protocol every time',
  'Maintain clarity and accuracy while remaining calm',
];

function slide(layout: SlideLayout, over: Partial<TimedSlide> = {}): TimedSlide {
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
    ...over,
  };
}

/** Rendered well past the entrance, so every element is at its resting place. */
function render(s: TimedSlide) {
  const { ctx, ops } = recordingContext();
  renderFrame(ctx, [s], 30, { theme: DEFAULT_THEME, icons: new Map(), logo: null });
  const texts = ops.filter((o): o is Extract<Op, { op: 'text' }> => o.op === 'text');
  return { ops, texts };
}

const norm = (s: string) => s.toLowerCase().replace(/[…]/g, '').replace(/\s+/g, ' ').trim();

/** A line's vertical band. Alphabetic baseline: ~0.75em up, ~0.25em down. */
function band(d: Extract<Op, { op: 'text' }>): [number, number] {
  return [d.y - d.px * 0.75, d.y + d.px * 0.25];
}

// `big-stat` and `spotlight` give the whole stage to ONE thing — a figure, a
// sentence — and use the headline only when the slide has no points to show
// instead. That is a composition, not a dropped field, so they are exempt by
// design rather than by oversight.
const FIGURE_FIRST: SlideLayout[] = ['big-stat', 'spotlight'];
const HEADER_LAYOUTS = SLIDE_LAYOUTS.filter((l) => !FIGURE_FIRST.includes(l));

describe('the authored headline reaches the slide', () => {
  it.each(HEADER_LAYOUTS)('%s draws the headline the author typed', (layout) => {
    const { texts } = render(slide(layout));
    // Joined in draw order: a wrapped headline is several fillText calls, and
    // reassembling them is how the assertion survives any wrap point.
    const drawn = norm(texts.map((t) => t.text).join(' '));
    expect(drawn, `${layout} never drew the headline`).toContain(norm(HEADLINE));
  });

  // `split-columns` is the one composition where the header does NOT sit above
  // the content: title and headline own the left column, the points run down the
  // right. Side by side is the layout's whole idea, so reading order there is
  // left-to-right and this assertion does not apply.
  const STACKED = HEADER_LAYOUTS.filter((l) => l !== 'split-columns');

  it.each(STACKED)('%s keeps the headline clear of the points', (layout) => {
    const { texts } = render(slide(layout));
    const head = texts.find((t) => norm(HEADLINE).startsWith(norm(t.text)) && t.text.trim().length > 6);
    expect(head, `${layout} never drew the headline`).toBeDefined();

    // A header introduces what follows, so it sits above every point. (The
    // overlap suite proves nothing COLLIDES; this proves the reading order.)
    const [, headBottom] = band(head!);
    const points = texts.filter((t) => BULLETS.some((b) => norm(b).startsWith(norm(t.text)) && t.text.length > 6));
    expect(points.length, `${layout} drew no points`).toBeGreaterThan(0);
    for (const p of points) {
      expect(band(p)[0], `${layout}: "${p.text.slice(0, 28)}…" sits above the headline`).toBeGreaterThan(headBottom - 1);
    }
  });
});

// The layouts this fixed had their content band pinned just under the title, so
// the headline had to come with a band that moves. The other half of that deal
// is that a deck WITHOUT a headline pays nothing for the feature.
const FIXED: SlideLayout[] = ['process-flow', 'timeline', 'icon-row', 'stat-trio'];

describe('a slide without a headline gives up no space', () => {
  it.each(FIXED)('%s places its points no lower than before', (layout) => {
    const top = (headline: string) => {
      const { texts } = render(slide(layout, { headline }));
      const points = texts.filter((t) => BULLETS.some((b) => norm(b).startsWith(norm(t.text)) && t.text.length > 6));
      return Math.min(...points.map((p) => band(p)[0]));
    };
    expect(top('')).toBeLessThanOrEqual(top(HEADLINE));
  });
});

// ── The card's own rhythm ───────────────────────────────────────────────────
//
// A process card is a step NUMBER over a sentence. The number had a `pad` of air
// above it and ~4px below, so the two read as one squashed block — the caption
// looked glued to the badge. One padding rules the card: the gap under the
// number matches the gap over it.

/** Badge → (its card's top, its caption's first line). The op log is ordered, so
 *  a card's panel is the last `moveTo` before its badge and its caption the
 *  first body-sized text after. */
function processCards(ops: Op[]) {
  const cards: {
    top: number;
    badgeTop: number;
    badgeBottom: number;
    badgeRight: number;
    textTop: number;
    textLeft: number;
  }[] = [];
  ops.forEach((o, i) => {
    if (o.op !== 'arc') return;
    let top: number | null = null;
    for (let k = i - 1; k >= 0; k--) {
      if (ops[k].op === 'moveTo') {
        top = (ops[k] as Extract<Op, { op: 'moveTo' }>).y;
        break;
      }
    }
    const caption = ops
      .slice(i + 1)
      .find((n): n is Extract<Op, { op: 'text' }> => n.op === 'text' && n.text.trim().length > 6);
    if (top == null || !caption) return;
    cards.push({
      top,
      badgeTop: o.y - o.r,
      badgeBottom: o.y + o.r,
      badgeRight: o.x + o.r,
      textTop: caption.y - caption.px * 0.75,
      textLeft: caption.x,
    });
  });
  return cards;
}

describe('a process card spaces its caption like its number', () => {
  it('gives the sentence the same air below the number as the number has above it', () => {
    const { ops } = render(slide('process-flow'));
    const cards = processCards(ops);
    expect(cards.length, 'no numbered cards were drawn').toBeGreaterThan(0);

    for (const c of cards) {
      const above = c.badgeTop - c.top;
      const below = c.textTop - c.badgeBottom;
      expect(above, 'the number has no air above it').toBeGreaterThan(8);
      // One row of five: the badge IS the tallest thing in the header row, so
      // the two gaps are the same padding and match exactly.
      expect(Math.abs(below - above), `gap under the number ${below.toFixed(1)}px vs over it ${above.toFixed(1)}px`).toBeLessThan(1.5);
    }
  });

  it('never crowds the sentence at twelve steps', () => {
    const dense = Array.from({ length: 12 }, (_, i) => `Step ${i + 1} keeps its own sentence legible`);
    const { ops } = render(slide('process-flow', { bullets: dense }));
    const cards = processCards(ops);
    expect(cards.length).toBeGreaterThan(0);
    // ── The card is COMPACT at this density, so the clearance is HORIZONTAL ───
    //
    // Twelve steps in the band a three-tier header leaves is a ~97px cell, which
    // cannot hold `pad + badge + gap + a line + pad`. Rather than drop the step
    // number (the ordering IS the message here) or thin the padding below §4's
    // floor, the card turns its chrome into a left COLUMN and sets the sentence
    // beside it. So the axis to measure is the one the elements are actually
    // arranged on — which is decided by whether the caption starts above the
    // badge's bottom edge, not by a count of points this test would have to keep
    // in sync with the layout.
    for (const c of cards) {
      const padAbove = c.badgeTop - c.top;
      const sideBySide = c.textTop < c.badgeBottom;
      const clearance = sideBySide ? c.textLeft - c.badgeRight : c.textTop - c.badgeBottom;
      expect(
        clearance,
        `${sideBySide ? 'compact' : 'stacked'} card: ${clearance.toFixed(1)}px of clearance vs ${padAbove.toFixed(1)}px of padding`,
      ).toBeGreaterThanOrEqual(sideBySide ? 6 : padAbove - 0.5);
    }
  });
});

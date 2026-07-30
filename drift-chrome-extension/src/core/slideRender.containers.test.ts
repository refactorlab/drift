// A POINT CONTAINER IS AS TALL AS ITS POINT, AND A HEADLINE IS NOT CLIPPED.
//
// Two defects with one root cause: the layout decided how much room a piece of
// text was allowed instead of asking the text how much it needed.
//
//  - Point containers came from arrangeGrid, which divides a band EVENLY. Three
//    short points on split-columns got a 148px slab each — one sentence adrift in
//    a box four times its size — while twelve points on the same band were
//    correctly tight. fitFlow now sizes each row to its own content, floors it at
//    MIN_ROW_H so a one-word point still reads as a container, and the leftover
//    space becomes margin AROUND the stack rather than dead air INSIDE every card.
//    Where that margin goes depends on the band: a stack under a header HUGS it and
//    the slack falls to the frame's foot; split-columns' band is the column BESIDE
//    the header, so it stays centred (both columns share one optical centre).
//
//  - The headline was a fixed three-line slot that elided the rest, i.e. a
//    character limit the slide could not justify (the column beneath it was
//    empty). It now reflows: the block takes the height its words need and the
//    title and rule move around it.
//
// These are geometry properties, so the fake context below measures with widths
// proportional to the font size — real wrapping, real line counts.

import { describe, it, expect } from 'vitest';
import { renderFrame, SAFE_BOTTOM, SAFE_TOP, STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { RULE_H, TIERS, ruleAir, tierGaps } from './slideDesignSystem';

/** Parse the pixel size out of a CSS font shorthand, e.g. "700 17px ...". */
function fontPx(font: string): number {
  return Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
}

interface TextDraw {
  text: string;
  x: number;
  y: number;
  px: number;
}
interface PanelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Records text draws and panel rectangles. A panel is traced as moveTo + four
 * arcTo corners (see StyleKit.trace), so its geometry is recoverable: the first
 * corner gives the right edge and the top, the third gives the left edge and the
 * bottom.
 */
function recordingCtx() {
  const texts: TextDraw[] = [];
  const panels: PanelRect[] = [];
  let corners: number[][] = [];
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
    textBaseline: 'alphabetic' as CanvasTextBaseline,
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
    fillText: (text: string, x: number, y: number) => {
      if (String(text).replace(/\s/g, '').length >= 2) texts.push({ text: String(text), x, y, px: fontPx(font) });
    },
    beginPath: () => {
      corners = [];
    },
    arcTo: (x1: number, y1: number, x2: number, y2: number) => {
      corners.push([x1, y1, x2, y2]);
      if (corners.length === 4) {
        const [right, top] = [corners[0][0], corners[0][1]];
        const [left, bottom] = [corners[2][0], corners[2][1]];
        panels.push({ x: left, y: top, w: right - left, h: bottom - top });
        corners = [];
      }
    },
    save: noop,
    restore: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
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
  return { ctx, texts, panels };
}

function slide(over: Partial<TimedSlide>): TimedSlide {
  return {
    layout: 'split-columns',
    title: 'Embodying the Flamingo standard',
    headline: 'Every staff member is expected to embody our professional standards',
    bullets: [],
    iconKeywords: ['star'],
    start: 0,
    end: 30,
    ...over,
  } as unknown as TimedSlide;
}

/** Render one slide well past its entrance, so everything is on screen. */
function render(over: Partial<TimedSlide>) {
  const rec = recordingCtx();
  renderFrame(rec.ctx, [slide(over)], 30, { theme: DEFAULT_THEME, icons: new Map(), logo: null });
  return rec;
}

/** The point containers: panels in the right-hand column (x ≥ 560). */
function pointPanels(panels: PanelRect[]): PanelRect[] {
  return panels.filter((p) => p.x >= 540 && p.w > 300).sort((a, b) => a.y - b.y);
}

const SHORT = ['Clear communication.', 'Accurate transactions.', 'Confident product knowledge.'];

describe('split-columns point containers are sized by their content', () => {
  it('gives three short points three COMPACT containers, not three slabs', () => {
    const { panels } = render({ bullets: SHORT });
    const rows = pointPanels(panels);
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      // The even split of the 472px band would have been ~148px each. Content
      // sizing puts a one-line point in a pill a little over the minimum.
      expect(r.h).toBeLessThan(90);
      // ...but never below the minimum, or the panel stops reading as a container.
      expect(r.h).toBeGreaterThanOrEqual(50);
    }
  });

  it('keeps the containers for six points, still compact', () => {
    const { panels } = render({
      bullets: [...SHORT, 'Respectful customer interactions.', 'Coachability based around a growth mindset.', 'Drama-free teamwork.'],
    });
    const rows = pointPanels(panels);
    // Six points used to lose their cards entirely (panels were for ≤ 4).
    expect(rows).toHaveLength(6);
    for (const r of rows) expect(r.h).toBeLessThan(90);
  });

  it('grows the container that holds more text — and only that one', () => {
    const { panels } = render({
      bullets: [
        'Short.',
        'A considerably longer point that carries enough words to wrap onto a second and then a third line inside its own container.',
        'Short too.',
      ],
    });
    const rows = pointPanels(panels);
    expect(rows).toHaveLength(3);
    // The wrapping point is TALLER than its neighbours: the container responds to
    // the text in it, which is the whole rule.
    expect(rows[1].h).toBeGreaterThan(rows[0].h + 10);
    expect(rows[1].h).toBeGreaterThan(rows[2].h + 10);
  });

  // THE BAND IS THE FRAME. It used to be a 472px slab centred on the stage middle,
  // i.e. a second margin inside the 8% one, and this test pinned its edges
  // (360 ± 236). The band is now the safe frame itself, so the assertion is the
  // frame — the property the slab was standing in for.
  it('never overflows the frame, at any count from 1 to 12', () => {
    for (let n = 1; n <= 12; n++) {
      const bullets = Array.from({ length: n }, (_, i) => `Point number ${i + 1} on this slide`);
      const { panels } = render({ bullets });
      const rows = pointPanels(panels);
      if (!rows.length) continue; // dense counts drop the chrome by design
      const top = Math.min(...rows.map((r) => r.y));
      const bottom = Math.max(...rows.map((r) => r.y + r.h));
      expect(top, `${n} points: the stack starts above the frame`).toBeGreaterThanOrEqual(SAFE_TOP - 1);
      expect(bottom, `${n} points: the stack runs past the frame`).toBeLessThanOrEqual(SAFE_BOTTOM + 1);
    }
  });

  it('centres the stack in the frame, so the reclaimed space becomes margin', () => {
    const { panels } = render({ bullets: SHORT });
    const rows = pointPanels(panels);
    const top = Math.min(...rows.map((r) => r.y));
    const bottom = Math.max(...rows.map((r) => r.y + r.h));
    expect(Math.abs((top + bottom) / 2 - (SAFE_TOP + SAFE_BOTTOM) / 2)).toBeLessThan(3);
  });
});

// The rule is not local to split-columns: it holds wherever a layout gives each
// point its OWN container. That is three layouts — split-columns' panels and the
// two card grids. (bullet-list and icon-row deliberately have no per-point
// container: a marker + text row and a pictogram + caption, which fill the frame
// by design and are left alone.)
describe('the card grids size their cards to content too', () => {
  function cards(layout: string, bullets: string[]) {
    const rec = recordingCtx();
    const s = {
      layout,
      title: 'How the process works',
      headline: 'A short supporting line',
      bullets,
      iconKeywords: ['star', ...bullets.map(() => 'star')],
      start: 0,
      end: 30,
    } as unknown as TimedSlide;
    renderFrame(rec.ctx, [s], 30, { theme: DEFAULT_THEME, icons: new Map(), logo: null });
    const grid = rec.panels.filter((p) => p.w > 150 && p.h > 30).sort((a, b) => a.y - b.y || a.x - b.x);
    // Where the header ends — the top of the band the cards are centred in. Taken
    // from the deepest text drawn ABOVE the first card, so the band is measured
    // rather than assumed: the header is flush to the frame now, so its depth
    // depends on the title's own scale and no constant can stand in for it.
    const headerBottom = Math.max(
      ...rec.texts.filter((t) => t.y < (grid[0]?.y ?? 0)).map((t) => t.y + t.px * 0.25),
    );
    return Object.assign(grid, { headerBottom });
  }

  it('feature-grid: two short features are two CARDS, not two full-height slabs', () => {
    const grid = cards('feature-grid', ['Fast setup', 'Clear reporting']);
    expect(grid).toHaveLength(2);
    // The band is one row deep, so the even split made each card the band's full
    // height — an icon and one line marooned at the top of a slab.
    for (const c of grid) expect(c.h).toBeLessThan(220);
    // …and they HUG THE HEADER. The cards used to be centred in the band, which put
    // (band − content)/2 of unaccounted air between the accent rule and the first
    // card — 85px here, and 128px on a one-point hero. §3 has already spent the gap
    // that separates a header from its content at the band's top edge; anything
    // added on top of that is air no rule asked for.
    //
    // THE EXPECTATION IS DERIVED, not pinned. What the draws expose is the lowest
    // header TEXT's descender; between that and the band's top sit the accent rule
    // and its air, twice (the bar is centred in the gap it divides — see ruleAir).
    const gaps = tierGaps(TIERS);
    const belowLastText = ruleAir(gaps, gaps.content) * 2 + RULE_H;
    expect(grid[0].y - grid.headerBottom).toBeCloseTo(belowLastText, 0);
    // …and the reclaimed height falls to the FOOT of the frame, where a composition
    // is allowed to end.
    expect(grid[0].y + grid[0].h).toBeLessThan(SAFE_BOTTOM);
  });

  it('keeps the header→content gap IDENTICAL as points are added', () => {
    // The property the hug is for, and the one a sparse deck actually shows: two
    // features and eight features start at the same y, the stack growing downward
    // into the space instead of the whole block drifting down the frame.
    const two = cards('feature-grid', ['Fast setup', 'Clear reporting']);
    const eight = cards('feature-grid', Array.from({ length: 8 }, (_, i) => `Feature number ${i + 1}`));
    expect(two[0].y - two.headerBottom).toBeCloseTo(eight[0].y - eight.headerBottom, 0);
  });

  it('process-flow: three short steps are three step CARDS', () => {
    const flow = cards('process-flow', ['Collect the data', 'Review the findings', 'Ship the change']);
    expect(flow).toHaveLength(3);
    for (const c of flow) expect(c.h).toBeLessThan(220);
  });

  it('stays dense when density is what the content asks for', () => {
    const eight = cards('feature-grid', Array.from({ length: 8 }, (_, i) => `Feature ${i + 1}`));
    expect(eight).toHaveLength(8);
    // Two rows of four, still inside the band — content sizing never overflows.
    const bottom = Math.max(...eight.map((c) => c.y + c.h));
    expect(bottom).toBeLessThanOrEqual(661);
  });
});

/** Left-column text only (the title/headline share x = SAFE_X = 88). */
function leftColumn(texts: TextDraw[]): TextDraw[] {
  return texts.filter((t) => t.x < 200);
}

const LONG_HEADLINE =
  'Every staff member is expected to embody our professional standards, which require clear communication, accurate transactions, confident product knowledge and respectful customer interactions on every single shift without exception.';

/** The headline tier's draws in the left column. It used to be identified as
 *  "anything 14px or under", because split-columns set its headline as an L4 LABEL
 *  of its own choosing — 13px, uppercased, accent-inked, a "headline" smaller than
 *  the body copy beside it. The tier is now the deck's, so the predicate is the
 *  tier's size rather than a pixel size this layout happened to pick. */
function headlineDraws(texts: TextDraw[]): TextDraw[] {
  return leftColumn(texts).filter((t) => t.px === TIERS.headline.px);
}

describe('split-columns headline reflows instead of being clipped', () => {
  it('draws the whole headline — no elision', () => {
    const { texts } = render({ headline: LONG_HEADLINE, bullets: SHORT });
    const left = leftColumn(texts);
    expect(left.some((t) => t.text.includes('…'))).toBe(false);
    // Every word survives the wrap, in order.
    const drawn = left.map((t) => t.text).join(' ').toLowerCase();
    for (const word of ['communication', 'transactions', 'knowledge', 'respectful', 'exception']) {
      expect(drawn).toContain(word);
    }
  });

  it('takes as many lines as it needs (more than the old three-line slot)', () => {
    const { texts } = render({ headline: LONG_HEADLINE, bullets: SHORT });
    const headlineLines = headlineDraws(texts);
    expect(headlineLines.length).toBeGreaterThan(3);
  });

  it('pushes the title UP and the rule DOWN as the headline grows', () => {
    const short = render({ headline: 'A short headline', bullets: SHORT });
    const long = render({ headline: LONG_HEADLINE, bullets: SHORT });

    const titleTop = (r: ReturnType<typeof render>) =>
      Math.min(...leftColumn(r.texts).filter((t) => t.px === TIERS.title.px).map((t) => t.y));
    const headlineBottom = (r: ReturnType<typeof render>) => Math.max(...headlineDraws(r.texts).map((t) => t.y));

    // The title rides up to make room...
    expect(titleTop(long)).toBeLessThan(titleTop(short));
    // ...and the block below it extends further down. Together these keep the
    // column optically centred on the band at any headline length.
    expect(headlineBottom(long)).toBeGreaterThan(headlineBottom(short));
  });

  it('still centres a headline-free slide', () => {
    const { texts } = render({ headline: '', bullets: SHORT });
    const title = leftColumn(texts).filter((t) => t.px === TIERS.title.px);
    expect(title.length).toBeGreaterThan(0);
    // No headline ⇒ no stranded gap where its slot used to be: the title sits in
    // the upper half of the band rather than pinned to the top of the stage.
    expect(Math.min(...title.map((t) => t.y))).toBeGreaterThan(150);
  });
});

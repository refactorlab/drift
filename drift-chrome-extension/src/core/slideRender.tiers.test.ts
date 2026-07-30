import { describe, it, expect } from 'vitest';
import { renderFrame, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { SLIDE_LAYOUTS, type SlideLayout } from './presentation';
import { SIZING_MAX, SIZING_MIN, TIERS, TIER_ORDER, tierScale, type Tier } from './slideDesignSystem';

// THE THREE TIERS ARE THE SAME ON ALL FOURTEEN LAYOUTS.
//
// This is the file that guards the change, so it is worth stating what the change
// WAS. Every layout used to declare its own title size and derive a private
// hierarchy from it:
//
//   minimal-hero 54   section-break 58   spotlight 50   data-focus 46
//   quote 40          icon-row 40        split-columns 38  bullet-list 38
//   stat-trio 36      feature-grid 34    process-flow 34   comparison 34
//
// Two things followed, and both of them were reported as bugs by the person using
// the editor rather than found by this suite:
//
//   1. THE SAME TITLE CHANGED SIZE when the layout changed, so a deck had no scale
//      for the eye to learn and every layout switch was a re-typesetting.
//   2. THE SAME FIELD PLAYED DIFFERENT ROLES. `headline` came out bold, large and
//      underlined on minimal-hero; small, grey and muted on feature-grid; and as a
//      13px UPPERCASED ACCENT EYEBROW — smaller than the body copy under it — on
//      data-focus, big-stat and spotlight. All three treatments are good. The
//      defect was that the author could not choose between them, because the
//      choice belonged to the layout.
//
// So: one locked scale, three named tiers (plus the points), one fixed treatment
// each, everywhere. These tests are the assertions that make that true rather than
// intended — the previous suite could not have caught any of it, because every
// layout was internally consistent and nothing compared one against another.

function fontPx(font: string): number {
  return Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
}

interface Draw {
  text: string;
  y: number;
  px: number;
}

/** Font-aware, so wrapping and therefore line counts are realistic. */
function recordingContext() {
  const draws: Draw[] = [];
  let font = '16px sans';
  const noop = () => {};
  const ctx = {
    canvas: { width: 1280, height: 720 },
    set font(v: string) {
      font = v;
    },
    get font() {
      return font;
    },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetY: 0,
    measureText: (s: string) => ({ width: s.length * fontPx(font) * 0.52 }),
    fillText: (text: string, _x: number, y: number) => {
      if (String(text).trim()) draws.push({ text: String(text), y, px: fontPx(font) });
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
    bezierCurveTo: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    transform: noop,
    strokeRect: noop,
    clearRect: noop,
    strokeText: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  };
  return { ctx: ctx as unknown as Parameters<typeof renderFrame>[0], draws };
}

// Distinctive strings so a draw can be attributed to a tier by its WORDS rather
// than by its size — which is the whole point: the test must be able to tell that
// the headline was drawn at the headline size, and it cannot do that if it
// identifies the headline BY that size.
const TITLE = 'Serving A Diverse Customer Base';
const HEADLINE = 'Regardless of who walks through our doors, every person receives the same care.';
const SUBHEAD = 'Applies to every shift, every location.';
const BULLETS = [
  'First-time cannabis consumers',
  'Experienced cannabis enthusiasts',
  'Medical-focused consumers',
  'Value-conscious shoppers',
];

function slide(layout: SlideLayout, over: Partial<TimedSlide> = {}): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title: TITLE,
    headline: HEADLINE,
    subhead: SUBHEAD,
    bullets: BULLETS,
    iconKeywords: ['users', 'user', 'star', 'plus', 'search'],
    layout,
    headingPath: ['Section'],
    sourceText: '## Section\n',
    fromBrain: true,
    overrides: {},
    start: 0,
    end: 20,
    duration: 20,
    narrated: true,
    ...over,
  } as TimedSlide;
}

const STUB = {} as unknown as HTMLImageElement;
const icons = () =>
  new Map(['users', 'user', 'star', 'plus', 'search'].map((k) => [k, STUB]));

/** Draw one slide well past its entrance, so nothing is mid-animation. */
function paint(layout: SlideLayout, over: Partial<TimedSlide> = {}, theme = DEFAULT_THEME): Draw[] {
  const { ctx, draws } = recordingContext();
  renderFrame(ctx, [slide(layout, over)], 19, { theme, icons: icons(), logo: null } as never);
  return draws;
}

/** The draws whose text came from `source` — a tier's wrapped fragments. Matched
 *  on words so the SIZE stays free to be the thing under test. */
function fragmentsOf(draws: Draw[], source: string): Draw[] {
  const words = source.toLowerCase().replace(/[.,]/g, '').split(/\s+/).filter((w) => w.length > 3);
  return draws.filter((d) => {
    const t = d.text.toLowerCase().replace(/[.,]/g, '');
    return words.some((w) => t.includes(w)) && source.toLowerCase().includes(t.split(/\s+/)[0]);
  });
}

describe('every layout draws all three text tiers', () => {
  it.each([...SLIDE_LAYOUTS])('%s draws the title, the headline and the subhead', (layout) => {
    const draws = paint(layout);
    for (const [name, source] of [
      ['title', TITLE],
      ['headline', HEADLINE],
      ['subhead', SUBHEAD],
    ] as const) {
      expect(fragmentsOf(draws, source).length, `${layout} drew no ${name}`).toBeGreaterThan(0);
    }
  });

  it.each([...SLIDE_LAYOUTS])('%s sets each tier at the deck-wide locked size', (layout) => {
    const draws = paint(layout);
    for (const [tier, source] of [
      ['title', TITLE],
      ['headline', HEADLINE],
      ['subhead', SUBHEAD],
    ] as const) {
      const sizes = [...new Set(fragmentsOf(draws, source).map((d) => d.px))];
      expect(sizes, `${layout} set its ${tier} at ${sizes.join('/')}px, not ${TIERS[tier].px}px`).toEqual([
        TIERS[tier as Tier].px,
      ]);
    }
  });

  it('sets the title at ONE size across the whole set — the defect this replaces', () => {
    // The eight-way spread (34…58) stated as a single assertion: whatever the
    // arrangement, the title is the same size, so switching layout rearranges a
    // slide without re-typesetting it.
    const perLayout = SLIDE_LAYOUTS.map((layout) => ({
      layout,
      px: [...new Set(fragmentsOf(paint(layout), TITLE).map((d) => d.px))],
    }));
    expect(perLayout.map((r) => `${r.layout}:${r.px.join('/')}`)).toEqual(
      SLIDE_LAYOUTS.map((l) => `${l}:${TIERS.title.px}`),
    );
  });

  it.each([...SLIDE_LAYOUTS])('%s keeps the hierarchy in order top to bottom', (layout) => {
    const draws = paint(layout);
    const first = (source: string) => Math.min(...fragmentsOf(draws, source).map((d) => d.y));
    // Reading order is the hierarchy: a subhead above its own headline would be a
    // hierarchy only the stylesheet knows about.
    expect(first(TITLE), `${layout} put the headline above the title`).toBeLessThanOrEqual(first(HEADLINE));
    expect(first(HEADLINE), `${layout} put the subhead above the headline`).toBeLessThanOrEqual(first(SUBHEAD));
  });
});

describe('an absent tier closes the header up', () => {
  it.each([...SLIDE_LAYOUTS])('%s renders without a subhead and moves its content UP', (layout) => {
    const withSub = paint(layout);
    const without = paint(layout, { subhead: '' });
    expect(fragmentsOf(without, SUBHEAD)).toEqual([]);
    // The points start no lower than they did with a subhead above them — the
    // header owns its own space rather than reserving a slot for a tier that isn't
    // there, which is what makes the third field free to leave empty.
    const pointsTop = (d: Draw[]) => Math.min(...fragmentsOf(d, BULLETS[0]).map((x) => x.y));
    expect(pointsTop(without), `${layout} left a subhead-shaped hole`).toBeLessThanOrEqual(pointsTop(withSub) + 0.5);
  });

  it.each([...SLIDE_LAYOUTS])('%s renders with only a title', (layout) => {
    const draws = paint(layout, { headline: '', subhead: '', bullets: [] });
    expect(fragmentsOf(draws, TITLE).length, `${layout} drew nothing`).toBeGreaterThan(0);
  });
});

describe('the user’s size control reaches the canvas', () => {
  it('scales every tier when the deck asks for bigger type', () => {
    const big = { ...DEFAULT_THEME, typeSizing: { scale: SIZING_MAX } };
    const drawn = (theme: typeof DEFAULT_THEME, source: string) =>
      Math.max(...fragmentsOf(paint('bullet-list', {}, theme), source).map((d) => d.px));
    expect(drawn(big, TITLE)).toBeGreaterThan(drawn(DEFAULT_THEME, TITLE));
    expect(drawn(big, HEADLINE)).toBeGreaterThan(drawn(DEFAULT_THEME, HEADLINE));
    // …and lands exactly where the design system says it will, so the editor's px
    // readout and the canvas cannot disagree.
    expect(drawn(big, TITLE)).toBe(tierScale({ scale: SIZING_MAX }).title.px);
  });

  it('lets ONE slide override the deck without touching its neighbours', () => {
    const theme = { ...DEFAULT_THEME, typeSizing: { scale: 1 } };
    const pinned = paint('bullet-list', { overrides: { typeSizing: { scale: SIZING_MIN } } }, theme);
    const following = paint('bullet-list', {}, theme);
    expect(Math.max(...fragmentsOf(pinned, TITLE).map((d) => d.px))).toBeLessThan(
      Math.max(...fragmentsOf(following, TITLE).map((d) => d.px)),
    );
  });

  it('cannot be made to invert the hierarchy on any layout', () => {
    // The adversarial setting, driven all the way through the renderer rather than
    // only through tierScale: the title trimmed to its floor and every tier below
    // it pushed to the ceiling.
    const theme = {
      ...DEFAULT_THEME,
      typeSizing: { title: SIZING_MIN, headline: SIZING_MAX, subhead: SIZING_MAX, body: SIZING_MAX },
    };
    for (const layout of SLIDE_LAYOUTS) {
      const draws = paint(layout, {}, theme);
      const px = (source: string) => Math.max(...fragmentsOf(draws, source).map((d) => d.px));
      expect(px(TITLE), `${layout}: the headline outgrew the title`).toBeGreaterThanOrEqual(px(HEADLINE));
      expect(px(HEADLINE), `${layout}: the subhead outgrew the headline`).toBeGreaterThanOrEqual(px(SUBHEAD));
    }
  });

  it('inks the title in the accent when the deck asks, on every layout', () => {
    // Not a size, but the same class of defect: one layout inked its title in the
    // accent and thirteen in the foreground, which nobody decided. Asserted through
    // the fill actually set on the context for the title's own draw.
    for (const layout of SLIDE_LAYOUTS) {
      const fills: string[] = [];
      const { ctx, draws } = recordingContext();
      const target = ctx as unknown as { fillStyle: string; fillText: (t: string, x: number, y: number) => void };
      const inner = target.fillText.bind(target);
      target.fillText = (t: string, x: number, y: number) => {
        if (String(t).trim() && TITLE.toLowerCase().includes(String(t).split(/\s+/)[0].toLowerCase())) {
          fills.push(target.fillStyle);
        }
        inner(t, x, y);
      };
      renderFrame(ctx, [slide(layout)], 19, {
        theme: { ...DEFAULT_THEME, titleInk: 'accent', accent: '#ff0090' },
        icons: icons(),
        logo: null,
      } as never);
      expect(draws.length, `${layout} drew nothing`).toBeGreaterThan(0);
      expect(fills, `${layout} ignored titleInk`).toContain('#ff0090');
    }
  });
});

describe('the locked scale is one object, shared', () => {
  it('orders the tiers strongest to weakest with no ties in the header', () => {
    expect(TIER_ORDER).toEqual(['title', 'headline', 'subhead', 'body', 'caption']);
    expect(TIERS.title.px).toBeGreaterThan(TIERS.headline.px);
    expect(TIERS.headline.px).toBeGreaterThan(TIERS.subhead.px);
  });
});

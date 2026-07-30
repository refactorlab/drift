import { describe, it, expect } from 'vitest';
import {
  renderFrame,
  SAFE_LEFT,
  SAFE_RIGHT,
  SAFE_TOP,
  SAFE_BOTTOM,
  type TimedSlide,
} from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { SLIDE_LAYOUTS, type SlideLayout } from './presentation';
import { measuringContext, band, xExtent, isBody, type TextDraw } from '../test/measuringCanvas';

// NOTHING MAY BREAK THE FRAME.
//
// A deck is watched in a player, on a phone, inside a rounded video card — type
// that runs to the stage edge is clipped by someone's chrome, and looks cramped
// even where it survives. The renderer therefore owns a safe box (SAFE_LEFT …
// SAFE_BOTTOM) that every layout composes inside.
//
// The bug this guards was invisible to the older on-STAGE bounds check: the
// timeline centres each caption on its node and spaced the end nodes flush to
// the content rail, so the first and last captions hung a full half-label off
// the frame — one of them literally started at x = −4. Bounds were only ever
// asserted at twelve points, and the timeline draws its horizontal spine at five
// or fewer, so the whole failing range went untested.
//
// Hence: every layout, across the density range AND at two copy lengths, since
// which text overflows depends entirely on how it wraps.

const SHORT_TITLE = 'Pillar 2: Sales Excellence';
const LONG_TITLE = 'Exit With Error Message When No Label Arguments Supplied Correctly Today';
const HEADLINE = 'Documentation thoroughly covers silent behaviour everywhere across systems reliably';

/** Stand-ins for a decoded logo and a rasterised icon. Only `width`/`height` are
 *  read (the recorder's drawImage takes the destination box), so a plain pair is
 *  a faithful double — a wide logo on purpose, because a wide one is what breaches
 *  a right-hand anchor. */
const LOGO_IMG = { width: 320, height: 96 } as unknown as HTMLImageElement;
const ICON_IMG = { width: 128, height: 128 } as unknown as HTMLImageElement;

const POINTS = [
  'Show the options clearly and confidently.',
  'Upsell ethically by using premiumization strategies.',
  'Highlight value, not price.',
  'Build customer loyalty through education.',
  'And support store revenue goals through consistent performance.',
  ...Array.from({ length: 7 }, (_, i) => `Point ${i + 6} covers a distinct control the deck must keep legible densely`),
];

function slideWith(layout: SlideLayout, title: string, count: number): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title,
    headline: HEADLINE,
    bullets: POINTS.slice(0, count),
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

/** How far outside the safe frame a drawn line reaches, and on which edge. */
function breach(d: TextDraw): { over: number; edge: string } {
  const [l, r] = xExtent(d);
  const [top, bot] = band(d);
  const edges: [string, number][] = [
    ['left', SAFE_LEFT - l],
    ['right', r - SAFE_RIGHT],
    ['top', SAFE_TOP - top],
    ['bottom', bot - SAFE_BOTTOM],
  ];
  return edges.reduce(
    (worst, [edge, over]) => (over > worst.over ? { over, edge } : worst),
    { over: -Infinity, edge: 'none' },
  );
}

// Densities that matter: one point (a layout's degenerate case), the horizontal
// timeline's whole range, the grid break points, and the twelve-point maximum.
const DENSITIES = [1, 2, 3, 4, 5, 6, 8, 12];

describe('every layout composes inside the safe frame', () => {
  // Rendered well past the entrance, so everything is at its resting position —
  // a breach here is a layout defect, not an animation frame.
  const at = 60;

  for (const [copy, title] of [['short title', SHORT_TITLE], ['wrapping title', LONG_TITLE]] as const) {
    it.each([...SLIDE_LAYOUTS])(`%s keeps text inside the frame at every density (${copy})`, (layout) => {
      for (const count of DENSITIES) {
        const { ctx, draws } = measuringContext();
        renderFrame(ctx, [slideWith(layout, title, count)], at, {
          theme: DEFAULT_THEME,
          icons: new Map(),
          logo: null,
        });

        const body = draws.filter(isBody);
        expect(body.length, `${layout} drew no body text at ${count} points`).toBeGreaterThan(0);

        for (const d of body) {
          // 1px of slack absorbs the baseline/descent approximation only — the
          // real failures ran to 92px.
          const { over, edge } = breach(d);
          expect(
            over,
            `${layout} @ ${count} points: "${d.text.slice(0, 32)}…" breaks the ${edge} of the frame by ${over.toFixed(0)}px`,
          ).toBeLessThanOrEqual(1);
        }
      }
    });
  }
});

// ── …INCLUDING THE THINGS THAT AREN'T TEXT ──────────────────────────────────
//
// The suite above only ever measured `fillText`, and that blind spot cost a real
// bug: the LOGO was placed at a typed 72px from the stage edge on both axes, so on
// every left- or right-anchored deck it sat 30px OUTSIDE the 8% frame — the one
// thing the frame forbids — and nothing here could see it, because a logo is a
// `drawImage`. Icons had the same exemption.
//
// So the guarantee now covers every painted mark the recorder can see. A drawn
// image is a hard box with no glyph metrics to forgive, so it gets no tolerance
// beyond the sub-pixel kind.
describe('every layout keeps its IMAGES inside the safe frame', () => {
  const anchors = ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center-left', 'custom'] as const;

  it.each([...SLIDE_LAYOUTS])('%s never paints an image outside the frame', (layout) => {
    for (const anchor of anchors) {
      for (const count of [1, 4, 12]) {
        const { ctx, images } = measuringContext();
        renderFrame(ctx, [slideWith(layout, LONG_TITLE, count)], 60, {
          theme: { ...DEFAULT_THEME, logoPosition: anchor, logoText: 'ACME INC', showTimecode: true },
          icons: new Map(['shield', 'clock', 'lock'].map((k) => [k, ICON_IMG])),
          logo: LOGO_IMG,
        });
        expect(images.length, `${layout} drew no images`).toBeGreaterThan(0);
        for (const im of images) {
          const over = Math.max(
            SAFE_LEFT - im.x,
            im.x + im.w - SAFE_RIGHT,
            SAFE_TOP - im.y,
            im.y + im.h - SAFE_BOTTOM,
          );
          expect(
            over,
            `${layout} @ ${count} pts, logo ${anchor}: a ${Math.round(im.w)}×${Math.round(im.h)} image at ` +
              `${Math.round(im.x)},${Math.round(im.y)} breaks the frame by ${over.toFixed(0)}px`,
          ).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});

// ── AND THE FRAME IS WHERE THE CONTENT STARTS ───────────────────────────────
//
// Staying inside the frame is half the rule. The other half is that the frame is
// the margin — so content sits TIGHT to its inner edge, not at some further inset
// nobody chose. Every layout used to type its own vertical origin (168, 208, 292,
// 344, 384…), which put the composition 74–283px below the frame's top edge: a
// second, invisible, inconsistent margin inside the first. Nothing looked broken;
// the deck just never read as designed, and turning the 8% frame guide on made the
// gap obvious.
//
// The frame's own edges are asserted here as the origin, per anchoring mode (§5):
// a top-left composition is FLUSH at the top; a centred one is centred, which is
// the ruleset's other legal anchor and not the same thing as flush.
describe('every layout composes FROM the frame, not from an arbitrary offset', () => {
  /** Layouts §5 centres: a single display phrase given the whole frame. */
  const CENTRED = new Set<SlideLayout>(['quote', 'big-stat', 'section-break', 'spotlight']);
  /** split-columns co-centres its two columns on the band by design, so its top
   *  inset is only bounded — it is not a top-anchored header. */
  const CO_CENTRED = new Set<SlideLayout>(['split-columns']);

  it.each([...SLIDE_LAYOUTS])('%s starts at the frame edge its anchor implies', (layout) => {
    for (const count of DENSITIES) {
      const { ctx, draws, images } = measuringContext();
      renderFrame(ctx, [slideWith(layout, SHORT_TITLE, count)], 60, {
        theme: DEFAULT_THEME,
        icons: new Map(['shield', 'clock', 'lock'].map((k) => [k, ICON_IMG])),
        logo: null,
      });

      const tops = [...draws.filter(isBody).map((d) => band(d)[0]), ...images.map((im) => im.y)];
      const bottoms = [...draws.filter(isBody).map((d) => band(d)[1]), ...images.map((im) => im.y + im.h)];
      const topInset = Math.min(...tops) - SAFE_TOP;
      const bottomInset = SAFE_BOTTOM - Math.max(...bottoms);

      if (CENTRED.has(layout) || CO_CENTRED.has(layout)) {
        // A centred block's two insets should be siblings. The slack is wide
        // because what is centred is the whole composition — including rules and
        // panels the text recorder cannot see — but "the block sits in the middle"
        // and "the block sits 283px down with 46px under it" are still far apart.
        const skew = Math.abs(topInset - bottomInset);
        expect(
          skew,
          `${layout} @ ${count} points claims to be centred but sits ${topInset.toFixed(0)}px from the top ` +
            `and ${bottomInset.toFixed(0)}px from the bottom`,
        ).toBeLessThanOrEqual(110);
      } else {
        // Top-anchored: the first mark's own top edge IS the frame's top edge.
        expect(
          topInset,
          `${layout} @ ${count} points starts ${topInset.toFixed(0)}px below the frame — the frame IS the margin`,
        ).toBeLessThanOrEqual(2);
        expect(topInset, `${layout} @ ${count} points starts ABOVE the frame`).toBeGreaterThanOrEqual(-2);
      }
    }
  });
});

// The logo's band is RESERVED, not overlapped: turning a logo on must push the
// composition down by the gap it needs, not draw the title through it. This is the
// property that lets both "flush to the frame" and "logo in the frame's corner"
// be true at once, and it is the only reason the flush origin above is safe.
describe('frame chrome reserves its band', () => {
  it('a top-anchored logo pushes the composition below itself', () => {
    const withoutLogo = measuringContext();
    renderFrame(withoutLogo.ctx, [slideWith('feature-grid', SHORT_TITLE, 3)], 60, {
      theme: DEFAULT_THEME,
      icons: new Map(),
      logo: null,
    });
    const withLogo = measuringContext();
    renderFrame(withLogo.ctx, [slideWith('feature-grid', SHORT_TITLE, 3)], 60, {
      theme: { ...DEFAULT_THEME, logoPosition: 'top-left' },
      icons: new Map(),
      logo: LOGO_IMG,
    });

    const firstTop = (c: ReturnType<typeof measuringContext>) =>
      Math.min(...c.draws.filter(isBody).map((d) => band(d)[0]));
    const logo = withLogo.images[0];
    expect(logo).toBeDefined();
    // The title clears the logo's bottom edge…
    expect(firstTop(withLogo)).toBeGreaterThan(logo.y + logo.h);
    // …and only because the logo is there.
    expect(firstTop(withLogo)).toBeGreaterThan(firstTop(withoutLogo) + 40);
  });

  it('a centre-anchored logo reserves nothing — the user put it over the content', () => {
    const centred = measuringContext();
    renderFrame(centred.ctx, [slideWith('feature-grid', SHORT_TITLE, 3)], 60, {
      theme: { ...DEFAULT_THEME, logoPosition: 'center-left' },
      icons: new Map(),
      logo: LOGO_IMG,
    });
    const bare = measuringContext();
    renderFrame(bare.ctx, [slideWith('feature-grid', SHORT_TITLE, 3)], 60, {
      theme: DEFAULT_THEME,
      icons: new Map(),
      logo: null,
    });
    const firstTop = (c: ReturnType<typeof measuringContext>) =>
      Math.min(...c.draws.filter(isBody).map((d) => band(d)[0]));
    expect(firstTop(centred)).toBeCloseTo(firstTop(bare), 0);
  });
});

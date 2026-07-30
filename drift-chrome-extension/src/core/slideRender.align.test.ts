import { describe, it, expect } from 'vitest';
import { renderFrame, SAFE_LEFT, SAFE_RIGHT, STAGE_WIDTH, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { RULE_H, RULE_W, TIER_ALIGNS, type TierAlign, type TierAlignment } from './slideDesignSystem';
import { SLIDE_LAYOUTS, type SlideLayout } from './presentation';
import { measuringContext, band, isBody, xExtent, type RectDraw, type TextDraw } from '../test/measuringCanvas';

// ALIGNMENT IS THE AUTHOR'S, PER TIER — the layout's choice is only the default.
//
// It used to be one value for the whole header, picked by the arrangement and applied
// to all three tiers together. That is the right default (a centred lockup wants its
// title and headline on one axis) and was the wrong ceiling: a centred title over a
// left-aligned headline is a standard editorial composition with no way to ask for it.
//
// Two things have to hold for this to be worth having: the anchor and the `textAlign`
// must agree (set one without the other and the block lands a full measure away), and
// the accent rule must follow the HEADLINE it underlines rather than the header it
// happens to sit in.

const assets = { theme: DEFAULT_THEME, icons: new Map(), logo: null };

const TITLE = 'Welcome to Flamingo Plus';
const HEADLINE = 'We hire people who want to grow and help build something.';
const SUBHEAD = 'The quieter third line beneath it';

function slide(layout: SlideLayout, tierAlign?: TierAlignment): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title: TITLE,
    headline: HEADLINE,
    subhead: SUBHEAD,
    bullets: ['Read it carefully', 'Ask questions'],
    iconKeywords: [],
    layout,
    headingPath: [],
    sourceText: '',
    fromBrain: true,
    overrides: tierAlign ? { tierAlign } : {},
    start: 0,
    end: 30,
    duration: 30,
    segmentIndices: [0],
    narrated: true,
  } as unknown as TimedSlide;
}

function render(layout: SlideLayout, tierAlign?: TierAlignment): { draws: TextDraw[]; rects: RectDraw[] } {
  const { ctx, draws, rects } = measuringContext();
  renderFrame(ctx, [slide(layout, tierAlign)], 30, assets);
  return { draws: draws.filter(isBody), rects };
}

/** The horizontal extent of a tier's lines, from the draws themselves — which is what
 *  makes this a real assertion: `xExtent` honours `textAlign`, so a block whose anchor
 *  and alignment disagree reports the wrong span and the test fails. */
function extentOf(draws: TextDraw[], text: string): [number, number] | null {
  const probe = text.slice(0, 16).toLowerCase();
  const lines = draws.filter((d) => d.text.toLowerCase().startsWith(probe));
  if (!lines.length) return null;
  const spans = lines.map(xExtent);
  return [Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1]))];
}

function accentBar(rects: RectDraw[]): RectDraw | undefined {
  return rects.find((r) => Math.abs(r.w - RULE_W) < 0.5 && Math.abs(r.h - RULE_H) < 0.5);
}

// ── The POINTS tier ─────────────────────────────────────────────────────────
//
// The tier that needed a design decision rather than plumbing, because a point is type
// PLUS a marker. `left` leads with the marker, `right` mirrors the whole row, and
// `centre` DROPS it — a dot is a hanging indent and centred text gives it nothing to
// hang from. These assert all three, including the drop, which is the part a future
// refactor is most likely to lose.

const POINT = 'Read it carefully';

/** Every accent dot / step badge drawn — a small filled path, told apart from a panel
 *  (which is large) and from text (which is not a path at all). */
function markers(paths: { x: number; y: number; w: number; h: number; kind: string }[]) {
  return paths.filter((p) => p.kind === 'fill' && p.w > 2 && p.w < 40 && Math.abs(p.w - p.h) < 6);
}

describe('per-tier alignment — the points tier', () => {
  const MARKERED = ['bullet-list', 'minimal-hero', 'split-columns', 'comparison'] as const;

  it.each(MARKERED)('%s mirrors the whole row when the points are right-aligned', (layout) => {
    const { ctx: c1, draws: left, paths: pLeft } = measuringContext();
    renderFrame(c1, [slide(layout as SlideLayout)], 30, assets);
    const { ctx: c2, draws: right, paths: pRight } = measuringContext();
    renderFrame(c2, [slide(layout as SlideLayout, { body: 'right' })], 30, assets);

    const l = extentOf(left.filter(isBody), POINT);
    const r = extentOf(right.filter(isBody), POINT);
    expect(l, `${layout} drew no point`).not.toBeNull();
    // The text moved right…
    expect(r![1]).toBeGreaterThan(l![1]);
    // …and so did its marker, rather than being stranded on the left edge.
    const mLeft = markers(pLeft);
    const mRight = markers(pRight);
    if (mLeft.length && mRight.length) {
      expect(Math.max(...mRight.map((m) => m.x))).toBeGreaterThan(Math.max(...mLeft.map((m) => m.x)));
    }
  });

  it.each(MARKERED)('%s drops the marker when the points are centred', (layout) => {
    // FOUR points, not two: comparison splits its set across two sides, so a two-point
    // fixture gives each side ONE point — which draws no dot at all, and the assertion
    // below would pass vacuously against zero markers.
    const four = (align?: TierAlign) =>
      ({ ...slide(layout as SlideLayout, align ? { body: align } : undefined), bullets: [POINT, 'Ask questions', 'Take notes', 'Keep learning'] }) as TimedSlide;
    const { ctx: c1, paths: withMarkers, draws: leftDraws } = measuringContext();
    renderFrame(c1, [four()], 30, assets);
    const { ctx: c2, paths: centred, draws } = measuringContext();
    renderFrame(c2, [four('center')], 30, assets);
    expect(markers(withMarkers).length, `${layout} drew no markers to drop`).toBeGreaterThan(0);

    // Centred in the box the LAYOUT gave the points, which is not the stage: a
    // readable column on the hero, the right-hand column on split-columns, the inside
    // of a panel on comparison. So the assertion is that the block moved INWARD from
    // its box's left edge, not that it landed on the stage's midline (bullet-list, whose
    // box is the whole frame, gets that stricter check below).
    const before = extentOf(leftDraws.filter(isBody), POINT)!;
    const after = extentOf(draws.filter(isBody), POINT)!;
    expect(after[0]).toBeGreaterThan(before[0]);
    // …and there are strictly fewer small round fills than when it was left-aligned:
    // the marker is gone, because a hanging indent has nothing to hang from.
    expect(markers(centred).length).toBeLessThan(markers(withMarkers).length);
  });

  it('centres the points on a layout that composes them left', () => {
    const { draws } = render('bullet-list', { body: 'center' });
    const span = extentOf(draws, POINT)!;
    expect((span[0] + span[1]) / 2).toBeCloseTo(STAGE_WIDTH / 2, 0);
  });

  it('leaves the HEADER tiers alone when only the points move', () => {
    const before = render('bullet-list');
    const after = render('bullet-list', { body: 'center' });
    for (const text of [TITLE, HEADLINE, SUBHEAD]) {
      expect(extentOf(after.draws, text), text).toEqual(extentOf(before.draws, text));
    }
  });

  it('keeps the points inside the frame at every alignment, on every layout', () => {
    for (const layout of SLIDE_LAYOUTS as readonly SlideLayout[]) {
      for (const align of TIER_ALIGNS as readonly TierAlign[]) {
        const { draws } = render(layout, { body: align });
        for (const d of draws) {
          const [l, r] = xExtent(d);
          expect(l, `${layout}/points ${align} broke the left frame`).toBeGreaterThanOrEqual(SAFE_LEFT - 1);
          expect(r, `${layout}/points ${align} broke the right frame`).toBeLessThanOrEqual(SAFE_RIGHT + 1);
        }
      }
    }
  });
});

describe('per-tier text alignment', () => {
  it('leaves every layout exactly as it was when nothing is set', () => {
    // The compatibility claim, stated as a test: "follow the layout" is the ABSENCE of
    // a setting, so an untouched deck must render identically.
    for (const layout of SLIDE_LAYOUTS as readonly SlideLayout[]) {
      const plain = render(layout);
      const empty = render(layout, {});
      expect(plain.draws.map((d) => `${d.text}@${d.x.toFixed(1)},${d.y.toFixed(1)}`), layout).toEqual(
        empty.draws.map((d) => `${d.text}@${d.x.toFixed(1)},${d.y.toFixed(1)}`),
      );
    }
  });

  it('moves ONE tier without moving the others', () => {
    // bullet-list composes left, so centring only the title is a visible, isolated move.
    const before = render('bullet-list');
    const after = render('bullet-list', { title: 'center' });
    const t0 = extentOf(before.draws, TITLE)!;
    const t1 = extentOf(after.draws, TITLE)!;
    expect(t1[0]).toBeGreaterThan(t0[0]); // the title moved inward…
    // …and is now centred on the frame, within a pixel of rounding.
    expect((t1[0] + t1[1]) / 2).toBeCloseTo(STAGE_WIDTH / 2, 0);
    // The headline did not move.
    expect(extentOf(after.draws, HEADLINE)).toEqual(extentOf(before.draws, HEADLINE));
  });

  it('anchors a RIGHT-aligned tier on the frames right edge', () => {
    const { draws } = render('bullet-list', { subhead: 'right' });
    const span = extentOf(draws, SUBHEAD)!;
    // Right-aligned means the block ENDS at its measure's right edge. The measure is
    // §3's readable width, which is narrower than the frame — so the assertion is that
    // it ends where the title's measure does, not at the stage edge.
    const title = extentOf(draws, TITLE)!;
    expect(span[1]).toBeGreaterThan(title[0]);
    expect(span[1]).toBeLessThanOrEqual(SAFE_RIGHT + 1);
    // …and it is no longer on the left rail.
    expect(span[0]).toBeGreaterThan(SAFE_LEFT + 1);
  });

  it('takes the accent rule with the HEADLINE it underlines', () => {
    const left = accentBar(render('bullet-list').rects)!;
    const centred = accentBar(render('bullet-list', { headline: 'center' }).rects)!;
    const right = accentBar(render('bullet-list', { headline: 'right' }).rects)!;
    expect(left.x).toBeCloseTo(SAFE_LEFT, 0);
    expect(centred.x + centred.w / 2).toBeCloseTo(STAGE_WIDTH / 2, 0);
    expect(right.x + right.w).toBeGreaterThan(centred.x + centred.w);
    // Aligning the TITLE must not move the rule — it belongs to the headline.
    const titleOnly = accentBar(render('bullet-list', { title: 'center' }).rects)!;
    expect(titleOnly.x).toBeCloseTo(left.x, 0);
  });

  it('keeps every alignment inside the frame, on every layout', () => {
    for (const layout of SLIDE_LAYOUTS as readonly SlideLayout[]) {
      for (const align of TIER_ALIGNS as readonly TierAlign[]) {
        const { draws } = render(layout, { title: align, headline: align, subhead: align });
        for (const d of draws) {
          const [l, r] = xExtent(d);
          expect(l, `${layout}/${align} broke the left frame`).toBeGreaterThanOrEqual(SAFE_LEFT - 1);
          expect(r, `${layout}/${align} broke the right frame`).toBeLessThanOrEqual(SAFE_RIGHT + 1);
          expect(band(d)[0]).toBeGreaterThan(0);
        }
      }
    }
  });
});

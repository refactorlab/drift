import { describe, it, expect } from 'vitest';
import { renderFrame, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { SIZING_MAX, SIZING_MIN, TIER_MIN_PX, tierScale } from './slideDesignSystem';
import { SLIDE_LAYOUTS, type SlideLayout } from './presentation';
import { measuringContext, isBody, type TextDraw } from '../test/measuringCanvas';

// ── THE SIZE DIALS DO WHAT THEY SAY, ON EVERY LAYOUT ─────────────────────────
//
// "Those text adjustment rules need to work exactly as intended across all layout
// types otherwise they're pointless." Three separate defects were hiding behind the
// Type tab, and each one is a different way for a slider to lie:
//
//   1. DEAD. spotlight set its points off `tiers.title.px` and stat-trio off
//      `tiers.subhead.px` — the right INTENT (those points are display type, those
//      captions are not bullets) implemented by reading a tier the dial does not
//      move. Measured flat at 20px and 19px across the whole 0.7 → 1.3 range while
//      the spacing around them still changed, which is the reported "other layouts
//      prevent the size of certain text elements from being adjusted entirely, just
//      closing the spacing instead". Fixed by promoting the POINTS tier to the other
//      tier's ratio (slideDesignSystem.promotedBody) rather than reading its size.
//
//   2. BACKWARDS. §3 measures the header→content gap in the points' own rhythm, so
//      turning the points down shrank the gap, which grew the band, which is what
//      every layout fits its points into — and on a slide dense enough for the fit
//      to bind, the extra room bought back a size step. process-flow at six points
//      measured 12 / 14 / 15 / 14 / 14 / 14 / 14 across 0.7 → 1.3: dragging DOWN
//      from 1.0 to 0.9 made the bullets BIGGER. Fixed by holding that gap to the
//      deck's scale (slideDesignSystem.spacingBody) so the dial cannot resize the
//      box it is being fitted into.
//
//   3. OFF-AXIS. A centred tier drifted left as it shrank — see
//      slideRender.align.test.ts, which owns that one.
//
// The property below is what all three were violating, so it is stated once, for
// every layout, at four densities: a size dial is MONOTONE (down is never bigger)
// and it is LIVE (it actually moves the type, unless the copy has already shrunk to
// the legibility floor, which is the one thing that legitimately outranks it).

const assets = { theme: DEFAULT_THEME, icons: new Map(), logo: null };

const POINT = 'They deserve education, guidance, and genuine service from people who care.';
/** The length that makes the fit — rather than the tier — the binding constraint,
 *  which is the only condition under which the backwards case (2) is visible. */
const LONG = 'They deserve education, guidance, and genuine service from people who care about the outcome.';
const DENSITY: Record<string, string[]> = {
  '1 point': [POINT],
  '3 points': [POINT, 'We believe customers deserve more than a transactional experience.', 'A third point.'],
  '6 points': Array.from({ length: 6 }, (_, i) => `${POINT} ${i + 1}`),
  '6 long points': Array.from({ length: 6 }, (_, i) => `${LONG} ${i + 1}`),
};

/** Every multiplier a slider can be dragged to, in order. */
const MULTS = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3] as const;

function slide(layout: SlideLayout, bullets: string[], typeSizing: Record<string, number>): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title: 'Welcome to Flamingo Plus',
    headline: 'When Flamingo Plus was created, our goal was simple.',
    subhead: 'A quieter second line of context.',
    bullets,
    iconKeywords: [],
    layout,
    headingPath: ['Section'],
    sourceText: '## Section\n',
    fromBrain: true,
    overrides: { typeSizing },
    start: 0,
    end: 30,
    duration: 30,
    segmentIndices: [0],
    narrated: true,
  } as unknown as TimedSlide;
}

function render(layout: SlideLayout, bullets: string[], typeSizing: Record<string, number>): TextDraw[] {
  const { ctx, draws } = measuringContext();
  renderFrame(ctx, [slide(layout, bullets, typeSizing)], 30, assets);
  return draws.filter(isBody);
}

/** The size the POINTS were actually drawn at — the largest, since a layout may set
 *  a figure or an ordinal in another size on the same row. Zero when a density and
 *  layout combine to draw none (comparison splits its set; a cycle shows one). */
function pointPx(layout: SlideLayout, bullets: string[], mult: number): number {
  const drawn = render(layout, bullets, { body: mult }).filter((d) =>
    // A point, or the head of one that the fit elided — never the header tiers.
    bullets.some((b) => d.text.length > 10 && b.startsWith(d.text.replace(/…$/, '').trim())),
  );
  return drawn.length ? Math.max(...drawn.map((d) => d.px)) : 0;
}

describe('the Bullets dial, on every layout', () => {
  it.each(SLIDE_LAYOUTS as readonly SlideLayout[])('%s is monotone at every density', (layout) => {
    for (const [density, bullets] of Object.entries(DENSITY)) {
      const series = MULTS.map((m) => pointPx(layout, bullets, m));
      for (let i = 1; i < series.length; i++) {
        expect(
          series[i],
          `${layout} · ${density} · turning the dial UP from ${MULTS[i - 1]} to ${MULTS[i]} made the points SMALLER (${series.join(' ')})`,
        ).toBeGreaterThanOrEqual(series[i - 1]);
      }
    }
  });

  it.each(SLIDE_LAYOUTS as readonly SlideLayout[])('%s actually resizes its points', (layout) => {
    for (const [density, bullets] of Object.entries(DENSITY)) {
      const low = pointPx(layout, bullets, SIZING_MIN);
      const high = pointPx(layout, bullets, SIZING_MAX);
      if (!high) continue; // this density draws no point on this layout
      // The legibility floor is the one thing allowed to win: a slide dense enough to
      // have shrunk to 12px cannot honour a request to shrink further, and pretending
      // otherwise would mean drawing type nobody can read.
      if (high <= TIER_MIN_PX.body) continue;
      expect(low, `${layout} · ${density} · the Bullets dial changes nothing (${low}px at both ends)`).toBeLessThan(
        high,
      );
    }
  });

  // The guarantee that makes the two above safe to have: nothing here changed what an
  // untouched deck renders. Both `spacingBody` and `promotedBody` are identities at
  // the locked scale, which is a claim worth testing rather than asserting in a
  // comment — it is the whole reason this could ship against existing decks.
  it.each(SLIDE_LAYOUTS as readonly SlideLayout[])('%s renders identically at the locked scale', (layout) => {
    for (const bullets of Object.values(DENSITY)) {
      const untouched = render(layout, bullets, {});
      const explicit = render(layout, bullets, { scale: 1, body: 1, subhead: 1, headline: 1, title: 1 });
      expect(explicit.map((d) => `${d.text}@${d.x.toFixed(2)},${d.y.toFixed(2)}/${d.px}`)).toEqual(
        untouched.map((d) => `${d.text}@${d.x.toFixed(2)},${d.y.toFixed(2)}/${d.px}`),
      );
    }
  });
});

describe('the header dials, on every layout', () => {
  const TIERS_UNDER_TEST = [
    { tier: 'title', probe: 'Welcome to Flamingo Plus' },
    { tier: 'headline', probe: 'When Flamingo Plus was created' },
    { tier: 'subhead', probe: 'A quieter second line' },
  ] as const;

  it.each(SLIDE_LAYOUTS as readonly SlideLayout[])('%s moves every header tier', (layout) => {
    for (const { tier, probe } of TIERS_UNDER_TEST) {
      const at = (mult: number): number => {
        const hit = render(layout, DENSITY['3 points'], { [tier]: mult }).find((d) =>
          probe.startsWith(d.text.replace(/…$/, '').trim().slice(0, 20)),
        );
        return hit?.px ?? 0;
      };
      const low = at(SIZING_MIN);
      const high = at(SIZING_MAX);
      if (!high) continue; // a layout that does not draw this tier (quote drops the subhead)
      expect(low, `${layout} · the ${tier} dial changes nothing`).toBeLessThan(high);
    }
  });

  // The monotonic clamp is a FEATURE (a bullet may never outgrow its subhead) and it
  // is also the reason a dial can look stuck: the readout in the Type tab shows the
  // clamped size, so a bullet pinned at its ceiling does not move until the tier above
  // it does. Pinned here so the behaviour is deliberate rather than discovered.
  it('holds each tier below the one above it, whatever the dials say', () => {
    const t = tierScale({ title: 0.7, headline: 1.3, subhead: 1.3, body: 1.3 });
    expect(t.headline.px).toBeLessThanOrEqual(t.title.px);
    expect(t.subhead.px).toBeLessThanOrEqual(t.headline.px);
    expect(t.body.px).toBeLessThanOrEqual(t.subhead.px);
  });
});

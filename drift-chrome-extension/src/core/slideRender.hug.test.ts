import { describe, it, expect } from 'vitest';
import { renderFrame, SAFE_BOTTOM, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { RULE_H, TIERS, ruleAir, tierGaps } from './slideDesignSystem';
import { measuringContext, band, isBody, type RectDraw, type TextDraw } from '../test/measuringCanvas';

// A SPARSE SLIDE MUST STILL LOOK COMPOSED.
//
// Every content band was divided evenly by its point count, or had its content-sized
// stack centred in it — both of which make the SPACING a function of how much there
// is to say. One point in minimal-hero's 257px band sat 128px below the accent rule,
// with nothing between them and nothing under it either; two features in feature-grid
// sat 85px down. The slide read as unfinished, and it got worse the less it carried.
//
// The rule these assert: §3 has already spent the gap that separates a header from
// its content, so the content starts THERE, and the height it does not need falls to
// the foot of the frame. Adding points grows the stack downward into that space —
// which is why the header→content gap is a constant, and why that is the property
// worth testing rather than any one pixel.

const assets = { theme: DEFAULT_THEME, icons: new Map(), logo: null };
const GAPS = tierGaps(TIERS);

const TITLE = 'Every member represents the company';
const HEADLINE = 'Every team member embodies the values.';
const POINTS = [
  'Treating every customer with respect',
  'Handling every transaction accurately',
  'Knowing the products we sell',
  'Asking for help before guessing',
];

function slide(layout: string, count: number): TimedSlide {
  const bullets = POINTS.slice(0, count);
  return {
    index: 0,
    sectionIndex: 0,
    title: TITLE,
    headline: HEADLINE,
    subhead: '',
    bullets,
    iconKeywords: ['shield', ...bullets.map(() => 'star')],
    layout,
    headingPath: ['Section'],
    sourceText: '## Section\n',
    fromBrain: true,
    overrides: {},
    start: 0,
    end: 30,
    duration: 30,
    segmentIndices: [0],
    narrated: true,
  } as unknown as TimedSlide;
}

function render(layout: string, count: number): { draws: TextDraw[]; rects: RectDraw[] } {
  const { ctx, draws, rects } = measuringContext();
  renderFrame(ctx, [slide(layout, count)], 30, assets);
  return { draws: draws.filter(isBody), rects };
}

/** The first POINT's top edge, and the header's bottom edge, from one render. */
function measure(layout: string, count: number): { headerBottom: number; firstPoint: number } {
  const { draws } = render(layout, count);
  // The FIRST WORD, not a long prefix: a point in a four-column card wraps, so the
  // drawn run is only the first line of it.
  const probe = POINTS[0].split(' ')[0].toLowerCase();
  const points = draws.filter((d) => d.text.toLowerCase().startsWith(probe));
  expect(points.length, `${layout}/${count} drew no first point`).toBeGreaterThan(0);
  const firstPoint = Math.min(...points.map((d) => band(d)[0]));
  // The header is everything drawn ABOVE the first point — its lowest descender.
  const above = draws.filter((d) => band(d)[1] <= firstPoint + 0.5);
  expect(above.length, `${layout}/${count} drew no header above its first point`).toBeGreaterThan(0);
  return { headerBottom: Math.max(...above.map((d) => band(d)[1])), firstPoint };
}

// The layouts whose points stack UNDER the header, which is the arrangement the rule
// is about. Excluded, with reasons:
//   • split-columns — its band is the column BESIDE the header, co-centred with it.
//   • stat-trio     — its figure is sized off the cell, so the spacing is meant to
//                     move with the density (a lone figure is a big figure).
//   • timeline      — a spine with labels alternating above and below it: the first
//                     label sits ABOVE its content anchor by design.
//   • quote / big-stat / section-break / spotlight / minimal-hero(0 points) — one
//                     centred lockup, whose position moves with its own height. The
//                     internal gap is still constant, which is what is asserted.
const STACKED = ['minimal-hero', 'bullet-list', 'feature-grid', 'process-flow', 'icon-row', 'comparison', 'data-focus'];

describe('a content band hugs its header at every density', () => {
  it.each(STACKED)('%s starts its points at the same y whether there are 1 or 4', (layout) => {
    const one = measure(layout, 1);
    const four = measure(layout, 4);
    const gapOne = one.firstPoint - one.headerBottom;
    const gapFour = four.firstPoint - four.headerBottom;
    expect(gapOne, `${layout}: one point sits ${Math.round(gapOne)}px under the header`).toBeGreaterThan(0);
    // The gap is the DESIGN's, not the density's. A few pixels of drift are allowed
    // and are not the defect: a card's own chrome (its badge, its pictogram) is sized
    // off the even-split cell as a fit-independent reference, so it flexes slightly
    // with the count. Re-centring the band moves this by 85–128px, which is what the
    // bound is set to catch.
    expect(Math.abs(gapOne - gapFour), `${layout}: 1 point → ${Math.round(gapOne)}px, 4 → ${Math.round(gapFour)}px`).toBeLessThanOrEqual(8);
  });

  it('minimal-hero puts a lone point right under the rule, not halfway down the frame', () => {
    const { headerBottom, firstPoint } = measure('minimal-hero', 1);
    // Between the headline's descender and the point sit the accent rule and its air,
    // twice — the bar is centred in the gap it divides. Nothing else, and in
    // particular not half of whatever the band had spare (which was 128px).
    // Plus the leading a single line carries inside its own row — the row is the
    // line's leading, and the cap height sits a little below its top.
    const expected = ruleAir(GAPS, GAPS.content) * 2 + RULE_H + (TIERS.body.lead - TIERS.body.px);
    expect(firstPoint - headerBottom).toBeLessThanOrEqual(expected);
    // …and the slack is at the FOOT, where a composition may end.
    expect(SAFE_BOTTOM - firstPoint).toBeGreaterThan(100);
  });

  // The counter-case, and it is why `hug` is a policy and not a global rewrite. Most
  // rows are positioned by their cell; stat-trio's figure is SIZED by it, so
  // content-sized rows would print a 58px numeral at 12px — the layout with its reason
  // for existing removed. It keeps the even split (ListOptions.fill), and this pins it,
  // because a smaller figure breaks no frame and collides with nothing: the compliance
  // and overlap suites are both blind to it.
  it('stat-trio keeps its figure at DISPLAY size — the even split is load-bearing there', () => {
    const { ctx, draws } = measuringContext();
    renderFrame(ctx, [{ ...slide('stat-trio', 1), bullets: ['92% of members renew'] } as TimedSlide], 30, assets);
    const figure = draws.find((d) => d.text.trim() === '92%');
    expect(figure, 'stat-trio drew no figure').toBeDefined();
    // Content-sized rows printed this at 12px.
    expect(figure!.px, `figure drawn at ${figure!.px}px`).toBeGreaterThanOrEqual(40);
  });

  it('grows the stack downward as points are added, never dropping one', () => {
    // Four points reach further down the frame than one; the first stays put.
    const one = measure('bullet-list', 1);
    const four = render('bullet-list', 4);
    const lowest = Math.max(...four.draws.map((d) => band(d)[1]));
    expect(lowest).toBeGreaterThan(one.firstPoint);
    expect(lowest).toBeLessThanOrEqual(SAFE_BOTTOM + 1);
  });
});

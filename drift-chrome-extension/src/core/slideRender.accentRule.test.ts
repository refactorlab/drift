import { describe, it, expect } from 'vitest';
import { renderFrame, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { SLIDE_LAYOUTS, type SlideLayout } from './presentation';
import { RULE_H, RULE_W, TIERS, ruleAir, tierGaps } from './slideDesignSystem';
import { measuringContext, band, type RectDraw, type TextDraw } from '../test/measuringCanvas';

// THE ACCENT RULE SITS CENTRED IN THE GAP IT DIVIDES.
//
// The bar under the headline had `gaps.rule` above it (14px on the reference scale)
// and whatever §3 put below it (25 before a subhead, 30 before the content band) —
// so it sat hard against its headline with nearly twice the air beneath, and read as
// glued to the type above rather than as a mark separating two blocks.
//
// A horizontal graphic is read off its own two edges, so the air either side has to
// match. `ruleAir` is that same spend redistributed, which is why this can be
// asserted for every layout at once without any of them moving: the band the bar
// lives in is the height it always was.

const assets = { theme: DEFAULT_THEME, icons: new Map(), logo: null };
const GAPS = tierGaps(TIERS);

function slide(over: Partial<TimedSlide> = {}): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title: 'Every member represents the company',
    headline: 'Every team member embodies the values.',
    subhead: '',
    bullets: ['Treating every customer with respect'],
    iconKeywords: ['shield'],
    layout: 'bullet-list',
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
  } as unknown as TimedSlide;
}

/** The header's accent bar: RULE_W × RULE_H, fully wiped in. Told apart from every
 *  other filled rect (spines, scrims, panels) by its exact dimensions. */
function accentBar(rects: RectDraw[]): RectDraw | undefined {
  return rects.find((r) => Math.abs(r.w - RULE_W) < 0.5 && Math.abs(r.h - RULE_H) < 0.5);
}

/** Lines belonging to `text` — matched on a case-folded prefix, because the subhead
 *  tier is drawn through `kit.label`, which a small-caps style uppercases. */
function linesOf(draws: TextDraw[], text: string): TextDraw[] {
  const probe = text.slice(0, 18).toLowerCase();
  return draws.filter((d) => d.text.toLowerCase().startsWith(probe));
}

/** The lowest edge of any line of `text`. */
function bottomOf(draws: TextDraw[], text: string): number {
  return Math.max(...linesOf(draws, text).map((d) => band(d)[1]));
}

/** The highest edge of any line of `text`. */
function topOf(draws: TextDraw[], text: string): number {
  return Math.min(...linesOf(draws, text).map((d) => band(d)[0]));
}

function render(over: Partial<TimedSlide> = {}) {
  const { ctx, draws, rects } = measuringContext();
  // Well past the entrance: the rule WIPES, so its width only reaches RULE_W once
  // the wipe has settled.
  renderFrame(ctx, [slide(over)], 30, assets);
  return { draws, rects };
}

describe('the accent rule is centred in its own gap', () => {
  it('splits the air evenly between the headline and the subhead below it', () => {
    const HEADLINE = 'Every team member embodies the values.';
    const SUBHEAD = 'A quieter supporting line for context';
    const { draws, rects } = render({ subhead: SUBHEAD, bullets: [] });
    const bar = accentBar(rects);
    expect(bar).toBeDefined();

    const above = bar!.y - bottomOf(draws, HEADLINE);
    const below = topOf(draws, SUBHEAD) - (bar!.y + bar!.h);
    expect(above).toBeGreaterThan(0);
    // Equal, to within the rounding of a half-pixel gap.
    expect(Math.abs(above - below)).toBeLessThanOrEqual(1);
    expect(above).toBeCloseTo(ruleAir(GAPS, GAPS.header), 0);
  });

  it('takes its air from the CONTENT gap when it is the last thing in the header', () => {
    const HEADLINE = 'Every team member embodies the values.';
    const { draws, rects } = render();
    const bar = accentBar(rects);
    expect(bar).toBeDefined();
    const above = bar!.y - bottomOf(draws, HEADLINE);
    expect(above).toBeCloseTo(ruleAir(GAPS, GAPS.content), 0);
    // The defect: the bar used to sit at half the headline's size — well under half
    // of what it now takes — with the whole content gap left beneath it.
    expect(above).toBeGreaterThan(GAPS.rule);
  });

  it('never lands hard against its headline, on any layout that draws it', () => {
    const HEADLINE = 'Every team member embodies the values.';
    for (const layout of SLIDE_LAYOUTS as readonly SlideLayout[]) {
      const { draws, rects } = render({ layout });
      const bar = accentBar(rects);
      // Section-break and the layouts that suppress the underline draw no bar; the
      // ones that do must clear their headline by the design system's air.
      if (!bar) continue;
      if (!linesOf(draws, HEADLINE).length) continue;
      const above = bar.y - bottomOf(draws, HEADLINE);
      // Above the headline's bottom is a different bar (a spine, a divider) — skip.
      if (above < 0) continue;
      expect(above, `${layout} set the accent rule ${above}px under its headline`).toBeGreaterThanOrEqual(
        GAPS.rule,
      );
    }
  });
});

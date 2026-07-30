// AN ICON MUST NOT BE GLUED TO THE TEXT IT LABELS.
//
// This is the smallest gap on a slide and the one nothing else could catch. The
// safe-area guard asks whether a block is inside the frame; the overlap guard
// asks whether two blocks share pixels. A pictogram sitting 4px above its own
// caption breaks neither — it is inside the frame, it touches nothing — and it is
// the single defect that made otherwise-correct decks look amateur, because the
// eye reads a tight gap as a mistake long before it reads an overflow.
//
// It survived review twice for the same reason: `fillText` takes a BASELINE, so
// "one font size below the icon" LOOKS right in code and leaves a quarter of that
// on screen (the other three quarters are the ascent). The rule is therefore
// stated optically in slideDesignSystem — chrome's bottom EDGE to the copy's CAP
// height, at least half the chrome's own size — and asserted here on what the
// layouts actually painted, not on what they meant to.

import { describe, it, expect } from 'vitest';
import { renderFrame, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { SLIDE_LAYOUTS, MAX_BULLETS, type SlideLayout } from './presentation';
import { chromeToCopyGap } from './slideDesignSystem';
import { measuringContext, isBody, type ImageDraw, type TextDraw } from '../test/measuringCanvas';
import { capTop, captionUnder, chromeGapProblems } from '../test/chromeGap';

/** Long enough that captions wrap — a gap that only holds for one-line captions
 *  is not a gap that holds. */
const BULLETS = [
  'Rotate encryption keys frequently maintaining airtight boundaries',
  'Audit privileged sessions continuously without gaps',
  'Segment untrusted traffic aggressively everywhere',
  'Retire dormant service accounts on a schedule',
  'Trace every privileged escalation to a named owner',
  'Pin dependency versions and verify their signatures',
  'Isolate build agents from production networks entirely',
  'Rehearse the restore path, not just the backup',
  'Budget 30% headroom before the next traffic spike',
  'Alert on symptoms customers feel, not on CPU',
  'Review access grants quarterly with the owning team',
  'Document the rollback before shipping the rollout',
];

const KEYWORDS = ['shield', 'clock', 'lock', 'graph', 'cloud'];

/** A stub image: `drawIcon` only ever hands it to `drawImage`, and the recorder
 *  reads the destination box rather than the source. */
const STUB = {} as unknown as HTMLImageElement;

function icons(): Map<string, HTMLImageElement> {
  return new Map(KEYWORDS.map((k) => [k, STUB]));
}

function slide(layout: SlideLayout, count: number): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title: 'Hardening The Release Path Before The Next Launch',
    headline: 'Every control below is owned, dated and rehearsed by a named team.',
    bullets: BULLETS.slice(0, count),
    // One per point plus the slide's own, which is how the layouts index them.
    iconKeywords: Array.from({ length: count + 1 }, (_, i) => KEYWORDS[i % KEYWORDS.length]),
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

/** Rendered well past the entrance: an icon mid-pop is SUPPOSED to sit closer to
 *  its caption (it scales up from 70%), so a gap measured during the animation
 *  would be measuring the choreography, not the layout. */
const AT_REST = 30;

function paint(layout: SlideLayout, count: number): { draws: TextDraw[]; images: ImageDraw[] } {
  const { ctx, draws, images } = measuringContext();
  renderFrame(ctx, [slide(layout, count)], AT_REST, { theme: DEFAULT_THEME, icons: icons(), logo: null });
  return { draws, images };
}

/** Layouts that draw a pictogram. Named rather than inferred so that an icon
 *  silently disappearing from one of them fails this file instead of making its
 *  assertions vacuous. */
const ICON_LAYOUTS: SlideLayout[] = [
  'minimal-hero',
  'split-columns',
  'data-focus',
  'feature-grid',
  'process-flow',
  'comparison',
  'icon-row',
];

describe('every icon clears the copy it labels by §3’s chrome gap', () => {
  // 1 point exercises the sparse cell (the biggest icons, the roomiest cards),
  // 12 the densest (the smallest of both) — the gap has to hold at each end and
  // in between, since which one is tight differs per layout.
  const COUNTS = [1, 3, 6, MAX_BULLETS];

  it.each(ICON_LAYOUTS)('%s draws an icon at every density', (layout) => {
    for (const count of COUNTS) {
      const { images } = paint(layout, count);
      expect(images.length, `${layout} drew no icon at ${count} points`).toBeGreaterThan(0);
    }
  });

  it.each([...SLIDE_LAYOUTS])('%s never crowds a caption under its icon', (layout) => {
    for (const count of COUNTS) {
      const { draws, images } = paint(layout, count);
      const problems = chromeGapProblems(draws, images);
      expect(problems.map((p) => `${layout} at ${count} points: ${p.message}`)).toEqual([]);
    }
  });
});

/**
 * The draws BELOW the header — everything the layout painted as content.
 *
 * The header is drawn first (title → headline → subhead), so it can be walked off
 * the front by consuming each wrapped fragment from the remaining header text.
 * A plain "is this a substring of the header?" filter is not enough and fails in a
 * way worth recording: big-stat's figure falls back to `title.slice(0, 12)` when the
 * slide has no number in it, which IS a substring of the title — so the naive test
 * deleted the very figure this file exists to measure and then reported that no
 * caption sat under it.
 */
function contentDraws(draws: TextDraw[], s: TimedSlide): TextDraw[] {
  let rest = [s.title, s.headline, s.subhead ?? ''].filter(Boolean).join(' ').toLowerCase();
  let i = 0;
  for (; i < draws.length; i++) {
    const t = draws[i].text.trim().toLowerCase();
    const at = t ? rest.indexOf(t) : -1;
    if (at < 0) break;
    rest = rest.slice(at + t.length);
  }
  return draws.slice(i);
}

// The two layouts whose chrome is a FIGURE rather than a pictogram. Same rule,
// same failure mode — a 58px numeral wearing its caption like a subscript — but
// the chrome is text, so the icon sweep above cannot see it.
describe('a figure clears its caption by the same rule', () => {
  /** The numeral and the line under it: the largest run in the CONTENT band, and
   *  the nearest text below it.
   *
   *  "The largest run on the slide" was the figure while every layout drew its
   *  title as a 15px eyebrow. Now that the three text tiers are fixed and the same
   *  everywhere, the title is a 44px display line and a dense stat-trio's figures
   *  are smaller than it — so the header has to be excluded by NAME, or this
   *  measures the gap under the title and reports it as a crowded figure. */
  /** Points that actually contain a figure — `extractStat` reads the headline and
   *  the points, and a stat layout with nothing to extract now legitimately draws
   *  no numeral. */
  const FIGURE_BULLETS = [
    '99.9% of restores completed inside the window',
    '$4.2M of spend moved under review',
    '3× faster rollback than last quarter',
    '12k privileged actions traced to an owner',
    '30% headroom held before the next spike',
    '48h to retire a dormant account',
  ];

  function figureAndCaption(layout: SlideLayout, count: number): { fig: TextDraw; cap: TextDraw } {
    const withFigures = { ...slide(layout, count), bullets: FIGURE_BULLETS.slice(0, count) };
    const { ctx, draws: recorded } = measuringContext();
    renderFrame(ctx, [withFigures], AT_REST, { theme: DEFAULT_THEME, icons: icons(), logo: null });
    const draws = recorded;
    const content = contentDraws(draws, withFigures);
    expect(content.length, `${layout} drew nothing but its header`).toBeGreaterThan(0);
    const fig = content.reduce((big, d) => (d.px > big.px ? d : big));
    const below = content.filter(isBody).filter((d) => capTop(d) > fig.y);
    expect(below.length, `${layout} drew no caption under its figure`).toBeGreaterThan(0);
    const cap = below.reduce((best, d) => (capTop(d) < capTop(best) ? d : best));
    return { fig, cap };
  }

  it.each([
    ['big-stat', 1],
    ['big-stat', 3],
    ['stat-trio', 3],
    ['stat-trio', 6],
  ] as const)('%s at %i points keeps the caption off the figure', (layout, count) => {
    const { fig, cap } = figureAndCaption(layout, count);
    // A figure layout with no figure is not what this measures. big-stat used to
    // print `title.slice(0, 12)` at 132px when the slide had no number in it — a
    // truncation that read as a bug — and it now draws no figure at all, so the
    // fixture below (FIGURE_BULLETS) supplies one.
    expect(fig.px, `${layout} drew no figure`).toBeGreaterThan(cap.px);
    // A figure's baseline IS its bottom edge — digits have no descender.
    const gap = capTop(cap) - fig.y;
    const required = chromeToCopyGap(fig.px, cap.px) - 1;
    expect(gap, `${layout}: ${fig.px}px figure sits ${gap.toFixed(1)}px above its caption`).toBeGreaterThanOrEqual(
      required,
    );
  });
});

// The regression itself, stated in the terms the bug was reported in: the feature
// card RESERVED a full card padding under its icon and then drew the caption
// almost against it, stranding the reserved air at the foot of the card. So the
// gap is not merely "at least the minimum" here — it is the padding.
describe('the feature card spends the padding it reserved', () => {
  it('sits its caption a full card padding under the icon', () => {
    const { draws, images } = paint('feature-grid', 3);
    expect(images.length).toBe(3);
    for (const icon of images) {
      const caption = captionUnder(icon, draws);
      expect(caption).not.toBeNull();
      const gap = capTop(caption!) - (icon.y + icon.h);
      // CARD_PAD is the floor the layout clamps its padding to; a roomy card pads
      // up to 28. Below 24 the reserved space is going somewhere it was not
      // reserved for, which is exactly the defect.
      expect(gap).toBeGreaterThanOrEqual(23);
      expect(gap).toBeLessThanOrEqual(32);
    }
  });
});

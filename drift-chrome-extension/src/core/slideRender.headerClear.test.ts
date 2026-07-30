import { describe, it, expect } from 'vitest';
import { renderFrame, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { RULE_H, RULE_W } from './slideDesignSystem';
import { SLIDE_LAYOUTS, type SlideLayout } from './presentation';
import { measuringContext, band, isBody, xExtent, type RectDraw, type TextDraw } from '../test/measuringCanvas';

// NOTHING MAY BE DRAWN INTO THE HEADER — and the case that proves it needs a LOGO.
//
// The reported defect: a five-event timeline drew its first label straight through the
// accent rule under the headline. Every existing suite passed, because each one tested
// a frame with no chrome in it. A logo takes a band off the top of the frame
// (contentFrame), so the same slide composes in ~140px less height — and the timeline
// chose its arrangement on the POINT COUNT alone, then clamped its rail between bounds
// that had crossed. `clamp(v, lo, hi)` returns `hi` when `lo > hi`, so the rail rose
// ABOVE its own band and took its label stack into the header with it.
//
// That is a whole class of bug, not one layout's slip: any composition that positions
// itself by clamping into a band can be handed a band too small for it. So the guard
// is stated for every layout at every density, with the chrome that shrinks the frame
// actually present.

const LOGO = { width: 220, height: 90 } as unknown as HTMLImageElement;

const TITLE = 'We serve a diverse customer base, including but not limited to';
const HEADLINE = 'Regardless of who walks through our doors, every person should receive the same level of respect and genuine care.';
const POINTS = [
  'First-time cannabis consumers',
  'Experienced cannabis enthusiasts',
  'Medical-focused consumers',
  'Value-conscious shoppers',
  'Customers seeking premium craft products',
  'Wholesale and trade buyers',
  'Tourists visiting the district',
  'Long-standing loyalty members',
];

function slide(layout: SlideLayout, count: number): TimedSlide {
  const bullets = POINTS.slice(0, count);
  return {
    index: 0,
    sectionIndex: 0,
    title: TITLE,
    headline: HEADLINE,
    subhead: '',
    bullets,
    iconKeywords: ['leaf', ...bullets.map(() => 'star')],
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

/** A settled frame, with a 3× logo parked at the top so the frame is genuinely
 *  reduced — the condition the defect needed, and the size the reported deck used
 *  (its mark measured ~110px on the 720p stage). */
function render(layout: SlideLayout, count: number): { draws: TextDraw[]; rects: RectDraw[] } {
  const { ctx, draws, rects } = measuringContext();
  renderFrame(ctx, [slide(layout, count)], 30, {
    theme: { ...DEFAULT_THEME, logoPosition: 'top-center', logoScale: 3 },
    icons: new Map(),
    logo: LOGO,
  });
  return { draws: draws.filter(isBody), rects };
}

/** The header's accent bar — RULE_W × RULE_H, fully wiped in at a settled frame. */
function accentBar(rects: RectDraw[]): RectDraw | undefined {
  return rects.find((r) => Math.abs(r.w - RULE_W) < 0.5 && Math.abs(r.h - RULE_H) < 0.5);
}

/** Is this run of text part of the header rather than the content? */
function isHeader(d: TextDraw): boolean {
  const t = d.text.toLowerCase();
  return [TITLE, HEADLINE].some((h) => h.toLowerCase().includes(t.trim().toLowerCase()) && t.trim().length > 2);
}

function horizontallyNear(a: [number, number], b: [number, number]): boolean {
  return Math.min(a[1], b[1]) - Math.max(a[0], b[0]) > 4;
}

const DENSITIES = [1, 2, 3, 5, 8];

describe('no layout draws its content into the header, even on a frame a logo has shrunk', () => {
  it.each([...SLIDE_LAYOUTS])('%s keeps every point clear of the accent rule', (layout) => {
    for (const count of DENSITIES) {
      const { draws, rects } = render(layout, count);
      const bar = accentBar(rects);
      if (!bar) continue; // this layout suppresses the headline's underline
      const barBand: [number, number] = [bar.y, bar.y + bar.h];
      const barX: [number, number] = [bar.x, bar.x + bar.w];
      for (const d of draws) {
        if (isHeader(d)) continue;
        const [top, bottom] = band(d);
        if (Math.min(bottom, barBand[1]) - Math.max(top, barBand[0]) <= 0) continue;
        expect(
          horizontallyNear(xExtent(d), barX),
          `${layout} @ ${count} points drew "${d.text.slice(0, 32)}" through the accent rule`,
        ).toBe(false);
      }
    }
  });

  it('the five-event timeline turns VERTICAL rather than rising into its own header', () => {
    // The exact reported slide. The horizontal spine needs a label stack above the
    // rail and another below it; this frame cannot hold both, so the arrangement that
    // scales takes over. Either way, nothing is drawn above the content band.
    const { draws, rects } = render('timeline', 5);
    const bar = accentBar(rects)!;
    const labels = draws.filter((d) => !isHeader(d));
    expect(labels.length).toBeGreaterThan(0);
    for (const d of labels) {
      expect(band(d)[0], `"${d.text.slice(0, 24)}" starts above the accent rule`).toBeGreaterThan(bar.y + bar.h);
    }
  });
});

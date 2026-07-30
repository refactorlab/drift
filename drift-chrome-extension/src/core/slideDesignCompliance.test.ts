import { describe, it, expect } from 'vitest';
import { renderFrame, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { SLIDE_LAYOUTS, type SlideLayout } from './presentation';
import { auditRender, isBodyText, type DrawnText } from './slideDesignAudit';
import { CPL, SAFE, charsPerLine, overflow } from './slideDesignSystem';

// THE COMPLIANCE SUITE — every layout, measured against the ruleset, at both
// ends of the density range it has to survive.
//
// This file began as a RATCHET. When it was written the layouts still carried
// hand-placed pixels and eight of the fourteen broke the 8% frame — all but one
// by the same ~14px, because the left rail sat at 88px where 8% of 1280 is
// 102.4 — so it recorded each layout's breach and asserted only that it could
// never grow. The wiring drove every one of those numbers to zero: the rail is
// now SAFE.x, the widths are SAFE_W, and the sizes come from the type scale.
//
// So the ratchet is gone and the rules are asserted outright. All three are
// absolutes now, and the pixels are the evidence:
//
//   §1  nothing may cross the 8% frame
//   §3  no line may exceed the readable band
//   §5  no text may share pixels with other text
//
// The fixtures are deliberately hostile — a title that wraps, a headline that
// wraps, and points long enough to force the fit to its smallest size — because
// a layout is compliant BY CONSTRUCTION or it is compliant by luck, and only
// text at the limits can tell the two apart.

const assets = { theme: DEFAULT_THEME, icons: new Map(), logo: null };

function slideWith(layout: SlideLayout, bullets: string[]): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title: 'Exit With Error Message When No Label Arguments Supplied',
    headline: 'Documentation thoroughly covers silent behaviour across systems',
    bullets,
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
  } as unknown as TimedSlide;
}

const THREE_POINTS = [
  'Rotate encryption keys frequently maintaining airtight boundaries',
  'Audit privileged sessions continuously without gaps',
  'Segment untrusted traffic aggressively everywhere',
];
/** MAX_BULLETS — the density the layouts are contractually required to hold. */
const TWELVE_POINTS = Array.from(
  { length: 12 },
  (_, i) => `Point ${i + 1} covers a distinct control the deck must keep legible`,
);

const DENSITIES: [string, string[]][] = [
  ['3 points', THREE_POINTS],
  ['12 points', TWELVE_POINTS],
];

/** Render one settled frame and hand back what it painted. Time 30s is well past
 *  every entrance, so a finding here is a layout defect and not an animation. */
function paint(layout: SlideLayout, bullets: string[]): { draws: DrawnText[]; findings: ReturnType<typeof auditRender>['findings'] } {
  const { findings, draws } = auditRender((surface) =>
    renderFrame(surface as never, [slideWith(layout, bullets)], 30, assets),
  );
  return { draws: draws.filter(isBodyText), findings };
}

/** Worst breach of the 8% frame, in pixels, across every run of text. */
function worstFrameBreak(draws: DrawnText[]): number {
  return Math.max(0, ...draws.map((d) => Math.max(...Object.values(overflow(SAFE, d)))));
}

describe('§1 nothing crosses the 8% frame', () => {
  it.each(SLIDE_LAYOUTS)('%s composes entirely inside the safe zone', (layout) => {
    for (const [density, bullets] of DENSITIES) {
      const { draws } = paint(layout, bullets);
      expect(draws.length, `${layout} @ ${density} drew no text`).toBeGreaterThan(0);
      const worst = worstFrameBreak(draws);
      expect(
        Math.round(worst),
        `${layout} @ ${density} breaks the 8% frame by ${Math.round(worst)}px. ` +
          'Compose off SAFE_X / SAFE_W (slideDesignSystem.SAFE), never off the stage edge.',
      ).toBe(0);
    }
  });

  it('holds the frame with a title long enough to wrap to its limit', () => {
    // The widths are only compliant BY CONSTRUCTION if text that fills them
    // stays inside. A 2-line title at the layouts' largest L1 is that case.
    const monster = 'Internationalisation And Standardisation Of Interoperable Reconfiguration Instrumentation Across Every Deployment';
    for (const layout of SLIDE_LAYOUTS) {
      const slide = { ...slideWith(layout, THREE_POINTS), title: monster };
      const { draws } = auditRender((surface) => renderFrame(surface as never, [slide], 30, assets));
      const worst = worstFrameBreak(draws.filter(isBodyText));
      expect(Math.round(worst), `${layout} breaks the frame on a maximal title by ${Math.round(worst)}px`).toBe(0);
    }
  });
});

describe('§5 no text may ever share pixels with other text', () => {
  it.each(SLIDE_LAYOUTS)('%s keeps every block clear of the others', (layout) => {
    for (const [density, bullets] of DENSITIES) {
      const { findings } = paint(layout, bullets);
      const collisions = findings.filter((f) => f.rule === 'collision');
      expect(collisions.map((c) => c.message), `${layout} @ ${density}`).toEqual([]);
    }
  });
});

describe('§3 no line may exceed the readable band', () => {
  it.each(SLIDE_LAYOUTS)(`%s sets no line past ${CPL.max} characters`, (layout) => {
    for (const [density, bullets] of DENSITIES) {
      const { draws } = paint(layout, bullets);
      const longest = Math.max(0, ...draws.map((d) => charsPerLine(d.w, d.fontPx)));
      expect(
        longest,
        `${layout} @ ${density} sets a ${longest}-character line — the band is ${CPL.min}–${CPL.max}.`,
      ).toBeLessThanOrEqual(CPL.max);
    }
  });
});

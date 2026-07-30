import { describe, it, expect } from 'vitest';
import { renderFrame, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { POINT_GAP_MULT_MAX, POINT_GAP_MULT_MIN } from './slideDesignSystem';
import { measuringContext, band, isBody, type TextDraw } from '../test/measuringCanvas';

// POINTS MUST READ AS POINTS, NOT AS ONE BROKEN PARAGRAPH.
//
// The rule is a RATIO, which is why every individual number looked reasonable while
// the slide did not. A point that wraps carries air between its own lines — the
// leading's slack, ~5px on 17px copy. The air BETWEEN two points was 11px. Greater,
// but not decisively, and on centred copy (no ragged edge to cue the break) not enough
// to read as a boundary at all: three points came out as one paragraph broken in odd
// places.
//
// So these assert the ratio, not a pixel count — and that the author's dial moves it.

const assets = { theme: DEFAULT_THEME, icons: new Map(), logo: null };

/** Each point wraps to two lines, so both gaps exist to be compared. */
const POINTS = [
  'Build a retail experience that is welcoming, knowledgeable, professional, and customer-focused.',
  'We believe customers deserve more than a transactional experience with us today.',
  'They deserve education, guidance, and genuine service from people who care deeply.',
];

function slide(layout: string, pointGap?: number): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title: 'Welcome to Flamingo Plus',
    headline: 'When Flamingo Plus was created, our goal was simple:',
    subhead: '',
    bullets: POINTS,
    iconKeywords: [],
    layout,
    headingPath: [],
    sourceText: '',
    fromBrain: true,
    overrides: pointGap === undefined ? {} : { typeSizing: { pointGap } },
    start: 0,
    end: 30,
    duration: 30,
    segmentIndices: [0],
    narrated: true,
  } as unknown as TimedSlide;
}

/** Every body line, top to bottom. */
function lines(layout: string, pointGap?: number): TextDraw[] {
  const { ctx, draws } = measuringContext();
  renderFrame(ctx, [slide(layout, pointGap)], 30, assets);
  return draws
    .filter(isBody)
    .filter((d) => POINTS.some((p) => p.startsWith(d.text.trim().slice(0, 14)) || d.text.trim().length > 4))
    .filter((d) => d.px <= 20)
    .sort((a, b) => band(a)[0] - band(b)[0]);
}

/** The gaps between consecutive body lines, split by whether the line STARTS a new
 *  point (a "between" gap) or continues one (a "within" gap). */
function gaps(rows: TextDraw[]): { between: number[]; within: number[] } {
  const between: number[] = [];
  const within: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    const gap = band(rows[i])[0] - band(rows[i - 1])[1];
    const startsPoint = POINTS.some((p) => p.startsWith(rows[i].text.trim().slice(0, 14)));
    (startsPoint ? between : within).push(gap);
  }
  return { between, within };
}

const LAYOUTS = ['minimal-hero', 'bullet-list', 'spotlight'];

describe('the air between points beats the air inside one', () => {
  it.each(LAYOUTS)('%s separates its points decisively', (layout) => {
    const { between, within } = gaps(lines(layout));
    expect(between.length, `${layout} drew no point boundary`).toBeGreaterThan(0);
    if (!within.length) return; // nothing wrapped at this layout's fitted size
    const tightestBetween = Math.min(...between);
    const widestWithin = Math.max(...within);
    // Decisively: a boundary at 2.2× the line gap was the defect. Three times over is
    // the ratio at which the eye stops having to work it out.
    expect(
      tightestBetween / Math.max(1, widestWithin),
      `${layout}: between=${tightestBetween.toFixed(1)}px within=${widestWithin.toFixed(1)}px`,
    ).toBeGreaterThanOrEqual(3);
  });

  it('opens the gap when the author asks for more, and closes it when they ask for less', () => {
    const at = (mult: number) => Math.min(...gaps(lines('bullet-list', mult)).between);
    const tight = at(POINT_GAP_MULT_MIN);
    const normal = at(1);
    const airy = at(POINT_GAP_MULT_MAX);
    expect(tight).toBeLessThan(normal);
    expect(airy).toBeGreaterThan(normal);
  });

  it('keeps every point on the slide at the airiest setting', () => {
    // The dial cannot cost a point: the fit shrinks the type, then the air, before
    // anything is dropped. Twelve points at 2.5× is the worst case.
    const twelve = {
      ...slide('bullet-list', POINT_GAP_MULT_MAX),
      bullets: Array.from({ length: 12 }, (_, i) => `Point number ${i + 1} on this slide`),
    } as TimedSlide;
    const { ctx, draws } = measuringContext();
    renderFrame(ctx, [twelve], 30, assets);
    for (let i = 1; i <= 12; i++) {
      expect(
        draws.some((d) => d.text.includes(`Point number ${i} `)),
        `point ${i} of 12 was lost at the airiest spacing`,
      ).toBe(true);
    }
  });
});

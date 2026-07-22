import { describe, it, expect } from 'vitest';
import { splitSlideByHighlights, normalizeSpans, type SlideContentWriter } from './slideSplit';
import { activeSlideAt, type TimedSlide } from './slideRender';
import type { SlideContent } from './presentation';

function mk(start: number, end: number, extra: Partial<TimedSlide> = {}): TimedSlide {
  return {
    title: 'Parent',
    headline: 'H',
    bullets: ['b'],
    iconKeywords: [],
    layout: 'minimal-hero',
    index: 3,
    sectionIndex: 2,
    headingPath: ['S'],
    sourceText: 'AAAA BBBB CCCC',
    fromBrain: true,
    overrides: {},
    start,
    end,
    duration: end - start,
    segmentIndices: [],
    narrated: true,
    ...extra,
  };
}

// A writer that echoes the span text as the title, so tests can assert which
// fragment produced which child.
const echo: SlideContentWriter = (text): SlideContent => ({
  title: text.trim(),
  headline: '',
  bullets: [],
  iconKeywords: [],
  layout: 'bullet-list',
});

describe('normalizeSpans', () => {
  it('sorts, clamps to [0,len], and drops empty ranges', () => {
    expect(normalizeSpans([{ start: 10, end: 15 }, { start: 0, end: 5 }, { start: 7, end: 7 }], 20)).toEqual([
      { start: 0, end: 5 },
      { start: 10, end: 15 },
    ]);
    expect(normalizeSpans([{ start: -5, end: 100 }], 20)).toEqual([{ start: 0, end: 20 }]);
  });

  it('trims overlaps, keeping the earlier span', () => {
    expect(normalizeSpans([{ start: 0, end: 10 }, { start: 5, end: 15 }], 20)).toEqual([
      { start: 0, end: 10 },
      { start: 10, end: 15 },
    ]);
  });
});

describe('splitSlideByHighlights', () => {
  it('returns the parent unchanged when there are no valid spans', () => {
    const p = mk(10, 30);
    expect(splitSlideByHighlights(p, [], echo)).toEqual([p]);
    expect(splitSlideByHighlights(p, [{ start: 5, end: 5 }], echo)).toEqual([p]);
  });

  it('produces parent + one child per span, gapless across the parent window', () => {
    const p = mk(0, 30, { sourceText: 'AAAA BBBB CCCC' });
    const out = splitSlideByHighlights(p, [{ start: 0, end: 4 }, { start: 5, end: 9 }], echo);

    expect(out).toHaveLength(3); // parent + 2 children
    // Even thirds of [0, 30].
    expect(out.map((s) => s.start)).toEqual([0, 10, 20]);
    expect(out.map((s) => s.end)).toEqual([10, 20, 30]);
    // Gapless + spans exactly the original window.
    expect(out[0].start).toBe(p.start);
    expect(out[out.length - 1].end).toBe(p.end);
    for (let i = 1; i < out.length; i++) expect(out[i].start).toBeCloseTo(out[i - 1].end, 6);
    expect(out.reduce((sum, s) => sum + s.duration, 0)).toBeCloseTo(p.duration, 6);
  });

  it('keeps the parent as the first slide and writes children from the span text', () => {
    const p = mk(0, 30, { title: 'Original', sourceText: 'AAAA BBBB CCCC' });
    const out = splitSlideByHighlights(p, [{ start: 0, end: 4 }, { start: 5, end: 9 }], echo);

    expect(out[0].title).toBe('Original'); // parent content untouched
    expect(out[1].title).toBe('AAAA'); // from span 0..4
    expect(out[1].sourceText).toBe('AAAA');
    expect(out[2].title).toBe('BBBB'); // from span 5..9
    expect(out[2].sourceText).toBe('BBBB');
    // Children start clean (no inherited overrides), fresh cues.
    expect(out[1].overrides).toEqual({});
    expect(out[1].cues).toBeUndefined();
  });

  it('leaves the audio alone: children just subdivide the parent window', () => {
    const p = mk(12, 24, { sourceText: 'one two three' });
    const out = splitSlideByHighlights(p, [{ start: 0, end: 3 }], echo);
    // 1 span → parent + 1 child, two halves of [12, 24]; the deck's span is intact.
    expect(out.map((s) => [s.start, s.end])).toEqual([
      [12, 18],
      [18, 24],
    ]);
  });

  it('redistributes narration segments to the slice whose window holds them', () => {
    const p = mk(0, 30, { sourceText: 'AAAA BBBB CCCC', segmentIndices: [0, 1, 2] });
    const transcript = [
      { start: 2, end: 9 }, // slice 0  [0,10)
      { start: 15, end: 19 }, // slice 1 [10,20)
      { start: 26, end: 29 }, // slice 2 [20,30)
    ];
    const out = splitSlideByHighlights(p, [{ start: 0, end: 4 }, { start: 5, end: 9 }], echo, { transcript });

    expect(out[0].segmentIndices).toEqual([0]);
    expect(out[1].segmentIndices).toEqual([1]);
    expect(out[2].segmentIndices).toEqual([2]);
    expect(out.map((s) => s.narrated)).toEqual([true, true, true]);
  });

  it('produces a valid PLAYABLE timeline (activeSlideAt advances through every slide)', () => {
    // The preview and the export both advance by asking activeSlideAt which slide
    // is live at a time. A split must leave a finite, gapless, monotonic partition
    // or playback stalls/jumps — so walk the whole window and assert exactly that.
    const p = mk(0, 30, { sourceText: 'AAAA BBBB CCCC' });
    const out = splitSlideByHighlights(p, [{ start: 0, end: 4 }, { start: 5, end: 9 }], echo);
    let prev = -1;
    for (let t = 0; t <= 30; t += 0.5) {
      const i = activeSlideAt(out, t);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(out.length);
      expect(Number.isFinite(out[i].start)).toBe(true);
      expect(Number.isFinite(out[i].end)).toBe(true);
      expect(i).toBeGreaterThanOrEqual(prev); // never jumps backwards
      prev = i;
    }
    expect(prev).toBe(out.length - 1); // reaches the last slide by the end
  });

  it('marks children silent when a slice gets no segments', () => {
    const p = mk(0, 30, { sourceText: 'AAAA BBBB CCCC', segmentIndices: [0] });
    const transcript = [{ start: 1, end: 4 }]; // only slice 0
    const out = splitSlideByHighlights(p, [{ start: 0, end: 4 }, { start: 5, end: 9 }], echo, { transcript });
    expect(out[0].narrated).toBe(true);
    expect(out[1].narrated).toBe(false);
    expect(out[2].narrated).toBe(false);
  });
});

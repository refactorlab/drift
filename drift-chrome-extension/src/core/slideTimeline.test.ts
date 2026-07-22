import { describe, it, expect } from 'vitest';
import {
  normalizeTimeline,
  setSlideEnd,
  addSlideAfter,
  removeSlide,
  MIN_MANUAL_SLIDE_SECONDS,
} from './slideTimeline';
import { activeSlideAt, FPS, type TimedSlide } from './slideRender';
import { planFrames } from './slideVideoFast';

/** A minimal TimedSlide at [start, end]. */
function mk(start: number, end: number, extra: Partial<TimedSlide> = {}): TimedSlide {
  return {
    title: 'T',
    headline: '',
    bullets: ['a'],
    iconKeywords: [],
    layout: 'minimal-hero',
    index: 0,
    sectionIndex: 0,
    headingPath: [],
    sourceText: '',
    fromBrain: false,
    overrides: {},
    start,
    end,
    duration: end - start,
    segmentIndices: [],
    narrated: true,
    ...extra,
  };
}

/** The deck must always be a gapless, monotonic partition of [0, total]. */
function assertInvariants(slides: TimedSlide[], total: number) {
  expect(slides[0].start).toBe(0);
  expect(slides[slides.length - 1].end).toBeCloseTo(total, 6);
  slides.forEach((s, i) => {
    expect(s.index).toBe(i); // reindexed
    expect(s.end).toBeGreaterThanOrEqual(s.start);
    expect(s.duration).toBeCloseTo(s.end - s.start, 6);
    if (i > 0) expect(s.start).toBeCloseTo(slides[i - 1].end, 6); // gapless
  });
}

const deck = () => [mk(0, 20), mk(20, 40), mk(40, 60)];
const TOTAL = 60;

describe('normalizeTimeline', () => {
  it('repairs a non-gapless, non-monotonic deck', () => {
    const messy = [mk(5, 18), mk(15, 55), mk(38, 90)]; // overlaps, gaps, starts past total
    const out = normalizeTimeline(messy, TOTAL);
    assertInvariants(out, TOTAL);
    // Starts are forced non-decreasing and clamped into [0, total].
    expect(out.map((s) => s.start)).toEqual([0, 15, 38]);
    expect(out.map((s) => s.end)).toEqual([15, 38, 60]);
  });

  it('pins the first slide to 0 and the last to total', () => {
    const out = normalizeTimeline([mk(9, 12), mk(12, 30)], 40);
    expect(out[0].start).toBe(0);
    expect(out[1].end).toBe(40);
  });
});

describe('setSlideEnd — the manual transition timestamp', () => {
  it('moves the boundary between a slide and the next', () => {
    const out = setSlideEnd(deck(), 0, 26, TOTAL);
    expect(out[0].end).toBe(26);
    expect(out[1].start).toBe(26);
    expect(out[0].duration).toBe(26);
    expect(out[1].duration).toBe(14);
    assertInvariants(out, TOTAL);
  });

  it('clamps within the two neighbours (keeps both on screen)', () => {
    // Too far right → capped at next slide's end minus the minimum.
    const right = setSlideEnd(deck(), 0, 999, TOTAL);
    expect(right[0].end).toBeCloseTo(40 - MIN_MANUAL_SLIDE_SECONDS, 6);
    // Too far left → floored at this slide's start plus the minimum.
    const left = setSlideEnd(deck(), 0, -5, TOTAL);
    expect(left[0].end).toBeCloseTo(MIN_MANUAL_SLIDE_SECONDS, 6);
  });

  it('is a no-op on the last slide (its end is the deck total)', () => {
    const out = setSlideEnd(deck(), 2, 50, TOTAL);
    expect(out).toEqual(deck());
  });

  it('drives the exact switch time for BOTH preview and export', () => {
    // The reported bug, expressed as a test: make slide 0 hand over at 0:26.
    const out = setSlideEnd(deck(), 0, 26, TOTAL);

    // Preview (DeckStage → activeSlideAt): slide 0 up to 26, slide 1 from 26.
    expect(activeSlideAt(out, 25.999)).toBe(0);
    expect(activeSlideAt(out, 26)).toBe(1);

    // Export (slideVideoFast → planFrames): the first frame at/after 26s belongs
    // to slide 1 (its window starts exactly at 26), and everything before is 0.
    const plan = planFrames(out, 8);
    const firstAt26 = plan.find(([t]) => t >= 26 - 1e-9);
    expect(firstAt26?.[0]).toBeCloseTo(26, 6);
    expect(plan.filter(([t]) => t < 26 - 1e-9).every(([t]) => activeSlideAt(out, t) === 0)).toBe(true);
    expect(activeSlideAt(out, firstAt26![0])).toBe(1);
  });
});

describe('addSlideAfter — manual slide insertion', () => {
  it('inserts a blank silent slide splitting the host window', () => {
    const { slides: out, newIndex } = addSlideAfter(deck(), 0, TOTAL);
    expect(out).toHaveLength(4);
    expect(newIndex).toBe(1);
    // Host [0,20] split at its midpoint; the new slide takes the second half.
    expect(out[0].end).toBe(10);
    expect(out[1].start).toBe(10);
    expect(out[1].end).toBe(20);
    // The inserted slide is blank + silent (no narration of its own).
    expect(out[1].narrated).toBe(false);
    expect(out[1].bullets).toEqual([]);
    expect(out[1].segmentIndices).toEqual([]);
    expect(out[1].title).toBe('New slide');
    assertInvariants(out, TOTAL);
  });

  it('can add after the last slide, keeping end === total', () => {
    const { slides: out, newIndex } = addSlideAfter(deck(), 2, TOTAL);
    expect(out).toHaveLength(4);
    expect(newIndex).toBe(3);
    expect(out[3].end).toBe(TOTAL);
    assertInvariants(out, TOTAL);
  });
});

describe('removeSlide — manual slide deletion', () => {
  it('absorbs a middle slide into the previous one', () => {
    const out = removeSlide(deck(), 1, TOTAL);
    expect(out).toHaveLength(2);
    expect(out[0].start).toBe(0);
    expect(out[0].end).toBe(40); // slide 0 stretched over removed [20,40]
    expect(out[1].start).toBe(40);
    assertInvariants(out, TOTAL);
  });

  it('reclaims the head when the first slide is removed', () => {
    const out = removeSlide(deck(), 0, TOTAL);
    expect(out).toHaveLength(2);
    expect(out[0].start).toBe(0); // old slide 1 pinned back to 0
    expect(out[0].end).toBe(40);
    assertInvariants(out, TOTAL);
  });

  it('never removes the last remaining slide', () => {
    const one = [mk(0, 60)];
    expect(removeSlide(one, 0, TOTAL)).toEqual(one);
  });
});

describe('export plan stays valid after any edit', () => {
  it('planFrames tiles [0,total] with no gaps or overlaps', () => {
    const edited = addSlideAfter(setSlideEnd(deck(), 0, 26, TOTAL), 2, TOTAL).slides;
    const plan = planFrames(edited, 8);
    // Each frame's [t, d] abuts the next; the run ends at total.
    for (let i = 0; i < plan.length - 1; i++) {
      expect(plan[i][0] + plan[i][1]).toBeCloseTo(plan[i + 1][0], 4);
    }
    const [lastT, lastD] = plan[plan.length - 1];
    expect(lastT + lastD).toBeCloseTo(TOTAL, 2);
    expect(plan[0][0]).toBe(0);
    // Frame step is 1/FPS for animated frames (sanity on the shared constant).
    expect(plan[1][0]).toBeCloseTo(1 / FPS, 6);
  });
});

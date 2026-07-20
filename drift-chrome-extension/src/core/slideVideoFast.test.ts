import { describe, it, expect } from 'vitest';
import { planFrames, animatedFrameCount } from './slideVideoFast';
import { FPS } from './slideRender';

/** The frame plan becomes the MP4's sample table: each entry is one encoded frame
 *  with an explicit duration. Gaps, overlaps or non-monotonic timestamps there
 *  produce a file that plays wrong (or not at all), and you would only find out
 *  after a long encode — so the arithmetic is pinned here instead. */

const slides = (spans: [number, number][]) => spans.map(([start, end]) => ({ start, end }));

/** Every plan must tile its deck exactly. */
function expectTiles(plan: [number, number][], from: number, to: number) {
  expect(plan.length).toBeGreaterThan(0);
  expect(plan[0][0]).toBeCloseTo(from, 6);
  for (let i = 1; i < plan.length; i++) {
    // Frame i starts exactly where frame i-1 ended: no gap, no overlap.
    expect(plan[i][0]).toBeCloseTo(plan[i - 1][0] + plan[i - 1][1], 6);
  }
  const last = plan[plan.length - 1];
  expect(last[0] + last[1]).toBeCloseTo(to, 6);
}

describe('animatedFrameCount', () => {
  it('grows with the stagger setting', () => {
    expect(animatedFrameCount(0)).toBeGreaterThan(0);
    expect(animatedFrameCount(20)).toBeGreaterThan(animatedFrameCount(0));
  });

  it('treats a negative stagger as zero', () => {
    expect(animatedFrameCount(-5)).toBe(animatedFrameCount(0));
  });
});

describe('planFrames — timeline integrity', () => {
  it('tiles a single slide with no gaps or overlaps', () => {
    const plan = planFrames(slides([[0, 10]]), 8);
    expectTiles(plan, 0, 10);
  });

  it('tiles a multi-slide deck end to end', () => {
    const plan = planFrames(slides([[0, 4], [4, 9], [9, 21]]), 8);
    expectTiles(plan, 0, 21);
  });

  it('keeps timestamps strictly increasing', () => {
    const plan = planFrames(slides([[0, 6], [6, 30]]), 8);
    for (let i = 1; i < plan.length; i++) expect(plan[i][0]).toBeGreaterThan(plan[i - 1][0]);
  });

  it('gives every frame a positive duration', () => {
    const plan = planFrames(slides([[0, 3], [3, 40]]), 12);
    for (const [, d] of plan) expect(d).toBeGreaterThan(0);
  });

  it('durations sum to the deck length', () => {
    const plan = planFrames(slides([[0, 7], [7, 19.5]]), 8);
    const sum = plan.reduce((n, [, d]) => n + d, 0);
    expect(sum).toBeCloseTo(19.5, 6);
  });

  it('skips zero-length slides without breaking the tiling', () => {
    // A silent slide squeezed to nothing must not emit a zero-duration sample.
    const plan = planFrames(slides([[0, 5], [5, 5], [5, 12]]), 8);
    expectTiles(plan, 0, 12);
    for (const [, d] of plan) expect(d).toBeGreaterThan(0);
  });

  it('returns [] for an empty deck', () => {
    expect(planFrames([], 8)).toEqual([]);
  });
});

describe('planFrames — the held-frame optimisation', () => {
  it('emits far fewer frames than 30fps for a long static slide', () => {
    const oneMinute = planFrames(slides([[0, 60]]), 8);
    const naive = 60 * FPS; // 1800
    expect(oneMinute.length).toBeLessThan(naive / 4);
    // …while still covering the whole minute.
    expectTiles(oneMinute, 0, 60);
  });

  it('holds the static remainder in exactly ONE frame', () => {
    const plan = planFrames(slides([[0, 60]]), 8);
    const held = plan[plan.length - 1];
    // The final sample carries the long tail.
    expect(held[1]).toBeGreaterThan(1);
    // Everything before it is a normal 1/30s animation frame.
    for (let i = 0; i < plan.length - 1; i++) expect(plan[i][1]).toBeCloseTo(1 / FPS, 6);
  });

  it('does not hold anything when the slide is shorter than its entrance', () => {
    const plan = planFrames(slides([[0, 1]]), 8);
    expect(plan.length).toBe(Math.round(1 * FPS));
    expectTiles(plan, 0, 1);
  });

  it('animates longer when the stagger is larger', () => {
    const calm = planFrames(slides([[0, 60]]), 0).length;
    const busy = planFrames(slides([[0, 60]]), 20).length;
    expect(busy).toBeGreaterThan(calm);
  });

  it('smooth mode renders every frame at the full rate', () => {
    const plan = planFrames(slides([[0, 20]]), 8, true);
    expect(plan.length).toBe(20 * FPS);
    expectTiles(plan, 0, 20);
  });

  it('smooth mode costs far more frames than the default', () => {
    const deck = slides([[0, 120]]);
    expect(planFrames(deck, 8, true).length).toBeGreaterThan(planFrames(deck, 8, false).length * 5);
  });
});

describe('planFrames — frames land inside their own slide', () => {
  it('never places a frame outside the slide it belongs to', () => {
    const deck = slides([[0, 4], [4, 30], [30, 33]]);
    const plan = planFrames(deck, 8);
    for (const [t] of plan) {
      const owner = deck.find((s) => t >= s.start && t < s.end);
      expect(owner, `frame at ${t} had no owning slide`).toBeDefined();
    }
  });

  it('scales to a long deck without drifting', () => {
    // 200 slides × 30s — the size at which floating-point accumulation would show.
    const deck = slides(Array.from({ length: 200 }, (_, i) => [i * 30, (i + 1) * 30] as [number, number]));
    const plan = planFrames(deck, 8);
    expectTiles(plan, 0, 200 * 30);
  });
});

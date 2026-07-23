import { describe, it, expect } from 'vitest';
import { planFrames, animatedFrameCount, resolveSlideHints } from './slideVideoFast';
import { FPS } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';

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

describe('planFrames — follows the narration cues', () => {
  /** A slide carrying element cues at the given absolute deck times. */
  const withCues = (start: number, end: number, at: Record<string, number>) => ({
    start,
    end,
    cues: { at, cues: [], mode: 'anchored' as const },
  });

  /** Is any frame drawn at or just after `t` (within one animation frame)? — i.e.
   *  will the element cued at `t` be captured instead of frozen out. */
  const rendersNear = (plan: [number, number][], t: number) =>
    plan.some(([ts]) => ts >= t - 1 / FPS && ts <= t + 1 / FPS);

  it('renders a full-rate frame at a bullet cue long past the entrance', () => {
    // The regression: a 60s slide whose bullets are spoken at 15s and 30s. The
    // old planner held ONE frame at ~2.5s, so both bullets were missing from the
    // export. Each cue must now get a frame.
    const deck = [withCues(0, 60, { title: 0, 'bullet:0': 15, 'bullet:1': 30 })];
    const plan = planFrames(deck, 8);
    expect(rendersNear(plan, 15)).toBe(true);
    expect(rendersNear(plan, 30)).toBe(true);
    expectTiles(plan, 0, 60);
  });

  it('still collapses the static stretches between cues', () => {
    // Correctness must not cost the optimisation: a mostly-static minute with two
    // late cues is still far cheaper than 30fps throughout.
    const deck = [withCues(0, 60, { 'bullet:0': 20, 'bullet:1': 40 })];
    const plan = planFrames(deck, 8);
    expect(plan.length).toBeLessThan((60 * FPS) / 3);
  });

  it('ignores cues when the slide does not reveal on narration', () => {
    // revealMode 'instant'/'stagger' → the renderer never reads the cues, so the
    // planner must not either, or it burns full-rate frames on nothing.
    const deck = [withCues(0, 60, { 'bullet:0': 20, 'bullet:1': 40 })];
    const staggered = planFrames(deck, 8, false, [{ narrationCues: false, fullRate: false }]);
    const narrated = planFrames(deck, 8, false, [{ narrationCues: true, fullRate: false }]);
    expect(staggered.length).toBeLessThan(narrated.length);
    expectTiles(staggered, 0, 60);
  });

  it('renders an animated-colour-effect slide at full rate', () => {
    const deck = [withCues(0, 20, { title: 0 })];
    const plan = planFrames(deck, 8, false, [{ narrationCues: true, fullRate: true }]);
    expect(plan.length).toBe(20 * FPS);
    expectTiles(plan, 0, 20);
  });

  it('keeps tiling exact across many slides with overlapping cue windows', () => {
    const deck = [
      withCues(0, 10, { 'bullet:0': 3, 'bullet:1': 3.5 }), // windows overlap → merge
      withCues(10, 25, { 'bullet:0': 12, 'bullet:1': 22 }),
    ];
    const plan = planFrames(deck, 8);
    expectTiles(plan, 0, 25);
    for (const [, d] of plan) expect(d).toBeGreaterThan(0);
  });
});

describe('resolveSlideHints — mirrors what the renderer will animate', () => {
  const withOverrides = (overrides: Record<string, unknown>) => [{ overrides }];

  it('defaults to narration cues + no full-rate on a plain deck', () => {
    const [h] = resolveSlideHints([{ overrides: {} }], DEFAULT_THEME);
    expect(h.narrationCues).toBe(true);
    expect(h.fullRate).toBe(false);
  });

  it('honours a per-slide reveal-mode override over the deck', () => {
    const theme = { ...DEFAULT_THEME, revealMode: 'narration' as const };
    expect(resolveSlideHints(withOverrides({ revealMode: 'instant' }), theme)[0].narrationCues).toBe(false);
    expect(resolveSlideHints(withOverrides({ revealMode: 'stagger' }), theme)[0].narrationCues).toBe(false);
    expect(resolveSlideHints(withOverrides({ revealMode: 'narration' }), theme)[0].narrationCues).toBe(true);
  });

  it('flags an animated colour effect as full-rate (deck-level or per-slide)', () => {
    expect(resolveSlideHints([{ overrides: {} }], { ...DEFAULT_THEME, colorEffectId: 'aurora' })[0].fullRate).toBe(true);
    expect(resolveSlideHints([{ overrides: {} }], { ...DEFAULT_THEME, colorEffectId: 'none' })[0].fullRate).toBe(false);
    // A per-slide override wins over a static deck effect.
    expect(resolveSlideHints(withOverrides({ colorEffectId: 'drift' }), { ...DEFAULT_THEME, colorEffectId: 'none' })[0].fullRate).toBe(true);
  });

  it('flags a slide holding an ANIMATED image as full-rate (so the GIF never freezes in export)', () => {
    const slide = { overrides: {}, images: [{ id: 'g1', src: 'data:image/gif;base64,AA', x: 0, y: 0, w: 0.5, h: 0.5, aspect: 1 }] };
    const staticTheme = { ...DEFAULT_THEME, colorEffectId: 'none' as const };
    // Decoded as ANIMATED → full-rate.
    const animatedMap = new Map([['g1', { animated: true, frames: [], totalMs: 100, width: 1, height: 1 }]]) as never;
    expect(resolveSlideHints([slide], staticTheme, animatedMap)[0].fullRate).toBe(true);
    // Decoded as a STILL (or a GIF the decoder found single-frame) → not full-rate.
    const stillMap = new Map([['g1', { animated: false, source: {} as CanvasImageSource, width: 1, height: 1 }]]) as never;
    expect(resolveSlideHints([slide], staticTheme, stillMap)[0].fullRate).toBe(false);
    // No decode map yet (still loading) → not full-rate; the entrance + cue
    // windows still render, and it upgrades once decoded on the next plan.
    expect(resolveSlideHints([slide], staticTheme)[0].fullRate).toBe(false);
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

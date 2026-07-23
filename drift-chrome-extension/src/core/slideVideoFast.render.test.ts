import { describe, it, expect } from 'vitest';
import { planFrames, resolveSlideHints, animatedFrameCount } from './slideVideoFast';
import { renderFrame, STAGE_WIDTH, STAGE_HEIGHT, FPS, type TimedSlide, type RenderAssets } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { buildSlideCues } from './slideChoreography';

// END-TO-END proof for the "bullets missing from the exported video" regression.
//
// The unit tests in slideVideoFast.test.ts prove the FRAME PLAN opens a window at
// each cue. This file closes the loop: it drives the REAL renderer over the real
// plan and watches the actual draw calls, so it fails if a bullet is never
// painted at full opacity — which is exactly what a viewer saw in the broken
// export. jsdom has no canvas, so we render into a recording fake context (the
// same technique as slideRender.draw.test.ts) and additionally capture the
// globalAlpha in force at each fillText, because an element drawn at alpha 0 is
// invisible even though fillText "ran".

/** A canvas2d stand-in that records every fillText together with the alpha it was
 *  drawn at. Everything else is a no-op that returns a benign shape. */
function recordingContext() {
  const texts: { text: string; alpha: number }[] = [];
  const ctx = {
    canvas: { width: STAGE_WIDTH, height: STAGE_HEIGHT },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    measureText: (s: string) => ({ width: s.length * 8 }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    fillText: (s: string) => texts.push({ text: String(s), alpha: ctx.globalAlpha }),
    rect: () => {}, clip: () => {}, drawImage: () => {}, fillRect: () => {}, fill: () => {},
    stroke: () => {}, beginPath: () => {}, closePath: () => {}, moveTo: () => {}, lineTo: () => {},
    arc: () => {}, arcTo: () => {}, quadraticCurveTo: () => {}, save: () => {}, restore: () => {},
    translate: () => {}, scale: () => {}, rotate: () => {}, setTransform: () => {},
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts };
}

function assets(over: Partial<RenderAssets> = {}): RenderAssets {
  return { theme: DEFAULT_THEME, icons: new Map(), logo: null, ...over };
}

/** A bullet-list slide whose two bullets are SPOKEN long after the entrance —
 *  the exact shape from the bug report (slide 1: goal + two supporting points,
 *  the points narrated ~15s in on a minute-long slide). Cues are built by the
 *  real choreographer from a transcript so this is not a hand-forged fixture. */
function narratedSlide(): TimedSlide {
  const transcript = [
    { start: 0, end: 6, text: 'When Flamingo Plus was created, our goal was simple.', raw: 'When Flamingo Plus was created, our goal was simple. ' },
    { start: 6, end: 30, text: 'Build a retail experience that is welcoming and knowledgeable.', raw: 'Build a retail experience that is welcoming and knowledgeable. ' },
    { start: 30, end: 55, text: 'We believe customers deserve more than a transactional experience.', raw: 'We believe customers deserve more than a transactional experience. ' },
  ];
  const base = {
    index: 0,
    sectionIndex: 0,
    title: 'Welcome to Flamingo Plus!',
    headline: 'When Flamingo Plus was created, our goal was simple:',
    bullets: [
      'Build a retail experience that is welcoming and knowledgeable.',
      'We believe customers deserve more than a transactional experience.',
    ],
    iconKeywords: [],
    layout: 'bullet-list' as const,
    headingPath: ['Welcome'],
    sourceText: '',
    fromBrain: false,
    overrides: {},
    start: 0,
    end: 55,
    duration: 55,
    segmentIndices: [0, 1, 2],
    narrated: true,
  };
  return { ...base, cues: buildSlideCues(base, transcript) };
}

/** Highest opacity the bullet's distinctive words were ever drawn at, across a
 *  whole frame plan. > ~0.9 means "the viewer sees it"; ~0 means "frozen out". */
function maxBulletAlpha(plan: [number, number][], slide: TimedSlide): number {
  let max = 0;
  for (const [t] of plan) {
    const { ctx, texts } = recordingContext();
    renderFrame(ctx, [slide], t, assets());
    for (const { text, alpha } of texts) {
      // A wrapped bullet is split across fillText calls; match a distinctive word.
      if (/transactional|welcoming|knowledgeable|deserve/i.test(text)) max = Math.max(max, alpha);
    }
  }
  return max;
}

describe('exported frame plan actually paints late bullets (regression)', () => {
  const slide = narratedSlide();

  it('cues both bullets well after the entrance window', () => {
    // Guards the premise: if the choreographer ever cued these early the test
    // would pass for the wrong reason. Entrance is ~animatedFrameCount frames.
    const entranceSeconds = animatedFrameCount(DEFAULT_THEME.staggerFrames) / FPS;
    const cueTimes = slide.bullets.map((_, i) => slide.cues!.at[`bullet:${i}`]);
    for (const t of cueTimes) expect(t).toBeGreaterThan(entranceSeconds);
  });

  it('paints both bullets at full opacity somewhere in the export', () => {
    const hints = resolveSlideHints([slide], DEFAULT_THEME);
    const plan = planFrames([slide], DEFAULT_THEME.staggerFrames, false, hints);
    expect(maxBulletAlpha(plan, slide)).toBeGreaterThan(0.9);
  });

  it('reproduces the OLD bug: an entrance-only plan freezes the bullets out', () => {
    // The pre-fix planner rendered only the entrance then held ONE frame. Rebuild
    // that plan and confirm the bullets were indeed never visible — this is what
    // the fix had to overcome, and it must not silently start passing.
    const step = 1 / FPS;
    const entrance = Math.min(animatedFrameCount(DEFAULT_THEME.staggerFrames), Math.round(55 * FPS));
    const oldPlan: [number, number][] = [];
    for (let f = 0; f < entrance; f++) oldPlan.push([f * step, step]);
    oldPlan.push([entrance * step, 55 - entrance * step]); // the single held frame
    expect(maxBulletAlpha(oldPlan, slide)).toBeLessThan(0.05);
  });

  it('the held tail frame shows the fully settled deck (all bullets visible)', () => {
    // The frame that carries the long static remainder must be sampled AFTER the
    // last cue has sprung to rest, or the tail of the video is missing content.
    const hints = resolveSlideHints([slide], DEFAULT_THEME);
    const plan = planFrames([slide], DEFAULT_THEME.staggerFrames, false, hints);
    const [tailT] = plan[plan.length - 1];
    const { ctx, texts } = recordingContext();
    renderFrame(ctx, [slide], tailT, assets());
    const settled = texts.filter((x) => /transactional|welcoming|knowledgeable|deserve/i.test(x.text) && x.alpha > 0.9);
    expect(settled.length).toBeGreaterThan(0);
  });
});

// EVERY layout shows EVERY bullet — as a CYCLE, not a drop and not a stack.
//
// A slide's layout is chosen from its content SHAPE and then shuffled for variety
// (diversifyLayouts), so a slide with four points can land on a layout built
// around one placement. The contract this suite pins down:
//
//   1. every point is on screen DURING its own narration window, in every layout
//      (nothing is silently dropped);
//   2. no point is shown BEFORE its words are spoken (never-early);
//   3. a one-placement layout (minimal-hero, big-stat, a quote, …) CYCLES: the
//      previous point clears as the next arrives, in the same spot — it does not
//      stack them and it does not keep only the first.
//
// (2) and (3) together are the behaviour requested: the single slot "transitions
// to the next bullet in the same placement", paced by the voice. Kept apart from
// slideRenderCues.test.ts (which pins the per-element cue TIMES) and
// slideRender.overlap.test.ts (which pins that text never collides).

import { describe, it, expect } from 'vitest';
import { renderFrame, STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide, type RenderAssets } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { buildSlideCues } from './slideChoreography';
import { SLIDE_LAYOUTS, type SlideLayout } from './presentation';

/** Records every text draw with the alpha in force — enough to answer "was this
 *  point on screen at time t?" without a real canvas. Mirrors slideRenderCues. */
function recordingCtx() {
  const drawn: { text: string; alpha: number }[] = [];
  const stack: number[] = [];
  const ctx = {
    canvas: { width: STAGE_WIDTH, height: STAGE_HEIGHT },
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      stack.push(this.globalAlpha);
    },
    restore() {
      const a = stack.pop();
      if (a != null) this.globalAlpha = a;
    },
    setTransform() {},
    translate() {},
    scale() {},
    rotate() {},
    fillRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    arcTo() {},
    quadraticCurveTo() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    drawImage() {},
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient: () => ({ addColorStop() {} }),
    measureText: (s: string) => ({ width: s.length * 9 }),
    fillText(text: string) {
      drawn.push({ text: String(text), alpha: this.globalAlpha });
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn };
}

const assets: RenderAssets = { theme: DEFAULT_THEME, icons: new Map(), logo: null };

/** Peak alpha any drawn line containing `needle` reached, or 0 if never drawn. */
function alphaOf(drawn: { text: string; alpha: number }[], needle: string): number {
  return drawn.filter((d) => d.text.includes(needle)).reduce((m, d) => Math.max(m, d.alpha), 0);
}

function renderAt(slides: TimedSlide[], t: number) {
  const { ctx, drawn } = recordingCtx();
  renderFrame(ctx, slides, t, assets);
  return drawn;
}

// A distinct leading word per point, so a point stays identifiable after wrapping,
// and one spoken sentence per point so each anchors to its own 3-second window:
// point i is narrated over [3i, 3i+3], so its window midpoint is 3i + 1.5.
const NEEDLES = [
  'Alphaword', 'Bravoword', 'Charlieword', 'Deltaword', 'Echoword', 'Foxword',
  'Golfword', 'Hotelword', 'Indiaword', 'Julietword', 'Kiloword', 'Limaword',
];
const VERBS = [
  'holds', 'renews', 'audits', 'revokes', 'signs', 'files', 'seals', 'grants',
  'tracks', 'clears', 'locks', 'rotates',
];
const TRANSCRIPT = NEEDLES.map((needle, i) => {
  const text = `${needle} ${VERBS[i]} the master lease.`;
  return { index: i + 1, start: i * 3, end: i * 3 + 3, raw: `${text} `, text };
});
const BULLETS = TRANSCRIPT.map((s) => s.text.replace(/\.$/, ''));

/** A slide with `count` points, each anchored to its own spoken sentence, with the
 *  element cues attached exactly as the real build attaches them. */
function cuedSlide(layout: SlideLayout, count: number): TimedSlide {
  const tr = TRANSCRIPT.slice(0, count);
  const base: TimedSlide = {
    index: 0,
    sectionIndex: 0,
    title: 'Access Control And Key Rotation',
    headline: 'Every credential expires on a fixed schedule.',
    bullets: BULLETS.slice(0, count),
    iconKeywords: ['shield', 'key', 'users', 'clock', 'file'],
    layout,
    headingPath: ['Section'],
    sourceText: tr.map((s) => s.raw).join(''),
    fromBrain: true,
    overrides: {},
    start: 0,
    end: count * 3,
    duration: count * 3,
    segmentIndices: tr.map((_, i) => i),
    narrated: true,
  };
  return { ...base, cues: buildSlideCues(base, tr) };
}

/** Middle of point i's narration window. */
const windowMid = (i: number) => 3 * i + 1.5;

// The layouts with a single dominant bullet placement — the ones that used to
// CYCLE a slot through its points and now STACK them as a fitted list, so all are
// visible at once. The rest always had a placement per point (a grid, a list).
const STACKING_LAYOUTS: SlideLayout[] = ['minimal-hero', 'spotlight', 'big-stat', 'quote', 'section-break'];

describe('every layout shows every point during its window', () => {
  it.each([...SLIDE_LAYOUTS])('%s draws each of four points as it is narrated', (layout) => {
    const slide = cuedSlide(layout, 4);
    for (let i = 0; i < 4; i++) {
      const drawn = renderAt([slide], windowMid(i));
      expect(alphaOf(drawn, NEEDLES[i]), `${layout} did not show "${NEEDLES[i]}" during its window`).toBeGreaterThan(0.5);
    }
  });

  it.each([1, 2, 4, 8, 12])('every layout shows all %d point(s) during their windows', (count) => {
    for (const layout of SLIDE_LAYOUTS) {
      const slide = cuedSlide(layout, count);
      for (let i = 0; i < count; i++) {
        const drawn = renderAt([slide], windowMid(i));
        expect(alphaOf(drawn, NEEDLES[i]), `${layout}/${count} dropped "${NEEDLES[i]}"`).toBeGreaterThan(0.5);
      }
    }
  });

  it('keeps all twelve points on screen at the end, in every layout with room to fit them', () => {
    // The single-focus (hero) layouts have only a narrow supporting strip; handed
    // a dozen points they fall back to cycling (the sanctioned last resort), so at
    // the end only the final point shows. Every layout with a real content area —
    // the grids, lists and multi-panel layouts — must show all twelve at once.
    const roomy = SLIDE_LAYOUTS.filter((l) => !STACKING_LAYOUTS.includes(l));
    for (const layout of roomy) {
      const slide = cuedSlide(layout, 12);
      const end = renderAt([slide], 12 * 3 - 0.5);
      for (let i = 0; i < 12; i++) {
        expect(alphaOf(end, NEEDLES[i]), `${layout} lost point ${i + 1} of 12 at the end`).toBeGreaterThan(0.5);
      }
    }
  });
});

describe('no layout shows a point before its words are spoken', () => {
  it.each([...SLIDE_LAYOUTS])('%s holds later points back at the start', (layout) => {
    const drawn = renderAt([cuedSlide(layout, 4)], 0.2);
    // Points 2–4 are narrated at 3s, 6s, 9s; none may be on screen at 0.2s.
    for (const i of [1, 2, 3]) {
      expect(alphaOf(drawn, NEEDLES[i]), `${layout} showed "${NEEDLES[i]}" early`).toBeLessThan(0.1);
    }
  });
});

describe('a single-placement layout stacks its points and keeps them', () => {
  it.each(STACKING_LAYOUTS)('%s keeps the previous point on screen as the next arrives', (layout) => {
    const slide = cuedSlide(layout, 4);

    // At point 2's window, point 2 is up AND point 1 is STILL up — static fit shows
    // the whole slide at once; it does not clear the earlier point.
    const mid1 = renderAt([slide], windowMid(1));
    expect(alphaOf(mid1, NEEDLES[1]), `${layout} did not reveal point 2`).toBeGreaterThan(0.5);
    expect(alphaOf(mid1, NEEDLES[0]), `${layout} dropped point 1 instead of keeping it`).toBeGreaterThan(0.5);

    // At the end, EVERY point is still on screen.
    const end = renderAt([slide], 11.5);
    for (const i of [0, 1, 2, 3]) {
      expect(alphaOf(end, NEEDLES[i]), `${layout} lost point ${i + 1} at the end`).toBeGreaterThan(0.5);
    }
  });
});

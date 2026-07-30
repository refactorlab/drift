// Does the CUE actually drive what gets painted?
//
// slideChoreography.test.ts proves the cue TIMES are right; this proves the
// renderer obeys them. The two are deliberately separate: the timing maths is
// pure arithmetic, while this needs a canvas, and mixing them would make the
// arithmetic tests need a DOM.
//
// The fake context records the alpha in force at every text draw, which is all
// that is needed to answer "was bullet 2 on screen at t=3?" without pixels.

import { describe, it, expect } from 'vitest';
import { renderFrame, type TimedSlide, type RenderAssets } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { buildSlideCues } from './slideChoreography';

/** Records every text draw with the alpha that was in force. */
function recordingCtx() {
  const drawn: { text: string; alpha: number }[] = [];
  const stack: number[] = [];
  const ctx = {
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
    fillRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    arcTo() {},
    rect() {},
    // The 'reveal' family (wipe-right, iris, blinds) clips instead of
    // transforming — without these the fake would throw rather than record.
    clip() {},
    fill() {},
    stroke() {},
    drawImage() {},
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient: () => ({ addColorStop() {} }),
    measureText: (s: string) => ({ width: s.length * 9 }),
    fillText(text: string) {
      drawn.push({ text, alpha: this.globalAlpha });
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn };
}

const assets: RenderAssets = { theme: DEFAULT_THEME, icons: new Map(), logo: null };

/** Peak alpha any line containing `needle` was drawn at, or 0 if never drawn. */
function alphaOf(drawn: { text: string; alpha: number }[], needle: string): number {
  return drawn.filter((d) => d.text.includes(needle)).reduce((m, d) => Math.max(m, d.alpha), 0);
}

function renderAt(slides: TimedSlide[], t: number, theme = DEFAULT_THEME) {
  const { ctx, drawn } = recordingCtx();
  renderFrame(ctx, slides, t, { ...assets, theme });
  return drawn;
}

const transcript = [
  { index: 1, start: 0, end: 4, raw: 'Alpha holds the lease. ', text: 'Alpha holds the lease.' },
  { index: 2, start: 4, end: 8, raw: 'Bravo renews the lease. ', text: 'Bravo renews the lease.' },
  { index: 3, start: 8, end: 12, raw: 'Charlie drops the lease.', text: 'Charlie drops the lease.' },
];

function deck(): TimedSlide[] {
  const base = {
    index: 0,
    sectionIndex: 0,
    title: 'Leases',
    headline: 'How the lease moves',
    bullets: ['Alpha holds the lease', 'Bravo renews the lease', 'Charlie drops the lease'],
    iconKeywords: ['lease'],
    layout: 'feature-grid' as const,
    headingPath: [],
    sourceText: transcript.map((s) => s.raw).join(''),
    fromBrain: false,
    overrides: {},
    start: 0,
    end: 12,
    duration: 12,
    segmentIndices: [0, 1, 2],
    narrated: true,
  };
  return [{ ...base, cues: buildSlideCues(base, transcript) }];
}

describe('renderFrame — narration cues', () => {
  it('holds a bullet back until its own words are spoken', () => {
    const slides = deck();
    const early = renderAt(slides, 0.2);
    // Bullets 2 and 3 are anchored at ~4s and ~8s, so at 0.2s neither is on screen.
    expect(alphaOf(early, 'Bravo')).toBeLessThan(0.05);
    expect(alphaOf(early, 'Charlie')).toBeLessThan(0.05);
  });

  it('gives the header its beat before the FIRST point lands', () => {
    // Bullet 1's words open the narration, so it anchors at the slide's own start —
    // and drawing it there put the title, the headline, the rule and the first point
    // on one frame, which reads as the slide arriving rather than as choreography.
    // The header's beat is a floor on the points; see slideChoreography.HEADER_BEAT.
    const slides = deck();
    const entrance = renderAt(slides, 0.15);
    expect(alphaOf(entrance, 'Leases')).toBeGreaterThan(0.1);
    expect(alphaOf(entrance, 'Alpha')).toBeLessThan(0.05);
    // …and it is a beat, not a delay: the point is on screen a moment later.
    expect(alphaOf(renderAt(slides, 1.2), 'Alpha')).toBeGreaterThan(0.5);
  });

  it('reveals each bullet as the narration reaches it', () => {
    const slides = deck();
    const mid = renderAt(slides, 5);
    expect(alphaOf(mid, 'Alpha')).toBeGreaterThan(0.5);
    expect(alphaOf(mid, 'Bravo')).toBeGreaterThan(0.5);
    expect(alphaOf(mid, 'Charlie')).toBeLessThan(0.05);
  });

  it('has the whole slide settled by the end', () => {
    const late = renderAt(deck(), 11.5);
    for (const name of ['Alpha', 'Bravo', 'Charlie', 'Leases']) {
      expect(alphaOf(late, name)).toBeGreaterThan(0.9);
    }
  });

  it('is deterministic — the same time always paints the same alphas', () => {
    const slides = deck();
    expect(renderAt(slides, 5.3)).toEqual(renderAt(slides, 5.3));
  });
});

describe('renderFrame — reveal modes', () => {
  it("'instant' puts everything on screen with the slide", () => {
    const drawn = renderAt(deck(), 0.6, { ...DEFAULT_THEME, revealMode: 'instant' });
    expect(alphaOf(drawn, 'Charlie')).toBeGreaterThan(0.5);
  });

  it("'stagger' ignores the cues and uses the fixed frame rhythm", () => {
    const theme = { ...DEFAULT_THEME, revealMode: 'stagger' as const, staggerFrames: 4 };
    // At 1.5s (45 frames) the third bullet's stagger offset has long elapsed, even
    // though its NARRATION does not start until 8s — which is the whole claim of this
    // mode. The offset counts the header's steps too (a title and a headline here, so
    // the points start at step 2): see slideRender.staggerOrdinal, which exists
    // because half the layouts used to pass 0 for their first point and land it on
    // the slide's own entrance spring.
    expect(alphaOf(renderAt(deck(), 1.5, theme), 'Charlie')).toBeGreaterThan(0.5);
  });

  it("'stagger' still gives the header its beat before the first point", () => {
    // The no-narration twin of the ENTRANCE_BEAT rule: with no clock to follow there
    // is still an order to respect, and the first point is not part of the entrance.
    const theme = { ...DEFAULT_THEME, revealMode: 'stagger' as const, staggerFrames: 8 };
    const entrance = renderAt(deck(), 0.1, theme);
    expect(alphaOf(entrance, 'Leases')).toBeGreaterThan(0.1);
    expect(alphaOf(entrance, 'Alpha')).toBeLessThan(0.05);
  });

  it('renders a cue-less slide EXACTLY as it did before choreography existed', () => {
    const [slide] = deck();
    const { cues: _drop, ...uncued } = slide;
    // The contract for a deck built by an older version, or hand-authored in a
    // test: identical to explicitly asking for the old fixed-rhythm behaviour.
    for (const t of [0.2, 0.6, 2, 11.5]) {
      expect(renderAt([uncued], t)).toEqual(renderAt([slide], t, { ...DEFAULT_THEME, revealMode: 'stagger' }));
    }
  });
});

describe('renderFrame — a silent title card', () => {
  it('still draws its content despite owning no narration', () => {
    const base: TimedSlide = {
      index: 0,
      sectionIndex: 0,
      title: 'Section Two',
      headline: 'Rollout',
      bullets: ['Kickoff'],
      iconKeywords: ['flag'],
      layout: 'minimal-hero',
      headingPath: [],
      sourceText: '## Section Two',
      fromBrain: false,
      overrides: {},
      start: 0,
      end: 2,
      duration: 2,
      segmentIndices: [],
      narrated: false,
    };
    const slide = { ...base, cues: buildSlideCues(base, transcript) };
    const drawn = renderAt([slide], 1.5);
    expect(alphaOf(drawn, 'Section Two')).toBeGreaterThan(0.5);
    expect(alphaOf(drawn, 'Kickoff')).toBeGreaterThan(0.5);
  });
});

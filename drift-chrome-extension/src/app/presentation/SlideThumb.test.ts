import { describe, it, expect } from 'vitest';
import { settledThumbFrame } from './SlideThumb';
import { renderFrame, FPS, STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide, type RenderAssets } from '../../core/slideRender';
import { DEFAULT_THEME } from '../../core/slideTheme';

// The design modal's preview and every swatch in it are a SlideThumb — the slide
// rendered in isolation at a settled timestamp. It rebases the slide to start:0 so
// the sample lands inside it wherever the slide sits in the deck. The bug: element
// CUES are absolute deck seconds and the default reveal is 'narration', so rebasing
// `start` without rebasing the cues left every element cued in the future of the
// sample — painted at alpha 0. Slide 1 (cues ≈ 0) looked fine; every later slide
// came out a blank background. These pin the rebasing so it can't come back.

/** A slide that begins deep in the deck (like slide 3 at 20.3s) with ABSOLUTE
 *  narration cues — the exact shape the blank-thumbnail bug fired on. */
function deepSlide(over: Partial<TimedSlide> = {}): TimedSlide {
  const start = 20.3;
  return {
    index: 2,
    sectionIndex: 1,
    title: 'Zephyr',
    headline: 'Everything ready to go.',
    bullets: ['Point alpha here.', 'Point bravo here.'],
    iconKeywords: [],
    layout: 'minimal-hero',
    headingPath: ['Intro'],
    sourceText: '',
    fromBrain: true,
    overrides: {},
    start,
    end: start + 16,
    duration: 16,
    segmentIndices: [3],
    narrated: true,
    cues: {
      mode: 'matched',
      at: { title: start + 0.2, headline: start + 1, 'bullet:0': start + 3, 'bullet:1': start + 9 },
      cues: [],
    },
    ...over,
  };
}

/** A recording 2-D context that snapshots globalAlpha at each fillText — the one
 *  thing that tells a painted-but-invisible glyph from a visible one. */
function fakeContext() {
  const texts: { text: string; alpha: number }[] = [];
  const ctx: Record<string, unknown> = {
    canvas: { width: STAGE_WIDTH, height: STAGE_HEIGHT },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    measureText: (s: string) => ({ width: s.length * 8 }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient: () => ({ addColorStop() {} }),
    fillText: (text: string) => texts.push({ text, alpha: ctx.globalAlpha as number }),
  };
  for (const m of [
    'rect', 'clip', 'drawImage', 'fillRect', 'fill', 'stroke', 'beginPath', 'closePath',
    'moveTo', 'lineTo', 'arc', 'arcTo', 'quadraticCurveTo', 'save', 'restore', 'translate',
    'scale', 'rotate', 'setTransform',
  ]) {
    ctx[m] = () => {};
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts };
}

const assets = (): RenderAssets => ({ theme: DEFAULT_THEME, icons: new Map(), logo: null });
const titleOf = (texts: { text: string; alpha: number }[]) =>
  texts.find((t) => t.text.toLowerCase().includes('zephyr'));

describe('settledThumbFrame', () => {
  it('rebases the slide AND its cues onto a t=0 clock', () => {
    const { solo } = settledThumbFrame(deepSlide());
    expect(solo.start).toBe(0);
    // 20.5 - 20.3 and 29.3 - 20.3 — cues follow the slide back to zero.
    expect(solo.cues!.at.title).toBeCloseTo(0.2, 5);
    expect(solo.cues!.at['bullet:1']).toBeCloseTo(9, 5);
  });

  it('samples PAST the last cue, so every element has revealed', () => {
    const { solo, sampleAt } = settledThumbFrame(deepSlide());
    const lastCue = Math.max(...Object.values(solo.cues!.at));
    expect(sampleAt).toBeGreaterThanOrEqual(lastCue);
    // In narration mode each element reveals on spring(frame:(time-cue)*FPS);
    // a non-negative frame for every cue is what keeps it out of the hidden state.
    for (const cue of Object.values(solo.cues!.at)) {
      expect((sampleAt - cue) * FPS).toBeGreaterThanOrEqual(0);
    }
  });

  it('falls back to the fixed offset for a cue-less slide', () => {
    const { solo, sampleAt } = settledThumbFrame(deepSlide({ cues: undefined }));
    expect(solo.start).toBe(0);
    expect(solo.cues).toBeUndefined();
    expect(sampleAt).toBe(6);
  });

  it('holds the sample time even when the last cue lands near the real end', () => {
    // duration 16, last cue rebased to 15.5 → the synthetic end must stretch past
    // the sample time rather than clamping the frame back inside 16s.
    const { solo, sampleAt } = settledThumbFrame(
      deepSlide({ cues: { mode: 'matched', at: { title: 20.5, 'bullet:0': 35.8 }, cues: [] } }),
    );
    expect(solo.end).toBeGreaterThan(sampleAt);
  });
});

describe('SlideThumb frame — the blank-thumbnail regression', () => {
  it('paints the title VISIBLY for a slide deep in the deck', () => {
    const { solo, sampleAt } = settledThumbFrame(deepSlide());
    const { ctx, texts } = fakeContext();
    renderFrame(ctx, [solo], sampleAt, assets());

    const title = titleOf(texts);
    expect(title, 'the title should be drawn').toBeTruthy();
    expect(title!.alpha).toBeGreaterThan(0.9);
  });

  it('DOCUMENTS the bug: rebasing start but not the cues paints the title at alpha 0', () => {
    // The old path — start:0, cues left absolute, sampled at the fixed 6s offset.
    // The glyph is still "drawn", but at alpha 0: a blank frame. Exactly the modal.
    const slide = deepSlide();
    const naiveSolo: TimedSlide = { ...slide, start: 0 };
    const { ctx, texts } = fakeContext();
    renderFrame(ctx, [naiveSolo], 6, assets());

    const title = titleOf(texts);
    expect(title, 'the title is still painted, just invisibly').toBeTruthy();
    expect(title!.alpha).toBe(0);
  });
});

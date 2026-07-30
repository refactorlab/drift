// Sampling ONE slide at the moment its entrance has finished.
//
// Three features need the same thing — a still of a slide with every element
// fully revealed: the design-modal swatches, the library gallery thumbnail, and
// the Illustrator export (a vector artboard mid-animation would be nonsense). All
// three are `renderFrame` at a carefully chosen timestamp, and choosing that
// timestamp is subtler than "add a few seconds", which is why it lives here on its
// own rather than three times over.
//
// It sits in core rather than beside the thumbnail component because the exporter
// is core code: the dependency has to point this way round.

import type { TimedSlide } from './slideRender';

/** Settle margin, in seconds, added AFTER the last element cue before sampling —
 *  comfortably beyond the spring and the staggered elements, so the sample is the
 *  settled frame. For a cue-less slide this is the whole offset from t=0. */
export const SETTLED_OFFSET = 6;

/**
 * Build the isolated, fully-settled frame to sample for a still of `slide`.
 *
 * A still renders the slide in ISOLATION — rebased to `start: 0` so the sampled
 * time lands inside it wherever the slide actually sits in the deck. The catch is
 * choreography: {@link SlideCues.at} holds ABSOLUTE deck seconds, and the default
 * reveal mode is `'narration'`, which keeps each element hidden until its cue is
 * reached. Rebasing `start` without ALSO rebasing the cues left every element cued
 * far in the future of the sampled frame, so any slide that began past
 * ~{@link SETTLED_OFFSET} into the deck painted all of its text at alpha 0 — a
 * blank still for every slide but the first.
 *
 * So: rebase the cues onto the same t=0 clock, and sample PAST the last of them
 * (plus the settle margin) rather than at a fixed offset — which also means a
 * slide whose content is cued late now shows fully, instead of mid-entrance.
 */
export function settledSlideFrame(slide: TimedSlide): { solo: TimedSlide; sampleAt: number } {
  const at: Record<string, number> = {};
  if (slide.cues) {
    for (const [key, sec] of Object.entries(slide.cues.at)) at[key] = Math.max(0, sec - slide.start);
  }
  const cues = slide.cues ? { ...slide.cues, at } : undefined;
  const sampleAt = Math.max(0, ...Object.values(at)) + SETTLED_OFFSET;
  const solo: TimedSlide = {
    ...slide,
    start: 0,
    // Long enough to hold the sample time even when the last cue lands near the
    // slide's real end — this clock is synthetic, not the deck's.
    end: Math.max(1, slide.duration || 10, sampleAt + 1),
    cues,
  };
  return { solo, sampleAt };
}

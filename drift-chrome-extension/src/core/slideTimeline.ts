// Manual slide-timeline editing — the user's control over WHEN slides switch and
// HOW MANY there are, layered on top of the audio-derived timing.
//
// WHY THIS EXISTS. Out of the build, slide boundaries are 100% derived from the
// narration (alignSectionsToAudio): a slide switches exactly when the next
// section's first word is spoken. That is the right DEFAULT, but it left the user
// no way to say "cut to the next slide at 0:26" or "split this long section into
// two slides" — the count and the cut points were fixed. These functions make the
// timeline editable while preserving the one invariant everything downstream
// relies on:
//
//   THE DECK IS A GAPLESS, MONOTONIC PARTITION OF [0, total].
//   slides[0].start === 0, slides[n-1].end === total, and every slide's end is
//   the next slide's start. `activeSlideAt` (preview) and `planFrames` (export)
//   both assume this, so both honour a manual edit for free — the edit changes
//   `start`/`end` and nothing else has to know.
//
// The AUDIO is never touched here: it keeps playing underneath. Moving a boundary
// changes when the SLIDE changes, not what is spoken — which is exactly what
// "pick the timestamp it transitions" means. (Re-voicing a slide is a different
// action, handled by the narration editor, and it re-derives timing from scratch.)
//
// Every function is PURE and returns a fresh array, so it is trivially testable
// and safe to hand straight to a React state setter.

import type { TimedSlide } from './slideRender';

/** The least on-screen time a manual edit will squeeze a slide to. Small enough
 *  for a quick title flash, large enough that a slide never becomes an
 *  unclickable sliver on the strip (or a single-frame blip in the export). */
export const MIN_MANUAL_SLIDE_SECONDS = 0.1;

/** Round to milliseconds — timings are only ever meaningful to the ms, and it
 *  keeps equality checks (and the "dirty" comparison in the studio) stable. */
const ms = (n: number): number => Math.round(n * 1000) / 1000;

/**
 * Re-derive a clean, gapless, monotonic deck from slides whose `start` values are
 * the intended boundaries (the only field callers set). Pins slide 0 to 0 and the
 * last slide's end to `total`, forces starts non-decreasing and inside [0, total],
 * sets each end to the next start, reindexes `index`, and recomputes `duration`.
 *
 * This is the single choke point: every editor below just arranges `start`s and
 * calls this, so the invariant lives in one place.
 */
export function normalizeTimeline(slides: TimedSlide[], total: number): TimedSlide[] {
  const n = slides.length;
  if (n === 0) return [];
  const cap = Math.max(0, total);

  // Monotonic, clamped starts; the first is pinned to 0.
  const starts: number[] = [];
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const s = i === 0 ? 0 : Math.max(prev, Math.min(slides[i].start, cap));
    starts.push(s);
    prev = s;
  }

  return slides.map((s, i) => {
    const start = ms(starts[i]);
    const end = ms(i < n - 1 ? starts[i + 1] : cap);
    return { ...s, index: i, start, end, duration: ms(Math.max(0, end - start)) };
  });
}

/** The end time of slide `index` (= the start of the next slide, or `total` for
 *  the last slide). The boundary a manual edit moves. */
function endOf(slides: TimedSlide[], index: number, total: number): number {
  return index < slides.length - 1 ? slides[index + 1].start : total;
}

/**
 * Set the moment slide `index` hands over to the next slide (its transition
 * timestamp), clamped so BOTH neighbours keep at least {@link
 * MIN_MANUAL_SLIDE_SECONDS} on screen.
 *
 * No-op for the last slide: its end is the deck total and is not the user's to
 * move (they'd shorten the audio, which this never does). Returns a fresh deck.
 */
export function setSlideEnd(slides: TimedSlide[], index: number, time: number, total: number): TimedSlide[] {
  if (index < 0 || index >= slides.length - 1) return slides;
  const lower = slides[index].start; // this slide's own start
  const upper = endOf(slides, index + 1, total); // the NEXT slide's end
  const lo = lower + MIN_MANUAL_SLIDE_SECONDS;
  const hi = upper - MIN_MANUAL_SLIDE_SECONDS;
  // When the two neighbours together can't both clear the minimum, split the
  // difference rather than refuse the edit.
  const t = lo > hi ? (lower + upper) / 2 : Math.max(lo, Math.min(time, hi));
  const next = slides.map((s, i) => (i === index + 1 ? { ...s, start: t } : s));
  return normalizeTimeline(next, total);
}

/** A blank, silent slide seeded next to `neighbour` (it inherits the layout so a
 *  freshly added slide looks at home). `start` is where it begins; the end is
 *  filled in by {@link normalizeTimeline}. */
function makeBlankSlide(neighbour: TimedSlide, start: number): TimedSlide {
  return {
    title: 'New slide',
    headline: '',
    bullets: [],
    iconKeywords: [],
    layout: neighbour.layout,
    index: 0, // reindexed by normalizeTimeline
    sectionIndex: -1, // not from a markdown section
    headingPath: [],
    sourceText: '',
    fromBrain: false,
    overrides: {},
    start,
    end: start,
    duration: 0,
    segmentIndices: [],
    narrated: false,
    cues: undefined,
  };
}

/**
 * Insert a new blank, silent slide immediately after slide `index`, splitting
 * that slide's on-screen window in half. The narration is untouched, so the two
 * halves share the host's original narration timing — the new slide is a manual
 * beat the user then fills in and can re-time.
 *
 * Returns the new deck and the position of the inserted slide (so the caller can
 * select it).
 */
export function addSlideAfter(
  slides: TimedSlide[],
  index: number,
  total: number,
): { slides: TimedSlide[]; newIndex: number } {
  if (slides.length === 0) return { slides, newIndex: 0 };
  const i = Math.max(0, Math.min(index, slides.length - 1));
  const host = slides[i];
  const hostEnd = endOf(slides, i, total);
  const mid = (host.start + hostEnd) / 2;
  const blank = makeBlankSlide(host, mid);
  const next = [...slides.slice(0, i + 1), blank, ...slides.slice(i + 1)];
  return { slides: normalizeTimeline(next, total), newIndex: i + 1 };
}

/**
 * Remove slide `index`. Its window is absorbed by a neighbour — the PREVIOUS
 * slide stretches to cover it (normalize sets that slide's end to the next
 * survivor's start); for the first slide, the new opener reclaims the head by
 * being pinned to 0. Never removes the last remaining slide (a deck needs one).
 */
export function removeSlide(slides: TimedSlide[], index: number, total: number): TimedSlide[] {
  if (slides.length <= 1) return slides;
  const i = Math.max(0, Math.min(index, slides.length - 1));
  return normalizeTimeline(
    slides.filter((_, k) => k !== i),
    total,
  );
}

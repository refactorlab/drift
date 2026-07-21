// THE never-early invariant, guarded from every angle.
//
//     a narrated slide is NEVER on screen before its own first spoken word.
//
// This had a real bug. `enforceMinDurations` lengthened a too-short slide by
// moving its own START to the left, so a section with 0.4s of narration was
// shown 1.1s before anyone mentioned it — and because that pass walks backwards,
// a RUN of short sections compounded the error. The viewer read the next point
// while still hearing the previous one.
//
// The fix is the `floors` argument: a narrated slide's natural start is a hard
// lower bound, so the borrow becomes a no-op for it while unnarrated title cards
// stay free to borrow. Both guarantees now hold at once — nothing is early, and
// nothing vanishes.
//
// The tests below are deliberately redundant: a worked example (the original
// repro), randomised property tests over hundreds of decks, and an end-to-end
// run through the real sectioner and sanitiser. The invariant is the product's
// most visible correctness property, so one clever test is not enough coverage —
// a regression must be caught by something.

import { describe, it, expect } from 'vitest';
import { alignSectionsToAudio, enforceMinDurations, DEFAULT_MIN_SLIDE_SECONDS } from './slideTiming';
import { splitMarkdownSections } from './markdownSections';
import { speechSourceFor } from './slideTiming';
import { alignRawSegments } from './ttsBatch';
import { prepareForTts } from './ttsSanitize';
import { buildSlideCues, repairCues } from './slideChoreography';

type Seg = { start: number; end: number; raw: string };

/** Build a transcript whose raws partition the joined sections exactly. */
function deckOf(parts: { text: string; seconds: number }[]) {
  const sectionTexts = parts.map((p) => p.text);
  let t = 0;
  const transcript: Seg[] = parts.map((p) => {
    const start = t;
    t += p.seconds;
    return { start, end: t, raw: p.text };
  });
  return { sectionTexts, transcript, total: t };
}

/**
 * The assertion, in one place so every test states the invariant identically.
 *
 * The tolerance is ONE MILLISECOND, and it is rounding, not slack: timings are
 * deliberately rounded to the millisecond (`ms()` in slideTiming), so a narration
 * starting at 1.2501802s is recorded as 1.250. At 30fps a single frame is 33.3ms,
 * so the worst-case half-millisecond error is 1/66th of one frame — below the
 * resolution of the medium, and orders of magnitude away from the ~1000ms drift
 * the real bug produced.
 */
const MS_ROUNDING = 0.001;

function expectNeverEarly(
  timings: { start: number }[],
  transcript: Seg[],
  segmentsOf: (i: number) => number[],
) {
  timings.forEach((timing, i) => {
    const segs = segmentsOf(i);
    if (!segs.length) return; // unnarrated: no words it could precede
    const narrationStart = transcript[segs[0]].start;
    expect(
      timing.start,
      `slide ${i} appeared ${(narrationStart - timing.start).toFixed(4)}s before its first word`,
    ).toBeGreaterThanOrEqual(narrationStart - MS_ROUNDING);
  });
}

describe('the original bug', () => {
  // A short middle section, verbatim from the repro that started this.
  const { sectionTexts, transcript, total } = deckOf([
    { text: 'A'.repeat(100), seconds: 10 },
    { text: 'B'.repeat(10), seconds: 0.5 }, // under the 1.5s minimum
    { text: 'C'.repeat(100), seconds: 9.5 },
  ]);

  it('shows the short slide exactly when its narration starts, not 1s early', () => {
    const timings = alignSectionsToAudio(sectionTexts, transcript, { totalDuration: total });
    expect(timings[1].start).toBe(10);
  });

  it('still covers the whole narration, gaplessly', () => {
    const timings = alignSectionsToAudio(sectionTexts, transcript, { totalDuration: total });
    expect(timings[0].start).toBe(0);
    expect(timings[timings.length - 1].end).toBeCloseTo(total, 6);
    for (let i = 1; i < timings.length; i++) expect(timings[i].start).toBe(timings[i - 1].end);
  });

  it('does not compound across a RUN of short sections', () => {
    // The backward pass used to pull each of these left in turn.
    const run = deckOf([
      { text: 'Opening section with plenty of narration.', seconds: 12 },
      ...Array.from({ length: 6 }, (_, i) => ({ text: `Tiny ${i}.`, seconds: 0.3 })),
      { text: 'Closing section with plenty of narration.', seconds: 12 },
    ]);
    const timings = alignSectionsToAudio(run.sectionTexts, run.transcript, { totalDuration: run.total });
    expectNeverEarly(timings, run.transcript, (i) => timings[i].segmentIndices);
    // Each tiny slide lands on its own segment, in order.
    for (let i = 1; i <= 6; i++) expect(timings[i].start).toBeCloseTo(run.transcript[i].start, 6);
  });
});

describe('property: no narrated slide is ever early', () => {
  // A deterministic LCG — reproducible, and Math.random is banned in this
  // codebase's render path for the same reason it is avoided here.
  function lcg(seed: number) {
    let s = seed >>> 0;
    return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  }

  it('holds across 400 randomised decks', () => {
    const rand = lcg(20260720);
    for (let trial = 0; trial < 400; trial++) {
      const count = 1 + Math.floor(rand() * 12);
      const parts = Array.from({ length: count }, (_, i) => ({
        text: `S${i}${'x'.repeat(1 + Math.floor(rand() * 200))}. `,
        // Deliberately weighted toward the pathological short end.
        seconds: rand() < 0.45 ? rand() * 1.4 : 0.2 + rand() * 20,
      }));
      const { sectionTexts, transcript, total } = deckOf(parts);
      const timings = alignSectionsToAudio(sectionTexts, transcript, { totalDuration: total });

      expectNeverEarly(timings, transcript, (i) => timings[i].segmentIndices);

      // The pre-existing guarantees must survive the fix.
      expect(timings[0].start).toBe(0);
      // Precision 3 = the millisecond the module deliberately rounds to.
      expect(timings[timings.length - 1].end).toBeCloseTo(total, 3);
      for (let i = 1; i < timings.length; i++) {
        expect(timings[i].start).toBe(timings[i - 1].end);
        expect(timings[i].duration).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('holds for every minimum-duration setting', () => {
    const { sectionTexts, transcript, total } = deckOf([
      { text: 'Long opening. ', seconds: 8 },
      { text: 'Blink. ', seconds: 0.2 },
      { text: 'Another blink. ', seconds: 0.25 },
      { text: 'Long close. ', seconds: 8 },
    ]);
    for (const minDuration of [0, 0.5, 1.5, 3, 10]) {
      const timings = alignSectionsToAudio(sectionTexts, transcript, { totalDuration: total, minDuration });
      expectNeverEarly(timings, transcript, (i) => timings[i].segmentIndices);
    }
  });
});

describe('what the fix deliberately preserves', () => {
  it('still gives an UNNARRATED slide a readable window', () => {
    // The silent section owns no segment, so it has no words to precede — it may
    // still borrow from the previous slide's tail, exactly as before.
    // The second segment straddles sections 1 and 2 but overlaps section 2 far
    // more (24 chars vs 4), so section 1 genuinely owns no audio.
    const sectionTexts = ['Spoken opening. ', '#H\n', 'A longer spoken closing.'];
    const transcript: Seg[] = [
      { start: 0, end: 10, raw: 'Spoken opening. ' },
      { start: 10, end: 20, raw: '#H\nA longer spoken closing.' },
    ];
    const timings = alignSectionsToAudio(sectionTexts, transcript, { totalDuration: 20 });
    const silent = timings[1];
    expect(silent.narrated).toBe(false);
    expect(silent.duration).toBeGreaterThanOrEqual(DEFAULT_MIN_SLIDE_SECONDS - 1e-9);
    // …and it took that time from the PREVIOUS slide's tail, not from the next
    // slide's start, so the narrated slide after it is still exactly on cue.
    expect(timings[2].start).toBe(transcript[1].start);
  });

  it('opt-out restores the old borrow-left behaviour', () => {
    const { sectionTexts, transcript, total } = deckOf([
      { text: 'A'.repeat(100), seconds: 10 },
      { text: 'B'.repeat(10), seconds: 0.5 },
      { text: 'C'.repeat(100), seconds: 9.5 },
    ]);
    const loose = alignSectionsToAudio(sectionTexts, transcript, { totalDuration: total, strictSync: false });
    expect(loose[1].start).toBe(9); // early, by design, when explicitly asked for
    expect(loose[1].duration).toBeGreaterThanOrEqual(DEFAULT_MIN_SLIDE_SECONDS - 1e-9);
  });
});

describe('enforceMinDurations floors', () => {
  it('is a no-op for a boundary pinned by its floor', () => {
    // Slide 1 is too short, but its floor forbids moving it left.
    const out = enforceMinDurations([0, 10, 10.5, 20], 20, 1.5, [-Infinity, 10, -Infinity, -Infinity]);
    expect(out[1]).toBe(10);
  });

  it('still borrows when there is no floor', () => {
    const out = enforceMinDurations([0, 10, 10.5, 20], 20, 1.5);
    expect(out[1]).toBe(9);
  });

  it('never returns a non-monotonic sequence, floors or not', () => {
    for (const floors of [undefined, [-Infinity, 10, 10.5, -Infinity]]) {
      const out = enforceMinDurations([0, 10, 10.5, 20], 20, 8, floors);
      expect(out).toEqual([...out].sort((a, b) => a - b));
    }
  });
});

describe('the invariant holds INSIDE a slide too', () => {
  // repairCues had the identical defect: it separated clumped cues by pulling
  // the earlier one left, which for an anchored cue means revealing a bullet
  // before the narrator reaches it.
  const transcript = [
    // Two bullets are spoken inside ONE sentence, so both anchor near its start
    // and the repair pass wants to pull the first one backwards.
    { index: 1, start: 0, end: 6, raw: 'Nothing relevant is said here at all. ', text: 'Nothing relevant is said here at all.' },
    { index: 2, start: 6, end: 8, raw: 'Warm the cache and batch the writes.', text: 'Warm the cache and batch the writes.' },
  ];

  it('never reveals an anchored bullet before its own words', () => {
    const slide = {
      bullets: ['Warm the cache', 'batch the writes'],
      sourceText: transcript.map((s) => s.raw).join(''),
      start: 0,
      end: 8,
      segmentIndices: [0, 1],
      narrated: true,
    };
    const cues = buildSlideCues(slide, transcript);
    // Both bullets live in the segment that starts at 6s — neither may appear
    // during the preceding sentence, which is what the old repair pass did.
    expect(cues.at['bullet:0']).toBeGreaterThanOrEqual(6 - MS_ROUNDING);
    expect(cues.at['bullet:1']).toBeGreaterThanOrEqual(6 - MS_ROUNDING);
  });

  it('still lets a GUESSED cue move, since it has no narration to precede', () => {
    const out = repairCues([5, 5], 0, 10); // no floors → free to separate
    expect(out[0]).toBeLessThan(5);
  });

  it('pins a cue that has narration evidence', () => {
    const out = repairCues([5, 5], 0, 10, [5, 5]);
    expect(out[0]).toBe(5);
  });
});

describe('end to end, through the real pipeline', () => {
  // Short sections are exactly what a heading-dense document produces, so this
  // is the shape most likely to hit the bug in the wild.
  const MD = `# Title

## A
One short line.

## B
Another.

## C
Third one here.

## D
A much longer closing section that runs on for a while so the deck has at least one generous slide to contrast against the short ones above.
`;

  it('no slide precedes its narration on a heading-dense document', () => {
    const sections = splitMarkdownSections(MD, { maxTokens: 60, hardBreakLevel: 2 });
    const speech = speechSourceFor(sections);
    const batches = prepareForTts(speech).split(/(?<=\.)\s+/).filter(Boolean);
    const raws = alignRawSegments(speech, batches);

    let t = 0;
    const transcript = batches.map((b, i) => {
      const start = t;
      t += Math.max(0.15, (b.match(/[a-z0-9]+/gi) ?? []).length * 0.3);
      return { start, end: t, raw: raws[i] };
    });

    const timings = alignSectionsToAudio(sections.map((s) => s.text), transcript, { totalDuration: t });
    expectNeverEarly(timings, transcript, (i) => timings[i].segmentIndices);
  });
});

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  alignSectionsToAudio,
  assignSegmentsToSections,
  enforceMinDurations,
  formatTimecode,
  speechSourceFor,
  DEFAULT_MIN_SLIDE_SECONDS,
} from './slideTiming';
import { splitMarkdownSections, DEFAULT_SECTION_TOKENS } from './markdownSections';
import {
  alignRawSegments,
  splitIntoBatches,
  splitIntoBatchesBySentences,
  DEFAULT_BATCH_TOKENS,
} from './ttsBatch';

/** Build a gapless transcript from raw slices at a fixed chars-per-second pace. */
function fakeTranscript(raws: string[], secPerSeg = 2) {
  let t = 0;
  return raws.map((raw) => {
    const start = t;
    t += secPerSeg;
    return { start, end: t, raw };
  });
}

describe('speechSourceFor', () => {
  it('rebuilds the section partition into one string', () => {
    expect(speechSourceFor([{ text: 'a' }, { text: 'bc' }, { text: '' }])).toBe('abc');
  });
});

describe('assignSegmentsToSections', () => {
  it('assigns each segment to the section it overlaps most', () => {
    // sections: [0,10) [10,20) ; segments: [0,10) [10,15) [15,20)
    const owner = assignSegmentsToSections(['0123456789', 'abcdefghij'], ['0123456789', 'abcde', 'fghij']);
    expect(owner).toEqual([0, 1, 1]);
  });

  it('gives a straddling segment to the section holding the majority', () => {
    // sections [0,4) [4,10); one segment [0,10) → overlap 4 vs 6 → section 1
    expect(assignSegmentsToSections(['0123', '456789'], ['0123456789'])).toEqual([1]);
  });

  it('breaks an exact tie toward the earlier section, keeping order monotonic', () => {
    // sections [0,5) [5,10); segment [0,10) overlaps 5 and 5
    expect(assignSegmentsToSections(['01234', '56789'], ['0123456789'])).toEqual([0]);
  });

  it('stays monotonic (non-decreasing) across many sections', () => {
    const sections = Array.from({ length: 12 }, (_, i) => 'x'.repeat(7 + i));
    const joined = sections.join('');
    const segs: string[] = [];
    for (let i = 0; i < joined.length; i += 5) segs.push(joined.slice(i, i + 5));
    const owner = assignSegmentsToSections(sections, segs);
    for (let i = 1; i < owner.length; i++) expect(owner[i]).toBeGreaterThanOrEqual(owner[i - 1]);
  });

  it('returns -1 owners when there are no sections', () => {
    expect(assignSegmentsToSections([], ['abc'])).toEqual([-1]);
  });
});

describe('enforceMinDurations', () => {
  it('is a no-op when every slide already clears the minimum', () => {
    expect(enforceMinDurations([0, 5, 10, 15], 15, 2)).toEqual([0, 5, 10, 15]);
  });

  it('grows a too-short slide by borrowing from its neighbour', () => {
    const b = enforceMinDurations([0, 0.2, 10], 10, 2);
    expect(b[1] - b[0]).toBeGreaterThanOrEqual(2);
    expect(b[2]).toBe(10);
  });

  it('honours the minimum at the tail by pulling boundaries left', () => {
    const b = enforceMinDurations([0, 9.9, 10], 10, 2);
    expect(b[2] - b[1]).toBeCloseTo(2, 6);
    expect(b[0]).toBe(0);
  });

  it('always ends at total and starts at 0', () => {
    for (const raw of [[0, 1, 2, 3], [0, 0, 0, 7], [0, 7, 7, 7]]) {
      const b = enforceMinDurations(raw, 7, 1.5);
      expect(b[0]).toBe(0);
      expect(b[b.length - 1]).toBe(7);
    }
  });

  it('degrades to zero-length slides (never negative) when the audio is too short', () => {
    // 10 slides × 2s minimum = 20s wanted, but only 3s of audio exists.
    const b = enforceMinDurations([0, ...Array.from({ length: 9 }, (_, i) => i * 0.1), 3], 3, 2);
    for (let i = 1; i < b.length; i++) expect(b[i]).toBeGreaterThanOrEqual(b[i - 1]);
    expect(b[b.length - 1]).toBe(3);
  });
});

describe('alignSectionsToAudio', () => {
  it('returns [] for no sections', () => {
    expect(alignSectionsToAudio([], fakeTranscript(['a']))).toEqual([]);
  });

  it('produces a gapless, monotonic timeline covering the whole audio', () => {
    const sections = ['alpha alpha ', 'beta beta ', 'gamma gamma '];
    const transcript = fakeTranscript(sections);
    const timings = alignSectionsToAudio(sections, transcript, { minDuration: 0 });

    expect(timings[0].start).toBe(0);
    expect(timings[timings.length - 1].end).toBe(6);
    for (let i = 1; i < timings.length; i++) {
      expect(timings[i].start).toBe(timings[i - 1].end); // gapless
      expect(timings[i].duration).toBeGreaterThanOrEqual(0); // monotonic
    }
  });

  it('maps each section to the segments that actually narrate it', () => {
    const sections = ['alpha ', 'beta '];
    // Two segments per section.
    const transcript = fakeTranscript(['alp', 'ha ', 'bet', 'a ']);
    const timings = alignSectionsToAudio(sections, transcript, { minDuration: 0 });
    expect(timings[0].segmentIndices).toEqual([0, 1]);
    expect(timings[1].segmentIndices).toEqual([2, 3]);
    expect(timings[0].start).toBe(0);
    expect(timings[1].start).toBe(4); // segment 2 begins at t=4
  });

  it('keeps an unnarrated section in the deck with a readable minimum window', () => {
    // The middle section is whitespace — it sanitises away, so no segment's
    // *majority* can land in it. Note the segment raws still tile the section
    // join exactly ("alpha " + "   " + "beta "), as the real splitter guarantees.
    const sections = ['alpha ', '   ', 'beta '];
    const transcript = fakeTranscript(['alpha    ', 'beta '], 5);
    const timings = alignSectionsToAudio(sections, transcript, { minDuration: 1.5 });

    expect(timings).toHaveLength(3);
    expect(timings[1].narrated).toBe(false);
    expect(timings[1].duration).toBeGreaterThanOrEqual(1.5);
    expect(timings[0].narrated).toBe(true);
    expect(timings[2].narrated).toBe(true);
    // Still gapless and still ends at the audio duration.
    expect(timings[0].end).toBe(timings[1].start);
    expect(timings[1].end).toBe(timings[2].start);
    expect(timings[2].end).toBe(10);
  });

  it('never overlaps: exactly one slide is live at any timestamp', () => {
    const sections = ['one one one ', 'two two ', 'three ', 'four four four four '];
    const timings = alignSectionsToAudio(sections, fakeTranscript(sections, 3));
    for (const t of [0, 0.5, 3, 5.999, 6, 9, 11.9]) {
      const live = timings.filter((s) => t >= s.start && t < s.end);
      expect(live.length).toBeLessThanOrEqual(1);
    }
  });

  it('defaults totalDuration to the last segment end', () => {
    const sections = ['aa ', 'bb '];
    const timings = alignSectionsToAudio(sections, fakeTranscript(sections, 4), { minDuration: 0 });
    expect(timings[timings.length - 1].end).toBe(8);
  });
});

describe('end-to-end offset alignment (the real contract)', () => {
  const md = `# Intro

Drift reviews your pull requests on device. Nothing leaves the machine.

# Architecture

The scanner compiles to WebAssembly and runs inside the side panel.
It reads the diff and builds a call graph.

# Roadmap

Next we ship narrated video export. Then richer templates.
`;

  it('sections and TTS segments partition the SAME string, so offsets line up', () => {
    const sections = splitMarkdownSections(md, { maxTokens: 60, hardBreakLevel: 1 });
    const speech = speechSourceFor(sections);

    // The two lossless-partition guarantees this module depends on.
    expect(sections.map((s) => s.text).join('')).toBe(speech);
    const batches = splitIntoBatches(speech, 120);
    const raws = alignRawSegments(speech, batches);
    expect(raws.join('')).toBe(speech);

    const transcript = fakeTranscript(raws, 1.5);
    const timings = alignSectionsToAudio(
      sections.map((s) => s.text),
      transcript,
    );

    expect(timings).toHaveLength(sections.length);
    expect(timings[0].start).toBe(0);
    expect(timings[timings.length - 1].end).toBeCloseTo(raws.length * 1.5, 6);
    for (let i = 1; i < timings.length; i++) expect(timings[i].start).toBe(timings[i - 1].end);
    // Every section that has prose should be narrated by at least one segment.
    expect(timings.every((t) => t.narrated)).toBe(true);
  });

  it('slide order follows document order (a later section never starts earlier)', () => {
    const sections = splitMarkdownSections(md, { maxTokens: 40 });
    const speech = speechSourceFor(sections);
    const raws = alignRawSegments(speech, splitIntoBatches(speech, 80));
    const timings = alignSectionsToAudio(
      sections.map((s) => s.text),
      fakeTranscript(raws),
    );
    for (let i = 1; i < timings.length; i++) {
      expect(timings[i].start).toBeGreaterThanOrEqual(timings[i - 1].start);
    }
  });

  it('uses the default minimum when none is given', () => {
    const timings = alignSectionsToAudio(['a ', 'b '], fakeTranscript(['a b '], 30));
    const shortest = Math.min(...timings.map((t) => t.duration));
    expect(shortest).toBeGreaterThanOrEqual(DEFAULT_MIN_SLIDE_SECONDS);
  });
});

// ---------------------------------------------------------------------------
// Real documents. The unit tests above pin the arithmetic; these pin the whole
// pipeline on the two largest fixtures we ship (~90k and ~109k chars) — the size
// at which a deck is hundreds of slides and thousands of segments, and where an
// off-by-one in the offset walk stops being invisible.
// ---------------------------------------------------------------------------

/** Kokoro-ish narration pace: seconds of audio per character of raw text. */
const SEC_PER_CHAR = 1 / 14.5;

/** A gapless transcript whose segment lengths track the text they narrate. */
function pacedTranscript(raws: string[]) {
  let t = 0;
  return raws.map((raw) => {
    const start = t;
    // Even an all-whitespace slice costs a beat of silence.
    t += Math.max(0.05, raw.length * SEC_PER_CHAR);
    return { start, end: t, raw };
  });
}

const FIXTURES = [
  { name: 'Policy Hand Book Draft', file: 'src/core/__fixtures__/Policy Hand Book Draft .md' },
  { name: 'WELCOME TO FLAMINGO PLUS booklet', file: 'src/core/__fixtures__/WELCOME TO FLAMINGO PLUS booklet.md' },
];

describe.each(FIXTURES)('$name — full deck timing', ({ file }) => {
  const raw = readFileSync(file, 'utf8');
  const sections = splitMarkdownSections(raw, { maxTokens: DEFAULT_SECTION_TOKENS });
  const sectionTexts = sections.map((s) => s.text);
  const speech = speechSourceFor(sections);
  const raws = alignRawSegments(speech, splitIntoBatchesBySentences(speech, DEFAULT_BATCH_TOKENS));
  const transcript = pacedTranscript(raws);
  const total = transcript[transcript.length - 1].end;
  const timings = alignSectionsToAudio(sectionTexts, transcript);

  it('is a real workload: hundreds of slides over thousands of segments', () => {
    expect(sections.length).toBeGreaterThan(30);
    expect(raws.length).toBeGreaterThan(sections.length);
    expect(total).toBeGreaterThan(60 * 30); // over half an hour of narration
  });

  it('PRECONDITION: sections and segments are two partitions of ONE string', () => {
    expect(sectionTexts.join('')).toBe(speech);
    expect(raws.join('')).toBe(speech);
  });

  it('emits exactly one timing per section, in document order', () => {
    expect(timings).toHaveLength(sections.length);
    timings.forEach((t, i) => expect(t.sectionIndex).toBe(i));
  });

  it('is gapless, monotonic, and spans exactly [0, total]', () => {
    expect(timings[0].start).toBe(0);
    expect(timings[timings.length - 1].end).toBeCloseTo(total, 3);
    for (let i = 0; i < timings.length; i++) {
      expect(timings[i].duration).toBeGreaterThanOrEqual(0);
      expect(timings[i].duration).toBeCloseTo(timings[i].end - timings[i].start, 6);
      if (i > 0) expect(timings[i].start).toBe(timings[i - 1].end);
    }
  });

  it('never shows two slides at once — sampled across the whole timeline', () => {
    for (let k = 0; k <= 400; k++) {
      const t = (total * k) / 400;
      const live = timings.filter((s) => t >= s.start && t < s.end);
      expect(live.length).toBeLessThanOrEqual(1);
    }
  });

  it('every timestamp inside the audio is covered by a slide (no dead air)', () => {
    for (let k = 0; k < 400; k++) {
      const t = (total * k) / 400;
      expect(timings.some((s) => t >= s.start && t < s.end)).toBe(true);
    }
  });

  it('partitions the transcript: each segment is owned by exactly one slide', () => {
    const owned = timings.flatMap((t) => t.segmentIndices);
    expect(owned).toHaveLength(raws.length);
    expect(new Set(owned).size).toBe(raws.length);
    // Ownership runs are contiguous and ascending — slide k+1 never reaches back.
    expect(owned).toEqual([...owned].sort((a, b) => a - b));
  });

  it('without the minimum-duration repair, a slide starts EXACTLY when its narration does', () => {
    const exact = alignSectionsToAudio(sectionTexts, transcript, { minDuration: 0 });
    for (const t of exact) {
      if (!t.narrated) continue;
      expect(t.start).toBeCloseTo(transcript[t.segmentIndices[0]].start, 3);
    }
  });

  it('the repair pass shifts slides only as far as borrowing for silent slides requires', () => {
    // Every heading-only slide borrows up to DEFAULT_MIN_SLIDE_SECONDS from its
    // neighbours, so a later slide can start a little after its narration does.
    // That budget is the ONLY licensed source of drift.
    const silent = timings.filter((t) => !t.narrated).length;
    const budget = silent * DEFAULT_MIN_SLIDE_SECONDS + 1e-3;
    const drifts = timings
      .filter((t) => t.narrated)
      .map((t) => t.start - transcript[t.segmentIndices[0]].start);
    for (const d of drifts) expect(Math.abs(d)).toBeLessThanOrEqual(budget);
    // And in practice almost nothing moves: the typical slide is dead on cue.
    const mean = drifts.reduce((a, b) => a + Math.abs(b), 0) / drifts.length;
    expect(mean).toBeLessThan(DEFAULT_MIN_SLIDE_SECONDS);
  });

  it('gives real content a readable window, and drops nothing that has prose', () => {
    const narrated = timings.filter((t) => t.narrated);
    // A long document is overwhelmingly prose; heading-only chunks are the rare case.
    expect(narrated.length / timings.length).toBeGreaterThan(0.8);
    for (const t of narrated) {
      expect(t.duration).toBeGreaterThanOrEqual(DEFAULT_MIN_SLIDE_SECONDS - 1e-6);
    }
    // Unnarrated slides still exist on the timeline — never silently dropped.
    for (const t of timings.filter((x) => !x.narrated)) {
      expect(t.segmentIndices).toEqual([]);
      expect(t.duration).toBeGreaterThanOrEqual(0);
    }
  });

  it('slide length tracks how much text the slide actually narrates', () => {
    const narrated = timings.filter((t) => t.narrated && t.duration > DEFAULT_MIN_SLIDE_SECONDS);
    const chars = narrated.map((t) => sectionTexts[t.sectionIndex].length);
    const secs = narrated.map((t) => t.duration);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const [mc, msec] = [mean(chars), mean(secs)];
    const cov = mean(chars.map((c, i) => (c - mc) * (secs[i] - msec)));
    expect(cov).toBeGreaterThan(0); // longer sections get longer windows
  });

  it('EVERY slide is visible — none collapse to zero and vanish from the video', () => {
    // The real handbook opens with a title card and a SECTION banner, both
    // silent. Before the leading-run fix they were [0,0] and never rendered.
    const invisible = timings.filter((t) => t.duration <= 0);
    expect(invisible.map((t) => t.sectionIndex)).toEqual([]);
    for (const t of timings) expect(t.duration).toBeGreaterThanOrEqual(DEFAULT_MIN_SLIDE_SECONDS - 1e-6);
  });

  it('renders a strictly non-decreasing timecode track for the encoder', () => {
    const codes = timings.map((t) => formatTimecode(t.start));
    expect(codes[0]).toBe('00:00:00.000');
    for (let i = 1; i < codes.length; i++) expect(codes[i] >= codes[i - 1]).toBe(true);
    expect(formatTimecode(total)).toMatch(/^\d\d:\d\d:\d\d\.\d\d\d$/);
  });

  it('holds up under a coarser split (char batching) too', () => {
    const coarse = alignRawSegments(speech, splitIntoBatches(speech, 900));
    const t2 = alignSectionsToAudio(sectionTexts, pacedTranscript(coarse));
    expect(t2).toHaveLength(sections.length);
    expect(t2[0].start).toBe(0);
    for (let i = 1; i < t2.length; i++) expect(t2[i].start).toBe(t2[i - 1].end);
  });

  it('degrades safely when the audio is far too short for the deck', () => {
    const squeezed = alignSectionsToAudio(sectionTexts, transcript, { totalDuration: 5 });
    expect(squeezed[0].start).toBe(0);
    expect(squeezed[squeezed.length - 1].end).toBe(5);
    for (const t of squeezed) expect(t.duration).toBeGreaterThanOrEqual(0);
  });
});

describe('formatTimecode', () => {
  it('formats seconds as HH:MM:SS.mmm', () => {
    expect(formatTimecode(0)).toBe('00:00:00.000');
    expect(formatTimecode(1.5)).toBe('00:00:01.500');
    expect(formatTimecode(3661.25)).toBe('01:01:01.250');
  });

  it('never overflows the ms field to 1000', () => {
    expect(formatTimecode(1.9999)).toBe('00:00:02.000');
  });

  it('clamps negatives to zero', () => {
    expect(formatTimecode(-5)).toBe('00:00:00.000');
  });
});

// ---------------------------------------------------------------------------
// Regression: a deck that OPENS with silent slides.
// Real decks start with a title card and a "SECTION 1 — …" banner. Both are
// heading-only, so no audio lands in them. Leftward borrowing (the fix that
// keeps narrated slides on cue) cannot help at t=0 — there is nothing behind
// them — so they collapsed to zero and never appeared in the exported video.
// Observed in a real 97-slide handbook deck: slides 0 and 1 both [0,0].
// ---------------------------------------------------------------------------
describe('a deck that opens with silent slides', () => {
  const sections = ['# Policy Handbook\n\n', '**SECTION 1**\n\n', 'Employees may request to review their file. '];
  const transcript = [{ start: 0, end: 51.35, raw: sections.join('') }];

  it('gives every opening slide a visible window', () => {
    const timings = alignSectionsToAudio(sections, transcript, { minDuration: 1.5, totalDuration: 51.35 });
    expect(timings).toHaveLength(3);
    for (const t of timings) {
      expect(t.duration, `slide ${t.sectionIndex} was invisible`).toBeGreaterThanOrEqual(1.5 - 1e-9);
    }
  });

  it('takes the time from the narrated slide that has slack, not from thin air', () => {
    const timings = alignSectionsToAudio(sections, transcript, { minDuration: 1.5, totalDuration: 51.35 });
    expect(timings[0].start).toBe(0);
    expect(timings[2].end).toBeCloseTo(51.35, 6);
    for (let i = 1; i < timings.length; i++) expect(timings[i].start).toBe(timings[i - 1].end);
    expect(timings[2].duration).toBeGreaterThan(45);
  });

  it('handles a LONG run of silent openers', () => {
    const many = [...Array.from({ length: 6 }, (_, i) => `**SECTION ${i}**\n\n`), 'Real prose here. '];
    const t = alignSectionsToAudio(many, [{ start: 0, end: 60, raw: many.join('') }], {
      minDuration: 1.5,
      totalDuration: 60,
    });
    for (const s of t) expect(s.duration).toBeGreaterThanOrEqual(1.5 - 1e-9);
    expect(t[t.length - 1].end).toBeCloseTo(60, 6);
  });

  it('still degrades safely when there is not enough audio for everyone', () => {
    const many = Array.from({ length: 20 }, () => '**BANNER**\n\n');
    const t = alignSectionsToAudio(many, [{ start: 0, end: 4, raw: many.join('') }], {
      minDuration: 1.5,
      totalDuration: 4,
    });
    expect(t[0].start).toBe(0);
    expect(t[t.length - 1].end).toBe(4);
    for (let i = 0; i < t.length; i++) {
      expect(t[i].duration).toBeGreaterThanOrEqual(0);
      if (i > 0) expect(t[i].start).toBeGreaterThanOrEqual(t[i - 1].start);
    }
  });
});

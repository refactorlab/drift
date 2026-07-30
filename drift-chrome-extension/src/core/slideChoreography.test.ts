import { describe, it, expect } from 'vitest';
import {
  attachCues,
  buildSlideCues,
  cueBullet,
  cueLink,
  CUE_HEADLINE,
  CUE_RULE,
  CUE_TITLE,
  distributeCues,
  localiseSegments,
  MIN_CUE_GAP,
  MIN_ELEMENT_SECONDS,
  normalizeWithMap,
  repairCues,
  timeAtOffset,
  type ChoreographableSlide,
} from './slideChoreography';

/** A transcript whose `raw` values concatenate back to `text` — the precondition
 *  the whole timing model rests on, reproduced here so the tests exercise the
 *  real arithmetic rather than a convenient fiction. */
function transcriptOf(parts: { raw: string; start: number; end: number }[]) {
  return parts.map((p, i) => ({ index: i + 1, start: p.start, end: p.end, raw: p.raw, text: p.raw.trim() }));
}

function slideOf(over: Partial<ChoreographableSlide> = {}): ChoreographableSlide {
  return {
    bullets: [],
    sourceText: '',
    start: 0,
    end: 10,
    segmentIndices: [],
    narrated: true,
    ...over,
  };
}

describe('normalizeWithMap', () => {
  it('folds to lowercase words and maps every char back to its origin', () => {
    const { norm, map } = normalizeWithMap('  **Cache** the _API_!  ');
    expect(norm).toBe('cache the api');
    expect(map).toHaveLength(norm.length);
    // Each mapped index points at the original character it came from.
    expect('  **Cache** the _API_!  '[map[0]]).toBe('C');
    expect(map).toEqual([...map].sort((a, b) => a - b)); // monotonic
  });

  it('never emits a leading or trailing separator', () => {
    expect(normalizeWithMap('...hello...').norm).toBe('hello');
    expect(normalizeWithMap('!!!').norm).toBe('');
  });
});

describe('timeAtOffset', () => {
  const { segments } = localiseSegments(
    transcriptOf([
      { raw: 'aaaaaaaaaa', start: 0, end: 2 }, // 10 chars over 2s
      { raw: 'bbbbbbbbbb', start: 2, end: 6 }, // 10 chars over 4s
    ]),
    [0, 1],
  );

  it('interpolates inside the covering segment rather than snapping to its start', () => {
    expect(timeAtOffset(segments, 0)).toBeCloseTo(0);
    expect(timeAtOffset(segments, 5)).toBeCloseTo(1); // halfway through segment 1
    expect(timeAtOffset(segments, 15)).toBeCloseTo(4); // halfway through segment 2
  });

  it('holds the last segment for an offset past the end', () => {
    expect(timeAtOffset(segments, 999)).toBeCloseTo(6);
  });

  it('returns null when the slide owns no segments', () => {
    expect(timeAtOffset([], 3)).toBeNull();
  });
});

describe('repairCues', () => {
  it('leaves an already-valid sequence untouched', () => {
    expect(repairCues([1, 2, 3], 0, 10)).toEqual([1, 2, 3]);
  });

  it('borrows LEFTWARD so no cue is pushed past its own narration', () => {
    // Two cues on top of each other: the EARLIER one moves back, not the later.
    const out = repairCues([5, 5], 0, 10);
    expect(out[1]).toBe(5);
    expect(out[0]).toBeCloseTo(5 - MIN_CUE_GAP);
  });

  it('cascades the borrow through a whole clump', () => {
    const out = repairCues([5, 5, 5, 5], 0, 10);
    expect(out[3]).toBe(5);
    for (let i = 1; i < out.length; i++) expect(out[i] - out[i - 1]).toBeCloseTo(MIN_CUE_GAP);
  });

  it('enforces the ceiling so the last element is still readable', () => {
    expect(repairCues([9.9], 0, 8)[0]).toBe(8);
  });

  it('degrades to a pile-up at lo rather than going negative on a tiny window', () => {
    const out = repairCues([0.1, 0.1, 0.1], 0, 0.2);
    expect(Math.min(...out)).toBeGreaterThanOrEqual(0);
    expect(out).toEqual([...out].sort((a, b) => a - b)); // still monotonic
  });

  it('is monotonic for any input', () => {
    const out = repairCues([8, 2, 5, 1], 0, 10);
    expect(out).toEqual([...out].sort((a, b) => a - b));
  });
});

describe('distributeCues', () => {
  it('paces cues across the window', () => {
    expect(distributeCues(4, 0, 8)).toEqual([0, 2, 4, 6]);
  });

  it('handles the degenerate counts', () => {
    expect(distributeCues(0, 0, 8)).toEqual([]);
    expect(distributeCues(1, 3, 8)).toEqual([3]);
  });
});

describe('buildSlideCues — tier 1, anchored', () => {
  // Three sentences, 2 seconds each, whose concatenation IS the section text.
  const transcript = transcriptOf([
    { raw: 'The cache is warmed on boot. ', start: 0, end: 2 },
    { raw: 'Requests are batched by tenant. ', start: 2, end: 4 },
    { raw: 'Failures retry with jitter.', start: 4, end: 6 },
  ]);
  const slide = slideOf({
    bullets: ['The cache is warmed on boot', 'Requests are batched by tenant', 'Failures retry with jitter'],
    sourceText: transcript.map((s) => s.raw).join(''),
    segmentIndices: [0, 1, 2],
    start: 0,
    end: 6,
  });

  it('lands each bullet on the sentence that speaks it', () => {
    const cues = buildSlideCues(slide, transcript);
    expect(cues.mode).toBe('anchored');
    expect(cues.at[cueBullet(0)]).toBeCloseTo(0, 1);
    expect(cues.at[cueBullet(1)]).toBeCloseTo(2, 1);
    expect(cues.at[cueBullet(2)]).toBeCloseTo(4, 1);
  });

  it('puts the title on the slide start, and never lets chrome upstage a bullet', () => {
    const cues = buildSlideCues(slide, transcript);
    expect(cues.at[CUE_TITLE]).toBe(0);
    // Bullet 0 anchors at the slide start here, so the headline's lag is given
    // up rather than pushing it past content that is already being spoken.
    expect(cues.at[CUE_HEADLINE]).toBeLessThanOrEqual(cues.at[cueBullet(0)]);
    expect(cues.at[CUE_HEADLINE]).toBeGreaterThanOrEqual(cues.at[CUE_TITLE]);
  });

  it('gives the headline its beat when the first bullet leaves room', () => {
    const late = transcriptOf([
      { raw: 'A long spoken preamble that belongs to no bullet at all. ', start: 0, end: 5 },
      { raw: 'Failures retry with jitter.', start: 5, end: 8 },
    ]);
    const cues = buildSlideCues(
      slideOf({
        bullets: ['Failures retry with jitter'],
        sourceText: late.map((s) => s.raw).join(''),
        segmentIndices: [0, 1],
        end: 8,
      }),
      late,
    );
    expect(cues.at[CUE_HEADLINE]).toBeGreaterThan(cues.at[CUE_TITLE]);
    expect(cues.at[CUE_HEADLINE]).toBeLessThan(cues.at[cueBullet(0)]);
  });

  it('cues each connector between the two steps it joins', () => {
    const cues = buildSlideCues(slide, transcript);
    expect(cues.at[cueLink(0)]).toBeCloseTo((cues.at[cueBullet(0)] + cues.at[cueBullet(1)]) / 2, 3);
    // n bullets → n-1 links.
    expect(cues.at[cueLink(2)]).toBeUndefined();
  });

  it('does not run backwards when a phrase repeats', () => {
    const repeated = transcriptOf([
      { raw: 'Retry the job. ', start: 0, end: 2 },
      { raw: 'Then retry the job again.', start: 2, end: 4 },
    ]);
    const cues = buildSlideCues(
      slideOf({
        bullets: ['Retry the job', 'Then retry the job again'],
        sourceText: repeated.map((s) => s.raw).join(''),
        segmentIndices: [0, 1],
        end: 4,
      }),
      repeated,
    );
    expect(cues.at[cueBullet(1)]).toBeGreaterThan(cues.at[cueBullet(0)]);
  });

  it('survives markdown decoration between the bullet and the narration', () => {
    const md = transcriptOf([
      { raw: '- **The cache** is `warmed` on boot. ', start: 0, end: 3 },
      { raw: '- Requests are batched.', start: 3, end: 6 },
    ]);
    const cues = buildSlideCues(
      slideOf({
        bullets: ['The cache is warmed on boot', 'Requests are batched'],
        sourceText: md.map((s) => s.raw).join(''),
        segmentIndices: [0, 1],
        end: 6,
      }),
      md,
    );
    expect(cues.mode).toBe('anchored');
    expect(cues.at[cueBullet(1)]).toBeGreaterThanOrEqual(3);
  });
});

describe('buildSlideCues — tier 2, matched', () => {
  it('finds the right sentence for a paraphrased (brain-written) bullet', () => {
    const transcript = transcriptOf([
      { raw: 'We keep a warm cache so the first request is fast. ', start: 0, end: 4 },
      { raw: 'Tenant batching reduces database round trips considerably.', start: 4, end: 8 },
    ]);
    const cues = buildSlideCues(
      slideOf({
        // Neither bullet is a substring — the wording is the model's.
        bullets: ['Cache stays warm for fast requests', 'Batching tenants cuts database round trips'],
        sourceText: transcript.map((s) => s.raw).join(''),
        segmentIndices: [0, 1],
        end: 8,
      }),
      transcript,
    );
    expect(cues.mode).toBe('matched');
    expect(cues.at[cueBullet(0)]).toBeLessThan(4);
    expect(cues.at[cueBullet(1)]).toBeGreaterThanOrEqual(4);
  });

  it('times a match at its own WORD, not at the start of the sentence holding it', () => {
    // The matching words sit at the very END of a 10-second sentence. Snapping to
    // the segment's start would draw the point ~8s before it is spoken.
    const transcript = transcriptOf([
      { raw: 'There is a long preamble here about nothing in particular, and only then do we mention tenant batching. ', start: 0, end: 10 },
      { raw: 'Unrelated closing remark.', start: 10, end: 12 },
    ]);
    const cues = buildSlideCues(
      slideOf({
        bullets: ['Tenant batching, everywhere'],
        sourceText: transcript.map((s) => s.raw).join(''),
        segmentIndices: [0, 1],
        end: 12,
      }),
      transcript,
    );
    expect(cues.mode).toBe('matched');
    // Late in the FIRST segment — inside the sentence that speaks it, near its tail.
    expect(cues.at[cueBullet(0)]).toBeGreaterThan(7);
    expect(cues.at[cueBullet(0)]).toBeLessThanOrEqual(10);
  });

  it('never times a match before the slide has begun', () => {
    const transcript = transcriptOf([{ raw: 'Tenant batching reduces round trips.', start: 20, end: 24 }]);
    const cues = buildSlideCues(
      slideOf({
        bullets: ['Batching tenants cuts round trips'],
        sourceText: transcript[0].raw,
        segmentIndices: [0],
        start: 20,
        end: 24,
      }),
      transcript,
    );
    expect(cues.at[cueBullet(0)]).toBeGreaterThanOrEqual(20);
  });
});

// ── The header's beat ────────────────────────────────────────────────────────
//
// The defect these guard: the first point of a slide arriving on the slide's own
// entrance frame, so title + headline + rule + point all appeared at once and the
// choreography was invisible for the element that establishes it. See HEADER_BEAT.

describe('buildSlideCues — the header gets its beat before the first point', () => {
  const HEADER = { title: 'A title for the slide', headline: 'A sentence that frames it.' };

  it('holds a DISTRIBUTED first point off the slide entrance', () => {
    const transcript = transcriptOf([{ raw: 'Entirely unrelated narration about weather.', start: 4, end: 20 }]);
    const cues = buildSlideCues(
      slideOf({ ...HEADER, bullets: ['Kubernetes ingress', 'Postgres replication'], segmentIndices: [0], start: 4, end: 20 }),
      transcript,
    );
    expect(cues.at[cueBullet(0)]).toBeGreaterThan(cues.at[CUE_TITLE]);
    expect(cues.at[cueBullet(0)]).toBeGreaterThanOrEqual(cues.at[CUE_RULE] + MIN_CUE_GAP);
  });

  it('holds an ANCHORED first point whose words open the narration — by the MINIMUM', () => {
    // The point's own words ARE the first thing said, so there is no "correct" answer:
    // nothing can be drawn before the slide exists. Evidence is a fact and the
    // header's lags are invented, so the fact is nudged by as little as possible —
    // ENTRANCE_BEAT, enough to read as a second event and no more.
    const transcript = transcriptOf([
      { raw: 'Rotate the encryption keys often. ', start: 0, end: 3 },
      { raw: 'Audit privileged sessions continuously.', start: 3, end: 6 },
    ]);
    const cues = buildSlideCues(
      slideOf({
        ...HEADER,
        bullets: ['Rotate the encryption keys often', 'Audit privileged sessions continuously'],
        sourceText: transcript.map((s) => s.raw).join(''),
        segmentIndices: [0, 1],
        end: 6,
      }),
      transcript,
    );
    expect(cues.mode).toBe('anchored');
    expect(cues.at[cueBullet(0)]).toBeCloseTo(MIN_CUE_GAP, 2);
    // …and the point it precedes is untouched: the beat is a floor, not a shift.
    expect(cues.at[cueBullet(1)]).toBeCloseTo(3, 1);
  });

  it('leaves an ANCHORED point that is already clear of the entrance EXACTLY where it is', () => {
    // The common case, and the one that must not be touched at all: the heading is
    // spoken first, so the point's own words start seconds in. A floor that moved this
    // would be trading measured sync for polish, which is the wrong trade.
    const transcript = transcriptOf([
      { raw: 'Security posture, in three parts. ', start: 0, end: 4 },
      { raw: 'Rotate the encryption keys often.', start: 4, end: 7 },
    ]);
    const cues = buildSlideCues(
      slideOf({
        ...HEADER,
        bullets: ['Rotate the encryption keys often'],
        sourceText: transcript.map((s) => s.raw).join(''),
        segmentIndices: [0, 1],
        end: 7,
      }),
      transcript,
    );
    expect(cues.mode).toBe('anchored');
    expect(cues.at[cueBullet(0)]).toBeCloseTo(4, 2);
  });

  it('gives a GUESS the whole header beat, but evidence only the minimum', () => {
    // The two floors, side by side on the same slide shape: the distributed cue has no
    // fact behind it, so it waits for the header; the anchored one has, so it does not.
    const words = transcriptOf([{ raw: 'Rotate the encryption keys often.', start: 0, end: 12 }]);
    const anchored = buildSlideCues(
      slideOf({ ...HEADER, bullets: ['Rotate the encryption keys often'], sourceText: words[0].raw, segmentIndices: [0], end: 12 }),
      words,
    );
    const guessed = buildSlideCues(
      slideOf({ ...HEADER, bullets: ['Zzz unrelated qqq wording'], segmentIndices: [0], end: 12 }),
      words,
    );
    expect(anchored.cues.find((c) => c.key === cueBullet(0))?.source).toBe('anchored');
    expect(guessed.cues.find((c) => c.key === cueBullet(0))?.source).toBe('distributed');
    expect(guessed.at[cueBullet(0)]).toBeGreaterThan(anchored.at[cueBullet(0)]);
  });

  it('waits only for the tiers the slide HAS', () => {
    const transcript = transcriptOf([{ raw: 'Unrelated narration.', start: 0, end: 20 }]);
    const bare = buildSlideCues(slideOf({ bullets: ['Alpha alpha alpha'], segmentIndices: [0], end: 20 }), transcript);
    const full = buildSlideCues(
      slideOf({ ...HEADER, subhead: 'And a quieter line.', bullets: ['Alpha alpha alpha'], segmentIndices: [0], end: 20 }),
      transcript,
    );
    // No header at all: the points ARE the slide, so nothing is waited for.
    expect(bare.at[cueBullet(0)]).toBe(0);
    expect(full.at[cueBullet(0)]).toBeGreaterThan(bare.at[cueBullet(0)]);
  });

  it('is bounded by a share of the window, so a short slide still shows everything', () => {
    const transcript = transcriptOf([{ raw: 'Unrelated.', start: 0, end: 1 }]);
    const cues = buildSlideCues(
      slideOf({ ...HEADER, subhead: 'Quiet line.', bullets: ['Alpha alpha', 'Bravo bravo'], segmentIndices: [0], end: 1 }),
      transcript,
    );
    // The beat cannot eat the whole slide: every cue is still inside the window.
    for (const i of [0, 1]) {
      expect(cues.at[cueBullet(i)]).toBeGreaterThanOrEqual(0);
      expect(cues.at[cueBullet(i)]).toBeLessThanOrEqual(1);
    }
  });
});

describe('buildSlideCues — tier 3, distributed', () => {
  const transcript = transcriptOf([{ raw: 'Entirely unrelated narration about weather.', start: 0, end: 12 }]);

  it('paces unmatched bullets across the slide window', () => {
    const cues = buildSlideCues(
      slideOf({
        bullets: ['Kubernetes ingress', 'Postgres replication', 'Terraform modules'],
        sourceText: transcript[0].raw,
        segmentIndices: [0],
        end: 12,
      }),
      transcript,
    );
    expect(cues.mode).toBe('distributed');
    const at = [0, 1, 2].map((i) => cues.at[cueBullet(i)]);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    // Genuinely spread, not piled at the start.
    expect(at[2] - at[0]).toBeGreaterThan(4);
  });

  it('scales the pacing with the slide length, which a frame stagger cannot', () => {
    const short = buildSlideCues(
      slideOf({ bullets: ['aaa bbb ccc', 'ddd eee fff'], segmentIndices: [0], end: 3 }),
      transcriptOf([{ raw: 'Unrelated.', start: 0, end: 3 }]),
    );
    const long = buildSlideCues(
      slideOf({ bullets: ['aaa bbb ccc', 'ddd eee fff'], segmentIndices: [0], end: 20 }),
      transcriptOf([{ raw: 'Unrelated.', start: 0, end: 20 }]),
    );
    expect(long.at[cueBullet(1)]).toBeGreaterThan(short.at[cueBullet(1)]);
  });

  it('interpolates an unmatched bullet BETWEEN its resolved neighbours', () => {
    const mixed = transcriptOf([
      { raw: 'Alpha runs first. ', start: 0, end: 3 },
      { raw: 'Something else entirely. ', start: 3, end: 6 },
      { raw: 'Gamma runs last.', start: 6, end: 9 },
    ]);
    const cues = buildSlideCues(
      slideOf({
        bullets: ['Alpha runs first', 'Zzz unmatched qqq', 'Gamma runs last'],
        sourceText: mixed.map((s) => s.raw).join(''),
        segmentIndices: [0, 1, 2],
        end: 9,
      }),
      mixed,
    );
    // The middle cue is pinned by its neighbours, not smeared over the slide.
    expect(cues.at[cueBullet(1)]).toBeGreaterThan(cues.at[cueBullet(0)]);
    expect(cues.at[cueBullet(1)]).toBeLessThan(cues.at[cueBullet(2)]);
  });
});

describe('buildSlideCues — tier 4, no narration', () => {
  it('emits no bullet cues so the renderer keeps its frame stagger', () => {
    const cues = buildSlideCues(
      slideOf({ bullets: ['One', 'Two'], segmentIndices: [], narrated: false, start: 4, end: 6 }),
      [],
    );
    expect(cues.mode).toBe('stagger');
    expect(cues.at[cueBullet(0)]).toBeUndefined();
    // The structural cues still exist and sit inside the slide's own window.
    expect(cues.at[CUE_TITLE]).toBe(4);
  });
});

describe('buildSlideCues — invariants that must hold for EVERY tier', () => {
  const cases: [string, ChoreographableSlide, ReturnType<typeof transcriptOf>][] = [
    [
      'anchored',
      slideOf({
        bullets: ['Alpha beta gamma', 'Delta epsilon zeta'],
        sourceText: 'Alpha beta gamma. Delta epsilon zeta.',
        segmentIndices: [0, 1],
        end: 4,
      }),
      transcriptOf([
        { raw: 'Alpha beta gamma. ', start: 0, end: 2 },
        { raw: 'Delta epsilon zeta.', start: 2, end: 4 },
      ]),
    ],
    [
      'crammed — four bullets in a 1.2s slide',
      slideOf({ bullets: ['aaaa', 'bbbb', 'cccc', 'dddd'], segmentIndices: [0], start: 0, end: 1.2 }),
      transcriptOf([{ raw: 'Short.', start: 0, end: 1.2 }]),
    ],
    [
      'mid-deck slide that does not start at zero',
      slideOf({
        bullets: ['Warm the cache', 'Batch the writes'],
        sourceText: 'Warm the cache. Batch the writes.',
        segmentIndices: [0, 1],
        start: 30,
        end: 36,
      }),
      transcriptOf([
        { raw: 'Warm the cache. ', start: 30, end: 33 },
        { raw: 'Batch the writes.', start: 33, end: 36 },
      ]),
    ],
  ];

  it.each(cases)('%s: cues are monotonic and inside the slide window', (_name, slide, transcript) => {
    const cues = buildSlideCues(slide, transcript);
    const bullets = slide.bullets.map((_, i) => cues.at[cueBullet(i)]);
    expect(bullets.every((t) => Number.isFinite(t))).toBe(true);
    expect(bullets).toEqual([...bullets].sort((a, b) => a - b));
    for (const t of Object.values(cues.at)) {
      expect(t).toBeGreaterThanOrEqual(slide.start);
      expect(t).toBeLessThanOrEqual(Math.max(slide.start, slide.end - MIN_ELEMENT_SECONDS) + 1e-6);
    }
  });
});

describe('attachCues', () => {
  it('adds cues without mutating the input slides', () => {
    const slides = [slideOf({ bullets: ['One two three'], segmentIndices: [0], end: 4 })];
    const out = attachCues(slides, transcriptOf([{ raw: 'One two three.', start: 0, end: 4 }]));
    expect(out[0].cues.at[CUE_TITLE]).toBe(0);
    expect('cues' in slides[0]).toBe(false);
  });

  it('honours a forced distributed mode (the theme opt-out)', () => {
    const transcript = transcriptOf([{ raw: 'Alpha beta. Gamma delta.', start: 0, end: 8 }]);
    const out = attachCues(
      [slideOf({ bullets: ['Alpha beta', 'Gamma delta'], sourceText: transcript[0].raw, segmentIndices: [0], end: 8 })],
      transcript,
      { mode: 'distributed' },
    );
    expect(out[0].cues.mode).toBe('distributed');
  });
});

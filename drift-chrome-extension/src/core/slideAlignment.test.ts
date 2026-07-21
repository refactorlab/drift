// THE precondition test. Everything about the deck's timing — slide boundaries,
// element cues, the video export — is arithmetic over character offsets, and
// that arithmetic is only valid while this holds:
//
//     sections.map(s => s.text).join('') === transcript.map(s => s.raw).join('')
//
// No type enforces it. It is an emergent property of two modules that today
// happen to produce lossless partitions of the same string: markdownSections
// (which slices the source) and ttsBatch.alignRawSegments (which slices the
// speech source). Either one could break it with a one-line change, and NOTHING
// WOULD FAIL — the offsets would just shift and every slide after the divergence
// would be timed a little wrong.
//
// So this file drives the REAL sectioner, the REAL sanitiser and the REAL
// aligner over deliberately hostile markdown and asserts the invariant end to
// end. No fakes stand in for the parts under test: a fake that reproduces the
// partition by construction would pass forever while production drifted.
//
// If something here fails, do not relax the assertion. Find which construct
// stopped round-tripping — `verifyAlignment().divergesAt` points at the exact
// character — and fix the module that dropped it.

import { describe, it, expect } from 'vitest';
import { splitMarkdownSections } from './markdownSections';
import { speechSourceFor, alignSectionsToAudio, verifyAlignment } from './slideTiming';
import { alignRawSegments } from './ttsBatch';
import { prepareForTts, sanitizeForTts } from './ttsSanitize';
import { buildSlideCues, cueBullet } from './slideChoreography';
import { deterministicSlide } from './presentation';

/** Every markdown construct that has ever plausibly threatened the invariant:
 *  fenced code, tables, links, images, entities, unicode, thousands separators,
 *  long digit runs, acronyms, a sentence past the sanitiser's 120-char cap, and
 *  headings at three depths. */
const HOSTILE = `# Release Notes

Some intro prose about the **cache** layer and why it \`matters\`.

## Performance

\`\`\`ts
const cache = new Map<string, Entry>();
export function warm(keys: string[]) { keys.forEach((k) => cache.set(k, load(k))); }
\`\`\`

- Warm the cache on boot, which takes about 12,345 ms in the worst case
- Batch requests by tenant to cut database round trips
- Retry failures with exponential jitter

| Metric | Before | After |
| --- | --- | --- |
| p99 | 120ms | 45ms |

See [the RFC](https://example.com/rfc) and ![diagram](img.png).

> A blockquote with an em-dash — and "smart quotes".

## Rollout Phase 2

We shipped to 5% of traffic on 2024-01-15. The error budget held at 99.95%.
A very long sentence that goes on and on and needs to be split because it comfortably exceeds the defensive maximum length cap that the sanitiser enforces before handing anything to espeak.

### Cafe resume naive unicode check

Deployment finished. Commit a1b2c3d4e5f6a7b8c9d0 landed clean.
`;

const DOCS: [string, string][] = [
  ['hostile markdown', HOSTILE],
  ['prose only', 'Just one paragraph with no markdown at all. It has two sentences.'],
  ['headings only', '# One\n\n## Two\n\n### Three\n'],
  ['a single word', 'Hello.'],
  ['trailing whitespace and blank lines', '# Title\n\n\nBody text here.   \n\n\n'],
];

const words = (s: string) => s.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/**
 * Run the real pipeline up to the point of alignment, with synthetic but
 * REALISTIC timings (speech rate is roughly constant per word, so seconds are
 * proportional to spoken word count). The audio model itself is irrelevant to
 * the invariant under test — the boundaries are what matter.
 */
function pipeline(markdown: string, maxTokens = 120) {
  const sections = splitMarkdownSections(markdown, { maxTokens, hardBreakLevel: 2 });
  const speech = speechSourceFor(sections);
  const cleaned = prepareForTts(speech);
  const batches = cleaned.split(/(?<=\.)\s+/).filter(Boolean);
  const raws = alignRawSegments(speech, batches);

  let t = 0;
  const transcript = batches.map((b, i) => {
    const start = t;
    t += Math.max(0.2, words(b).length * 0.3);
    return { index: i + 1, start, end: t, text: b, raw: raws[i] };
  });
  return { sections, speech, transcript, total: t };
}

describe('the precondition, over real markdown', () => {
  it.each(DOCS)('%s: sections rejoin to exactly the speech source', (_name, md) => {
    const { sections, speech } = pipeline(md);
    expect(sections.map((s) => s.text).join('')).toBe(speech);
  });

  it.each(DOCS)('%s: the transcript rejoins to exactly the speech source', (_name, md) => {
    const { speech, transcript } = pipeline(md);
    expect(transcript.map((s) => s.raw).join('')).toBe(speech);
  });

  it.each(DOCS)('%s: verifyAlignment agrees the mapping is exact', (_name, md) => {
    const { sections, transcript } = pipeline(md);
    const report = verifyAlignment(sections.map((s) => s.text), transcript);
    expect(report.issues).toEqual([]);
    expect(report.exact).toBe(true);
    expect(report.driftChars).toBe(0);
    expect(report.divergesAt).toBe(-1);
  });

  it('holds at every granularity the UI offers', () => {
    // The granularity knob changes how many sections there are, which changes
    // every offset — so it is a genuinely different arrangement of the same text.
    for (const maxTokens of [20, 120, 250, 500]) {
      const { sections, speech, transcript } = pipeline(HOSTILE, maxTokens);
      expect(sections.map((s) => s.text).join('')).toBe(speech);
      expect(verifyAlignment(sections.map((s) => s.text), transcript).exact).toBe(true);
    }
  });
});

describe('what the sections actually hear', () => {
  // The invariant above is structural. THIS is the semantic consequence, and the
  // thing a viewer would notice: a slide must be on screen while the narrator is
  // saying that slide's own words, not the previous section's.
  //
  // PERFECT purity is NOT achievable, and the reason is worth knowing rather than
  // asserting away. A markdown heading carries no terminal punctuation, so once
  // the sanitiser folds newlines to spaces, "## Rollout Phase 2" and the sentence
  // beneath it become ONE spoken sentence — and therefore one transcript segment
  // straddling a section boundary. `assignSegmentsToSections` gives such a
  // segment to whichever section it overlaps most, which is the right call, but
  // it means the winning section hears a few words of its neighbour.
  //
  // So the bar is MAJORITY per section (the segment landed on the right side of
  // the boundary) plus a high aggregate (straddles stay rare). Both would collapse
  // immediately under real offset drift, which is what this is guarding.
  it('is dominated by its own words in every section, and near-pure overall', () => {
    const { sections, transcript, total } = pipeline(HOSTILE);
    const timings = alignSectionsToAudio(sections.map((s) => s.text), transcript, { totalDuration: total });

    let heardAll = 0;
    let ownAll = 0;

    for (const [i, section] of sections.entries()) {
      const own = new Set(words(sanitizeForTts(section.text)));
      const heard = timings[i].segmentIndices.flatMap((j) => words(transcript[j].text));
      if (!heard.length) continue; // a silent heading card owns no audio

      const hits = heard.filter((w) => own.has(w)).length;
      heardAll += heard.length;
      ownAll += hits;

      expect(
        hits / heard.length,
        `section ${i} (${section.headingPath.join(' › ')}) is mostly hearing another section`,
      ).toBeGreaterThan(0.5);
    }

    // Measured at 0.9801 on this document (4 sections, 16 segments). The floor
    // sits well below that so heading-straddle noise does not make the suite
    // flaky, but far above what any real offset drift would survive.
    expect(ownAll / heardAll).toBeGreaterThan(0.9);
  });

  it('covers the whole narration with no gaps and no overlaps', () => {
    const { sections, transcript, total } = pipeline(HOSTILE);
    const timings = alignSectionsToAudio(sections.map((s) => s.text), transcript, { totalDuration: total });

    expect(timings[0].start).toBe(0);
    expect(timings[timings.length - 1].end).toBeCloseTo(total, 2);
    for (let i = 1; i < timings.length; i++) expect(timings[i].start).toBe(timings[i - 1].end);
  });

  it('assigns every segment to exactly one section', () => {
    const { sections, transcript, total } = pipeline(HOSTILE);
    const timings = alignSectionsToAudio(sections.map((s) => s.text), transcript, { totalDuration: total });
    const claimed = timings.flatMap((t) => t.segmentIndices).sort((a, b) => a - b);
    expect(claimed).toEqual(transcript.map((_, i) => i));
  });
});

describe('element cues ride the same alignment', () => {
  it('cues every bullet inside the window its own section owns', () => {
    const { sections, transcript, total } = pipeline(HOSTILE);
    const timings = alignSectionsToAudio(sections.map((s) => s.text), transcript, { totalDuration: total });

    for (const [i, section] of sections.entries()) {
      const slide = { ...deterministicSlide(section, i), ...timings[i] };
      const cues = buildSlideCues(slide, transcript);
      for (let b = 0; b < slide.bullets.length; b++) {
        const at = cues.at[cueBullet(b)];
        if (at == null) continue; // silent slide → renderer's frame stagger
        expect(at).toBeGreaterThanOrEqual(slide.start);
        expect(at).toBeLessThanOrEqual(slide.end);
      }
    }
  });
});

describe('verifyAlignment catches a broken precondition', () => {
  // The tests above prove it holds TODAY. These prove the guard would actually
  // fire tomorrow — a checker that only ever returns ok is not a checker.
  const sectionTexts = ['Alpha runs first. ', 'Beta runs second.'];
  const good = [
    { index: 1, start: 0, end: 2, text: 'Alpha runs first.', raw: 'Alpha runs first. ' },
    { index: 2, start: 2, end: 4, text: 'Beta runs second.', raw: 'Beta runs second.' },
  ];

  it('passes the intact case', () => {
    expect(verifyAlignment(sectionTexts, good).exact).toBe(true);
  });

  it('flags dropped text and points at the divergence', () => {
    const dropped = [good[0], { ...good[1], raw: 'Beta second.' }]; // "runs " lost
    const report = verifyAlignment(sectionTexts, dropped);
    expect(report.exact).toBe(false);
    expect(report.driftChars).toBe(5);
    expect(report.divergesAt).toBe(23);
    expect(report.issues.map((i) => i.kind)).toContain('partition-drift');
  });

  it('flags a same-length substitution, which a length check alone would miss', () => {
    const swapped = [good[0], { ...good[1], raw: 'Beta runs SECOND.' }];
    const report = verifyAlignment(sectionTexts, swapped);
    expect(report.exact).toBe(false);
    expect(report.driftChars).toBe(0); // identical length…
    expect(report.divergesAt).toBeGreaterThan(0); // …but caught anyway
  });

  it('flags an empty transcript rather than silently timing nothing', () => {
    const report = verifyAlignment(sectionTexts, []);
    expect(report.issues.map((i) => i.kind)).toContain('no-transcript');
  });

  it('reports silent sections without calling them errors', () => {
    const withSilent = ['## Heading only\n', ...sectionTexts];
    const report = verifyAlignment(withSilent, [
      { index: 1, start: 0, end: 2, text: 'x', raw: '## Heading only\nAlpha runs first. ' },
      good[1],
    ]);
    expect(report.exact).toBe(true);
    // The one segment spans both sections but overlaps the SECOND more (18 chars
    // of prose vs 16 of heading), so it is section 0 — the heading — left silent.
    expect(report.silentSections).toEqual([0]);
    expect(report.issues).toEqual([]); // a title card is not a failure
  });
});


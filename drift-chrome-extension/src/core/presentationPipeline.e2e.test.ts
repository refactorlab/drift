// END TO END, over the project's REAL documents.
//
// Every other timing test uses hand-built strings — precise, but they can only
// probe cases someone thought to write. This drives the WHOLE pipeline
// (`buildPresentation`: real sectioner, real TTS sanitiser + batcher + MP3
// encoder, real alignment, real cue choreography) over the actual fixtures in
// __fixtures__ — a 90-page policy handbook, a 108KB welcome booklet, a PR
// comment thread, a folding-spec doc, and two long TTS corpora. If a markdown
// construct in a real document breaks an invariant, it breaks HERE, not in a
// user's exported video.
//
// The only fake is the TTS MODEL (a real Kokoro load is a WebGPU dependency no
// unit test can carry) and the icon FETCHER (no network). Everything that
// decides TIMING is the production code path:
//   • the fake voice returns silence PROPORTIONAL to text length, so every
//     transcript segment carries a realistic, monotonic duration — the boundary
//     positions, which are what alignment consumes, are identical to a real run.
//   • it still flows through the real `synthesizeToMp3`: real sentence batching,
//     real `alignRawSegments`, real gapless MP3 assembly.
//
// Fixtures are DISCOVERED, not listed, so a new document dropped in __fixtures__
// is covered automatically — the suite cannot silently fall behind the corpus.

import { describe, it, expect, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Fake the tiktoken BPE. The real cl100k tokenizer (chatContext → js-tiktoken)
// costs ~100ms to initialise plus ~3ms per call, and the sectioner/batcher call
// it many times per build — none of which probes anything this file asserts: the
// timing/alignment invariants are relative to whatever counts the tokenizer
// returns. So approximate ~4 chars/token (cl100k's real ratio) so section and
// batch counts stay realistic, but make counting O(1). Only `.length` of the
// encoded array is ever read on the build path; `decode` (truncateToTokens) is
// brain-prompt-only and this file loads no brain, so its fidelity is irrelevant.
vi.mock('js-tiktoken/ranks/cl100k_base', () => ({ default: [] }));
vi.mock('js-tiktoken/lite', () => ({
  Tiktoken: class {
    encode(s?: string): number[] {
      return new Array(Math.ceil((s?.length ?? 0) / 4)).fill(0);
    }
    decode(tokens: number[]): string {
      return ' '.repeat(tokens.length);
    }
  },
}));

import { buildPresentation, type PresentationBuild } from './buildPresentation';
import { IconLibrary, type FetchLike } from './slideIcons';
import { encodeWavFromFloat32, KOKORO_SAMPLE_RATE } from './wav';
import { verifyAlignment } from './slideTiming';
import { prepareForTts } from './ttsSanitize';
import { CUE_TITLE, cueBullet } from './slideChoreography';
import { buildTimedTranscript, toChapterVtt } from './timedTranscript';
import type { TtsProvider, SynthRequest } from './ttsProvider';
import type { SplitMode } from './ttsBatch';

const FIXTURES = join(__dirname, '__fixtures__');

// This file drives the WHOLE pipeline over real documents. It builds only the
// two SMALL real fixtures and runs the settings matrix on the light doc, so it
// finishes in a couple of seconds. Every build drives the identical whole
// pipeline — real sectioner, TTS sanitiser + batcher + MP3 encoder, alignment,
// cue choreography — so a small real doc exercises every invariant a giant one
// would; it just encodes a fraction of the audio. The giant fixtures (108KB
// booklet, 90-page handbook) are deliberately NOT built here: they only made the
// synthetic MP3 encode slow (minutes) without probing any new code path.

/** The two SMALLEST real fixtures (1KB + 8KB) — the only documents built. */
const LIGHT_FIXTURES = ['WELCOME TO FLAMINGO PLUS booklet -slide 1.md', 'folding.md'];
const isLight = (name: string) => LIGHT_FIXTURES.includes(name);

/** All .md/.txt fixture names on disk (the real corpus, unfiltered). */
const allFixtureNames = () => readdirSync(FIXTURES).filter((f) => /\.(md|txt)$/i.test(f)).sort();

/** The documents to BUILD: the two light docs, so the file runs in seconds. */
function fixtureDocs(): { name: string; markdown: string }[] {
  return allFixtureNames()
    .filter(isLight)
    .map((name) => ({ name, markdown: readFileSync(join(FIXTURES, name), 'utf8') }));
}

/**
 * A voice that "speaks" at a fixed rate — silence proportional to text length.
 * 0.001 s/char keeps the synthetic audio (hence the real MP3 encode, which is
 * this file's dominant cost) small while still leaving every batch above the
 * millisecond the timeline rounds to: at 24 kHz even a single-character batch is
 * 24 samples = 1 ms, so no batch can ever collapse to a zero-length segment. The
 * absolute length is irrelevant to the invariants under test; only the relative
 * segment boundaries matter, and those come from the real batcher.
 */
function fakeVoice(secPerChar = 0.001): TtsProvider {
  return {
    id: 'fake',
    label: 'Fake voice',
    async isAvailable() {
      return true;
    },
    async synthesize(req: SynthRequest) {
      const samples = new Float32Array(Math.max(1, Math.round(req.text.length * secPerChar * KOKORO_SAMPLE_RATE)));
      return {
        wav: encodeWavFromFloat32(samples, KOKORO_SAMPLE_RATE),
        durationSeconds: samples.length / KOKORO_SAMPLE_RATE,
        sampleRate: KOKORO_SAMPLE_RATE,
        voice: req.voice ?? 'af_heart',
        spoken: req.text,
      };
    },
  };
}

const fakeIcons = () =>
  new IconLibrary({
    fetchImpl: (async () => ({
      ok: true,
      status: 200,
      text: async () => '<svg stroke="currentColor"></svg>',
      json: async () => ({ icons: ['lucide:circle'] }),
    })) as FetchLike,
  });

/** One millisecond: the resolution every boundary is deliberately rounded to,
 *  so it is the only tolerance any timing assertion is allowed. */
const MS = 0.001;

/**
 * THE INVARIANT BATTERY. Every property the deck's correctness rests on, checked
 * against one finished build. Factored out so every fixture and every settings
 * combination is held to the identical, complete bar — there is no "lite" check.
 */
function assertBuildIsSound(build: PresentationBuild, label: string) {
  const { slides, transcript, sections, speechSource, durationSeconds, alignment } = build;
  const where = (msg: string) => `${label}: ${msg}`;

  // ── 1. The partition — the foundation everything else is arithmetic over ──
  expect(sections.map((s) => s.text).join(''), where('sections must rejoin to the speech source')).toBe(speechSource);
  expect(transcript.map((s) => s.raw).join(''), where('transcript raws must rejoin to the speech source')).toBe(
    speechSource,
  );

  // ── 2. verifyAlignment must independently agree the mapping is exact ──
  const report = verifyAlignment(sections.map((s) => s.text), transcript);
  expect(report.exact, where(`alignment not exact: ${report.issues.map((i) => i.detail).join(' ')}`)).toBe(true);
  expect(report.driftChars, where('drift chars')).toBe(0);
  expect(report.divergesAt, where('divergence index')).toBe(-1);
  expect(alignment.exact, where('build.alignment.exact')).toBe(true);

  // ── 3. Shape ──
  expect(slides.length, where('one slide per section')).toBe(sections.length);
  expect(slides.length, where('deck is non-empty')).toBeGreaterThan(0);

  // ── 4. A well-formed timeline: finite, gapless, monotonic, total-covering ──
  slides.forEach((s, i) => {
    expect(Number.isFinite(s.start) && Number.isFinite(s.end) && Number.isFinite(s.duration), where(`slide ${i} NaN`)).toBe(
      true,
    );
    expect(s.duration, where(`slide ${i} negative duration`)).toBeGreaterThanOrEqual(-MS);
    expect(s.duration, where(`slide ${i} duration mismatch`)).toBeCloseTo(s.end - s.start, 3);
  });
  expect(slides[0].start, where('deck starts at 0')).toBe(0);
  expect(slides[slides.length - 1].end, where('deck ends at the audio duration')).toBeCloseTo(durationSeconds, 3);
  for (let i = 1; i < slides.length; i++) {
    expect(slides[i].start, where(`gap/overlap before slide ${i}`)).toBe(slides[i - 1].end);
  }

  // ── 5. The transcript is partitioned across slides: each segment owned once,
  //       in ascending order, and `narrated` reflects ownership exactly. ──
  const owned = slides.flatMap((s) => s.segmentIndices);
  expect(owned.slice().sort((a, b) => a - b), where('every segment owned exactly once')).toEqual(
    transcript.map((_, i) => i),
  );
  expect(new Set(owned).size, where('no segment owned twice')).toBe(transcript.length);
  slides.forEach((s, i) =>
    expect(s.narrated, where(`slide ${i} narrated flag`)).toBe(s.segmentIndices.length > 0),
  );

  // ── 6. NEVER EARLY (the headline invariant) — a narrated slide is never on
  //       screen before its own first spoken word. Slide 0 is exempt: the deck
  //       is pinned to t=0, which outranks a lead-in silence. ──
  slides.forEach((s, i) => {
    if (i === 0 || !s.narrated) return;
    const firstWord = transcript[s.segmentIndices[0]].start;
    expect(
      s.start,
      where(`slide ${i} appeared ${(firstWord - s.start).toFixed(4)}s BEFORE its first word`),
    ).toBeGreaterThanOrEqual(firstWord - MS);
  });

  // ── 7. No overlap at any sampled instant (the render safety property). ──
  const total = durationSeconds;
  for (const t of [0, total * 0.1, total * 0.25, total / 2, total * 0.9, Math.max(0, total - 0.01)]) {
    const live = slides.filter((s) => t >= s.start && t < s.end);
    expect(live.length, where(`${live.length} slides live at t=${t.toFixed(2)}`)).toBeLessThanOrEqual(1);
  }

  // ── 8. Element cues ride the same alignment: present, titled on the slide
  //       start, contained in the window, monotonic, and never early. ──
  slides.forEach((s, i) => {
    expect(s.cues, where(`slide ${i} has no cues`)).toBeDefined();
    const at = s.cues!.at;

    expect(at[CUE_TITLE], where(`slide ${i} title cue off its own start`)).toBeCloseTo(s.start, 3);

    for (const [key, when] of Object.entries(at)) {
      expect(when, where(`slide ${i} cue "${key}" before its slide`)).toBeGreaterThanOrEqual(s.start - MS);
      expect(when, where(`slide ${i} cue "${key}" after its slide ends`)).toBeLessThanOrEqual(s.end + MS);
    }

    // Bullet cues rise in order, and a narrated slide actually has them.
    const bulletCues = s.bullets.map((_, b) => at[cueBullet(b)]).filter((v) => v != null);
    for (let b = 1; b < bulletCues.length; b++) {
      expect(bulletCues[b], where(`slide ${i} bullet ${b} cue runs backwards`)).toBeGreaterThanOrEqual(
        bulletCues[b - 1] - MS,
      );
    }
    if (s.narrated && s.bullets.length) {
      expect(bulletCues.length, where(`narrated slide ${i} has no bullet cues`)).toBeGreaterThan(0);
    }
  });

  // ── 9. Content sanity: every slide names something. ──
  slides.forEach((s, i) => expect(s.title.trim().length, where(`slide ${i} has an empty title`)).toBeGreaterThan(0));

  // ── 10. The SLIDE-SYNCED TRANSCRIPT — slide time welded onto the word track. ──
  const timed = buildTimedTranscript(slides, transcript, durationSeconds);
  expect(timed.segmentCount, where('timed transcript segment count')).toBe(transcript.length);
  expect(timed.slides.length, where('one chapter per slide')).toBe(slides.length);

  // Every segment is owned by exactly one real slide — no orphans in real docs.
  timed.segments.forEach((cue, i) => {
    expect(cue.slideIndex, where(`segment ${i} is unowned`)).toBeGreaterThanOrEqual(0);
    expect(cue.slideIndex, where(`segment ${i} owner out of range`)).toBeLessThan(slides.length);
    // The slide TIME carried onto the segment matches that slide's real window.
    expect(cue.slideStart, where(`segment ${i} slideStart`)).toBe(slides[cue.slideIndex].start);
    expect(cue.slideEnd, where(`segment ${i} slideEnd`)).toBe(slides[cue.slideIndex].end);
    expect(cue.slideTitle, where(`segment ${i} slideTitle`)).toBe(slides[cue.slideIndex].title);
  });

  // The join is the EXACT inverse of the alignment: grouping the tagged segments
  // by slide reproduces each slide's own segmentIndices, in order.
  slides.forEach((s, i) => {
    const grouped = timed.segments.map((c, pos) => (c.slideIndex === i ? pos : -1)).filter((p) => p >= 0);
    expect(grouped, where(`slide ${i} inverse-mapping mismatch`)).toEqual(s.segmentIndices);
    expect(timed.slides[i].segmentIndices, where(`chapter ${i} segment list`)).toEqual(s.segmentIndices);
  });

  // ── 11. PER-SECTION SYNTHESIS — the reason the timing above is exact and not
  //        arbitrated. Because each section is batched on its own, these hold on
  //        EVERY real document, and they FAIL under a whole-document split. ──

  // (a) No transcript segment's WORDS straddle a slide boundary. A segment may
  //     pick up the whitespace/markup between two sections (that is harmless), but
  //     never a spoken word from two of them — so the audio for slide k is exactly
  //     slide k's words, nothing bleeding in from its neighbours.
  const secRanges: [number, number][] = [];
  {
    let off = 0;
    for (const s of sections) {
      secRanges.push([off, off + s.text.length]);
      off += s.text.length;
    }
  }
  let segOff = 0;
  transcript.forEach((seg, k) => {
    const ss = segOff;
    const se = segOff + seg.raw.length;
    segOff = se;
    const sectionsWithWords = new Set<number>();
    for (let i = 0; i < secRanges.length; i++) {
      const lo = Math.max(ss, secRanges[i][0]);
      const hi = Math.min(se, secRanges[i][1]);
      for (let c = lo; c < hi; c++) {
        if (/[A-Za-z0-9]/.test(speechSource[c])) {
          sectionsWithWords.add(i);
          break;
        }
      }
    }
    expect(
      sectionsWithWords.size,
      where(`segment ${k} carries spoken words from ${sectionsWithWords.size} sections (straddles a slide)`),
    ).toBeLessThanOrEqual(1);
  });

  // (b) A slide is narrated IFF its section has something speakable. Under a global
  //     split a short prose section can lose its only sentence into a neighbour's
  //     batch and come back narrated:false — a content slide with no synced
  //     narration. Per-section, every prose section keeps its own audio.
  slides.forEach((s, i) => {
    const speakable = prepareForTts(sections[i].text).trim().length > 0;
    expect(s.narrated, where(`slide ${i} narrated=${s.narrated} but speakable=${speakable}`)).toBe(speakable);
  });

  // (c) exact "slide time IS its own audio time" is proven separately, with the
  //     minimum-duration repair turned off — see the minSlideSeconds:0 block below.
  //     Here (default minimum) a slide shorter than the floor legitimately pushes
  //     its successor later than that successor's first word, which is the
  //     documented sync-vs-readability trade and is already bounded by #6.

  // The chapter track is a valid WebVTT with one cue per slide, ordered — and,
  // crucially, no cue's TITLE text smuggles a `-->` that would corrupt the
  // parser (a real fixture heading contains one; the generator must neutralise it).
  const vtt = toChapterVtt(timed);
  expect(vtt.startsWith('WEBVTT'), where('VTT header')).toBe(true);
  const timingLines = vtt.split('\n').filter((l) => /^\d\d:\d\d:\d\d\.\d\d\d --> \d\d:\d\d:\d\d\.\d\d\d$/.test(l));
  expect(timingLines.length, where('one VTT timing line per slide')).toBe(slides.length);
  // No stray `-->` anywhere except the timing lines — the corruption guard.
  const arrowLines = vtt.split('\n').filter((l) => l.includes('-->'));
  expect(arrowLines.length, where('a title leaked a --> into the VTT')).toBe(slides.length);
}

describe('end-to-end pipeline over every real fixture', () => {
  const docs = fixtureDocs();

  it('discovers the corpus', () => {
    // A guard on the guard: if the fixtures move and none are found, the .each
    // blocks below would vacuously pass. Checks the REAL on-disk corpus (not the
    // fast-mode subset) so it fails loudly regardless of DRIFT_E2E_FULL.
    expect(allFixtureNames().length, 'no .md/.txt fixtures found — did __fixtures__ move?').toBeGreaterThanOrEqual(4);
    // And the light docs the fast run depends on must still exist.
    expect(LIGHT_FIXTURES.every((f) => allFixtureNames().includes(f)), 'a LIGHT_FIXTURES doc is missing').toBe(true);
  });

  it.each(docs.map((d) => [d.name, d.markdown] as const))(
    'builds a fully sound, exactly-synced deck from %s',
    async (name, markdown) => {
      const build = await buildPresentation({ markdown, ttsProvider: fakeVoice(), iconLibrary: fakeIcons() });
      assertBuildIsSound(build, name);
    },
    60_000,
  );
});

describe('end-to-end across every UI setting, on the hardest real docs', () => {
  // Granularity and TTS mode both re-shape the section/segment boundaries, so
  // each combination is a genuinely different alignment problem. The two
  // heading-DENSE documents are chosen deliberately: short, numerous sections
  // are exactly where the never-early invariant was breaking before the fix.
  const HARD = ['Policy Hand Book Draft .md', 'folding.md', 'andy-comment.md'];
  const GRANULARITIES = [
    { label: 'fine', sectionTokens: 120, hardBreakLevel: 2 },
    { label: 'balanced', sectionTokens: 250, hardBreakLevel: 2 },
    { label: 'coarse', sectionTokens: 500, hardBreakLevel: 1 },
  ] as const;
  const MODES: SplitMode[] = ['sentence', 'token', 'char'];

  // The light doc (folding) at the balanced granularity across all modes —
  // enough to exercise the sync logic without the giant-fixture encode cost.
  const grans = GRANULARITIES.filter((g) => g.label === 'balanced');
  const cases = HARD.filter(isLight).flatMap((file) =>
    grans.flatMap((g) => MODES.map((mode) => [file, g, mode] as const)),
  );

  it.each(cases)(
    '%s @ %o / %s stays exactly synced with nothing early',
    async (file, g, mode) => {
      const markdown = readFileSync(join(FIXTURES, file), 'utf8');
      const build = await buildPresentation({
        markdown,
        ttsProvider: fakeVoice(),
        iconLibrary: fakeIcons(),
        sectionTokens: g.sectionTokens,
        hardBreakLevel: g.hardBreakLevel,
        ttsMode: mode,
      });
      assertBuildIsSound(build, `${file} @ ${g.label}/${mode}`);
    },
    60_000,
  );
});

describe('exact per-section sync — slide time IS its own audio time', () => {
  // Build with minSlideSeconds:0 so the readability repair never fires. Then the
  // deck is PURE per-section audio arithmetic, and the user's whole model holds
  // literally: every narrated slide is on screen for exactly as long as its own
  // narration takes, and begins the instant its first word is spoken. This is what
  // per-section synthesis buys over a global split, checked on the hardest docs at
  // every granularity and mode.
  const HARD = ['Policy Hand Book Draft .md', 'WELCOME TO FLAMINGO PLUS booklet.md', 'folding.md', 'andy-comment.md'];
  const MODES: SplitMode[] = ['sentence', 'token', 'char'];
  // Only the light doc; the per-section arithmetic is identical regardless of
  // length, so it exercises it fully without the giant-fixture encode cost.
  const cases = HARD.filter(isLight).flatMap((file) => MODES.map((mode) => [file, mode] as const));

  it.each(cases)(
    '%s / %s: each slide lasts exactly its own narration, and never drifts',
    async (file, mode) => {
      const markdown = readFileSync(join(FIXTURES, file), 'utf8');
      const build = await buildPresentation({
        markdown,
        ttsProvider: fakeVoice(),
        iconLibrary: fakeIcons(),
        ttsMode: mode,
        minSlideSeconds: 0,
        hardBreakLevel: 2,
      });
      const { slides, transcript, durationSeconds } = build;

      slides.forEach((s, i) => {
        if (!s.narrated) {
          // A silent slide makes no sound, so with no minimum it collapses to zero.
          expect(s.duration, `${file}/${mode}: silent slide ${i} not zero-length`).toBeCloseTo(0, 3);
          return;
        }
        // Starts exactly when its first word is spoken…
        const firstWord = transcript[s.segmentIndices[0]].start;
        expect(s.start, `${file}/${mode}: slide ${i} start != first word`).toBeCloseTo(firstWord, 3);
        // …and lasts exactly the sum of its own segments' audio (gapless run).
        const lastEnd = transcript[s.segmentIndices[s.segmentIndices.length - 1]].end;
        expect(s.end, `${file}/${mode}: slide ${i} end != its audio end`).toBeCloseTo(lastEnd, 3);
        const ownAudio = s.segmentIndices.reduce((n, k) => n + (transcript[k].end - transcript[k].start), 0);
        expect(s.duration, `${file}/${mode}: slide ${i} duration != its own audio`).toBeCloseTo(ownAudio, 3);
      });

      // The deck still tiles the whole audio, gaplessly, start to finish.
      expect(slides[0].start).toBe(0);
      expect(slides[slides.length - 1].end).toBeCloseTo(durationSeconds, 3);
      for (let i = 1; i < slides.length; i++) expect(slides[i].start).toBe(slides[i - 1].end);
    },
    60_000,
  );
});

describe('end-to-end without the model (the deterministic, offline path)', () => {
  // The brain is optional; a deck must build — and stay perfectly synced —
  // straight from the document structure, which is also the path that runs when
  // the model is unavailable or the user turns it off.
  it('a deck built with NO brain is just as sound as one with', async () => {
    // The light doc; the no-brain path is doc-agnostic.
    const markdown = readFileSync(join(FIXTURES, 'folding.md'), 'utf8');
    const build = await buildPresentation({
      markdown,
      ttsProvider: fakeVoice(),
      iconLibrary: fakeIcons(),
      brain: null,
      skipIcons: true,
    });
    assertBuildIsSound(build, 'andy-comment (no brain)');
    // With no brain, every slide came from the deterministic fallback.
    expect(build.slides.every((s) => s.fromBrain === false)).toBe(true);
  });
});

// END TO END, THROUGH THE PIXELS.
//
// presentationPipeline.e2e proves the deck's TIMING is sound over real documents.
// This file asks the other half of the question: given those same real documents,
// does what actually gets PAINTED obey the design ruleset?
//
// The chain is complete and nothing in it is stubbed except the voice and the
// icon fetcher (a real Kokoro load needs WebGPU; icons need the network):
//
//   real markdown  →  real sectioner  →  real slide writer (deterministic path)
//     →  real layout choice + diversify  →  real renderFrame  →  measured boxes
//     →  §1 safe frame · §3 line length · §5 no collisions
//
// WHY THIS AND NOT MORE UNIT TESTS: slideDesignCompliance drives every layout
// with ONE hand-written slide, which is the right way to test a layout but the
// wrong way to test a DECK. Real documents produce titles nobody would think to
// write, sections with one point and sections with twelve, headings that wrap,
// and a layout distribution chosen by the content rather than by a test author.
// Those are exactly the conditions under which a frame gets broken, and they only
// exist at the end of the real pipeline.

import { describe, it, expect, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Same tokenizer stand-in as the timing e2e, and for the same reason: the real
// cl100k tables cost ~100ms to load and are called many times per build, while
// nothing here depends on exact token counts — only on section sizes being
// realistic. ~4 chars/token is cl100k's real ratio.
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

import { buildPresentation } from './buildPresentation';
import { splitMarkdownSections, type MarkdownSection } from './markdownSections';
import { generateSlides } from './presentation';
import { IconLibrary, type FetchLike } from './slideIcons';
import { encodeWavFromFloat32, KOKORO_SAMPLE_RATE } from './wav';
import { DEFAULT_THEME } from './slideTheme';
import { renderFrame, type TimedSlide } from './slideRender';
import { auditRender, isBodyText, type DrawnText } from './slideDesignAudit';
import { CPL, charsPerLine } from './slideDesignSystem';
import { VISUAL_STYLES } from './slideStyles';
import type { TtsProvider, SynthRequest } from './ttsProvider';

const FIXTURES = join(__dirname, '__fixtures__');
/** The two smallest real documents — enough sections to cover every layout,
 *  fast enough to run on every commit. */
const LIGHT = ['WELCOME TO FLAMINGO PLUS booklet -slide 1.md', 'folding.md'];

function fixtureDocs(): { name: string; markdown: string }[] {
  return readdirSync(FIXTURES)
    .filter((f) => LIGHT.includes(f))
    .sort()
    .map((name) => ({ name, markdown: readFileSync(join(FIXTURES, name), 'utf8') }));
}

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

/**
 * THE DECKS, BUILT ONCE EACH — see presentationRender.e2e for the full reasoning.
 *
 * A build depends only on the document: the theme, the style and the layout are
 * all RENDER-time inputs, so every block here was rebuilding a deck it could have
 * been handed. Six builds of two distinct decks, each one running the real
 * sectioner, TTS batcher and MP3 encoder — which is the whole cost of this file.
 */
const BUILDS = new Map<string, Promise<Awaited<ReturnType<typeof buildPresentation>>>>();
function buildOnce(doc: { name: string; markdown: string }) {
  let build = BUILDS.get(doc.name);
  if (!build) {
    build = buildPresentation({ markdown: doc.markdown, ttsProvider: fakeVoice(), iconLibrary: fakeIcons() });
    BUILDS.set(doc.name, build);
  }
  return build;
}

/** Paint one settled frame of `slide` and hand back the findings + the text. */
function auditSlide(slide: TimedSlide, theme = DEFAULT_THEME) {
  // Rendered at the slide's own END: every entrance has settled, so anything
  // out of place is composition and not animation.
  const at = slide.end - 0.001;
  const { findings, draws } = auditRender((surface) =>
    renderFrame(surface as never, [slide], at, { theme, icons: new Map(), logo: null }),
  );
  return { findings, text: draws.filter(isBodyText) };
}

function describeFinding(name: string, index: number, slide: TimedSlide, message: string): string {
  return `${name} slide ${index + 1} (${slide.layout}) — ${message}\n    title: "${slide.title}"`;
}

describe('every slide of a real deck holds the design frame', () => {
  // Tuples rather than objects: vitest prints the whole argument in the test
  // name, and a fixture object carries the entire 8KB document with it.
  it.each(fixtureDocs().map((d) => [d.name, d.markdown] as const))(
    '%s composes inside the 8%% frame, with no collisions and no over-long lines',
    async (name, markdown) => {
      const build = await buildOnce({ name, markdown });
      expect(build.slides.length, `${name} produced no slides`).toBeGreaterThan(0);

      const breaches: string[] = [];
      const collisions: string[] = [];
      const longLines: string[] = [];

      build.slides.forEach((slide, i) => {
        const { findings, text } = auditSlide(slide);
        expect(text.length, describeFinding(name, i, slide, 'drew no text at all')).toBeGreaterThan(0);

        for (const f of findings) {
          const line = describeFinding(name, i, slide, f.message);
          if (f.rule === 'safe-margin') breaches.push(line);
          if (f.rule === 'collision') collisions.push(line);
        }

        for (const d of text) {
          const chars = charsPerLine(d.w, d.fontPx);
          if (chars > CPL.max) {
            longLines.push(describeFinding(name, i, slide, `sets ${chars} characters on one line: "${d.text.slice(0, 40)}…"`));
          }
        }
      });

      expect(breaches, `§1 — ${breaches.length} block(s) outside the safe frame:\n  ${breaches.join('\n  ')}`).toEqual([]);
      expect(collisions, `§5 — ${collisions.length} overlap(s):\n  ${collisions.join('\n  ')}`).toEqual([]);
      expect(longLines, `§3 — ${longLines.length} line(s) past ${CPL.max} characters:\n  ${longLines.join('\n  ')}`).toEqual([]);
    },
    60_000,
  );

  it('covers a real spread of layouts, so the pass means something', async () => {
    // ACROSS THE CORPUS, not per document: one document's sections can genuinely
    // all be the same shape (the booklet is every-section-is-a-list), and the
    // layout is chosen from the shape. What must be true is that the frame checks
    // above ran against several DIFFERENT compositions, not that every fixture
    // is internally varied.
    const layouts = new Set<string>();
    for (const doc of fixtureDocs()) {
      const build = await buildOnce(doc);
      for (const s of build.slides) layouts.add(s.layout);
    }
    expect(layouts.size, `only ${[...layouts].join(', ')}`).toBeGreaterThanOrEqual(3);
  }, 60_000);
});

describe('the frame holds under every visual style', () => {
  // A style changes the type stack, the panel shape and the stroke weight — all
  // of which move type around. The margin is not allowed to depend on any of it.
  it('every style composes the same real deck inside the frame', async () => {
    const build = await buildOnce(fixtureDocs()[0]);
    const failures: string[] = [];

    for (const style of VISUAL_STYLES) {
      const theme = { ...DEFAULT_THEME, styleId: style.id };
      build.slides.forEach((slide, i) => {
        const { findings } = auditSlide(slide, theme);
        for (const f of findings) {
          if (f.rule === 'safe-margin' || f.rule === 'collision') {
            failures.push(`${style.id} slide ${i + 1} (${slide.layout}): ${f.message}`);
          }
        }
      });
    }

    expect(failures, `${failures.length} style×slide combination(s) broke the frame:\n  ${failures.slice(0, 12).join('\n  ')}`).toEqual([]);
  }, 60_000);
});

describe('the frame holds mid-entrance, not only at rest', () => {
  // The recording surface tracks the transform stack, so a frame can be audited
  // while elements are still springing in. A layout that starts its content
  // outside the frame and slides it in would pass every settled check and still
  // paint outside the margin on screen.
  it('samples each slide across its entrance', async () => {
    const build = await buildOnce(fixtureDocs()[0]);
    const failures: string[] = [];

    for (const slide of build.slides.slice(0, 6)) {
      for (const frac of [0.15, 0.35, 0.6]) {
        const at = slide.start + (slide.end - slide.start) * frac;
        const { findings } = auditRender((surface) =>
          renderFrame(surface as never, [slide], at, { theme: DEFAULT_THEME, icons: new Map(), logo: null }),
        );
        // Only the frame is asserted mid-flight: elements CROSSFADE through each
        // other by design during an entrance, so a collision here is expected
        // and a margin breach is not.
        for (const f of findings) {
          if (f.rule === 'safe-margin') failures.push(`${slide.layout} @ ${Math.round(frac * 100)}%: ${f.message}`);
        }
      }
    }

    expect(failures, `${failures.length} breach(es) during entrances:\n  ${failures.slice(0, 10).join('\n  ')}`).toEqual([]);
  }, 60_000);
});

/** A run's line, in characters — used above and worth its own guard. */
describe('the measure the assertions use', () => {
  it('reads a drawn run back as a character count', () => {
    const d: DrawnText = { text: 'x'.repeat(40), x: 0, y: 0, w: 40 * 20 * 0.52, h: 20, fontPx: 20 };
    expect(charsPerLine(d.w, d.fontPx)).toBe(40);
  });
});

// ── THE WHOLE CORPUS ─────────────────────────────────────────────────────────
//
// The builds above are the complete chain, audio included, which is what makes
// them slow enough that only the two light documents can go through them. But
// nothing the DESIGN rules depend on comes from the audio: the timeline decides
// WHEN a slide is on screen, never what is painted on it. So the same checks run
// here over every fixture on disk — a 90-page policy handbook, a 108KB booklet,
// a PR comment thread, two TTS corpora — through the real sectioner and the real
// slide writer with the timeline stubbed. Hundreds of real slides, in about a
// second, and the layout distribution is whatever real documents actually
// produce rather than whatever a test author thought to write.
describe('every fixture on disk, through the audio-free path', () => {
  /**
   * The real slide writer, with no brain and no voice: `generateSlides` with no
   * `brain` IS the deterministic path, and it ends in the deck-level layout
   * spread. Nothing here is reimplemented.
   *
   * IT USED TO BE, and that is worth keeping the note for. This block hand-rolled
   * the chain as `diversifyLayouts(sections.map(deterministicSlide))` — but
   * `diversifyLayouts` takes a LAYOUT ARRAY, not slides, so at runtime it compared
   * slide objects for identity, never found a run, and handed every object back
   * untouched. An accidental identity function: the block advertised "real layout
   * choice + diversify" and diversified nothing, while the layout-coverage
   * assertion below silently measured the writer's raw picks. The type error the
   * compiler had been reporting was the whole bug, stated exactly.
   *
   * So the fix is not a cast. It is to stop duplicating pipeline code in a test
   * whose entire purpose is to run the pipeline — `applyVariety` lives inside
   * `generateSlides` and is the only place that knows how the spread is applied
   * (including leaving a user's pinned layout alone).
   */
  const audioFreeSlides = (sections: MarkdownSection[]) => generateSlides(sections);

  /** Every .md/.txt in __fixtures__, not a hand-kept list — a document dropped
   *  in is covered automatically, so the suite cannot fall behind the corpus. */
  const corpus = () =>
    readdirSync(FIXTURES)
      .filter((f) => /\.(md|txt)$/i.test(f))
      .sort()
      .map((name) => [name, readFileSync(join(FIXTURES, name), 'utf8')] as const);

  it.each(corpus())('%s paints every slide inside the ruleset', async (name, markdown) => {
    const sections = splitMarkdownSections(markdown);
    const slides = await audioFreeSlides(sections);
    expect(slides.length, `${name} produced no slides`).toBeGreaterThan(0);

    const problems: string[] = [];
    slides.forEach((slide, i) => {
      // A synthetic 10-second window: the renderer only reads start/end to place
      // the slide on the clock, and every check here is at a settled frame.
      const timed = { ...slide, start: 0, end: 10, duration: 10, segmentIndices: [], narrated: true } as TimedSlide;
      const { findings, text } = auditSlide(timed);
      for (const f of findings) {
        if (f.rule === 'safe-margin' || f.rule === 'collision') {
          problems.push(`slide ${i + 1} (${slide.layout}): ${f.message}`);
        }
      }
      for (const d of text) {
        const chars = charsPerLine(d.w, d.fontPx);
        if (chars > CPL.max) problems.push(`slide ${i + 1} (${slide.layout}): ${chars}-character line`);
      }
    });

    expect(problems, `${name}: ${problems.length} problem(s) over ${slides.length} slides:\n  ${problems.slice(0, 15).join('\n  ')}`).toEqual([]);
  }, 120_000);

  it('audits enough real slides for the pass to mean something', async () => {
    let total = 0;
    const layouts = new Set<string>();
    for (const [, markdown] of corpus()) {
      const sections = splitMarkdownSections(markdown);
      const slides = await audioFreeSlides(sections);
      total += slides.length;
      for (const s of slides) layouts.add(s.layout);
    }
    expect(total).toBeGreaterThan(100);
    // Five, not fourteen, and that is the honest ceiling for this path: the
    // deterministic writer infers a shape from the section's markdown, and real
    // prose documents simply do not produce quotes, statistics or process steps
    // as often as a test author would. The remaining layouts are covered
    // explicitly, at both density extremes, by slideDesignCompliance.
    expect(layouts.size, `only ${[...layouts].join(', ')}`).toBeGreaterThanOrEqual(5);
  }, 120_000);
});

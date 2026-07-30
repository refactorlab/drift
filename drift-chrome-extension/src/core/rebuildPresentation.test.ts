import { describe, it, expect } from 'vitest';
import { rebuildPresentation, type PriorDeck } from './rebuildPresentation';
import { buildPresentation } from './buildPresentation';
import { applyNarrationEdits } from './narrationEdit';
import type { BatchOptions } from './ttsBatch';
import { prepareForTts } from './ttsSanitize';
import type { TtsProvider, SynthRequest, SynthResult } from './ttsProvider';
import { encodeWavFromFloat32, KOKORO_SAMPLE_RATE } from './wav';
import type { BrainRuntime } from './brainRuntime';
import { IconLibrary } from './slideIcons';
import type { TimedSlide } from './slideRender';

// ── Fakes ────────────────────────────────────────────────────────────────────

/** Fixed-length silence per call, and a log of every string it was asked to
 *  speak — which is how these tests prove what was NOT re-synthesised. */
function fakeProvider(secondsPerCall = 0.1): TtsProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    id: 'fake',
    label: 'Fake',
    calls,
    async isAvailable() {
      return true;
    },
    async synthesize(req: SynthRequest): Promise<SynthResult> {
      if (req.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      calls.push(req.text);
      const samples = new Float32Array(Math.round(KOKORO_SAMPLE_RATE * secondsPerCall));
      return {
        wav: encodeWavFromFloat32(samples, KOKORO_SAMPLE_RATE),
        durationSeconds: secondsPerCall,
        sampleRate: KOKORO_SAMPLE_RATE,
        voice: req.voice ?? 'af_heart',
        spoken: prepareForTts(req.text),
      };
    },
  };
}

/** A writer that always answers, tagging its output with the call number so a
 *  test can tell a fresh slide from a preserved one. */
function fakeBrain(): BrainRuntime & { calls: number } {
  const brain = {
    calls: 0,
    async complete() {
      const n = ++brain.calls;
      return JSON.stringify({
        title: `Written ${n}`,
        headline: `Headline from the model, call ${n}.`,
        subhead: '',
        bullets: [`Model point ${n}a`, `Model point ${n}b`],
        iconKeywords: ['shield', 'clock', 'users'],
        shape: 'items',
      });
    },
    async generate() {
      return '';
    },
    interrupt() {},
    free() {},
  };
  return brain as unknown as BrainRuntime & { calls: number };
}

/** An icon library that resolves nothing and touches no network, but RECORDS the
 *  keywords it was asked for — so "only new icons are fetched" is testable. */
function fakeIcons(): IconLibrary & { asked: string[][] } {
  const asked: string[][] = [];
  const lib = {
    asked,
    async preload(keywords: string[]) {
      asked.push([...keywords]);
      return new Map(keywords.map((k) => [k, null]));
    },
  };
  return lib as unknown as IconLibrary & { asked: string[][] };
}

// sentencePauseMs 0 keeps each section's audio at exactly (batches × 0.1s).
const TTS: BatchOptions = { mode: 'sentence', batchTokens: 8, sentencePauseMs: 0 };

const S1 = '## Scope\n\nThe audit covers retail storage and transport logs.\n\n';
const S2 = '## Controls\n\nBadge access, cameras and nightly reconciliation are required.\n\n';
const S3 = '## Cadence\n\nInventory reports weekly and compliance reports monthly.\n\n';
const S4 = '## Training\n\nEvery new hire finishes the handbook in week one.\n\n';

const DOC = S1 + S2 + S3;

/** Build a real deck through the real pipeline (fakes for TTS/brain/icons), so a
 *  rebuild is exercised against the artefact it will actually be handed. */
async function buildDeck(markdown = DOC, brain: BrainRuntime | null = null) {
  return buildPresentation({
    markdown,
    ttsProvider: fakeProvider(),
    brain,
    hardBreakLevel: 2,
    sectionTokens: 60,
    iconLibrary: fakeIcons(),
    ttsMode: TTS.mode,
    sentencePauseMs: 0,
    minSlideSeconds: 0,
  });
}

const priorOf = (build: Awaited<ReturnType<typeof buildDeck>>, slides?: TimedSlide[]): PriorDeck => ({
  sections: build.sections,
  slides: slides ?? build.slides,
  perSection: build.perSection,
  icons: build.icons,
  voice: build.voice,
});

describe('rebuildPresentation — the cheap path', () => {
  it('re-voices ONLY the edited section and preserves every other slide verbatim', async () => {
    const built = await buildDeck();
    expect(built.slides).toHaveLength(3);

    // Pin some design on the slide that will NOT be edited, exactly as the studio
    // would: a layout, a colour, an image, hand-written points.
    const decorated: TimedSlide[] = built.slides.map((s, i) =>
      i === 2
        ? {
            ...s,
            title: 'My Own Title',
            bullets: ['A point I typed myself'],
            iconKeywords: ['anchor'],
            edited: true,
            overrides: { ...s.overrides, layout: 'quote', accent: '#ff0000' },
            images: [{ id: 'img1', src: 'data:image/png;base64,AAA', x: 0.1, y: 0.1, w: 0.2, h: 0.2, aspect: 1 }],
          }
        : s,
    );

    const provider = fakeProvider();
    const brain = fakeBrain();
    const edited = S2.replace('nightly reconciliation', 'nightly reconciliation and a second count');
    const out = await rebuildPresentation({
      markdown: S1 + edited + S3,
      prior: priorOf(built, decorated),
      ttsProvider: provider,
      brain,
      hardBreakLevel: 2,
      sectionTokens: 60,
      iconLibrary: fakeIcons(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });

    // The plan: nothing rewritten, one section re-voiced.
    expect(out.plan.counts).toMatchObject({ total: 3, reused: 3, rewritten: 0, resynthesized: 1, added: 0 });
    // The WRITER was never called. This is the feature.
    expect(brain.calls).toBe(0);
    // Only the edited section reached TTS.
    expect(provider.calls.length).toBeGreaterThan(0);
    expect(provider.calls.join(' ')).toContain('second count');
    expect(provider.calls.join(' ')).not.toContain('transport logs');
    expect(provider.calls.join(' ')).not.toContain('compliance reports');

    // Slide 0 keeps its content; slide 2 keeps every hand-made decision.
    expect(out.slides[0].title).toBe(built.slides[0].title);
    expect(out.slides[0].bullets).toEqual(built.slides[0].bullets);
    expect(out.slides[2]).toMatchObject({
      title: 'My Own Title',
      bullets: ['A point I typed myself'],
      iconKeywords: ['anchor'],
      edited: true,
      overrides: { layout: 'quote', accent: '#ff0000' },
    });
    expect(out.slides[2].images?.[0].id).toBe('img1');

    // The EDITED slide keeps its design too, and narrates the new text.
    expect(out.slides[1].layout).toBe(built.slides[1].layout);
    expect(out.slides[1].bullets).toEqual(built.slides[1].bullets);
    expect(out.slides[1].sourceText).toContain('second count');
  });

  it('touches no TTS at all when the document is unchanged', async () => {
    const built = await buildDeck();
    const provider = fakeProvider();
    const out = await rebuildPresentation({
      markdown: DOC,
      prior: priorOf(built),
      ttsProvider: provider,
      hardBreakLevel: 2,
      sectionTokens: 60,
      iconLibrary: fakeIcons(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });
    expect(out.plan.noop).toBe(true);
    expect(provider.calls).toEqual([]);
    expect(out.durationSeconds).toBeCloseTo(built.durationSeconds, 6);
    expect(out.slides.map((s) => s.title)).toEqual(built.slides.map((s) => s.title));
  });

  it('writes only the NEW section when one is inserted', async () => {
    const built = await buildDeck();
    const provider = fakeProvider();
    const brain = fakeBrain();
    const out = await rebuildPresentation({
      markdown: S1 + S4 + S2 + S3,
      prior: priorOf(built),
      ttsProvider: provider,
      brain,
      hardBreakLevel: 2,
      sectionTokens: 60,
      iconLibrary: fakeIcons(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });

    expect(out.slides).toHaveLength(4);
    expect(out.plan.entries.map((e) => e.reason)).toEqual(['unchanged', 'new', 'moved', 'moved']);
    // One writer call for the one new section (its section is a single chunk).
    expect(brain.calls).toBe(1);
    expect(out.slides[1].title).toBe('Written 1');
    expect(out.slides[1].fromBrain).toBe(true);
    // Everything else is the deck that already existed, re-indexed.
    expect(out.slides[0].title).toBe(built.slides[0].title);
    expect(out.slides[2].title).toBe(built.slides[1].title);
    expect(out.slides.map((s) => s.index)).toEqual([0, 1, 2, 3]);
    expect(out.slides.map((s) => s.sectionIndex)).toEqual([0, 1, 2, 3]);
    // Only the new section was spoken.
    expect(provider.calls.join(' ')).toContain('handbook');
    expect(provider.calls.join(' ')).not.toContain('transport logs');
  });

  it('drops a removed section and re-times the deck around it', async () => {
    const built = await buildDeck();
    const out = await rebuildPresentation({
      markdown: S1 + S3,
      prior: priorOf(built),
      ttsProvider: fakeProvider(),
      hardBreakLevel: 2,
      sectionTokens: 60,
      iconLibrary: fakeIcons(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });
    expect(out.slides).toHaveLength(2);
    expect(out.plan.counts.removed).toBe(1);
    expect(out.durationSeconds).toBeLessThan(built.durationSeconds);
    expect(out.slides[0].start).toBe(0);
    expect(out.slides[1].end).toBeCloseTo(out.durationSeconds, 3);
  });

  it('only asks the icon library for keywords the deck does not already have', async () => {
    const built = await buildDeck();
    const lib = fakeIcons();
    await rebuildPresentation({
      markdown: S1 + S4 + S2 + S3,
      prior: priorOf(built),
      ttsProvider: fakeProvider(),
      brain: fakeBrain(),
      hardBreakLevel: 2,
      sectionTokens: 60,
      iconLibrary: lib,
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });
    // The build already resolved (and recorded, as nulls) every keyword the kept
    // slides use, so at most the new slide's keywords are requested.
    const asked = lib.asked.flat();
    for (const kw of asked) expect(built.icons.has(kw)).toBe(false);
  });
});

describe('rebuildPresentation — policies and locks', () => {
  it("'redraw' re-writes the edited section's slide", async () => {
    const built = await buildDeck();
    const brain = fakeBrain();
    const out = await rebuildPresentation({
      markdown: S1 + S2.replace('cameras', 'cameras, guards') + S3,
      prior: priorOf(built),
      policy: 'redraw',
      ttsProvider: fakeProvider(),
      brain,
      hardBreakLevel: 2,
      sectionTokens: 60,
      iconLibrary: fakeIcons(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });
    expect(brain.calls).toBe(1);
    expect(out.slides[1].title).toBe('Written 1');
    expect(out.slides[0].title).toBe(built.slides[0].title);
    expect(out.slides[2].title).toBe(built.slides[2].title);
  });

  it("'redraw' still keeps a slide the user edited by hand", async () => {
    const built = await buildDeck();
    const mine: TimedSlide[] = built.slides.map((s, i) =>
      i === 1 ? { ...s, title: 'Mine', bullets: ['Mine too'], edited: true } : s,
    );
    const brain = fakeBrain();
    const out = await rebuildPresentation({
      markdown: S1 + S2.replace('cameras', 'cameras, guards') + S3,
      prior: priorOf(built, mine),
      policy: 'redraw',
      ttsProvider: fakeProvider(),
      brain,
      hardBreakLevel: 2,
      sectionTokens: 60,
      iconLibrary: fakeIcons(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });
    expect(brain.calls).toBe(0);
    expect(out.slides[1]).toMatchObject({ title: 'Mine', bullets: ['Mine too'] });
    expect(out.plan.entries[1].reason).toBe('kept-locked');
  });

  it("'full' re-writes every slide", async () => {
    const built = await buildDeck();
    const brain = fakeBrain();
    const out = await rebuildPresentation({
      markdown: DOC,
      prior: priorOf(built),
      policy: 'full',
      ttsProvider: fakeProvider(),
      brain,
      hardBreakLevel: 2,
      sectionTokens: 60,
      iconLibrary: fakeIcons(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });
    expect(brain.calls).toBe(3);
    expect(out.slides.every((s) => s.title.startsWith('Written'))).toBe(true);
    expect(out.plan.counts.resynthesized).toBe(0); // the text never changed
  });
});

describe('rebuildPresentation — invariants', () => {
  it('keeps the raw partition exact, so the slide↔audio merge stays arithmetic', async () => {
    const built = await buildDeck();
    const out = await rebuildPresentation({
      markdown: S1 + S2.replace('cameras', 'cameras and guards') + S3 + S4,
      prior: priorOf(built),
      ttsProvider: fakeProvider(),
      brain: fakeBrain(),
      hardBreakLevel: 2,
      sectionTokens: 60,
      iconLibrary: fakeIcons(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });
    expect(out.transcript.map((s) => s.raw).join('')).toBe(out.speechSource);
    expect(out.speechSource).toBe(out.sections.map((s) => s.text).join(''));
    expect(out.alignment.exact).toBe(true);
    // Gapless partition of [0, total].
    expect(out.slides[0].start).toBe(0);
    out.slides.forEach((s, i) => {
      if (i) expect(s.start).toBeCloseTo(out.slides[i - 1].end, 6);
    });
    expect(out.slides[out.slides.length - 1].end).toBeCloseTo(out.durationSeconds, 3);
  });

  it('keeps a narration edit made in the studio, and reports what the deck actually says', async () => {
    // The studio's narration editor rewrites a slide's SPOKEN script. That edit
    // lives in the retained PCM, not in the source markdown — so a later rebuild
    // must reuse it (they are the user's words) and must not then claim the
    // document's wording was narrated.
    const built = await buildDeck();
    const provider = fakeProvider();
    const spoken = 'Say this instead, in my own words.';
    const edited = await applyNarrationEdits({
      perSection: built.perSection,
      slides: built.slides,
      edits: new Map([[1, { text: spoken }]]),
      provider,
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });

    const after = await rebuildPresentation({
      markdown: DOC, // the DOCUMENT is untouched
      prior: { ...priorOf(built, edited.slides), perSection: edited.perSection },
      ttsProvider: provider,
      hardBreakLevel: 2,
      sectionTokens: 60,
      iconLibrary: fakeIcons(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });

    // Nothing was re-synthesised, and the edited narration survived intact.
    expect(after.plan.counts.resynthesized).toBe(0);
    expect(after.perSection[1].text).toBe(spoken);
    expect(after.slides[1].sourceText).toBe(spoken);
    // …and the deck reports what it SAYS, so the partition still holds exactly.
    expect(after.speechSource).toContain(spoken);
    expect(after.transcript.map((s) => s.raw).join('')).toBe(after.speechSource);
    expect(after.alignment.exact).toBe(true);
  });

  it('re-voices the WHOLE deck when the retained PCM is gone, and says so', async () => {
    const built = await buildDeck();
    const provider = fakeProvider();
    const out = await rebuildPresentation({
      markdown: DOC,
      prior: { ...priorOf(built), perSection: null },
      ttsProvider: provider,
      hardBreakLevel: 2,
      sectionTokens: 60,
      iconLibrary: fakeIcons(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });
    expect(out.plan.audioReusable).toBe(false);
    expect(out.plan.counts.resynthesized).toBe(3);
    expect(provider.calls.join(' ')).toContain('transport logs');
    // Visuals are still preserved — losing the audio cache costs voice, not design.
    expect(out.plan.counts.rewritten).toBe(0);
    expect(out.slides.map((s) => s.title)).toEqual(built.slides.map((s) => s.title));
  });

  it('leaves the caller\'s deck untouched on abort', async () => {
    const built = await buildDeck();
    const ac = new AbortController();
    ac.abort();
    await expect(
      rebuildPresentation({
        markdown: S1 + S2 + S4,
        prior: priorOf(built),
        ttsProvider: fakeProvider(),
        hardBreakLevel: 2,
        sectionTokens: 60,
        iconLibrary: fakeIcons(),
        ttsOptions: TTS,
        signal: ac.signal,
      }),
    ).rejects.toThrow(/abort/i);
  });

  it('rejects an emptied document rather than returning a deck with no slides', async () => {
    const built = await buildDeck();
    await expect(
      rebuildPresentation({
        markdown: '   ',
        prior: priorOf(built),
        ttsProvider: fakeProvider(),
        iconLibrary: fakeIcons(),
        ttsOptions: TTS,
      }),
    ).rejects.toThrow(/nothing to present/i);
  });

  it('reports progress that ends at 1', async () => {
    const built = await buildDeck();
    const seen: number[] = [];
    const out = await rebuildPresentation({
      markdown: S1 + S2 + S3 + S4,
      prior: priorOf(built),
      ttsProvider: fakeProvider(),
      brain: fakeBrain(),
      hardBreakLevel: 2,
      sectionTokens: 60,
      iconLibrary: fakeIcons(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
      onProgress: (p) => seen.push(p.fraction),
    });
    expect(out.slides).toHaveLength(4);
    expect(seen.length).toBeGreaterThan(2);
    expect(seen[seen.length - 1]).toBe(1);
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(0);
  });
});

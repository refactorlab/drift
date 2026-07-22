import { describe, it, expect, vi } from 'vitest';
import { buildPresentation, overallFraction, toDeckJson, toFullJson } from './buildPresentation';
import { DEFAULT_THEME } from './slideTheme';
import { IconLibrary, type FetchLike } from './slideIcons';
import {
  splitSectionsForSpeech,
  DEFAULT_BATCH_CHARS,
  DEFAULT_BATCH_TOKENS,
} from './ttsBatch';
import { encodeWavFromFloat32, KOKORO_SAMPLE_RATE } from './wav';
import type { TtsProvider, SynthRequest } from './ttsProvider';

const MD = `# Getting Started

Drift reviews pull requests on device. Nothing leaves your machine.

# Architecture

- The scanner compiles to WebAssembly.
- The brain runs on WebGPU.
- The voice runs through Kokoro.

# Roadmap

Narrated video export ships next.
`;

/** A TTS provider that returns silence proportional to the text length, so the
 *  transcript carries realistic per-segment durations without a real model. */
function fakeTts(): TtsProvider {
  return {
    id: 'fake',
    label: 'Fake TTS',
    async isAvailable() {
      return true;
    },
    async synthesize(req: SynthRequest) {
      const samples = new Float32Array(Math.max(1, Math.round(req.text.length * 0.02 * KOKORO_SAMPLE_RATE)));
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

/** An icon library backed by a fake Iconify that resolves everything. */
function fakeIcons() {
  const fetchImpl: FetchLike = async () => ({
    ok: true,
    status: 200,
    text: async () => '<svg stroke="currentColor"></svg>',
    json: async () => ({ icons: ['lucide:circle'] }),
  });
  return new IconLibrary({ fetchImpl });
}

describe('overallFraction', () => {
  it('is 0 at the start and 1 at the end', () => {
    expect(overallFraction('sections', 0)).toBe(0);
    expect(overallFraction('timing', 1)).toBeCloseTo(1, 6);
  });

  it('advances monotonically across stages', () => {
    const points = [
      overallFraction('sections', 1),
      overallFraction('slides', 0.5),
      overallFraction('icons', 1),
      overallFraction('audio', 0.5),
      overallFraction('timing', 0.5),
    ];
    for (let i = 1; i < points.length; i++) expect(points[i]).toBeGreaterThan(points[i - 1]);
  });

  it('clamps an out-of-range local fraction', () => {
    expect(overallFraction('slides', 5)).toBeLessThanOrEqual(1);
    expect(overallFraction('slides', -5)).toBeGreaterThanOrEqual(0);
  });
});

describe('buildPresentation', () => {
  it('produces one timed slide per section, gapless over the whole narration', async () => {
    const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), iconLibrary: fakeIcons() });

    expect(build.slides.length).toBe(build.sections.length);
    expect(build.slides[0].start).toBe(0);
    expect(build.slides[build.slides.length - 1].end).toBeCloseTo(build.durationSeconds, 2);
    for (let i = 1; i < build.slides.length; i++) {
      expect(build.slides[i].start).toBe(build.slides[i - 1].end);
    }
  });

  it('choreographs every slide, with each element cued inside its own window', async () => {
    const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), iconLibrary: fakeIcons() });

    for (const slide of build.slides) {
      expect(slide.cues).toBeDefined();
      // The title always cues at the slide's own start...
      expect(slide.cues?.at.title).toBe(slide.start);
      // ...and nothing is ever cued outside the window the slide is on screen.
      for (const t of Object.values(slide.cues?.at ?? {})) {
        expect(t).toBeGreaterThanOrEqual(slide.start);
        expect(t).toBeLessThanOrEqual(slide.end);
      }
      // A narrated slide's bullets are paced, not all piled on the slide start.
      const bulletCues = slide.bullets.map((_, i) => slide.cues?.at[`bullet:${i}`]);
      expect(bulletCues.every((t) => t != null)).toBe(slide.narrated);
    }
  });

  it('synthesises the SECTION JOIN, not the raw markdown — the timing precondition', async () => {
    const provider = fakeTts();
    const spy = vi.spyOn(provider, 'synthesize');
    const build = await buildPresentation({ markdown: MD, ttsProvider: provider, iconLibrary: fakeIcons() });

    expect(build.speechSource).toBe(build.sections.map((s) => s.text).join(''));
    // And the transcript's verbatim slices tile exactly that string.
    expect(build.transcript.map((t) => t.raw).join('')).toBe(build.speechSource);
    expect(spy).toHaveBeenCalled();
  });

  it('builds deterministically with no brain at all', async () => {
    const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), iconLibrary: fakeIcons() });
    expect(build.slides.every((s) => !s.fromBrain)).toBe(true);
    expect(build.slides.every((s) => s.bullets.length > 0)).toBe(true);
  });

  it('uses the brain when one is supplied', async () => {
    const brain = {
      complete: vi
        .fn()
        .mockResolvedValue('{"title":"Brainy","headline":"H","bullets":["b"],"iconKeywords":["star"],"layout":"minimal-hero"}'),
      generate: async () => '',
      interrupt() {},
      free() {},
    };
    const build = await buildPresentation({
      markdown: MD,
      ttsProvider: fakeTts(),
      iconLibrary: fakeIcons(),
      brain: brain as never,
    });
    expect(build.slides.every((s) => s.title === 'Brainy')).toBe(true);
    expect(brain.complete).toHaveBeenCalledTimes(build.sections.length);
  });

  it('resolves every icon BEFORE returning, so no frame waits on the network', async () => {
    const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), iconLibrary: fakeIcons() });
    const needed = new Set(build.slides.flatMap((s) => s.iconKeywords).map((k) => k.toLowerCase().split(/\s+/)[0]));
    for (const kw of needed) expect(build.icons.has(kw)).toBe(true);
  });

  it('can skip icons entirely', async () => {
    const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), skipIcons: true });
    expect(build.icons.size).toBe(0);
    expect(build.slides.length).toBeGreaterThan(0);
  });

  it('honours the granularity knob — a smaller budget makes more slides', async () => {
    const coarse = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), skipIcons: true, sectionTokens: 500 });
    const fine = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), skipIcons: true, sectionTokens: 20 });
    expect(fine.slides.length).toBeGreaterThan(coarse.slides.length);
  });

  it('reports progress through every stage, ending at 1', async () => {
    const seen: string[] = [];
    let last = -1;
    await buildPresentation({
      markdown: MD,
      ttsProvider: fakeTts(),
      iconLibrary: fakeIcons(),
      onProgress: (p) => {
        seen.push(p.phase);
        expect(p.fraction).toBeGreaterThanOrEqual(last - 1e-9);
        last = p.fraction;
      },
    });
    expect(new Set(seen)).toEqual(new Set(['sections', 'slides', 'icons', 'audio', 'timing', 'done']));
    expect(last).toBe(1);
  });

  it('batches narration PER SECTION by sentence — so no batch spans a slide', async () => {
    // sentencePauseMs:0 → the packed multi-sentence batching this test was written
    // for (the per-sentence pause path is covered in its own block below).
    const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), skipIcons: true, sentencePauseMs: 0 });
    const sectionTexts = build.sections.map((s) => s.text);
    // The transcript is the sections' batches laid end to end — NOT the whole
    // document split at once. On this doc the global split merges the three short
    // sections into a single batch; per-section keeps them separate (≥1 each), so
    // every slide gets its own narration instead of sharing one segment.
    const expected = splitSectionsForSpeech(sectionTexts, 'sentence', DEFAULT_BATCH_TOKENS).flatMap((s) => s.batches);
    expect(build.transcript).toHaveLength(expected.length);
    expect(build.transcript.length).toBeGreaterThanOrEqual(build.sections.length);
  });

  it('honours an explicit ttsMode override, still splitting per section', async () => {
    const build = await buildPresentation({
      markdown: MD,
      ttsProvider: fakeTts(),
      skipIcons: true,
      ttsMode: 'char',
      sentencePauseMs: 0, // packed 'char' batching, matched by the packed oracle below
    });
    const sectionTexts = build.sections.map((s) => s.text);
    const expected = splitSectionsForSpeech(sectionTexts, 'char', DEFAULT_BATCH_CHARS).flatMap((s) => s.batches);
    expect(build.transcript).toHaveLength(expected.length);
  });

  it('stays gapless and lossless under every batching mode', async () => {
    for (const ttsMode of ['char', 'token', 'sentence'] as const) {
      const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), skipIcons: true, ttsMode });
      // The timing precondition must hold whichever splitter ran.
      expect(build.transcript.map((t) => t.raw).join('')).toBe(build.speechSource);
      for (let i = 1; i < build.slides.length; i++) {
        expect(build.slides[i].start).toBe(build.slides[i - 1].end);
      }
    }
  });

  it('rejects an empty document with a readable message', async () => {
    await expect(buildPresentation({ markdown: '   \n\n  ', ttsProvider: fakeTts(), skipIcons: true })).rejects.toThrow(
      /Nothing to present/,
    );
  });

  it('rejects with AbortError when cancelled up front', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(
      buildPresentation({ markdown: MD, ttsProvider: fakeTts(), skipIcons: true, signal: ac.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('carries the verbatim source onto each slide for narration traceability', async () => {
    const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), skipIcons: true });
    build.slides.forEach((s, i) => expect(s.sourceText).toBe(build.sections[i].text));
  });
});

describe('buildPresentation — sentence pause', () => {
  // A voice that emits a FIXED slice per call, so every sentence contributes the
  // same audio and the pause arithmetic is exact and easy to reason about.
  function fixedTts(secondsPerCall = 0.1): TtsProvider {
    return {
      id: 'fixed',
      label: 'Fixed',
      async isAvailable() {
        return true;
      },
      async synthesize(req: SynthRequest) {
        const samples = new Float32Array(Math.round(secondsPerCall * KOKORO_SAMPLE_RATE));
        return {
          wav: encodeWavFromFloat32(samples, KOKORO_SAMPLE_RATE),
          durationSeconds: secondsPerCall,
          sampleRate: KOKORO_SAMPLE_RATE,
          voice: req.voice ?? 'af_heart',
          spoken: req.text,
        };
      },
    };
  }

  it('the default build is PER-SENTENCE (one segment per sentence), unlike packed', async () => {
    const paused = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), skipIcons: true }); // default 1000ms → on
    const packed = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), skipIcons: true, sentencePauseMs: 0 });
    const perSentence = splitSectionsForSpeech(
      packed.sections.map((s) => s.text),
      'sentence',
      DEFAULT_BATCH_TOKENS,
      { perSentence: true },
    ).flatMap((s) => s.batches);
    expect(paused.transcript).toHaveLength(perSentence.length);
    // The three short sections hold multiple sentences, so per-sentence yields
    // strictly more segments than the packed default did.
    expect(paused.transcript.length).toBeGreaterThan(packed.transcript.length);
    // Still exactly synced and lossless — the pause changes pacing, not the mapping.
    expect(paused.alignment.exact).toBe(true);
    expect(paused.transcript.map((t) => t.raw).join('')).toBe(paused.speechSource);
    for (let i = 1; i < paused.slides.length; i++) expect(paused.slides[i].start).toBe(paused.slides[i - 1].end);
  });

  it('adds exactly `pauseMs` of silence after each sentence, extending the deck', async () => {
    const secPerCall = 0.1;
    const pauseMs = 400;
    const build = await buildPresentation({
      markdown: MD,
      ttsProvider: fixedTts(secPerCall),
      skipIcons: true,
      sentencePauseMs: pauseMs,
    });
    // Every batch here is a whole short sentence (no escalation), so every segment
    // is audio + the pause: fixed call length plus the beat.
    const expectedSeg = secPerCall + pauseMs / 1000;
    for (const seg of build.transcript) {
      expect(seg.end - seg.start).toBeCloseTo(expectedSeg, 2);
    }
    expect(build.durationSeconds).toBeCloseTo(build.transcript.length * expectedSeg, 2);
    expect(build.alignment.exact).toBe(true);
  });

  it('a larger pause only adds silence — the spoken content (raw partition) is identical', async () => {
    const a = await buildPresentation({ markdown: MD, ttsProvider: fixedTts(), skipIcons: true, sentencePauseMs: 1 });
    const b = await buildPresentation({ markdown: MD, ttsProvider: fixedTts(), skipIcons: true, sentencePauseMs: 600 });
    // Same per-sentence split → same segments, same words, same count…
    expect(b.transcript).toHaveLength(a.transcript.length);
    expect(b.transcript.map((t) => t.raw)).toEqual(a.transcript.map((t) => t.raw));
    // …only the deck got longer, by (segments × the extra 599ms).
    const extraPerSeg = (600 - 1) / 1000;
    expect(b.durationSeconds).toBeCloseTo(a.durationSeconds + a.transcript.length * extraPerSeg, 2);
    expect(b.durationSeconds).toBeGreaterThan(a.durationSeconds);
  });

  it('pause 0 disables the beat and restores multi-sentence packing (fewer segments)', async () => {
    const off = await buildPresentation({ markdown: MD, ttsProvider: fixedTts(), skipIcons: true, sentencePauseMs: 0 });
    const on = await buildPresentation({ markdown: MD, ttsProvider: fixedTts(), skipIcons: true, sentencePauseMs: 300 });
    expect(off.transcript.length).toBeLessThan(on.transcript.length);
    // With no pause, a segment is pure audio: exactly the fixed call length.
    for (const seg of off.transcript) expect(seg.end - seg.start).toBeCloseTo(0.1, 2);
  });
});

describe('toDeckJson', () => {
  it('serialises a timed, self-describing deck', async () => {
    const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), skipIcons: true });
    const json = toDeckJson(build, 'notes.md') as {
      source: string;
      slides: { start: number; end: number; title: string }[];
      durationSeconds: number;
    };

    expect(json.source).toBe('notes.md');
    expect(json.slides).toHaveLength(build.slides.length);
    expect(json.durationSeconds).toBeGreaterThan(0);
    // Round-trips through JSON without loss.
    expect(() => JSON.parse(JSON.stringify(json))).not.toThrow();
    for (let i = 1; i < json.slides.length; i++) {
      expect(json.slides[i].start).toBeGreaterThanOrEqual(json.slides[i - 1].start);
    }
  });
});

describe('toFullJson', () => {
  it('dumps every slide field verbatim — nothing picked or dropped', async () => {
    const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), iconLibrary: fakeIcons() });
    const json = toFullJson(build, build.slides, DEFAULT_THEME, 'notes.md') as {
      slides: Record<string, unknown>[];
    };

    expect(json.slides).toHaveLength(build.slides.length);
    // Every key present on the in-memory slide survives the export.
    for (const key of Object.keys(build.slides[0])) {
      expect(json.slides[0]).toHaveProperty(key);
    }
    expect(json.slides[0].sourceText).toBe(build.slides[0].sourceText);
    expect(json.slides[0].overrides).toEqual(build.slides[0].overrides);
  });

  it('carries the theme, sections, transcript and resolved icons', async () => {
    const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), iconLibrary: fakeIcons() });
    const json = toFullJson(build, build.slides, DEFAULT_THEME, 'notes.md') as {
      kind: string;
      version: number;
      theme: { accent: string };
      sections: unknown[];
      transcript: {
        slideCount: number;
        segmentCount: number;
        slides: unknown[];
        segments: { slideIndex: number }[];
      };
      icons: Record<string, string | null>;
      audio: { speechSource: string; voice: string };
    };

    expect(json.kind).toBe('drift.presentation.full');
    expect(json.version).toBe(1);
    expect(json.theme.accent).toBe(DEFAULT_THEME.accent);
    expect(json.sections).toHaveLength(build.sections.length);
    // The archive's transcript is now SLIDE-SYNCED: a slide chapter list plus a
    // segment per transcript entry, each tagged with its owning slide.
    expect(json.transcript.segmentCount).toBe(build.transcript.length);
    expect(json.transcript.segments).toHaveLength(build.transcript.length);
    expect(json.transcript.slides).toHaveLength(build.slides.length);
    expect(json.transcript.segments.every((s) => s.slideIndex >= 0)).toBe(true);
    expect(Object.keys(json.icons).length).toBeGreaterThan(0);
    // The narrated text is recoverable from the archive alone.
    expect(json.audio.speechSource).toBe(build.speechSource);
    expect(json.audio.voice).toBe(build.voice);
  });

  it('round-trips through JSON without loss or cycles', async () => {
    const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), iconLibrary: fakeIcons() });
    const json = toFullJson(build, build.slides, DEFAULT_THEME, 'notes.md');
    const text = JSON.stringify(json);
    expect(() => JSON.parse(text)).not.toThrow();
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(json)));
    // The audio Blob must NOT leak in — it is not serialisable.
    expect(text).not.toContain('[object Blob]');
  });

  it('preserves per-slide overrides the user set', async () => {
    const build = await buildPresentation({ markdown: MD, ttsProvider: fakeTts(), skipIcons: true });
    const edited = build.slides.map((s, i) =>
      i === 0 ? { ...s, overrides: { accent: '#ff0000', layout: 'comparison' as const } } : s,
    );
    const json = toFullJson(build, edited, DEFAULT_THEME, 'notes.md') as {
      slides: { overrides: Record<string, string> }[];
    };
    expect(json.slides[0].overrides).toEqual({ accent: '#ff0000', layout: 'comparison' });
  });
});

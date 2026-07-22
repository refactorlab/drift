import { describe, it, expect } from 'vitest';
import { applyNarrationEdits, type NarrationEdit } from './narrationEdit';
import { synthesizeSectionsToMp3, type BatchOptions } from './ttsBatch';
import { deterministicSlide, type Slide } from './presentation';
import type { MarkdownSection } from './markdownSections';
import { prepareForTts } from './ttsSanitize';
import type { TtsProvider, SynthRequest, SynthResult } from './ttsProvider';
import { encodeWavFromFloat32, KOKORO_SAMPLE_RATE } from './wav';

// A fake provider: a FIXED slice of silence per synthesize() call, so a section's
// audio length is exactly (its batch count) × secondsPerCall — which makes every
// duration a clean, predictable multiple and lets a test compute the expected
// time delta of an edit from the batch counts alone. Records what it was asked to
// speak so a test can prove which sections were (and were NOT) re-synthesised.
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

// sentencePauseMs:0 keeps a section's audio at exactly (batch count × secondsPerCall)
// — no per-sentence silence — so the edit-timing math below stays clean. The pause
// feature has its own propagation test at the end of this file.
const TTS: BatchOptions = { mode: 'sentence', batchTokens: 4, sentencePauseMs: 0 }; // ~1 sentence per batch

const mkSection = (text: string, index: number): MarkdownSection => ({
  index,
  title: '',
  headings: [],
  headingPath: [],
  level: 2,
  tokens: 10,
  startLine: 0,
  endLine: 0,
  text,
  raw: text,
});

/** Build a small deck: synthesise the sections and derive deterministic slides
 *  whose sourceText === the spoken section text (the pipeline's invariant). */
async function buildDeck(sectionTexts: string[]) {
  const built = await synthesizeSectionsToMp3(sectionTexts, fakeProvider(), TTS);
  const slides: Slide[] = sectionTexts.map((t, i) => deterministicSlide(mkSection(t, i), i));
  return { built, slides, sectionTexts };
}

const edits = (pairs: [number, NarrationEdit][]) => new Map<number, NarrationEdit>(pairs);

const SECTIONS = ['Alpha one. Alpha two.', 'Beta one.', 'Gamma one. Gamma two. Gamma three.'];

describe('applyNarrationEdits — no-op', () => {
  it('reproduces the build byte-for-byte and reports no work', async () => {
    const { built, slides } = await buildDeck(SECTIONS);
    const provider = fakeProvider();
    const out = await applyNarrationEdits({
      perSection: built.perSection,
      slides,
      edits: edits([]),
      provider,
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });
    expect(out.resynthesized).toEqual([]);
    expect(out.held).toEqual([]);
    expect(provider.calls).toHaveLength(0); // nothing re-synthesised
    expect(out.durationSeconds).toBeCloseTo(built.durationSeconds, 6);
    // Reassembly of the same PCM through the same encoder is deterministic: same
    // byte count and an identical transcript. (jsdom's Blob has no arrayBuffer(),
    // and Phase 1 already pins byte-identity of reassembleSections directly.)
    expect(out.audioBytes).toBe(built.bytes);
    expect(out.audio.size).toBe(built.mp3.size);
    expect(out.transcript).toEqual(built.transcript);
    expect(out.alignment.exact).toBe(true);
  });

  it('does not mutate the retained perSection it was handed', async () => {
    const { built, slides } = await buildDeck(SECTIONS);
    const before = built.perSection.slice();
    await applyNarrationEdits({ perSection: built.perSection, slides, edits: edits([]), provider: fakeProvider(), ttsOptions: TTS });
    expect(built.perSection).toEqual(before); // same references, same order
  });
});

describe('applyNarrationEdits — hold (silence, no TTS)', () => {
  it('appends silence, re-synthesises NOTHING, and extends only from that slide on', async () => {
    const { built, slides } = await buildDeck(SECTIONS);
    const base = await applyNarrationEdits({ perSection: built.perSection, slides, edits: edits([]), provider: fakeProvider(), ttsOptions: TTS, minSlideSeconds: 0 });

    const provider = fakeProvider();
    const held = await applyNarrationEdits({
      perSection: built.perSection,
      slides,
      edits: edits([[1, { holdSeconds: 2 }]]),
      provider,
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });

    expect(provider.calls).toHaveLength(0); // a hold costs NO synthesis
    expect(held.resynthesized).toEqual([]);
    expect(held.held).toEqual([1]);
    expect(held.durationSeconds).toBeCloseTo(base.durationSeconds + 2, 3);
    // Slide 0 (before the hold) is untouched…
    expect(held.slides[0].start).toBeCloseTo(base.slides[0].start, 6);
    expect(held.slides[0].end).toBeCloseTo(base.slides[0].end, 6);
    // …slide 1's window grows by the hold…
    expect(held.slides[1].end - held.slides[1].start).toBeCloseTo(base.slides[1].end - base.slides[1].start + 2, 3);
    // …and slide 2 (after) is pushed later by exactly the hold, never started early.
    expect(held.slides[2].start).toBeCloseTo(base.slides[2].start + 2, 3);
    expect(held.slides[2].start).toBeGreaterThanOrEqual(held.slides[1].end - 1e-6);
  });
});

describe('applyNarrationEdits — text change (targeted re-synth)', () => {
  it('re-synthesises ONLY the edited section and reuses the rest verbatim', async () => {
    const { built, slides } = await buildDeck(SECTIONS);
    const provider = fakeProvider();
    const out = await applyNarrationEdits({
      perSection: built.perSection,
      slides,
      edits: edits([[1, { text: 'Beta one. Beta two. Beta three.' }]]),
      provider,
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });
    expect(out.resynthesized).toEqual([1]);
    // Every synth call was for the new section-1 text — sections 0 and 2 were not
    // re-spoken.
    expect(provider.calls.every((c) => c.includes('Beta'))).toBe(true);
    expect(provider.calls.some((c) => c.includes('Alpha') || c.includes('Gamma'))).toBe(false);
    // Cached PCM reused by reference for the untouched sections; a fresh object
    // for the edited one.
    expect(out.perSection[0]).toBe(built.perSection[0]);
    expect(out.perSection[2]).toBe(built.perSection[2]);
    expect(out.perSection[1]).not.toBe(built.perSection[1]);
    expect(out.perSection[1].text).toBe('Beta one. Beta two. Beta three.');
  });

  it('shifts every LATER slide by exactly the duration delta; earlier slides untouched', async () => {
    const { built, slides } = await buildDeck(SECTIONS);
    const before = await applyNarrationEdits({ perSection: built.perSection, slides, edits: edits([]), provider: fakeProvider(), ttsOptions: TTS, minSlideSeconds: 0 });
    const after = await applyNarrationEdits({
      perSection: built.perSection,
      slides,
      edits: edits([[1, { text: 'Beta one. Beta two. Beta three.' }]]), // 1 → 3 sentences
      provider: fakeProvider(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });
    const delta = after.durationSeconds - before.durationSeconds;
    expect(delta).toBeGreaterThan(0); // more sentences ⇒ longer
    // Slide 0 is before the edit → identical window.
    expect(after.slides[0].start).toBeCloseTo(before.slides[0].start, 6);
    expect(after.slides[0].end).toBeCloseTo(before.slides[0].end, 6);
    // Slide 2 is after the edit → shifted by exactly delta.
    expect(after.slides[2].start).toBeCloseTo(before.slides[2].start + delta, 3);
  });

  it('keeps the partition EXACT after the edit (audio ⇔ timing can never disagree)', async () => {
    const { built, slides } = await buildDeck(SECTIONS);
    const out = await applyNarrationEdits({
      perSection: built.perSection,
      slides,
      edits: edits([[0, { text: 'Totally different opening line.' }]]),
      provider: fakeProvider(),
      ttsOptions: TTS,
    });
    expect(out.alignment.exact).toBe(true);
    const partition = out.transcript.map((s) => s.raw).join('');
    expect(partition).toBe(out.perSection.map((s) => s.text).join(''));
    // sourceText follows the new script so a re-open shows what is actually spoken.
    expect(out.slides[0].sourceText).toBe('Totally different opening line.');
  });

  it('treats re-typing the identical script as a no-op (no re-synth)', async () => {
    const { built, slides } = await buildDeck(SECTIONS);
    const provider = fakeProvider();
    const out = await applyNarrationEdits({
      perSection: built.perSection,
      slides,
      edits: edits([[0, { text: built.perSection[0].text }]]), // same text
      provider,
      ttsOptions: TTS,
    });
    expect(out.resynthesized).toEqual([]);
    expect(provider.calls).toHaveLength(0);
  });
});

describe('applyNarrationEdits — mixed + abort', () => {
  it('handles a text change and a hold on different slides together', async () => {
    const { built, slides } = await buildDeck(SECTIONS);
    const out = await applyNarrationEdits({
      perSection: built.perSection,
      slides,
      edits: edits([
        [0, { text: 'New opener. Second sentence.' }],
        [2, { holdSeconds: 1.5 }],
      ]),
      provider: fakeProvider(),
      ttsOptions: TTS,
      minSlideSeconds: 0,
    });
    expect(out.resynthesized).toEqual([0]);
    expect(out.held).toEqual([2]);
    expect(out.alignment.exact).toBe(true);
  });

  it('rejects on an already-aborted signal and leaves the retained set intact', async () => {
    const { built, slides } = await buildDeck(SECTIONS);
    const before = built.perSection.slice();
    const ac = new AbortController();
    ac.abort();
    await expect(
      applyNarrationEdits({
        perSection: built.perSection,
        slides,
        edits: edits([[1, { text: 'Beta changed.' }]]),
        provider: fakeProvider(),
        ttsOptions: TTS,
        signal: ac.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(built.perSection).toEqual(before); // nothing swapped, nothing corrupted
  });
});

describe('applyNarrationEdits — the sentence pause survives an edit', () => {
  const PAUSED: BatchOptions = { mode: 'sentence', sentencePauseMs: 500 };
  it('re-voices the edited slide WITH the same beat, staying exact + gapless', async () => {
    const built = await synthesizeSectionsToMp3(SECTIONS, fakeProvider(), PAUSED);
    const slides = SECTIONS.map((t, i) => deterministicSlide(mkSection(t, i), i));
    const out = await applyNarrationEdits({
      perSection: built.perSection,
      slides,
      edits: edits([[1, { text: 'Beta one. Beta two.' }]]),
      provider: fakeProvider(),
      ttsOptions: PAUSED, // the deck's captured pause — re-voice must match it
      minSlideSeconds: 0,
    });
    // Section 1 re-synthesised as two sentences, each 0.1s audio + 0.5s pause.
    const edited = out.perSection[1];
    expect(edited.batches).toHaveLength(2);
    for (const b of edited.batches) expect(b.samples).toBe(Math.round(0.6 * KOKORO_SAMPLE_RATE));
    // Still exactly synced + gapless after a paused edit.
    expect(out.alignment.exact).toBe(true);
    for (let i = 1; i < out.slides.length; i++) expect(out.slides[i].start).toBeCloseTo(out.slides[i - 1].end, 6);
  });
});

import { describe, expect, it } from 'vitest';
import { buildToPayload, payloadToBuild, hydrateDeck } from './presentationSerialize';
import type { PresentationBuild } from '../core/buildPresentation';
import type { TimedSlide } from '../core/slideRender';
import type { DeckTheme } from '../core/slideTheme';
import type { ResolvedIcon } from '../core/slideIcons';

const theme = { presetId: 'p', background: '#111', accent: '#0af', foreground: '#eee', styleId: 'editorial' } as unknown as DeckTheme;

const builtSlides = [
  { index: 0, title: 'One', start: 0, end: 5, duration: 5 },
  { index: 1, title: 'Two', start: 5, end: 10, duration: 5 },
] as unknown as TimedSlide[];

// The working deck diverges from the as-built one — an edited title + retimed slide.
const workingSlides = [
  { index: 0, title: 'One (edited)', start: 0, end: 6, duration: 6 },
  { index: 1, title: 'Two', start: 6, end: 10, duration: 4 },
] as unknown as TimedSlide[];

const icons = new Map<string, ResolvedIcon | null>([
  ['shield', { name: 'shield', svg: '<svg>shield</svg>' } as ResolvedIcon],
  ['missing', null],
]);

function fakeBuild(): PresentationBuild {
  return {
    slides: builtSlides,
    sections: [{ index: 0, title: 'S', text: 'hi' }] as unknown as PresentationBuild['sections'],
    audio: new Blob(['x'], { type: 'audio/mpeg' }),
    audioBytes: 1234,
    durationSeconds: 10,
    transcript: [{ index: 0, start: 0, end: 10, text: 'hi', raw: 'hi' }] as unknown as PresentationBuild['transcript'],
    voice: 'af_heart',
    icons,
    speechSource: 'hi',
    alignment: { exact: false, driftChars: 3, divergesAt: 2, silentSections: [1], issues: [] },
    perSection: [{ text: 'hi', pcm: new Int16Array([1, 2, 3]), sampleRate: 24000, batches: [], silentRaw: '' }],
  };
}

const args = {
  id: 'deck_1',
  build: fakeBuild(),
  slides: workingSlides,
  theme,
  source: { text: '# hi', fileName: 'notes.md' },
  settings: { granularity: 'balanced', useBrain: true, voice: 'af_heart', speed: 1, splitMode: 'sentence' as const, sentencePauseMs: 1 },
  synthParams: { speed: 1, mode: 'sentence' as const, sentencePauseMs: 1 },
};

describe('buildToPayload', () => {
  it('captures the working slides AND the pristine as-built slides separately', () => {
    const p = buildToPayload(args);
    expect(p.slides).toBe(workingSlides);
    expect(p.builtSlides).toBe(builtSlides);
    expect(p.id).toBe('deck_1');
    expect(p.version).toBeGreaterThan(0);
  });

  it('serialises the icon Map to entry pairs (SVG preserved, nulls kept)', () => {
    const p = buildToPayload(args);
    expect(p.icons).toEqual([
      ['shield', { name: 'shield', svg: '<svg>shield</svg>' }],
      ['missing', null],
    ]);
  });

  it('carries the build-derived audio facts + alignment', () => {
    const p = buildToPayload(args);
    expect(p).toMatchObject({
      durationSeconds: 10,
      audioBytes: 1234,
      voice: 'af_heart',
      speechSource: 'hi',
      alignment: { exact: false, driftChars: 3 },
    });
  });
});

describe('payloadToBuild round-trip', () => {
  it('rebuilds the icon Map with SVG intact', () => {
    const p = buildToPayload(args);
    const audio = new Blob(['y'], { type: 'audio/mpeg' });
    const b = payloadToBuild(p, audio, p ? [{ text: 'hi', pcm: new Int16Array([9]), sampleRate: 24000, batches: [], silentRaw: '' }] : null);
    expect(b.icons.get('shield')).toEqual({ name: 'shield', svg: '<svg>shield</svg>' });
    expect(b.icons.get('missing')).toBeNull();
    expect(b.audio).toBe(audio);
  });

  it('build.slides is the as-built baseline; working edits ride separately', () => {
    const p = buildToPayload(args);
    const b = payloadToBuild(p, new Blob(['y']), null);
    expect(b.slides).toBe(builtSlides);
  });

  it('a missing PCM degrades to an empty perSection (re-voice unavailable)', () => {
    const p = buildToPayload(args);
    const b = payloadToBuild(p, new Blob(['y']), null);
    expect(b.perSection).toEqual([]);
  });

  it('supplies a benign alignment when the payload has none', () => {
    const p = { ...buildToPayload(args), alignment: null };
    const b = payloadToBuild(p, new Blob(['y']), null);
    expect(b.alignment).toEqual({ exact: true, driftChars: 0, divergesAt: -1, silentSections: [], issues: [] });
  });
});

describe('hydrateDeck', () => {
  it('returns the working slides + theme + builder inputs for the studio', () => {
    const p = buildToPayload(args);
    const h = hydrateDeck({ payload: p, audio: new Blob(['z']), pcm: null });
    expect(h.slides).toBe(workingSlides); // the EDITED deck, not the as-built one
    expect(h.theme).toBe(theme);
    expect(h.source).toEqual({ text: '# hi', fileName: 'notes.md' });
    expect(h.settings.granularity).toBe('balanced');
    expect(h.build.slides).toBe(builtSlides); // build baseline
  });
});

describe('per-slide images round-trip', () => {
  // Images are a new CONTENT field on Slide (data URI + normalised geometry).
  // The contract this test pins: because slides travel by reference through the
  // structured-clone payload, a placed image survives save→hydrate with NO
  // change to the serialiser — the whole point of adding it as a plain field.
  const withImages = [
    {
      index: 0,
      title: 'One',
      start: 0,
      end: 10,
      duration: 10,
      images: [{ id: 'im1', src: 'data:image/gif;base64,R0lGOD', x: 0.1, y: 0.2, w: 0.4, h: 0.3, aspect: 1.33 }],
    },
  ] as unknown as TimedSlide[];

  it('carries a slide image (data URI + geometry) through hydrateDeck untouched', () => {
    const p = buildToPayload({ ...args, slides: withImages });
    const h = hydrateDeck({ payload: p, audio: new Blob(['z']), pcm: null });
    expect(h.slides[0].images).toEqual(withImages[0].images);
    expect(h.slides[0].images?.[0].src).toBe('data:image/gif;base64,R0lGOD');
  });
});

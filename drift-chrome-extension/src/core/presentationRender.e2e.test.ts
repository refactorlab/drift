// END TO END, from a REAL document to REAL rendered frames.
//
// The pipeline e2e (presentationPipeline.e2e.test.ts) proves a deck is soundly
// sectioned, narrated and synced — but it never draws a pixel. The layout guards
// (slideRender.safeArea / .overlap / .bullets) draw plenty of pixels, but from
// SYNTHETIC slides someone hand-wrote. Between the two sits the case that
// actually shipped the bug in the screenshot: a real document, chunked by the
// real sectioner into whatever bullet counts it happens to produce, assigned
// layouts by the real picker, drawn at the real timestamps.
//
// So: build decks from the fixtures, then render EVERY slide at rest and hold
// the frame contract over it. A layout that only breaks at "five bullets, one of
// them 62 characters long" has nowhere left to hide — no test here had to guess
// that combination, the corpus produced it.

import { describe, it, expect, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Same tokenizer stub as the pipeline e2e, for the same reason: the real cl100k
// BPE costs ~100ms to initialise plus ~3ms per call and the sectioner calls it
// many times per build, while nothing here asserts on token counts — only that
// section sizes stay realistic. ~4 chars/token is cl100k's real ratio.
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
import { IconLibrary, type FetchLike } from './slideIcons';
import { encodeWavFromFloat32, KOKORO_SAMPLE_RATE } from './wav';
import { renderFrame, collectIconKeywords, SAFE_LEFT, SAFE_RIGHT, SAFE_TOP, SAFE_BOTTOM } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { parseIconSvg, type VectorIcon } from './iconVector';
import { VISUAL_STYLES } from './slideStyles';
import { SLIDE_LAYOUTS, CUSTOM_LAYOUT } from './presentation';
import { DEFAULT_CUSTOM_SPEC, normalizeCustomSpec, specFromPreset } from './slideCustomLayout';
import type { TtsProvider, SynthRequest } from './ttsProvider';
import { measuringContext, band, xExtent, isBody, type TextDraw } from '../test/measuringCanvas';
import { chromeGapProblems } from '../test/chromeGap';

const FIXTURES = join(__dirname, '__fixtures__');

/** The two SMALLEST real fixtures — the same pair the pipeline e2e builds, for
 *  the same reason: a small real doc drives every code path a giant one does. */
const LIGHT_FIXTURES = ['WELCOME TO FLAMINGO PLUS booklet -slide 1.md', 'folding.md'];

/**
 * `DRIFT_E2E_FULL=1` widens the corpus to EVERY fixture, which is worth knowing
 * about because the light pair is not equivalent — it is merely fast.
 *
 * The light docs produce short sections, so their slides never reach the densities
 * where a layout runs out of room: it took the 90KB policy handbook and the full
 * booklet, at twelve points a slide, to surface four separate overflows the whole
 * rest of the suite passed through (a header measured against the wrong box height,
 * a strip that could not yield, a twelve-row list whose rows were shorter than
 * their own type, a hero reserving one line for three). None of those was
 * reproducible on the light pair, and none of them was guessable — the corpus
 * produced the combinations.
 *
 * So: fast by default, and this is the flag to reach for after touching the frame,
 * the type scale, or any layout's band arithmetic.
 */
const FULL = process.env.DRIFT_E2E_FULL === '1';

function fixtureDocs(): { name: string; markdown: string }[] {
  return readdirSync(FIXTURES)
    .filter((f) => (FULL ? f.endsWith('.md') : LIGHT_FIXTURES.includes(f)))
    .sort()
    .map((name) => ({ name, markdown: readFileSync(join(FIXTURES, name), 'utf8') }));
}

/** Silence proportional to text length — see the pipeline e2e for why this is
 *  the only fake that timing sees. Nothing here depends on the audio at all;
 *  it exists because a deck cannot be built without a voice. */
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
 * The renderer wants RASTERISED icons — the app rasterises `build.icons` in
 * useRenderAssets — so this stands one in for every keyword the built deck asks
 * for, keyed exactly as `drawIcon` looks them up.
 *
 * This used to be an empty map, on the reasoning that an icon is a fixed-size box
 * that never changes where the TEXT wraps, and text geometry was all this file
 * asserted on. That reasoning was sound and it left a hole: an empty map means
 * `drawIcon` returns early, so NO ICON WAS EVER DRAWN here, and the gap between a
 * pictogram and the caption it labels — §3's chrome rule, the thing that actually
 * made real decks look cramped — could not be seen end-to-end no matter how many
 * documents, layouts and styles this file swept. A stub image is all it takes:
 * the recorder measures the destination box, never the source pixels.
 */
const STUB_IMAGE = {} as unknown as HTMLImageElement;
function rasterisedIcons(slides: { iconKeywords: string[] }[]): Map<string, HTMLImageElement> {
  // Same normalisation `drawIcon` applies to a keyword before the lookup, or the
  // map would be full and every lookup would still miss.
  const key = (k: string) => k.toLowerCase().trim().split(/\s+/)[0] ?? '';
  return new Map(collectIconKeywords(slides).map((k) => [key(k), STUB_IMAGE]));
}

/** A real lucide body — verbatim from the Iconify bulk endpoint — wrapped exactly
 *  as `iconBodyToSvg` wraps it. Not a stub: the vector route draws GEOMETRY, so a
 *  stub would have none and every comparison below would be vacuous in the same
 *  way the empty bitmap map once was. One icon for the whole deck is enough —
 *  what is under test is placement, not which pictogram was chosen. */
const LUCIDE_SHIELD =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
  '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2">' +
  '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72' +
  'a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/></g></svg>';

function vectorIcons(slides: { iconKeywords: string[] }[]): Map<string, VectorIcon> {
  const key = (k: string) => k.toLowerCase().trim().split(/\s+/)[0] ?? '';
  const art = parseIconSvg(LUCIDE_SHIELD);
  if (!art) throw new Error('the pinned lucide body stopped parsing — the converter regressed');
  return new Map(collectIconKeywords(slides).map((k) => [key(k), art]));
}

/** How far outside the safe frame a drawn line reaches, and on which edge. */
function breach(d: TextDraw): { over: number; edge: string } {
  const [l, r] = xExtent(d);
  const [top, bot] = band(d);
  const edges: [string, number][] = [
    ['left', SAFE_LEFT - l],
    ['right', r - SAFE_RIGHT],
    ['top', SAFE_TOP - top],
    ['bottom', bot - SAFE_BOTTOM],
  ];
  return edges.reduce((worst, [edge, over]) => (over > worst.over ? { over, edge } : worst), {
    over: -Infinity,
    edge: 'none',
  });
}

function horizontallyNear(a: TextDraw, b: TextDraw): boolean {
  const [aL, aR] = xExtent(a);
  const [bL, bR] = xExtent(b);
  return Math.min(aR, bR) - Math.max(aL, bL) > 4;
}

/**
 * THE DECKS, BUILT ONCE EACH.
 *
 * Every sweep below renders the same two documents, and `buildPresentation` takes
 * no theme — `layoutMode` and `styleId` are RENDER-time inputs, handed to
 * `renderFrame`. So the deck a layout sweep needs is byte-identical to the deck
 * the style sweep needs, and the file was rebuilding it every time: 13 layouts ×
 * 2 docs + 13 styles + 2 = 41 builds of 2 distinct decks. Each build runs the
 * real sectioner, TTS batcher and MP3 encoder, which is this file's entire cost —
 * it was ~18s, and ~39 of those builds were recomputing a known answer.
 *
 * Memoised per document, so the sweeps assert on exactly what they asserted on
 * before. Reuse is safe in both directions: nothing here mutates a build (the
 * renderer reads slides and writes to the throwaway measuring context), and the
 * blocks in a file run one at a time.
 */
/**
 * The moment this file MEANS by "at rest" — past the last narration cue plus the
 * spring's settle, and still inside the slide's own window.
 *
 * It used to be "90% through the slide", with a comment claiming that was past
 * every entrance. It is not: cues come from the narration, so a bullet spoken at
 * 95% is still RISING at 90% — `entering` translates it up to 12px into place — and
 * a row whose final position is flush to the frame's foot is legitimately drawn
 * below the frame while it rises. That is choreography, not a layout defect, and
 * measuring it as one produced 34 false failures the moment the frame's vertical
 * margin grew (the composition lost the slack that had been hiding the transient).
 *
 * Both halves of the clamp are load-bearing. Without the ceiling, a sample past
 * `end` makes `renderFrame` pick the NEXT slide by time and this file measures a
 * composition it never asked for — which reads as a 600px overflow and sends you
 * hunting for a bug in the wrong layout.
 */
function atRest(slide: { start: number; end: number; cues?: { at: Record<string, number> } }): number {
  const lastCue = Math.max(slide.start, ...Object.values(slide.cues?.at ?? {}));
  const SETTLE = 1.5;
  return Math.min(slide.end - 0.001, Math.max(slide.start, lastCue + SETTLE));
}

const BUILDS = new Map<string, Promise<Awaited<ReturnType<typeof buildPresentation>>>>();
function buildOnce(doc: { name: string; markdown: string }) {
  let build = BUILDS.get(doc.name);
  if (!build) {
    build = buildPresentation({ markdown: doc.markdown, ttsProvider: fakeVoice(), iconLibrary: fakeIcons() });
    BUILDS.set(doc.name, build);
  }
  return build;
}

describe('end-to-end: every slide a real document produces stays inside the frame', () => {
  const docs = fixtureDocs();

  it('found the documents to render', () => {
    // Without this the .each blocks below would vacuously pass if the corpus moved.
    expect(docs.length, 'no fixtures found — did __fixtures__ move?').toBeGreaterThanOrEqual(
      LIGHT_FIXTURES.length,
    );
    if (!FULL) expect(docs.length, 'the light corpus changed size').toBe(LIGHT_FIXTURES.length);
    // FULL must be strictly WIDER than the light pair, or the flag bought nothing.
    // Asserting `>= LIGHT_FIXTURES.length` here — which is what this line used to
    // do, via a ternary whose two arms were the same expression — is satisfied by
    // the light pair itself, so a full run that had quietly collapsed back to the
    // fast corpus would report success from the one guard written to catch it.
    else expect(docs.length, 'DRIFT_E2E_FULL=1 did not widen the corpus').toBeGreaterThan(LIGHT_FIXTURES.length);
  });

  it.each(docs.map((d) => [d.name, d.markdown] as const))(
    'renders every slide of %s inside the safe frame, with nothing overlapping',
    async (name, markdown) => {
      const slides = (await buildOnce({ name, markdown })).slides;
      expect(slides.length, `${name} produced no slides`).toBeGreaterThan(0);
      // One map for the deck, not one per slide: the keyword set is a property of
      // the whole deck, so rebuilding it inside the loop was O(slides²) for free.
      const icons = rasterisedIcons(slides);

      // Counted across the deck and asserted below: an empty icon map is what
      // hid the chrome-gap rule from this file for as long as it existed, and
      // that failure mode is SILENT — every gap assertion simply finds nothing to
      // measure and passes. So the corpus has to prove it drew pictograms.
      let iconsDrawn = 0;

      for (const slide of slides) {
        const t = atRest(slide);
        const { ctx, draws, images } = measuringContext();
        renderFrame(ctx, slides, t, { theme: DEFAULT_THEME, icons, logo: null });

        const where = `${name} slide ${slide.index} (${slide.layout}, ${slide.bullets.length} points)`;
        const body = draws.filter(isBody);

        for (const d of body) {
          const { over, edge } = breach(d);
          expect(
            over,
            `${where}: "${d.text.slice(0, 40)}…" breaks the ${edge} of the frame by ${over.toFixed(0)}px`,
          ).toBeLessThanOrEqual(1);
        }

        for (let i = 0; i < body.length; i++) {
          for (let j = i + 1; j < body.length; j++) {
            const [aTop, aBot] = band(body[i]);
            const [bTop, bBot] = band(body[j]);
            const overlap = Math.min(aBot, bBot) - Math.max(aTop, bTop);
            if (overlap > 4 && horizontallyNear(body[i], body[j])) {
              throw new Error(
                `${where}: "${body[i].text.slice(0, 30)}" overlaps "${body[j].text.slice(0, 30)}" by ${overlap.toFixed(0)}px`,
              );
            }
          }
        }

        // §3's chrome gap, on the real thing: a pictogram may not crowd the copy
        // it labels. Frame breaches and collisions are about text against the
        // FRAME and against ITSELF; this is the third relationship on the slide,
        // and the only one a viewer reads as sloppy rather than as broken.
        expect(chromeGapProblems(draws, images).map((p) => `${where}: ${p.message}`)).toEqual([]);
        iconsDrawn += images.length;
      }

      expect(iconsDrawn, `${name} drew no icons — every chrome-gap assertion above was vacuous`).toBeGreaterThan(0);
    },
    60_000,
  );

  // THE TWO ROUTES MUST AGREE ON PLACEMENT.
  //
  // Icons resolve to real geometry now (core/iconVector.ts) and only fall back to
  // a bitmap when the artwork will not parse. That means the composition every
  // assertion above measures — where the pictogram sits, and therefore the gap
  // between it and the caption it labels — is produced by a code path those
  // assertions do not exercise, because they supply stub bitmaps.
  //
  // Rather than duplicate the frame and gap rules against vectors, assert the
  // stronger and much shorter property: over the same real deck, at the same
  // timestamps, the vector route draws INSIDE THE SAME BOX the bitmap route
  // occupied. If that holds, every layout guarantee proven for bitmaps transfers
  // to vectors by construction. If it ever stops holding, this fails with the
  // slide and the offending box named.
  it.each(docs.map((d) => [d.name, d.markdown] as const))(
    'draws vector icons in the same slots the bitmap route used, for %s',
    async (name, markdown) => {
      const slides = (await buildOnce({ name, markdown })).slides;
      const keywords = collectIconKeywords(slides);
      expect(keywords.length, `${name} asks for no icons — nothing to compare`).toBeGreaterThan(0);

      const bitmaps = rasterisedIcons(slides);
      const vectors = vectorIcons(slides);
      // Every keyword the deck asks for must have parsed, or this compares a
      // route that silently fell back for half the deck.
      expect([...bitmaps.keys()].sort()).toEqual([...vectors.keys()].sort());

      let compared = 0;
      for (const slide of slides) {
        const t = atRest(slide);
        const where = `${name} slide ${slide.index} (${slide.layout})`;

        const asBitmap = measuringContext();
        renderFrame(asBitmap.ctx, slides, t, { theme: DEFAULT_THEME, icons: bitmaps, logo: null });

        const asVector = measuringContext();
        renderFrame(asVector.ctx, slides, t, {
          theme: DEFAULT_THEME,
          icons: new Map(),
          iconVectors: vectors,
          logo: null,
        });

        // The vector route draws no images at all — that IS the change.
        expect(asVector.images, `${where}: vector route still blitted a bitmap`).toEqual([]);
        // ...and the text is untouched by any of this.
        expect(asVector.draws, `${where}: swapping the icon route moved the type`).toEqual(asBitmap.draws);

        for (const slot of asBitmap.images) {
          // Lucide artwork is inset from its own 24×24 box (a shield spans 4..20),
          // so ink lands inside the slot rather than filling it. Require every
          // icon slot to contain SOME stroked geometry, and require that geometry
          // to stay within the slot plus the half stroke width that a centred
          // 2-unit stroke legitimately puts outside the path itself.
          const bleed = (slot.w / 24) * 1.5;
          const inside = asVector.paths.filter(
            (p) =>
              p.kind === 'stroke' &&
              p.x >= slot.x - bleed &&
              p.y >= slot.y - bleed &&
              p.x + p.w <= slot.x + slot.w + bleed &&
              p.y + p.h <= slot.y + slot.h + bleed,
          );
          expect(
            inside.length,
            `${where}: nothing drawn in the ${slot.w.toFixed(0)}px icon slot at ` +
              `${slot.x.toFixed(0)},${slot.y.toFixed(0)} — the vector route lost an icon`,
          ).toBeGreaterThan(0);
          compared += 1;
        }
      }

      expect(compared, `${name}: no icon slots were compared`).toBeGreaterThan(0);
    },
    60_000,
  );

  // EVERY LAYOUT, over real content — and this is the block that carries the
  // regression, so it is worth saying why it exists.
  //
  // Left on `auto`, the fixture corpus only ever chooses three layouts
  // (feature-grid, split-columns, comparison) and NEVER `timeline` — the one
  // that was hanging its end captions off the stage. An "end-to-end" test that
  // stopped at the picker's own choices would have passed through the entire
  // reported bug without touching it.
  //
  // Pinning `layoutMode` is not a contrivance to reach them, either: it is the
  // deck-wide layout override the studio exposes, so this is a real path a user
  // takes — with real sentences, at whatever bullet counts a real document
  // produced, rather than the tidy synthetic strings the unit guard uses.
  it.each([...SLIDE_LAYOUTS])('holds the frame when the whole deck is pinned to %s', async (layout) => {
    for (const doc of docs) {
      const slides = (await buildOnce(doc)).slides;
      const icons = rasterisedIcons(slides);

      for (const slide of slides) {
        const t = atRest(slide);
        const { ctx, draws, images } = measuringContext();
        renderFrame(ctx, slides, t, {
          theme: { ...DEFAULT_THEME, layoutMode: layout },
          icons,
          logo: null,
        });

        const points = slide.bullets.filter((b) => b.trim()).length;
        const where = `${layout} / ${doc.name} slide ${slide.index} (${points} points)`;
        for (const d of draws.filter(isBody)) {
          const { over, edge } = breach(d);
          expect(
            over,
            `${where}: "${d.text.slice(0, 40)}…" breaks the ${edge} of the frame by ${over.toFixed(0)}px`,
          ).toBeLessThanOrEqual(1);
        }

        // The gap, on every layout that draws an icon, at whatever bullet counts a
        // real document produced. This is the sweep the reported defect would have
        // been caught by: the picker never chooses `icon-row` on this corpus.
        expect(chromeGapProblems(draws, images).map((p) => `${where}: ${p.message}`)).toEqual([]);
      }
    }
  }, 60_000);

  // ── THE COMPOSED LAYOUT, over the same real content ───────────────────────
  //
  // 'custom' is deliberately absent from SLIDE_LAYOUTS (it is never auto-assigned —
  // see presentation.CUSTOM_LAYOUT), so the sweep above cannot reach it. It is still
  // a deck-wide layout a user can pin, and it draws real sentences at whatever
  // bullet counts a real document produced, so it gets the same treatment: a few
  // compositions that between them exercise the header placements, the container
  // and marker options, the figure, and both connectors.
  const CUSTOM_DECKS: [string, ReturnType<typeof specFromPreset>][] = [
    ['default', DEFAULT_CUSTOM_SPEC],
    ['seeded from feature-grid', specFromPreset('feature-grid')],
    ['seeded from split-columns', specFromPreset('split-columns')],
    ['seeded from stat-trio', specFromPreset('stat-trio')],
    [
      'a composition no template offers',
      normalizeCustomSpec({
        header: { title: true, headline: true, subhead: true, align: 'left', rule: true, icon: 'inline', iconSize: 64, place: 'right', share: 0.45 },
        points: { arrange: 'grid', columns: 3, container: 'panel', marker: 'number', markerPlace: 'left', figure: false, connector: 'none', align: 'left', emphasis: 'body', maxLines: 3 },
      }),
    ],
  ];

  it.each(CUSTOM_DECKS)('holds the frame with the whole deck pinned to a custom arrangement (%s)', async (_name, customLayout) => {
    for (const doc of docs) {
      const slides = (await buildOnce(doc)).slides;
      const icons = rasterisedIcons(slides);

      for (const slide of slides) {
        const t = atRest(slide);
        const { ctx, draws, images } = measuringContext();
        renderFrame(ctx, slides, t, {
          theme: { ...DEFAULT_THEME, layoutMode: CUSTOM_LAYOUT, customLayout },
          icons,
          logo: null,
        });

        const points = slide.bullets.filter((b) => b.trim()).length;
        const where = `custom / ${doc.name} slide ${slide.index} (${points} points)`;
        expect(draws.length, `${where}: drew nothing`).toBeGreaterThan(0);
        for (const d of draws.filter(isBody)) {
          const { over, edge } = breach(d);
          expect(
            over,
            `${where}: "${d.text.slice(0, 40)}…" breaks the ${edge} of the frame by ${over.toFixed(0)}px`,
          ).toBeLessThanOrEqual(1);
        }
        expect(chromeGapProblems(draws, images).map((p) => `${where}: ${p.message}`)).toEqual([]);
      }
    }
  }, 60_000);

  // The frame is a property of the LAYOUTS, but type size comes from the style
  // (a display face at the same px is wider), so a frame that only holds in the
  // default style holds by luck. Every style, over one real document.
  it.each(VISUAL_STYLES.map((s) => [s.id] as const))(
    'holds the frame in the %s style, over a real document',
    async (styleId) => {
      const slides = (await buildOnce(docs[docs.length - 1])).slides;
      const icons = rasterisedIcons(slides);

      for (const slide of slides) {
        const t = atRest(slide);
        const { ctx, draws, images } = measuringContext();
        renderFrame(ctx, slides, t, {
          theme: { ...DEFAULT_THEME, styleId },
          icons,
          logo: null,
        });

        const where = `${styleId} / slide ${slide.index} (${slide.layout})`;
        for (const d of draws.filter(isBody)) {
          const { over, edge } = breach(d);
          expect(
            over,
            `${where}: "${d.text.slice(0, 40)}…" breaks the ${edge} by ${over.toFixed(0)}px`,
          ).toBeLessThanOrEqual(1);
        }

        // Per style, because the gap's copy term is the style's type size: a
        // condensed face fits more per line, which changes the fitted size, which
        // changes what the rule demands. A gap that only holds in one style holds
        // by luck.
        expect(chromeGapProblems(draws, images).map((p) => `${where}: ${p.message}`)).toEqual([]);
      }
    },
    60_000,
  );
});

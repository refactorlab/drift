// END TO END OVER A *BRANDED, EDITED, SAVED* DECK — the hops nothing else joined up.
//
// The three existing presentation e2e files each cover one leg and they leave the
// same seam uncovered between them:
//
//   • presentationPipeline.e2e — real docs → build. Sound sectioning, narration
//     and sync. Never draws a pixel.
//   • presentationRender.e2e   — real docs → build → render every slide, frame
//     contract held. But `logo: null` on every single call and DEFAULT_THEME's
//     logoText is '', so THE LOGO WAS NEVER DRAWN, and `overrides` appears zero
//     times — so a per-slide pin was never rendered either.
//   • PresentationTool.saveflow.e2e — real component, real IndexedDB, real
//     unmount/remount. Proves your work is safe; never re-renders to check it
//     still LOOKS right.
//
// That gap is not academic: it is precisely where the bug that prompted this work
// lived. The logo sat at a typed 72px from the stage edge — 30px OUTSIDE the 8%
// safe frame on every left/right anchor, in every deck that had one — and it
// survived because the only suite that could have caught it never turned a logo on.
// Same for the per-slide overrides: pinned colours, motion and now logos went
// through serialisation untested against the RENDER.
//
// So this file drives the whole journey and holds the contract at every hop:
//
//   real document → build → brand it → pin individual slides → render EVERY
//   slide (text AND images) → serialise → rehydrate → render again → identical
//   pixels → export manifest sees the same deck.
//
// Faked only where a browser/GPU is unavoidable, exactly as the sibling e2es do:
// the TTS model (silence proportional to text length), the icon fetcher (no
// network), and the tokenizer (O(1) at cl100k's real ~4 chars/token).

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
import {
  renderFrame,
  collectIconKeywords,
  logoBox,
  SAFE_BOTTOM,
  SAFE_LEFT,
  SAFE_RIGHT,
  SAFE_TOP,
  STAGE_HEIGHT,
  STAGE_WIDTH,
  type RenderAssets,
  type TimedSlide,
} from './slideRender';
import { DEFAULT_THEME, LOGO_ANCHOR_GRID, type DeckTheme, type LogoPosition } from './slideTheme';
import type { SlideOverrides } from './presentation';
import { buildDeckManifest } from './export/deckManifest';
import { buildToPayload, payloadToBuild } from '../state/presentationSerialize';
import { measuringContext, band, xExtent, isBody, type ImageDraw, type TextDraw } from '../test/measuringCanvas';
import type { TtsProvider, SynthRequest } from './ttsProvider';

const FIXTURES = join(__dirname, '__fixtures__');
/**
 * A real document that yields a MULTI-slide deck, and the smallest one that does.
 *
 * The sibling e2es also build the 1KB single-slide booklet excerpt; this file
 * cannot, because half of what it checks is per-slide: pins have to vary ACROSS
 * slides for the override branches to be exercised at all, and "the reloaded deck
 * renders identically" is a claim about a deck, not a slide. 8KB is still small
 * enough to build in well under a second.
 */
const DOC = 'folding.md';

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

// Stand-ins for decoded bitmaps. Unlike the sibling e2e's bare `{}`, these carry
// real dimensions — a logo's box is derived from its ASPECT RATIO, so a stub
// without width/height makes the box NaN and every margin assertion vacuously
// pass. The logo is deliberately WIDE: a wide mark on a right-hand anchor is the
// case that breached the frame.
const ICON_IMG = { width: 128, height: 128 } as unknown as HTMLImageElement;
const WIDE_LOGO = { width: 320, height: 96 } as unknown as HTMLImageElement;
const PARTNER_LOGO = { width: 240, height: 120 } as unknown as HTMLImageElement;
const PARTNER_URI = 'data:image/png;base64,PARTNER';
const DECK_LOGO_URI = 'data:image/png;base64,DECK';

function rasterisedIcons(slides: { iconKeywords: string[] }[]): Map<string, HTMLImageElement> {
  const key = (k: string) => k.toLowerCase().trim().split(/\s+/)[0] ?? '';
  return new Map(collectIconKeywords(slides).map((k) => [key(k), ICON_IMG]));
}

/** Every mark a frame painted, as boxes — text AND images, which is the union the
 *  frame contract actually applies to. The old suites measured only the first. */
interface Painted {
  label: string;
  x: number;
  y: number;
  right: number;
  bottom: number;
}

function paintedMarks(draws: TextDraw[], images: ImageDraw[]): Painted[] {
  const out: Painted[] = [];
  for (const d of draws.filter(isBody)) {
    const [l, r] = xExtent(d);
    const [t, b] = band(d);
    out.push({ label: `text "${d.text.slice(0, 28)}"`, x: l, y: t, right: r, bottom: b });
  }
  for (const im of images) {
    out.push({
      label: `image ${Math.round(im.w)}×${Math.round(im.h)}`,
      x: im.x,
      y: im.y,
      right: im.x + im.w,
      bottom: im.y + im.h,
    });
  }
  return out;
}

/** How far past the frame a mark reaches, and on which edge. */
function breach(m: Painted): { over: number; edge: string } {
  const edges: [string, number][] = [
    ['left', SAFE_LEFT - m.x],
    ['right', m.right - SAFE_RIGHT],
    ['top', SAFE_TOP - m.y],
    ['bottom', m.bottom - SAFE_BOTTOM],
  ];
  return edges.reduce((worst, [edge, over]) => (over > worst.over ? { over, edge } : worst), {
    over: -Infinity,
    edge: 'none',
  });
}

/** Render one slide at rest and return everything it painted. */
function paint(slide: TimedSlide, assets: RenderAssets): Painted[] {
  const { ctx, draws, images } = measuringContext();
  // Well past the entrance: a breach here is a layout defect, not a frame of
  // animation. `slide.start + 6` rather than a fixed 60, because a real deck's
  // slides sit at real timestamps.
  renderFrame(ctx, [slide], slide.start + Math.min(6, Math.max(1, slide.duration - 0.1)), assets);
  return paintedMarks(draws, images);
}

// ── The deck, built once ─────────────────────────────────────────────────────

const built = await (async () => {
  const markdown = readFileSync(join(FIXTURES, DOC), 'utf8');
  return buildPresentation({ markdown, ttsProvider: fakeVoice(), iconLibrary: fakeIcons() });
})();

const SLIDES = built.slides as TimedSlide[];
const ICONS = rasterisedIcons(SLIDES);

/** A branded deck theme — the state every previous e2e skipped. */
function brandedTheme(over: Partial<DeckTheme> = {}): DeckTheme {
  return { ...DEFAULT_THEME, logoText: 'FLAMINGO PLUS', logoPosition: 'top-right', ...over };
}

describe('lifecycle e2e — the deck a real user actually has', () => {
  it('built a real deck to work with', () => {
    expect(SLIDES.length).toBeGreaterThan(1);
    expect(SLIDES.every((s) => s.end > s.start)).toBe(true);
  });

  // ── 1. Branding ───────────────────────────────────────────────────────────
  //
  // The regression that started this: a text or image logo on any of the eight
  // named anchors, over every slide a real document produced. `logo: null`
  // everywhere else is why 30px of overhang shipped.
  describe('a branded deck keeps its mark inside the frame', () => {
    const anchors = LOGO_ANCHOR_GRID.filter((a): a is Exclude<LogoPosition, 'custom'> => !!a);

    it.each(anchors)('a TEXT logo at %s never leaves the frame, on any slide', (anchor) => {
      const assets: RenderAssets = { theme: brandedTheme({ logoPosition: anchor }), icons: ICONS, logo: null };
      for (const slide of SLIDES) {
        for (const m of paint(slide, assets)) {
          const { over, edge } = breach(m);
          expect(over, `slide ${slide.index} (${slide.layout}), logo ${anchor}: ${m.label} breaks the ${edge} by ${over.toFixed(0)}px`).toBeLessThanOrEqual(1);
        }
      }
    });

    it.each(anchors)('an IMAGE logo at %s never leaves the frame, on any slide', (anchor) => {
      const assets: RenderAssets = {
        theme: brandedTheme({ logoPosition: anchor, logoImage: DECK_LOGO_URI }),
        icons: ICONS,
        logo: WIDE_LOGO,
      };
      for (const slide of SLIDES) {
        for (const m of paint(slide, assets)) {
          const { over, edge } = breach(m);
          expect(over, `slide ${slide.index} (${slide.layout}), image logo ${anchor}: ${m.label} breaks the ${edge} by ${over.toFixed(0)}px`).toBeLessThanOrEqual(1);
        }
      }
    });

    // The mark is not merely inside — it is ON the frame. A logo floating a
    // second, unexplained margin inside the first is the defect this pins.
    it.each(anchors)('places the mark FLUSH on the frame edges it touches (%s)', (anchor) => {
      const box = logoBox({ logoPosition: anchor }, 200, 48);
      if (anchor.endsWith('left')) expect(box.x).toBeCloseTo(SAFE_LEFT);
      if (anchor.endsWith('right')) expect(box.x + box.w).toBeCloseTo(SAFE_RIGHT);
      if (anchor.startsWith('top')) expect(box.y).toBeCloseTo(SAFE_TOP);
      if (anchor.startsWith('bottom')) expect(box.y + box.h).toBeCloseTo(SAFE_BOTTOM);
    });

    // The slide-number readout is frame chrome too, and it was pinned at a typed
    // y=72 rather than the frame's edge.
    it('holds the frame with the timecode readout AND a logo turned on', () => {
      const assets: RenderAssets = {
        theme: brandedTheme({ showTimecode: true, logoPosition: 'top-right', logoImage: DECK_LOGO_URI }),
        icons: ICONS,
        logo: WIDE_LOGO,
      };
      for (const slide of SLIDES) {
        for (const m of paint(slide, assets)) {
          const { over, edge } = breach(m);
          expect(over, `slide ${slide.index}: ${m.label} breaks the ${edge} by ${over.toFixed(0)}px`).toBeLessThanOrEqual(1);
        }
      }
    });
  });

  // ── 2. The frame is the origin ────────────────────────────────────────────
  //
  // Half the contract is "nothing leaves the frame". The other half — the part
  // that had no test at all — is that content sits TIGHT to the frame's inner
  // edge, so turning the guide on does not reveal a 70–280px gap nobody chose.
  describe('content composes FROM the frame', () => {
    const bare: RenderAssets = { theme: DEFAULT_THEME, icons: ICONS, logo: null };

    // §5 gives a composition TWO legal anchors and no third: top-left, or centred.
    // So every slide must be one of them — FLUSH against an edge, or BALANCED
    // between both. What it may not be is the old third state: a large band at the
    // top AND a different-sized one at the bottom, which is what "168 / 208 / 292 /
    // 344" produced (section-break sat 283px down with 46px underneath).
    const FRAME_H = SAFE_BOTTOM - SAFE_TOP;

    it('every slide is either flush to the frame or centred in it — never adrift', () => {
      for (const slide of SLIDES) {
        const marks = paint(slide, bare);
        expect(marks.length, `slide ${slide.index} painted nothing`).toBeGreaterThan(0);
        const topInset = Math.min(...marks.map((m) => m.y)) - SAFE_TOP;
        const bottomInset = SAFE_BOTTOM - Math.max(...marks.map((m) => m.bottom));

        const flush = Math.min(topInset, bottomInset) <= 3;
        // The tolerance is wide because what is centred is the whole composition,
        // including rules and panels the text/image recorder cannot see. It is still
        // an order of magnitude tighter than the defect: 237px of skew.
        const centred = Math.abs(topInset - bottomInset) <= FRAME_H * 0.2;

        expect(
          flush || centred,
          `slide ${slide.index} (${slide.layout}) is adrift: ${topInset.toFixed(0)}px above the frame, ` +
            `${bottomInset.toFixed(0)}px below — neither flush to an edge nor centred between them`,
        ).toBe(true);
      }
    });

    // The property that makes the flush origin SAFE: chrome does not get drawn
    // over, it takes a band and the composition starts below it.
    it('a top logo pushes the composition down instead of colliding with it', () => {
      const slide = SLIDES.find((s) => s.title?.trim()) ?? SLIDES[0];
      const withLogo = measuringContext();
      renderFrame(withLogo.ctx, [slide], slide.start + 1, {
        theme: brandedTheme({ logoPosition: 'top-left', logoImage: DECK_LOGO_URI }),
        icons: ICONS,
        logo: WIDE_LOGO,
      });
      const logo = withLogo.images.find((im) => im.w > 100);
      expect(logo, 'the deck logo was not drawn').toBeDefined();

      const firstCopy = Math.min(...withLogo.draws.filter(isBody).map((d) => band(d)[0]));
      expect(firstCopy, 'the title was drawn through the logo').toBeGreaterThan(logo!.y + logo!.h);

      const bareTop = Math.min(...paint(slide, bare).map((m) => m.y));
      expect(firstCopy, 'the logo reserved no band').toBeGreaterThan(bareTop + 20);
    });
  });

  // ── 3. Per-slide pins ─────────────────────────────────────────────────────
  //
  // `overrides` appears ZERO times in the render e2e, so no pinned slide has ever
  // been drawn end-to-end. These are the pins a user makes on a real deck.
  describe('individually pinned slides render, and stay in the frame', () => {
    /** One slide per pin kind, spread across whatever layouts the doc produced. */
    const pinned = (): TimedSlide[] =>
      SLIDES.map((s, i) => {
        const overrides: SlideOverrides =
          i % 4 === 0
            ? { logoImage: PARTNER_URI, logoPosition: 'bottom-right', logoScale: 1.6 }
            : i % 4 === 1
              ? { logoHidden: true }
              : i % 4 === 2
                ? { logoText: 'PARTNER CO', logoPosition: 'bottom-left' }
                : { accent: '#ff2d55', layout: 'quote' };
        return { ...s, overrides };
      });

    const assets = (): RenderAssets => ({
      theme: brandedTheme({ logoImage: DECK_LOGO_URI }),
      icons: ICONS,
      logo: WIDE_LOGO,
      slideLogos: new Map([[PARTNER_URI, PARTNER_LOGO]]),
    });

    it('holds the frame on every pinned slide', () => {
      const a = assets();
      for (const slide of pinned()) {
        for (const m of paint(slide, a)) {
          const { over, edge } = breach(m);
          expect(over, `pinned slide ${slide.index}: ${m.label} breaks the ${edge} by ${over.toFixed(0)}px`).toBeLessThanOrEqual(1);
        }
      }
    });

    it('a slide pinned to its own mark draws THAT one, not the deck’s', () => {
      const slide = { ...SLIDES[0], overrides: { logoText: 'PARTNER CO' } as SlideOverrides };
      const { ctx, draws } = measuringContext();
      renderFrame(ctx, [slide], slide.start + 1, { theme: brandedTheme(), icons: ICONS, logo: null });
      const texts = draws.map((d) => d.text);
      expect(texts).toContain('PARTNER CO');
      expect(texts).not.toContain('FLAMINGO PLUS');
    });

    it('a slide that hides the logo draws no mark at all', () => {
      const slide = { ...SLIDES[0], overrides: { logoHidden: true } as SlideOverrides };
      const { ctx, draws, images } = measuringContext();
      renderFrame(ctx, [slide], slide.start + 1, {
        theme: brandedTheme({ logoImage: DECK_LOGO_URI }),
        icons: ICONS,
        logo: WIDE_LOGO,
      });
      expect(draws.map((d) => d.text)).not.toContain('FLAMINGO PLUS');
      // The wide logo is the only image this big; icons are 76px or smaller.
      expect(images.filter((im) => im.w > 100)).toHaveLength(0);
    });
  });

  // ── 4. Save → reload → the same pixels ────────────────────────────────────
  //
  // The strongest end-to-end assertion available: persistence may not change a
  // single mark. Nothing tested this — the serialiser's own test round-trips the
  // DATA and never draws, and the save-flow e2e drives the UI and never re-renders.
  describe('a saved deck reloads to the identical rendering', () => {
    const theme = brandedTheme({ logoImage: DECK_LOGO_URI, showTimecode: true });
    const edited: TimedSlide[] = SLIDES.map((s, i) => ({
      ...s,
      overrides:
        i % 3 === 0
          ? ({ logoImage: PARTNER_URI, logoPosition: 'bottom-right', logoScale: 1.4 } as SlideOverrides)
          : i % 3 === 1
            ? ({ logoHidden: true } as SlideOverrides)
            : ({ logoText: 'PARTNER CO', accent: '#ff2d55' } as SlideOverrides),
    }));

    const assets = (): RenderAssets => ({
      theme,
      icons: ICONS,
      logo: WIDE_LOGO,
      slideLogos: new Map([[PARTNER_URI, PARTNER_LOGO]]),
    });

    const roundTrip = () => {
      const payload = buildToPayload({
        id: 'deck-1',
        build: built,
        slides: edited,
        theme,
        source: { kind: 'text', name: DOC, characters: 1234 } as never,
        settings: {} as never,
        synthParams: {} as never,
      });
      // The Blob/PCM live in their own stores and are irrelevant to a rendering.
      const rebuilt = payloadToBuild(payload, new Blob(), null);
      return { payload, rebuilt };
    };

    it('survives serialisation with every per-slide pin intact', () => {
      const { payload } = roundTrip();
      expect(payload.slides).toHaveLength(edited.length);
      payload.slides.forEach((s, i) => expect(s.overrides).toEqual(edited[i].overrides));
      expect(payload.theme.logoImage).toBe(DECK_LOGO_URI);
    });

    it('renders mark-for-mark identically before and after a save/reload', () => {
      const { payload } = roundTrip();
      const a = assets();
      // JSON is what IndexedDB effectively gives back for the slide records, so
      // go through it — a Date, a Map or an undefined that does not survive the
      // trip would change the render, and that is the failure worth catching.
      const reloaded = JSON.parse(JSON.stringify(payload.slides)) as TimedSlide[];
      expect(reloaded).toHaveLength(edited.length);

      for (let i = 0; i < edited.length; i++) {
        const before = paint(edited[i], a);
        const after = paint(reloaded[i], a);
        expect(after, `slide ${i} renders differently after a reload`).toEqual(before);
      }
    });

    it('the reloaded deck still holds the frame', () => {
      const { payload } = roundTrip();
      const a = assets();
      for (const slide of JSON.parse(JSON.stringify(payload.slides)) as TimedSlide[]) {
        for (const m of paint(slide, a)) {
          const { over, edge } = breach(m);
          expect(over, `reloaded slide ${slide.index}: ${m.label} breaks the ${edge} by ${over.toFixed(0)}px`).toBeLessThanOrEqual(1);
        }
      }
    });
  });

  // ── 5. Export ─────────────────────────────────────────────────────────────
  //
  // The last hop out of the app. A manifest that disagrees with the deck sends
  // someone into After Effects with the wrong timings.
  describe('the export manifest describes the deck that was rendered', () => {
    it('carries every slide, in order, on the same clock', () => {
      const manifest = buildDeckManifest({
        slides: SLIDES,
        theme: brandedTheme(),
        transcript: built.transcript,
        durationSeconds: built.durationSeconds,
        title: 'Flamingo Plus',
        stage: { width: STAGE_WIDTH, height: STAGE_HEIGHT },
        attachments: [],
        // Injected so the manifest is deterministic — the option exists for this.
        createdAt: new Date(0),
      });
      expect(manifest.slides).toHaveLength(SLIDES.length);
      manifest.slides.forEach((m, i) => {
        expect(m.number).toBe(i + 1);
        expect(m.startMs).toBe(Math.round(SLIDES[i].start * 1000));
        // Monotonic and gapless — the property a video editor relies on.
        if (i > 0) expect(m.startMs).toBeGreaterThanOrEqual(manifest.slides[i - 1].endMs - 1);
      });
    });
  });
});

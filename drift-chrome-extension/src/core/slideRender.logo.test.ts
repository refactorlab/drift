import { describe, it, expect } from 'vitest';
import {
  contentFrame,
  logoBox,
  renderFrame,
  LOGO_BASE_IMAGE_H,
  LOGO_PAD_X,
  LOGO_PAD_Y,
  SAFE_BOTTOM,
  SAFE_LEFT,
  SAFE_RIGHT,
  SAFE_TOP,
  STAGE_WIDTH,
  STAGE_HEIGHT,
  type TimedSlide,
} from './slideRender';
import {
  DEFAULT_THEME,
  LOGO_ANCHOR_GRID,
  hasLogoOverride,
  resolveSlideLogo,
  type DeckTheme,
  type LogoPosition,
} from './slideTheme';
import { elementPad, markAir } from './slideDesignSystem';
import type { SlideOverrides } from './presentation';
import { measuringContext } from '../test/measuringCanvas';

// The logo box is the one bit of placement shared by the renderer and the design
// modal's drag overlay, so it gets tested directly: if these two disagree the
// grab handle floats off the logo it's supposed to move.

const W = 200;
const H = 48;
const theme = (pos: LogoPosition, extra: Partial<typeof DEFAULT_THEME> = {}) => ({
  ...DEFAULT_THEME,
  logoPosition: pos,
  ...extra,
});

describe('logoBox — named anchors', () => {
  it('pins the four corners inside the pad', () => {
    expect(logoBox(theme('top-left'), W, H)).toMatchObject({ x: LOGO_PAD_X, y: LOGO_PAD_Y });
    expect(logoBox(theme('top-right'), W, H)).toMatchObject({ x: STAGE_WIDTH - LOGO_PAD_X - W, y: LOGO_PAD_Y });
    expect(logoBox(theme('bottom-left'), W, H)).toMatchObject({ x: LOGO_PAD_X, y: STAGE_HEIGHT - LOGO_PAD_Y - H });
    expect(logoBox(theme('bottom-right'), W, H)).toMatchObject({
      x: STAGE_WIDTH - LOGO_PAD_X - W,
      y: STAGE_HEIGHT - LOGO_PAD_Y - H,
    });
  });

  it('centres the four new edge mid-points on their free axis', () => {
    expect(logoBox(theme('top-center'), W, H)).toMatchObject({ x: (STAGE_WIDTH - W) / 2, y: LOGO_PAD_Y });
    expect(logoBox(theme('bottom-center'), W, H)).toMatchObject({
      x: (STAGE_WIDTH - W) / 2,
      y: STAGE_HEIGHT - LOGO_PAD_Y - H,
    });
    expect(logoBox(theme('center-left'), W, H)).toMatchObject({ x: LOGO_PAD_X, y: (STAGE_HEIGHT - H) / 2 });
    expect(logoBox(theme('center-right'), W, H)).toMatchObject({
      x: STAGE_WIDTH - LOGO_PAD_X - W,
      y: (STAGE_HEIGHT - H) / 2,
    });
  });

  it('every grid anchor produces a fully on-stage box', () => {
    for (const anchor of LOGO_ANCHOR_GRID) {
      if (!anchor) continue;
      const b = logoBox(theme(anchor), W, H);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.x + b.w).toBeLessThanOrEqual(STAGE_WIDTH);
      expect(b.y + b.h).toBeLessThanOrEqual(STAGE_HEIGHT);
    }
  });

  // THE LOGO IS INSIDE THE FRAME, AND FLUSH TO IT.
  //
  // It used to sit at a typed 72 on both axes, which is 30px OUTSIDE the 8% frame
  // horizontally — a breach, on every layout, in every deck with a logo, and one
  // the safe-frame suite could not see because it only measured TEXT — and 14px
  // inside it vertically, the "nearly aligned" look the frame exists to prevent.
  // Both edges are now the frame's own, so the mark lands on the same line as the
  // type beside it.
  it('every named anchor sits inside the safe frame, flush to the edges it touches', () => {
    for (const anchor of LOGO_ANCHOR_GRID) {
      if (!anchor) continue;
      const b = logoBox(theme(anchor), W, H);
      expect(b.x, `${anchor} breaks the left margin`).toBeGreaterThanOrEqual(SAFE_LEFT);
      expect(b.y, `${anchor} breaks the top margin`).toBeGreaterThanOrEqual(SAFE_TOP);
      expect(b.x + b.w, `${anchor} breaks the right margin`).toBeLessThanOrEqual(SAFE_RIGHT);
      expect(b.y + b.h, `${anchor} breaks the bottom margin`).toBeLessThanOrEqual(SAFE_BOTTOM);

      if (anchor.endsWith('left')) expect(b.x).toBeCloseTo(SAFE_LEFT);
      if (anchor.endsWith('right')) expect(b.x + b.w).toBeCloseTo(SAFE_RIGHT);
      if (anchor.startsWith('top')) expect(b.y).toBeCloseTo(SAFE_TOP);
      if (anchor.startsWith('bottom')) expect(b.y + b.h).toBeCloseTo(SAFE_BOTTOM);
    }
  });
});

describe('logoBox — custom placement', () => {
  it('treats logoCustom as the box centre', () => {
    const b = logoBox(theme('custom', { logoCustom: { x: 0.5, y: 0.5 } }), W, H);
    expect(b.x).toBeCloseTo(STAGE_WIDTH / 2 - W / 2);
    expect(b.y).toBeCloseTo(STAGE_HEIGHT / 2 - H / 2);
  });

  // A free drag is still a placement INSIDE the composition, so the frame bounds it
  // too — it used to clamp to the stage, which let a dragged mark (and the default
  // {0.5, 0.1}, landing at y=48) sit above the frame's top edge.
  it('clamps the box to the SAFE FRAME when the centre is pushed to a corner', () => {
    const b = logoBox(theme('custom', { logoCustom: { x: 1, y: 1 } }), W, H);
    expect(b.x).toBeCloseTo(SAFE_RIGHT - W);
    expect(b.y).toBeCloseTo(SAFE_BOTTOM - H);
    const b0 = logoBox(theme('custom', { logoCustom: { x: 0, y: 0 } }), W, H);
    expect(b0.x).toBeCloseTo(SAFE_LEFT);
    expect(b0.y).toBeCloseTo(SAFE_TOP);
  });

  it('keeps the default placement inside the frame', () => {
    const b = logoBox({ ...DEFAULT_THEME, logoPosition: 'custom' }, W, H);
    expect(b.y).toBeGreaterThanOrEqual(SAFE_TOP);
    expect(b.y + b.h).toBeLessThanOrEqual(SAFE_BOTTOM);
  });

  it('falls back to a sensible centre when logoCustom is absent (old decks)', () => {
    const legacy = { ...DEFAULT_THEME, logoPosition: 'custom' as const };
    delete (legacy as { logoCustom?: unknown }).logoCustom;
    expect(() => logoBox(legacy, W, H)).not.toThrow();
  });
});

// ── A MARK YOU MOVE PUSHES THE COMPOSITION ──────────────────────────────────
//
// The band a layout composes below was reserved only for chrome TOUCHING an edge of
// the frame. So a logo pinned at top-left pushed the title down, and the same logo
// dragged 40px lower reserved NOTHING and went behind the title — the one case where
// the user has said, by dragging, exactly where they want it. Nobody drags a mark onto
// their own words on purpose.
//
// Named anchors keep their meaning: an edge is chrome (clear it), a centre is a
// watermark (don't). See ChromeBox.push.

describe('contentFrame — chrome the composition has to clear', () => {
  const mark = (y: number, h = 72): { x: number; y: number; w: number; h: number } => ({ x: SAFE_LEFT, y, w: 180, h });

  it('reserves nothing when there is no chrome', () => {
    expect(contentFrame([]).y).toBeCloseTo(SAFE_TOP);
    expect(contentFrame([]).h).toBeCloseTo(SAFE_BOTTOM - SAFE_TOP);
  });

  it('clears an edge-anchored mark, as it always did', () => {
    const frame = contentFrame([mark(SAFE_TOP)]);
    expect(frame.y).toBeGreaterThan(SAFE_TOP + 72);
  });

  it('clears a HAND-PLACED mark that has been moved off the edge', () => {
    // The reported case: dragged down from the top. The composition starts BELOW it.
    const box = mark(SAFE_TOP + 60);
    const dragged = contentFrame([{ ...box, push: true, gap: markAir(72) }]);
    expect(dragged.y).toBeGreaterThanOrEqual(box.y + box.h);
    // …and moving it further down pushes the composition further down with it.
    const lower = contentFrame([{ ...mark(SAFE_TOP + 120), push: true, gap: markAir(72) }]);
    expect(lower.y).toBeGreaterThan(dragged.y);
  });

  // "It no longer forces the logo behind the text but the gap it forces to remain is
  // too large." §1's element pad (51px here) is the minimum between NON-GROUPED
  // elements; a mark standing over the title is the top of ONE stack, so it takes the
  // air its own mass asks for — see markAir.
  it('holds a mark at markAir, not §1s element pad', () => {
    const box = mark(SAFE_TOP + 60);
    const gap = markAir(box.h);
    const frame = contentFrame([{ ...box, push: true, gap }]);
    expect(frame.y - (box.y + box.h)).toBeCloseTo(gap, 0);
    // Which for a mark at the default size is well under what an ungrouped element
    // insists on — the band it reserves is what pushes the composition down.
    expect(markAir(LOGO_BASE_IMAGE_H)).toBeLessThan(elementPad(STAGE_WIDTH) / 2);
  });

  it('moves the type CONTINUOUSLY as the mark is dragged off the edge', () => {
    // The trap: a push box that also took the edge rule would reserve §1's pad while
    // flush and the lockup gap one pixel later, so the composition would JUMP by the
    // difference the instant the drag started. A drag has to be continuous or the
    // gesture is unusable.
    const gap = markAir(72);
    const at = (y: number) => contentFrame([{ ...mark(y), push: true, gap }]).y;
    const flush = at(SAFE_TOP);
    for (const step of [1, 2, 4, 8]) {
      // Monotonic, and never moving further than the mark itself moved.
      expect(at(SAFE_TOP + step)).toBeCloseTo(flush + step, 0);
    }
  });

  it('leaves a named CENTRE anchor as a watermark, reserving nothing', () => {
    // Deliberately over the composition: pushing the content off the bottom to avoid
    // something placed in the middle on purpose would be worse than the overlap.
    const frame = contentFrame([mark(STAGE_HEIGHT / 2 - 36)]);
    expect(frame.y).toBeCloseTo(SAFE_TOP);
  });

  it('keeps half the frame for the composition, whatever the mark does', () => {
    const frame = contentFrame([{ ...mark(SAFE_TOP + 200, 200), push: true, gap: markAir(72) }]);
    expect(frame.h).toBeGreaterThanOrEqual((SAFE_BOTTOM - SAFE_TOP) / 2 - 1);
  });

  it('pushes UP from the bottom half rather than down off the frame', () => {
    const box = mark(SAFE_BOTTOM - 160);
    const frame = contentFrame([{ ...box, push: true, gap: markAir(72) }]);
    expect(frame.y).toBeCloseTo(SAFE_TOP);
    expect(frame.y + frame.h).toBeLessThanOrEqual(box.y);
  });

  it('moves the drawn TITLE down when the mark is dragged down', () => {
    // End to end, through the renderer: the geometry above is only worth having if the
    // type actually moves.
    const slide = {
      index: 0,
      sectionIndex: 0,
      title: 'Zephyr standards',
      headline: 'Its supporting line',
      bullets: ['One point'],
      iconKeywords: [],
      layout: 'bullet-list',
      headingPath: ['S'],
      sourceText: '## S\n',
      fromBrain: true,
      overrides: {},
      start: 0,
      end: 10,
      duration: 10,
      segmentIndices: [0],
      narrated: true,
    } as unknown as TimedSlide;
    const titleTop = (logoCustom: { x: number; y: number }): number => {
      const { ctx, draws } = measuringContext();
      renderFrame(ctx, [slide], 60, {
        theme: { ...DEFAULT_THEME, logoPosition: 'custom', logoCustom, logoScale: 2 },
        icons: new Map(),
        logo: { width: 200, height: 80 } as unknown as HTMLImageElement,
      });
      return Math.min(...draws.filter((d) => d.text.startsWith('Zephyr')).map((d) => d.y));
    };
    expect(titleTop({ x: 0.5, y: 0.3 })).toBeGreaterThan(titleTop({ x: 0.5, y: 0.12 }) + 40);
  });
});

// ── AS ABOVE, SO BELOW: the air under the mark is read off the MARK ──────────
//
// The report: "the logo placement is still forcing certain layouts into an awkward
// position — either it's too close or too far from the text elements", and, of a mark
// scaled to 192%, "the flamingo is too close to the text below it; it should be the
// same distance as the space between text instead".
//
// Both at once, because the gap was a CONSTANT and there were two of them: a named
// anchor cleared §1's element pad (51px — a hole under a small mark) and a dragged one
// cleared the optical floor (20px — a collision under a big one), and neither moved
// when the mark was scaled. Measured end to end here, through renderFrame, because the
// number that matters is the one between the mark's bottom edge and the title's cap
// height — not the one in the arithmetic.

describe('the air under the brand mark', () => {
  const slide = {
    index: 0,
    sectionIndex: 0,
    title: 'Welcome to Flamingo Plus',
    headline: 'When Flamingo Plus was created, our goal was simple.',
    bullets: ['One point'],
    iconKeywords: [],
    layout: 'bullet-list',
    headingPath: ['S'],
    sourceText: '## S\n',
    fromBrain: true,
    overrides: {},
    start: 0,
    end: 10,
    duration: 10,
    segmentIndices: [0],
    narrated: true,
  } as unknown as TimedSlide;

  /** The visible gap between the mark's bottom edge and the title's cap height, and
   *  the header's own title→headline gap for comparison. */
  function airs(scale: number, position: LogoPosition = 'top-left') {
    const { ctx, draws, images } = measuringContext();
    renderFrame(ctx, [slide], 60, {
      theme: { ...DEFAULT_THEME, logoPosition: position, logoScale: scale, logoCustom: { x: 0.2, y: 0.1 } },
      icons: new Map(),
      logo: { width: 200, height: 200 } as unknown as HTMLImageElement,
    });
    const logo = images[0];
    const title = draws.find((d) => d.text.startsWith('Welcome'))!;
    const headline = draws.find((d) => d.text.startsWith('When'))!;
    const ascent = 0.75;
    return {
      underMark: title.y - title.px * ascent - (logo.y + logo.h),
      betweenText: headline.y - headline.px * ascent - (title.y + title.px * (1 - ascent)),
    };
  }

  it('holds a default-size mark in the header s own rhythm', () => {
    // "It should be the same distance as the space between text" — literally: the air
    // under the mark IS the air between the title and its headline.
    const { underMark, betweenText } = airs(1);
    expect(underMark).toBeCloseTo(betweenText, 0);
  });

  it('grows the air with the mark, and never shrinks it', () => {
    const scales = [0.5, 1, 1.5, 2, 2.5, 3];
    const air = scales.map((s) => airs(s).underMark);
    for (let i = 1; i < air.length; i++) {
      expect(air[i], `a ${scales[i]}× mark got LESS air than a ${scales[i - 1]}× one (${air.join(' ')})`)
        .toBeGreaterThanOrEqual(air[i - 1] - 0.5);
    }
    // …and it genuinely scales rather than creeping: double the mark, more than double
    // the air it used to be given at that size.
    expect(air[3]).toBeGreaterThan(air[1] * 1.5);
  });

  it('gives a mark the same air wherever it was placed from', () => {
    // A dragged mark used to clear 20px and an anchored one 51px, so the composition
    // moved when the user changed their mind about HOW to place a mark they had not
    // resized. The air is a property of the mark, not of the gesture.
    expect(airs(2, 'custom').underMark).toBeCloseTo(airs(2, 'top-left').underMark, 0);
  });

  it('leaves the composition more room than the flat element pad did', () => {
    // The other half of "it starts pushing the text down to illegible sizes": the band
    // the mark reserves is the band the points are fitted into.
    const { ctx, draws } = measuringContext();
    renderFrame(ctx, [slide], 60, {
      theme: { ...DEFAULT_THEME, logoPosition: 'top-left', logoScale: 1 },
      icons: new Map(),
      logo: { width: 200, height: 200 } as unknown as HTMLImageElement,
    });
    const titleCap = draws.find((d) => d.text.startsWith('Welcome'))!;
    // 48px mark flush at the frame + the OLD 51px pad put the cap at 201.4.
    expect(titleCap.y - titleCap.px * 0.75).toBeLessThan(200);
  });
});

// ── THE PER-SLIDE LOGO ───────────────────────────────────────────────────────
//
// The brand mark was deck-wide only, and the Design modal said so out loud ("Logo
// & background are deck-wide — switch to Whole deck"). That is the right DEFAULT
// and the wrong ceiling: a title slide wants the lockup large and centred, a
// partner slide wants the partner's mark, a full-bleed photo slide wants none.
//
// It now resolves exactly the way colours and motion do — override, else deck —
// with `logoHidden` as the one extra state that precedence cannot express, since
// `undefined` already means "follow the deck".

describe('resolveSlideLogo — per-slide brand marks', () => {
  const deck: DeckTheme = {
    ...DEFAULT_THEME,
    logoText: 'ACME INC',
    logoImage: 'data:image/png;base64,DECK',
    logoPosition: 'top-right',
    logoScale: 1,
  };
  const slide = (overrides: SlideOverrides) => ({ overrides });

  it('follows the deck when the slide pins nothing', () => {
    expect(resolveSlideLogo(slide({}), deck)).toEqual({
      hidden: false,
      text: 'ACME INC',
      image: 'data:image/png;base64,DECK',
      position: 'top-right',
      scale: 1,
      custom: deck.logoCustom,
    });
    expect(hasLogoOverride(slide({}))).toBe(false);
  });

  it('lets one slide carry a different mark, in a different corner, at a different size', () => {
    const r = resolveSlideLogo(
      slide({ logoImage: 'data:image/png;base64,PARTNER', logoPosition: 'bottom-left', logoScale: 2 }),
      deck,
    );
    expect(r.image).toBe('data:image/png;base64,PARTNER');
    expect(r.position).toBe('bottom-left');
    expect(r.scale).toBe(2);
    // Untouched fields still follow the deck — that is what makes this an override
    // and not a replacement.
    expect(r.text).toBe('ACME INC');
    expect(hasLogoOverride(slide({ logoPosition: 'bottom-left' }))).toBe(true);
  });

  // `logoImage: null` is a REAL value, distinct from absent: "drop the deck's
  // picture mark on this slide" (falling back to whatever text logo is set). A `??`
  // in the resolver would read that null as "unset" and put the picture back, which
  // is the bug this pins.
  it('distinguishes "no picture here" (null) from "follow the deck" (absent)', () => {
    expect(resolveSlideLogo(slide({ logoImage: null }), deck).image).toBeNull();
    expect(resolveSlideLogo(slide({}), deck).image).toBe('data:image/png;base64,DECK');
    expect(hasLogoOverride(slide({ logoImage: null }))).toBe(true);
  });

  it('hides the logo entirely on a slide that asks for none', () => {
    expect(resolveSlideLogo(slide({ logoHidden: true }), deck).hidden).toBe(true);
    // Still false when the flag is explicitly off, so "pinned to visible" works.
    expect(resolveSlideLogo(slide({ logoHidden: false }), deck).hidden).toBe(false);
  });

  it('an empty text logo on a slide pins "no words", it does not inherit the deck\'s', () => {
    expect(resolveSlideLogo(slide({ logoText: '' }), deck).text).toBe('');
  });
});

describe('renderFrame draws the slide\'s own logo', () => {
  const deckTheme: DeckTheme = { ...DEFAULT_THEME, logoText: 'DECK MARK', logoPosition: 'top-left' };
  const timed = (overrides: SlideOverrides): TimedSlide =>
    ({
      index: 0,
      sectionIndex: 0,
      title: 'A slide',
      headline: 'Its supporting line',
      bullets: ['One point'],
      iconKeywords: [],
      layout: 'feature-grid',
      headingPath: ['S'],
      sourceText: '## S\n',
      fromBrain: true,
      overrides,
      start: 0,
      end: 10,
      duration: 10,
      segmentIndices: [0],
      narrated: true,
    }) as TimedSlide;

  const draw = (overrides: SlideOverrides, slideLogos?: Map<string, HTMLImageElement>) => {
    const { ctx, draws, images } = measuringContext();
    renderFrame(ctx, [timed(overrides)], 60, { theme: deckTheme, icons: new Map(), logo: null, slideLogos });
    return { draws, images };
  };

  it('renders the deck mark when the slide pins nothing', () => {
    expect(draw({}).draws.map((d) => d.text)).toContain('DECK MARK');
  });

  it('renders the slide\'s text mark instead when it pins one', () => {
    const texts = draw({ logoText: 'PARTNER CO' }).draws.map((d) => d.text);
    expect(texts).toContain('PARTNER CO');
    expect(texts).not.toContain('DECK MARK');
  });

  it('renders NO mark on a slide that hides it', () => {
    expect(draw({ logoHidden: true }).draws.map((d) => d.text)).not.toContain('DECK MARK');
  });

  it('draws a per-slide IMAGE mark from the by-URI map', () => {
    const uri = 'data:image/png;base64,PARTNER';
    const map = new Map([[uri, { width: 200, height: 50 } as unknown as HTMLImageElement]]);
    const { images, draws } = draw({ logoImage: uri }, map);
    expect(images.length).toBeGreaterThan(0);
    // The picture replaces the words, exactly as it does deck-wide.
    expect(draws.map((d) => d.text)).not.toContain('DECK MARK');
  });

  // A pinned mark whose bitmap has not decoded yet must not abort the frame or
  // silently show the WRONG brand — the slide falls back to its text, never to the
  // deck's picture.
  it('draws nothing for a pinned image that has not decoded', () => {
    const { images } = draw({ logoImage: 'data:image/png;base64,STILL-DECODING' }, new Map());
    expect(images).toHaveLength(0);
  });

  it('places the slide\'s mark flush in the corner IT chose', () => {
    const { draws } = draw({ logoText: 'PARTNER CO', logoPosition: 'bottom-left' });
    const mark = draws.find((d) => d.text === 'PARTNER CO');
    expect(mark).toBeDefined();
    expect(mark!.x).toBeCloseTo(SAFE_LEFT);
  });
});

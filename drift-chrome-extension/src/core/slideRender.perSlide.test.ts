import { describe, it, expect } from 'vitest';
import { renderFrame, type TimedSlide } from './slideRender';
import { DEFAULT_THEME, resolveSlideStyle, hasOverrides } from './slideTheme';
import { POINT_GAP_MULT_MAX, POINT_GAP_MULT_MIN } from './slideDesignSystem';
import { measuringContext, band, isBody, xExtent, type TextDraw } from '../test/measuringCanvas';

// EVERY NEW SETTING IS PER-SLIDE AS WELL AS DECK-WIDE.
//
// Both of the dials added here — the air between points, and each tier's alignment —
// live where every other design value lives, so they inherit the same ladder: the
// slide's pin wins, else the deck's, else the built-in default. That is a claim about
// three things at once (resolution, rendering, and one slide not leaking into its
// neighbour), so it is asserted rather than assumed.

const assets = (theme = DEFAULT_THEME) => ({ theme, icons: new Map(), logo: null });

const POINTS = [
  'Build a retail experience that is welcoming and knowledgeable for everyone.',
  'We believe customers deserve more than a transactional experience today.',
  'They deserve education, guidance, and genuine service from people who care.',
];

function slide(index: number, overrides: Record<string, unknown> = {}): TimedSlide {
  return {
    index,
    sectionIndex: index,
    title: `Slide ${index}`,
    headline: 'A supporting line that frames the section for the reader.',
    subhead: '',
    bullets: POINTS,
    iconKeywords: [],
    layout: 'bullet-list',
    headingPath: [],
    sourceText: '',
    fromBrain: true,
    overrides,
    start: index * 30,
    end: index * 30 + 30,
    duration: 30,
    segmentIndices: [0],
    narrated: true,
  } as unknown as TimedSlide;
}

/** Body lines of the slide live at `t`, top to bottom. */
function rows(deck: TimedSlide[], t: number, theme = DEFAULT_THEME): TextDraw[] {
  const { ctx, draws } = measuringContext();
  renderFrame(ctx, deck, t, assets(theme));
  return draws
    .filter(isBody)
    .filter((d) => d.px <= 20)
    .sort((a, b) => band(a)[0] - band(b)[0]);
}

/** The tightest gap between two lines that START different points. */
function pointGapOf(list: TextDraw[]): number {
  const gaps: number[] = [];
  for (let i = 1; i < list.length; i++) {
    if (POINTS.some((p) => p.startsWith(list[i].text.trim().slice(0, 14)))) {
      gaps.push(band(list[i])[0] - band(list[i - 1])[1]);
    }
  }
  return Math.min(...gaps);
}

describe('space between points — per slide', () => {
  // Slide 1 is pinned airy, slide 0 follows the deck. One deck, one render call each.
  const deck = [slide(0), slide(1, { typeSizing: { pointGap: POINT_GAP_MULT_MAX } })];

  it('resolves the slides pin over the decks value', () => {
    expect(resolveSlideStyle(deck[1], DEFAULT_THEME).typeSizing?.pointGap).toBe(POINT_GAP_MULT_MAX);
    expect(resolveSlideStyle(deck[0], DEFAULT_THEME).typeSizing?.pointGap).toBeUndefined();
  });

  it('spaces the pinned slide differently from its neighbour in the SAME deck', () => {
    const followsDeck = pointGapOf(rows(deck, 15));
    const pinned = pointGapOf(rows(deck, 45));
    expect(pinned).toBeGreaterThan(followsDeck);
  });

  it('lets the DECK set it, with a slide free to override downward', () => {
    const airyDeck = { ...DEFAULT_THEME, typeSizing: { pointGap: POINT_GAP_MULT_MAX } };
    const tightSlide = [slide(0, { typeSizing: { pointGap: POINT_GAP_MULT_MIN } })];
    expect(pointGapOf(rows([slide(0)], 15, airyDeck))).toBeGreaterThan(
      pointGapOf(rows(tightSlide, 15, airyDeck)),
    );
  });

  it('counts as a customisation, so the slide is badged and can be reset', () => {
    expect(hasOverrides(deck[1])).toBe(true);
    expect(hasOverrides(deck[0])).toBe(false);
  });
});

describe('tier alignment — per slide', () => {
  const deck = [slide(0), slide(1, { tierAlign: { title: 'center' } })];

  it('resolves the slides pin over the decks value', () => {
    expect(resolveSlideStyle(deck[1], DEFAULT_THEME).tierAlign).toEqual({ title: 'center' });
    expect(resolveSlideStyle(deck[0], DEFAULT_THEME).tierAlign).toBeUndefined();
  });

  it('aligns the pinned slide differently from its neighbour in the SAME deck', () => {
    const titleOf = (t: number) => {
      const { ctx, draws } = measuringContext();
      renderFrame(ctx, deck, t, assets());
      const line = draws.find((d) => d.text.startsWith('Slide '))!;
      return xExtent(line);
    };
    expect(titleOf(45)[0]).toBeGreaterThan(titleOf(15)[0]);
  });

  it('lets the DECK set it, with a slide free to follow the layout again', () => {
    const centredDeck = { ...DEFAULT_THEME, tierAlign: { title: 'center' as const } };
    const at = (s: TimedSlide, theme = centredDeck) => {
      const { ctx, draws } = measuringContext();
      renderFrame(ctx, [s], 15, assets(theme));
      return xExtent(draws.find((d) => d.text.startsWith('Slide '))!);
    };
    // A slide that pins 'left' pulls back to the rail even though the deck centres.
    expect(at(slide(0, { tierAlign: { title: 'left' } }))[0]).toBeLessThan(at(slide(0))[0]);
  });

  it('counts as a customisation, so the slide is badged and can be reset', () => {
    expect(hasOverrides(deck[1])).toBe(true);
  });
});

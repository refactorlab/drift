import { describe, it, expect } from 'vitest';
import { renderFrame, extractStat, STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide } from './slideRender';
import { DEFAULT_THEME, applyVisualStyle, matchesVisualStyle, type DeckTheme } from './slideTheme';
import { VISUAL_STYLES, getVisualStyle } from './slideStyles';
import { SLIDE_LAYOUTS, type SlideLayout } from './presentation';

// The renderer is verified by EYE for aesthetics; these cover the invariants a
// human eye is bad at — determinism across frames, and that every style × layout
// combination actually draws rather than silently no-oping.

interface Call {
  method: string;
  args: unknown[];
}

/** A recording 2D context. Records enough to compare two renders exactly. */
function fakeContext() {
  const calls: Call[] = [];
  let depth = 0;
  let minDepth = 0;
  const rec =
    (method: string) =>
    (...args: unknown[]) => {
      calls.push({ method, args });
      if (method === 'save') depth++;
      if (method === 'restore') {
        depth--;
        minDepth = Math.min(minDepth, depth);
      }
    };

  const ctx = {
    canvas: { width: STAGE_WIDTH, height: STAGE_HEIGHT },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    font: '',
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetY: 0,
    measureText: (s: string) => ({ width: s.length * 8 }),
    createRadialGradient: (...args: unknown[]) => {
      calls.push({ method: 'createRadialGradient', args });
      return { addColorStop: () => {} };
    },
    createLinearGradient: (...args: unknown[]) => {
      calls.push({ method: 'createLinearGradient', args });
      return { addColorStop: () => {} };
    },
    drawImage: rec('drawImage'),
    fillText: rec('fillText'),
    fillRect: rec('fillRect'),
    fill: rec('fill'),
    stroke: rec('stroke'),
    beginPath: rec('beginPath'),
    closePath: rec('closePath'),
    moveTo: rec('moveTo'),
    lineTo: rec('lineTo'),
    arc: rec('arc'),
    arcTo: rec('arcTo'),
    quadraticCurveTo: rec('quadraticCurveTo'),
    rect: rec('rect'),
    clip: rec('clip'),
    save: rec('save'),
    restore: rec('restore'),
    translate: rec('translate'),
    scale: rec('scale'),
    rotate: rec('rotate'),
    setTransform: rec('setTransform'),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, depth: () => depth, minDepth: () => minDepth };
}

function slide(over: Partial<TimedSlide> = {}): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title: 'A Slide Title',
    headline: 'A headline that frames the section.',
    bullets: ['First point here.', 'Second point here.', 'Third point.'],
    iconKeywords: ['shield', 'clock', 'users'],
    layout: 'feature-grid',
    headingPath: ['Section'],
    sourceText: '## Section\n\nBody.',
    fromBrain: true,
    overrides: {},
    start: 0,
    end: 10,
    duration: 10,
    segmentIndices: [0],
    narrated: true,
    ...over,
  };
}

const assets = (theme: DeckTheme) => ({ theme, icons: new Map(), logo: null });

describe('render determinism — the invariant the export depends on', () => {
  // The sketch styles wobble their panels and the paper styles scatter fibres.
  // Both use a SEEDED jitter rather than Math.random precisely so a given frame
  // draws identically every time. If that ever regressed, an exported video
  // would boil — every frame slightly different — and nobody would catch it
  // from a still preview.
  it.each(VISUAL_STYLES.map((s) => s.id))('draws %s identically for the same timestamp', (id) => {
    const theme = applyVisualStyle(DEFAULT_THEME, getVisualStyle(id));
    const a = fakeContext();
    const b = fakeContext();

    renderFrame(a.ctx, [slide()], 3.5, assets(theme));
    renderFrame(b.ctx, [slide()], 3.5, assets(theme));

    expect(a.calls.length).toBeGreaterThan(0);
    expect(b.calls).toEqual(a.calls);
  });

  it('keeps a hand-drawn panel in the SAME place across successive frames', () => {
    // A wobble reseeded per frame would look like the panel is vibrating. The
    // seed comes from the panel's geometry, so consecutive frames agree even
    // though the entrance progress differs.
    const theme = applyVisualStyle(DEFAULT_THEME, getVisualStyle('whiteboard'));
    const at = (t: number) => {
      const f = fakeContext();
      renderFrame(f.ctx, [slide({ layout: 'feature-grid' })], t, assets(theme));
      // quadraticCurveTo is the sketch tracer's signature call.
      return f.calls.filter((c) => c.method === 'quadraticCurveTo').map((c) => c.args);
    };
    const early = at(6);
    const later = at(7);
    expect(early.length).toBeGreaterThan(0);
    // Settled entrance → identical geometry, not merely a similar amount of it.
    expect(later).toEqual(early);
  });

  it('never leaves the context stack unbalanced, for any style', () => {
    for (const s of VISUAL_STYLES) {
      const theme = applyVisualStyle(DEFAULT_THEME, s);
      const f = fakeContext();
      renderFrame(f.ctx, [slide()], 2, assets(theme));
      expect(f.depth(), `${s.id} balanced`).toBe(0);
      expect(f.minDepth(), `${s.id} never restores past its own frame`).toBe(0);
    }
  });
});

describe('every style × layout combination actually draws', () => {
  // The economic claim behind the style axis is N styles × M layouts for the
  // cost of N. That is only true if the product genuinely renders — a layout
  // that quietly drew nothing under one art direction would be invisible until
  // someone happened to pick that pair.
  const pairs = VISUAL_STYLES.flatMap((s) => SLIDE_LAYOUTS.map((l) => [s.id, l] as const));

  it.each(pairs)('%s + %s puts marks on the canvas', (styleId, layout) => {
    const theme = applyVisualStyle(DEFAULT_THEME, getVisualStyle(styleId));
    const f = fakeContext();
    renderFrame(f.ctx, [slide({ layout: layout as SlideLayout })], 5, assets(theme));

    const painted = f.calls.filter((c) => ['fillText', 'fill', 'fillRect', 'stroke'].includes(c.method));
    expect(painted.length).toBeGreaterThan(0);
    // …and text specifically, so "it drew a background" doesn't count as a pass.
    expect(f.calls.some((c) => c.method === 'fillText')).toBe(true);
  });

  it('survives degenerate content in every layout', () => {
    // Empty bullets, empty headline, no icons — what a sparse section produces.
    const bare = slide({ headline: '', bullets: [], iconKeywords: [], title: 'T' });
    for (const layout of SLIDE_LAYOUTS) {
      const f = fakeContext();
      expect(() => renderFrame(f.ctx, [{ ...bare, layout }], 4, assets(DEFAULT_THEME)), layout).not.toThrow();
      expect(f.depth(), layout).toBe(0);
    }
  });
});

describe('extractStat — the fallible part of the big-number layout', () => {
  it('keeps a currency symbol with its figure', () => {
    expect(extractStat('Revenue reached $4.2M last year')).toBe('$4.2M');
  });

  it('keeps a percentage together', () => {
    expect(extractStat('Uptime was 99.9% across the quarter')).toBe('99.9%');
  });

  it('keeps a scale suffix', () => {
    expect(extractStat('We served 12k requests')).toBe('12k');
    expect(extractStat('A 3× improvement')).toBe('3×');
  });

  it('prefers the cited figure over an incidental year', () => {
    // "In 2024, revenue grew 40%" — the statistic is 40%, not the year.
    expect(extractStat('In 2024, revenue grew 40%')).toBe('40%');
  });

  it('skips a bare year when a plainer number is also present', () => {
    expect(extractStat('Founded 1998 with 7 people')).toBe('7');
  });

  // Found by probing rather than by assertion: the scale suffix used to eat the
  // first letter of the FOLLOWING word, so a slide about "40 minutes" printed
  // the figure "40 m" — a unit the document never claimed.
  it('does not steal a letter from the next word to use as a unit', () => {
    expect(extractStat('The job takes 40 minutes long')).toBe('40');
    expect(extractStat('It uses 8 kilobytes')).toBe('8');
    expect(extractStat('Serving 3 million users')).toBe('3');
  });

  it('does not print the sentence\'s punctuation as part of the figure', () => {
    // `[\d,]*` happily swallows the comma in "In 2024, ...".
    expect(extractStat('In 2024, nothing else was measured')).toBe('2024');
  });

  it('returns null when there is no number, so the layout can fall back', () => {
    expect(extractStat('No figures in this sentence at all.')).toBeNull();
    expect(extractStat('')).toBeNull();
  });

  it('renders the big-stat layout without a number rather than blanking', () => {
    const f = fakeContext();
    renderFrame(f.ctx, [slide({ layout: 'big-stat', headline: 'No digits here', bullets: [] })], 5, assets(DEFAULT_THEME));
    expect(f.calls.some((c) => c.method === 'fillText')).toBe(true);
  });
});

describe('matchesVisualStyle', () => {
  it('is true for a theme straight out of applyVisualStyle', () => {
    const s = getVisualStyle('heritage');
    expect(matchesVisualStyle(applyVisualStyle(DEFAULT_THEME, s), s)).toBe(true);
  });

  it('goes false the moment a seeded colour is edited', () => {
    const s = getVisualStyle('heritage');
    const edited = { ...applyVisualStyle(DEFAULT_THEME, s), accent: '#ff0000' };
    expect(matchesVisualStyle(edited, s)).toBe(false);
  });

  it('ignores the transition — that has its own control in Motion', () => {
    // Changing the entrance is not a departure from the art direction, so it
    // must not flip the picker to "Custom".
    const s = getVisualStyle('heritage');
    const moved = { ...applyVisualStyle(DEFAULT_THEME, s), transition: 'blinds' as const };
    expect(matchesVisualStyle(moved, s)).toBe(true);
  });
});

// ── The StyleKit: where "N styles × M layouts for the cost of N" is cashed in ──
// Layouts ask for a panel; the STYLE decides what a panel is. These assert that
// the shape language actually differs, because if every surface kind quietly
// drew the same rounded rect the whole axis would be colour-swapping with extra
// steps — and it would look fine in a screenshot.
describe('StyleKit — the shape language really changes per style', () => {
  const drawWith = (styleId: string) => {
    const theme = applyVisualStyle(DEFAULT_THEME, getVisualStyle(styleId));
    const f = fakeContext();
    renderFrame(f.ctx, [slide({ layout: 'feature-grid' })], 5, assets(theme));
    return f;
  };

  it('traces sketch panels with curves — a hand-drawn wobble, not an arc-corner box', () => {
    const sketch = drawWith('whiteboard'); // surface: 'sketch'
    const clean = drawWith('classic'); // surface: 'soft'
    expect(sketch.calls.filter((c) => c.method === 'quadraticCurveTo').length).toBeGreaterThan(0);
    expect(clean.calls.filter((c) => c.method === 'quadraticCurveTo').length).toBe(0);
    // The clean one uses arcTo corners instead.
    expect(clean.calls.filter((c) => c.method === 'arcTo').length).toBeGreaterThan(0);
  });

  it('strokes a sketch panel TWICE — one wobbly outline just looks like a bug', () => {
    const sketch = drawWith('whiteboard');
    const clean = drawWith('classic');
    expect(sketch.calls.filter((c) => c.method === 'stroke').length).toBeGreaterThan(
      clean.calls.filter((c) => c.method === 'stroke').length,
    );
  });

  it('draws no panel at all for a style whose surface is "none"', () => {
    // Watercolor floats its content on the wash; boxing it would fight the style.
    const floating = drawWith('watercolor'); // surface: 'none'
    const boxed = drawWith('classic');
    expect(floating.calls.filter((c) => c.method === 'fill').length).toBeLessThan(
      boxed.calls.filter((c) => c.method === 'fill').length,
    );
  });

  it('still puts the CONTENT on screen when the panel is suppressed', () => {
    // "No panel" must not become "no slide".
    const floating = drawWith('watercolor');
    expect(floating.calls.some((c) => c.method === 'fillText')).toBe(true);
  });

  // CASE IS THE AUTHOR'S. This test used to assert the opposite — that nine of the
  // thirteen styles upper-cased the subhead, via `upperLabels`. The treatment was
  // defensible; making mixed case UNREACHABLE was not. An author who types "only if we
  // type it here should it be CAPITALIZED" got it shouted back with no setting anywhere
  // that said otherwise, so the field lied about what it does. A style expresses itself
  // through the stack, the weight and the colour it already owns; it does not get to
  // overrule the words. What is asserted now is the inverse of what was.
  it('draws the SUBHEAD exactly as it was typed, in every style', () => {
    const textIn = (styleId: string, subhead: string) => {
      const theme = applyVisualStyle(DEFAULT_THEME, getVisualStyle(styleId));
      const f = fakeContext();
      renderFrame(f.ctx, [slide({ layout: 'data-focus', subhead })], 5, assets(theme));
      return f.calls.filter((c) => c.method === 'fillText').map((c) => String(c.args[0]));
    };
    for (const styleId of ['retro-print', 'kawaii', 'brutalist', 'editorial']) {
      // Mixed case stays mixed…
      expect(textIn(styleId, 'quarterly revenue'), styleId).toContain('quarterly revenue');
      // …and caps stay caps, which is how the author asks for them.
      expect(textIn(styleId, 'QUARTERLY REVENUE'), styleId).toContain('QUARTERLY REVENUE');
    }
  });
});

// ── Transitions ─────────────────────────────────────────────────────────────
describe('the reveal transitions uncover rather than move the slide', () => {
  const withTransition = (transition: string, t: number) => {
    const theme: DeckTheme = { ...DEFAULT_THEME, transition: transition as DeckTheme['transition'] };
    const f = fakeContext();
    renderFrame(f.ctx, [slide()], t, assets(theme));
    return f;
  };

  it('wipe-right clips instead of translating', () => {
    const f = withTransition('wipe-right', 0.1);
    expect(f.calls.some((c) => c.method === 'clip')).toBe(true);
    expect(f.calls.some((c) => c.method === 'rect')).toBe(true);
  });

  it('iris clips to a circle that reaches the CORNER, not the edge', () => {
    // Radius to the edge would leave the corners unpainted on the last frames.
    const f = withTransition('iris', 12); // well settled
    const arcs = f.calls.filter((c) => c.method === 'arc');
    const maxR = Math.max(...arcs.map((c) => Number(c.args[2])));
    expect(maxR).toBeGreaterThanOrEqual(Math.hypot(STAGE_WIDTH / 2, STAGE_HEIGHT / 2) - 1);
  });

  it('blinds opens every slat in one clip path', () => {
    const f = withTransition('blinds', 0.2);
    // 8 slats → 8 rects before a single clip.
    expect(f.calls.filter((c) => c.method === 'rect').length).toBeGreaterThanOrEqual(8);
    expect(f.calls.filter((c) => c.method === 'clip').length).toBe(1);
  });

  it('page-turn shades the turning edge in STAGE space, after the slide', () => {
    const f = withTransition('page-turn', 0.15);
    const lastSet = f.calls.map((c) => c.method).lastIndexOf('setTransform');
    const lastFill = f.calls.map((c) => c.method).lastIndexOf('fillRect');
    // The overlay resets the transform and then paints — inside the transition's
    // own transform it would be squashed by the effect it describes.
    expect(lastSet).toBeGreaterThan(0);
    expect(lastFill).toBeGreaterThan(lastSet);
  });

  it('drops the page-turn shading once the turn is complete', () => {
    const settled = withTransition('page-turn', 30);
    const turning = withTransition('page-turn', 0.15);
    expect(turning.calls.length).toBeGreaterThan(settled.calls.length);
  });
});

describe('background image rendering', () => {
  const fakeImg = { naturalWidth: 1920, naturalHeight: 1080, width: 1920, height: 1080 } as unknown as HTMLImageElement;

  it('draws the image and lays a scrim over it when one is set', () => {
    const f = fakeContext();
    renderFrame(f.ctx, [slide()], 3, { theme: { ...DEFAULT_THEME, backgroundImage: 'x', backgroundImageScrim: 0.5 }, icons: new Map(), logo: null, background: fakeImg });
    expect(f.calls.some((c) => c.method === 'drawImage')).toBe(true);
    // Text still draws ON TOP of the scrim — the image must not bury the slide.
    expect(f.calls.some((c) => c.method === 'fillText')).toBe(true);
  });

  it('draws no image when none is set — the common path stays untouched', () => {
    const f = fakeContext();
    renderFrame(f.ctx, [slide()], 3, { theme: DEFAULT_THEME, icons: new Map(), logo: null, background: null });
    expect(f.calls.some((c) => c.method === 'drawImage')).toBe(false);
  });

  it('skips the scrim entirely at 0 dimming', () => {
    const withScrim = fakeContext();
    const noScrim = fakeContext();
    renderFrame(withScrim.ctx, [slide()], 3, { theme: { ...DEFAULT_THEME, backgroundImage: 'x', backgroundImageScrim: 0.6 }, icons: new Map(), logo: null, background: fakeImg });
    renderFrame(noScrim.ctx, [slide()], 3, { theme: { ...DEFAULT_THEME, backgroundImage: 'x', backgroundImageScrim: 0 }, icons: new Map(), logo: null, background: fakeImg });
    // One fewer full-stage fillRect (the scrim) when dimming is 0.
    const stageFills = (f: ReturnType<typeof fakeContext>) =>
      f.calls.filter((c) => c.method === 'fillRect' && c.args[2] === STAGE_WIDTH && c.args[3] === STAGE_HEIGHT).length;
    expect(stageFills(withScrim)).toBeGreaterThan(stageFills(noScrim));
  });

  it('survives a broken bitmap without aborting the frame', () => {
    const broken = { get naturalWidth(): number { throw new Error('decode failed'); } } as unknown as HTMLImageElement;
    const f = fakeContext();
    expect(() =>
      renderFrame(f.ctx, [slide()], 3, { theme: { ...DEFAULT_THEME, backgroundImage: 'x' }, icons: new Map(), logo: null, background: broken }),
    ).not.toThrow();
  });
});

describe('colour effects', () => {
  const withEffect = (id: string, time: number) => {
    const f = fakeContext();
    renderFrame(f.ctx, [slide()], time, { theme: { ...DEFAULT_THEME, colorEffectId: id }, icons: new Map(), logo: null });
    return f;
  };

  it("paints nothing extra for 'none' — the default path is untouched", () => {
    const none = withEffect('none', 3);
    const diag = withEffect('diagonal', 3);
    expect(diag.calls.length).toBeGreaterThan(none.calls.length);
  });

  it('lays a directional gradient wash for a static effect', () => {
    const f = withEffect('diagonal', 3);
    expect(f.calls.some((c) => c.method === 'fillRect' && c.args[2] === STAGE_WIDTH && c.args[3] === STAGE_HEIGHT)).toBe(true);
  });

  it('is deterministic for an ANIMATED effect at a fixed timestamp', () => {
    // The export contract: same time → same pixels, even while animating.
    const a = withEffect('drift', 7.5);
    const b = withEffect('drift', 7.5);
    expect(b.calls).toEqual(a.calls);
  });

  it('an animated effect differs across DIFFERENT timestamps', () => {
    // …but it does move. The gradient endpoints (translate/fillRect args are the
    // same; the gradient object differs) — so assert via the fake capturing the
    // linear-gradient endpoints, which it records through createLinearGradient.
    const early = withEffect('drift', 0);
    const late = withEffect('drift', 20);
    const endpoints = (f: ReturnType<typeof fakeContext>) =>
      JSON.stringify(f.calls.filter((c) => c.method === 'createLinearGradient').map((c) => c.args));
    expect(endpoints(late)).not.toEqual(endpoints(early));
  });

  it('degrades a conic effect to a wash when createConicGradient is absent', () => {
    // The test canvas has no createConicGradient — the effect must still paint,
    // not throw, and not silently vanish.
    const f = withEffect('aurora', 5);
    expect(f.calls.some((c) => c.method === 'fillRect' && c.args[2] === STAGE_WIDTH)).toBe(true);
  });
});

import { describe, it, expect } from 'vitest';
import { renderFrame, SAFE_LEFT, SAFE_RIGHT, SAFE_TOP, SAFE_BOTTOM, type TimedSlide } from './slideRender';
import { DEFAULT_THEME } from './slideTheme';
import { SLIDE_LAYOUTS, CUSTOM_LAYOUT } from './presentation';
import { DEFAULT_CUSTOM_SPEC, normalizeCustomSpec, specFromPreset, type CustomLayoutSpec } from './slideCustomLayout';
import { VISUAL_STYLES } from './slideStyles';
import { measuringContext, band, xExtent, isBody, type TextDraw } from '../test/measuringCanvas';

// THE CUSTOM LAYOUT IS HELD TO THE SAME BAR AS THE FOURTEEN.
//
// A composed arrangement is not exempt from the ruleset because a user composed
// it — the whole design of the feature is that it draws through the same
// primitives, so it must satisfy the same guarantees the preset suites assert:
//
//   1. nothing is painted outside the 8% safe frame (slideRender.safeArea),
//   2. no point is silently dropped (slideRender.bullets),
//   3. text blocks don't land on each other (slideRender.overlap),
//
// and it must hold across the VOCABULARY, not just at the default. Every knob is
// exercised in isolation, then in the combinations that stress the geometry
// hardest (a side header at maximum share, a four-column grid of cards with
// figures at twelve points), against every density.

const TITLE = 'Pillar 2: Sales Excellence';
const LONG_TITLE = 'Exit With Error Message When No Label Arguments Supplied Correctly Today';
const HEADLINE = 'Documentation thoroughly covers silent behaviour everywhere across systems reliably';
const SUBHEAD = 'And a quieter supporting line that adds the context the headline left out.';

const POINTS = [
  '92% of stores hit the target.',
  'Upsell ethically by using premiumization strategies.',
  'Highlight value, not price.',
  'Build customer loyalty through education.',
  'Support store revenue goals through consistent performance every single week.',
  ...Array.from({ length: 7 }, (_, i) => `Point ${i + 6} covers a distinct control the deck must keep legible densely`),
];

const ICON_IMG = { width: 128, height: 128 } as unknown as HTMLImageElement;

function slide(spec: CustomLayoutSpec, count: number, title = TITLE): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title,
    headline: HEADLINE,
    subhead: SUBHEAD,
    bullets: POINTS.slice(0, count),
    iconKeywords: ['shield', 'clock', 'lock', 'users', 'chart', 'key', 'box', 'flag', 'star', 'gear', 'leaf', 'bolt', 'pin'],
    layout: 'minimal-hero',
    headingPath: ['Section'],
    sourceText: '## Section\n',
    fromBrain: true,
    overrides: { layout: CUSTOM_LAYOUT, customLayout: spec },
    start: 0,
    end: 10,
    duration: 10,
    segmentIndices: [0],
    narrated: true,
  };
}

/** Icons resolve, so the icon-bearing specs are exercised for real (an absent icon
 *  is a different, easier code path — nothing to place). */
const ASSETS = {
  theme: DEFAULT_THEME,
  icons: new Map(POINTS.map((_, i) => [['shield', 'clock', 'lock', 'users', 'chart', 'key', 'box', 'flag', 'star', 'gear', 'leaf', 'bolt', 'pin'][i], ICON_IMG])),
  logo: null,
};

function render(spec: CustomLayoutSpec, count: number, title = TITLE) {
  const { ctx, draws, images, paths } = measuringContext();
  renderFrame(ctx, [slide(spec, count, title)], 60, {
    ...ASSETS,
    icons: new Map(ASSETS.icons) as Map<string, HTMLImageElement>,
  });
  return { draws, images, paths };
}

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

const spec = (h: Partial<CustomLayoutSpec['header']> = {}, p: Partial<CustomLayoutSpec['points']> = {}): CustomLayoutSpec =>
  normalizeCustomSpec({
    header: { ...DEFAULT_CUSTOM_SPEC.header, ...h },
    points: { ...DEFAULT_CUSTOM_SPEC.points, ...p },
  });

/** One entry per knob, plus the hardest combinations. Named so a failure says
 *  which part of the vocabulary broke. */
const MATRIX: [string, CustomLayoutSpec][] = [
  ['default', spec()],
  ['header centred', spec({ align: 'center', place: 'centre' })],
  ['header left column', spec({ place: 'left' })],
  ['header right column', spec({ place: 'right' })],
  ['header left, widest share', spec({ place: 'left', share: 0.6 })],
  ['header left, narrowest share', spec({ place: 'left', share: 0.25 })],
  ['title only', spec({ headline: false, subhead: false })],
  ['no header', spec({ title: false, headline: false, subhead: false })],
  ['no rule', spec({ rule: false })],
  ['lead icon above', spec({ icon: 'above', iconSize: 76 })],
  ['lead icon above, huge', spec({ icon: 'above', iconSize: 120 })],
  ['lead icon inline', spec({ icon: 'inline', iconSize: 56 })],
  ['lead icon inline in a side column', spec({ icon: 'inline', place: 'left' })],
  ['stack of panels', spec({}, { container: 'panel' })],
  ['stack of cards', spec({}, { container: 'card', marker: 'icon', markerPlace: 'above' })],
  ['numbered stack', spec({}, { marker: 'number' })],
  ['icon-marked stack', spec({}, { marker: 'icon' })],
  ['unmarked stack', spec({}, { marker: 'none' })],
  ['markers above', spec({}, { marker: 'icon', markerPlace: 'above' })],
  ['2-col grid', spec({}, { arrange: 'grid', columns: 2 })],
  ['3-col grid of panels', spec({}, { arrange: 'grid', columns: 3, container: 'panel' })],
  ['4-col grid of cards', spec({}, { arrange: 'grid', columns: 4, container: 'card', marker: 'icon', markerPlace: 'above' })],
  ['row of 3', spec({}, { arrange: 'row', columns: 3, align: 'center' })],
  ['row of 4 icons', spec({}, { arrange: 'row', columns: 4, marker: 'icon', markerPlace: 'above', align: 'center' })],
  ['figures', spec({}, { figure: true, align: 'center' })],
  ['figures in panels', spec({}, { figure: true, container: 'panel', arrange: 'row', columns: 3, align: 'center' })],
  ['display emphasis', spec({ place: 'centre', align: 'center' }, { emphasis: 'display', align: 'center', marker: 'none' })],
  ['subhead emphasis', spec({}, { emphasis: 'subhead' })],
  ['arrows', spec({}, { arrange: 'grid', columns: 4, container: 'card', marker: 'number', markerPlace: 'above', connector: 'arrow' })],
  ['rail', spec({}, { connector: 'rail' })],
  ['one line only', spec({}, { maxLines: 1 })],
  ['six lines', spec({}, { maxLines: 6 })],
  ['centre-aligned points', spec({}, { align: 'center' })],
  // The pathological combinations: everything on at once, and the two extremes.
  ['everything at once', spec({ icon: 'above', place: 'left', share: 0.6, align: 'center' }, { arrange: 'grid', columns: 4, container: 'card', marker: 'number', markerPlace: 'above', figure: true, connector: 'arrow', emphasis: 'subhead', align: 'center', maxLines: 4 })],
  ['nothing on at all', spec({ title: false, headline: false, subhead: false, rule: false, icon: 'none' }, { marker: 'none', container: 'none', maxLines: 1 })],
];

const DENSITIES = [0, 1, 2, 3, 4, 5, 6, 8, 12];

describe('the custom layout composes inside the safe frame', () => {
  it.each(MATRIX)('%s keeps every mark inside the frame at every density', (_name, s) => {
    for (const count of DENSITIES) {
      for (const title of [TITLE, LONG_TITLE]) {
        const { draws, images } = render(s, count, title);
        for (const d of draws.filter(isBody)) {
          const { over, edge } = breach(d);
          expect(
            over,
            `@ ${count} points: "${d.text.slice(0, 28)}…" breaks the ${edge} of the frame by ${over.toFixed(0)}px`,
          ).toBeLessThanOrEqual(1);
        }
        for (const im of images) {
          expect(im.x, `@ ${count}: image left`).toBeGreaterThanOrEqual(SAFE_LEFT - 0.5);
          expect(im.y, `@ ${count}: image top`).toBeGreaterThanOrEqual(SAFE_TOP - 0.5);
          expect(im.x + im.w, `@ ${count}: image right`).toBeLessThanOrEqual(SAFE_RIGHT + 0.5);
          expect(im.y + im.h, `@ ${count}: image bottom`).toBeLessThanOrEqual(SAFE_BOTTOM + 0.5);
        }
      }
    }
  });
});

// ── The no-drop guarantee ────────────────────────────────────────────────────
//
// Asserted with SHORT points on purpose. "Every point has a static place" is a
// promise about the arrangement, and it holds for content the arrangement can
// physically hold; twelve sentence-long points under a 120px pictogram genuinely
// cannot all be legible at once, and the renderer's documented answer there is the
// same last-resort cycle every preset uses (drawFittedList) — one point at a time,
// on its own narration beat. Distinct single words remove that variable, so a
// missing word here means a point was DROPPED rather than deliberately cycled.
const WORDS = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliet', 'Kilo', 'Lima'];

function shortSlide(spec: CustomLayoutSpec, count: number): TimedSlide {
  return { ...slide(spec, 1), bullets: WORDS.slice(0, count) };
}

/** Specs that legitimately CANNOT show twelve points at once, and whose documented
 *  answer is the one-at-a-time cycle (asserted on its own below). `display`
 *  emphasis sets the points at the TITLE tier: twelve of those do not fit a 720p
 *  frame at any arrangement, and shrinking them would defeat the emphasis. */
const CYCLES_AT_MAX = new Set(['display emphasis']);

describe('the custom layout draws what it was given', () => {
  it.each(MATRIX)('%s draws every point it was handed', (name, s) => {
    for (const count of [1, 3, 6, 12]) {
      if (count === 12 && CYCLES_AT_MAX.has(name)) continue;
      const { ctx, draws } = measuringContext();
      renderFrame(ctx, [shortSlide(s, count)], 60, { theme: DEFAULT_THEME, icons: new Map(), logo: null });
      // Joined WITHOUT a separator: a very narrow cell legitimately shatters an
      // unbreakable word across lines (wrapLines does this on purpose), and a point
      // split into "Alp" + "ha" has been drawn, not dropped.
      const painted = draws.map((d) => d.text).join('');
      for (let i = 0; i < count; i++) {
        // The whole word, or its ELIDED head ("Char…"). Elision is the renderer's
        // sanctioned last word on a cell that genuinely cannot hold the text
        // (drawWrapped) — the point is on the slide and visibly truncated, which is
        // the opposite of the silent drop this test exists to forbid.
        const found = painted.includes(WORDS[i]) || painted.includes(WORDS[i].slice(0, 4));
        expect(found, `point ${i + 1} ("${WORDS[i]}") is missing at ${count} points: ${painted}`).toBe(true);
      }
    }
  });

  it('degrades to the documented one-at-a-time cycle when the points cannot all fit', () => {
    const s = MATRIX.find(([n]) => n === 'display emphasis')![1];
    const { ctx, draws } = measuringContext();
    renderFrame(ctx, [shortSlide(s, 12)], 60, { theme: DEFAULT_THEME, icons: new Map(), logo: null });
    const text = draws.map((d) => d.text).join('');
    const shown = WORDS.filter((w) => text.includes(w));
    // One at a time, and at rest it is the last point's beat — the same behaviour
    // every preset has through drawFittedList, not a dropped deck.
    expect(shown).toEqual(['Lima']);
    // The header is still drawn: the cycle replaces the arrangement, not the slide.
    expect(text).toContain('Pillar');
  });

  it('draws the header tiers it is told to, and none of the others', () => {
    const all = render(spec(), 3).draws.map((d) => d.text).join(' ');
    expect(all).toContain(TITLE.split(' ')[0]);
    expect(all).toContain(HEADLINE.split(' ')[0]);
    expect(all).toContain(SUBHEAD.split(' ')[1]);

    const titleOnly = render(spec({ headline: false, subhead: false }), 3).draws.map((d) => d.text).join(' ');
    expect(titleOnly).toContain(TITLE.split(' ')[0]);
    expect(titleOnly).not.toContain('Documentation');
    expect(titleOnly).not.toContain('quieter');

    const headerless = render(spec({ title: false, headline: false, subhead: false }), 3)
      .draws.map((d) => d.text)
      .join(' ');
    expect(headerless).not.toContain('Pillar');
    expect(headerless).not.toContain('Documentation');
    // …but the POINTS are still all there: hiding a tier is arrangement, not deletion.
    expect(headerless).toContain('Upsell');
  });

  it('sets the points bigger at display emphasis than at body', () => {
    const sizeOf = (s: CustomLayoutSpec) => {
      const { draws } = render(s, 2);
      const point = draws.find((d) => d.text.startsWith('Upsell') || d.text.includes('Upsell'));
      return point?.px ?? 0;
    };
    const body = sizeOf(spec({}, { emphasis: 'body' }));
    const display = sizeOf(spec({ place: 'centre' }, { emphasis: 'display', marker: 'none', align: 'center' }));
    expect(body).toBeGreaterThan(0);
    expect(display).toBeGreaterThan(body);
  });

  it('draws a lead pictogram only when asked', () => {
    expect(render(spec({ icon: 'none' }), 3).images).toHaveLength(0);
    expect(render(spec({ icon: 'above' }), 3).images.length).toBeGreaterThan(0);
    expect(render(spec({ icon: 'inline' }), 3).images.length).toBeGreaterThan(0);
  });

  it('draws a pictogram per point when the marker is an icon', () => {
    const withIcons = render(spec({ icon: 'none' }, { marker: 'icon' }), 4).images.length;
    const without = render(spec({ icon: 'none' }, { marker: 'dot' }), 4).images.length;
    expect(withIcons).toBeGreaterThan(without);
  });

  it('renders a point-free slide as its header, without throwing', () => {
    for (const [, s] of MATRIX) {
      const { draws } = render(s, 0);
      // A spec with every tier off and no points legitimately draws nothing.
      const anyTier = s.header.title || s.header.headline || s.header.subhead;
      if (anyTier) expect(draws.length).toBeGreaterThan(0);
    }
  });
});

describe('the custom layout holds up under every visual style', () => {
  it('keeps the frame in all styles at the hardest spec', () => {
    const hardest = MATRIX.find(([n]) => n === 'everything at once')![1];
    for (const style of VISUAL_STYLES) {
      const { ctx, draws } = measuringContext();
      renderFrame(ctx, [slide(hardest, 12)], 60, {
        theme: { ...DEFAULT_THEME, styleId: style.id },
        icons: new Map(),
        logo: null,
      });
      for (const d of draws.filter(isBody)) {
        const { over, edge } = breach(d);
        expect(over, `${style.id}: "${d.text.slice(0, 24)}…" breaks the ${edge} by ${over.toFixed(0)}px`).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('a spec seeded from a preset renders', () => {
  it.each([...SLIDE_LAYOUTS])('%s as a custom spec keeps the frame', (layout) => {
    const s = specFromPreset(layout);
    for (const count of [1, 4, 12]) {
      const { draws } = render(s, count);
      expect(draws.length).toBeGreaterThan(0);
      for (const d of draws.filter(isBody)) {
        const { over, edge } = breach(d);
        expect(over, `${layout} @ ${count}: breaks the ${edge} by ${over.toFixed(0)}px`).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('the spec resolves override → deck → default', () => {
  it('uses the DECK spec when the slide has none', () => {
    const deckSpec = spec({ align: 'center' }, { arrange: 'grid', columns: 3, container: 'panel' });
    const { ctx, draws } = measuringContext();
    const s = slide(DEFAULT_CUSTOM_SPEC, 6);
    renderFrame(
      ctx,
      [{ ...s, overrides: { layout: CUSTOM_LAYOUT } }],
      60,
      { theme: { ...DEFAULT_THEME, customLayout: deckSpec }, icons: new Map(), logo: null },
    );
    // A three-column grid puts points at three distinct x positions on one row;
    // the default stack would put them all on one.
    const xs = new Set(draws.filter(isBody).map((d) => Math.round(d.x)));
    expect(xs.size).toBeGreaterThan(2);
  });

  it('draws the default when neither the slide nor the deck defines one', () => {
    const { ctx, draws } = measuringContext();
    const s = slide(DEFAULT_CUSTOM_SPEC, 4);
    renderFrame(ctx, [{ ...s, overrides: { layout: CUSTOM_LAYOUT } }], 60, {
      theme: DEFAULT_THEME,
      icons: new Map(),
      logo: null,
    });
    expect(draws.length).toBeGreaterThan(0);
  });

  it('survives a corrupt spec on the render path', () => {
    const { ctx, draws } = measuringContext();
    const s = slide(DEFAULT_CUSTOM_SPEC, 4);
    renderFrame(
      ctx,
      [{ ...s, overrides: { layout: CUSTOM_LAYOUT, customLayout: { v: 1, header: 'nope', points: 42 } as never } }],
      60,
      { theme: DEFAULT_THEME, icons: new Map(), logo: null },
    );
    expect(draws.length).toBeGreaterThan(0);
  });
});

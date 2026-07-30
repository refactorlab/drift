// The CUSTOM layout: a slide arrangement assembled from parts instead of picked
// from a list.
//
// WHY THIS EXISTS. The deck ships fourteen layouts, and each one is a fixed bundle
// of six independent decisions: where the header sits, whether the lead pictogram
// is drawn, how the points are arranged, whether each point wears a container, what
// marks it, and how big its type is set. Bundling them is what makes the presets
// good — they are compositions somebody designed, not knob settings — and it is
// also their ceiling. "feature-grid, but two columns and numbered instead of
// pictogrammed" is not one of the fourteen, and the only way to ask for it was to
// pick the closest preset and accept the parts you did not want.
//
// So the SAME parts the presets are built from are exposed as a spec:
//
//     header   ┆  which tiers, aligned how, with a rule?, lead icon where?
//     place    ┆  header above the content, beside it, or centred on it
//     arrange  ┆  the points as a stack, a grid of N, or a single row
//     container┆  nothing, a panel, or a card with an icon slot
//     marker   ┆  nothing, a dot, an ordinal, or a pictogram — beside or above
//     figure   ┆  pull each point's NUMBER out and set it as the display element
//     connector┆  nothing, arrows between steps, or a timeline rail
//     type     ┆  which tier the points are set at, and their line budget
//
// Every preset is expressible in that vocabulary (see {@link specFromPreset}), which
// is the test that the decomposition is real rather than a parallel system: the
// builder's starting points are the presets themselves, so "custom" begins as
// something that already works and is edited from there.
//
// WHAT THIS MODULE IS AND IS NOT. It is the spec, its normalisation, and the pure
// GEOMETRY — how the frame is divided between the header and the points, and how
// many columns the points get. It draws nothing: the painting lives in slideRender beside
// the primitives every preset already shares (planHeader/drawHeader, fitFlow,
// drawFittedList, arrangeGrid, the StyleKit), so a custom layout is composed from
// the same pieces and inherits the same safe-frame, no-drop and readable-measure
// guarantees rather than re-deriving them. Keeping the maths here keeps it
// unit-testable without a canvas.
//
// PERSISTENCE. A spec is plain JSON on the slide's overrides (or the deck's theme),
// so it round-trips through the library's structured-clone save path for free, like
// `images`. Anything loaded is run through {@link normalizeCustomSpec} first, so a
// deck written by an older (or newer, or hand-edited) build can never hand the
// renderer a value it does not understand.

import { GRID_GAP, gutter, type Box } from './slideDesignSystem';
import type { SlideLayout } from './presentation';

// ── The vocabulary ───────────────────────────────────────────────────────────

/** Where the header block sits relative to the points. */
export const HEADER_PLACES = ['top', 'left', 'right', 'centre'] as const;
export type HeaderPlace = (typeof HEADER_PLACES)[number];

/** The lead pictogram's position. `inline` sets it beside the header's first line
 *  rather than above the block. */
export const LEAD_ICONS = ['none', 'above', 'inline'] as const;
export type LeadIcon = (typeof LEAD_ICONS)[number];

/** How the points are distributed on the stage. */
export const ARRANGEMENTS = ['stack', 'grid', 'row'] as const;
export type Arrangement = (typeof ARRANGEMENTS)[number];

/** What each point sits in. `card` is a panel that also reserves an icon slot. */
export const CONTAINERS = ['none', 'panel', 'card'] as const;
export type Container = (typeof CONTAINERS)[number];

/** What labels each point. */
export const MARKERS = ['none', 'dot', 'number', 'icon'] as const;
export type Marker = (typeof MARKERS)[number];

/** Where the marker sits relative to its point's text. */
export const MARKER_PLACES = ['left', 'above'] as const;
export type MarkerPlace = (typeof MARKER_PLACES)[number];

/** What joins the points together, if anything. */
export const CONNECTORS = ['none', 'arrow', 'rail'] as const;
export type Connector = (typeof CONNECTORS)[number];

/** Which tier the POINTS are set at. Not a size — the deck's locked scale still
 *  owns the numbers (see slideDesignSystem.tierScale); this chooses which step of
 *  it the points speak at, which is the difference between a bullet list and a
 *  pull-quote. */
export const EMPHASES = ['body', 'subhead', 'display'] as const;
export type Emphasis = (typeof EMPHASES)[number];

export const TEXT_ALIGNS = ['left', 'center'] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];

export interface CustomHeaderSpec {
  /** Which tiers to draw. Hiding one does NOT delete the text — it stays on the
   *  slide (and in the narration), which is why this is arrangement rather than
   *  content: turning the title back on brings it back verbatim. */
  title: boolean;
  headline: boolean;
  subhead: boolean;
  align: TextAlign;
  /** The accent rule under the headline. */
  rule: boolean;
  icon: LeadIcon;
  /** Lead pictogram size in stage pixels, clamped to {@link ICON_MIN}..{@link ICON_MAX}. */
  iconSize: number;
  place: HeaderPlace;
  /** Share of the frame's width the header column takes when `place` is left or
   *  right, clamped to {@link SHARE_MIN}..{@link SHARE_MAX}. */
  share: number;
}

export interface CustomPointsSpec {
  arrange: Arrangement;
  /** Columns for `grid` / cells for `row` — clamped 1..{@link MAX_COLUMNS}. Ignored
   *  by `stack`, which is one column by definition. */
  columns: number;
  container: Container;
  marker: Marker;
  markerPlace: MarkerPlace;
  /** Set each point's leading NUMBER as the display element with the rest as its
   *  caption (what big-stat and stat-trio do). Points with no number fall back to
   *  their ordinal, so a figure block never renders an empty slot. */
  figure: boolean;
  connector: Connector;
  align: TextAlign;
  emphasis: Emphasis;
  /** Lines a point may wrap to before it is elided, clamped 1..{@link MAX_LINES}. */
  maxLines: number;
}

/** One complete custom arrangement. Versioned because it is persisted. */
export interface CustomLayoutSpec {
  v: 1;
  /** Shown in the builder's title; never rendered on the slide. */
  name?: string;
  header: CustomHeaderSpec;
  points: CustomPointsSpec;
}

export const ICON_MIN = 24;
export const ICON_MAX = 120;
export const SHARE_MIN = 0.25;
export const SHARE_MAX = 0.6;
export const MAX_COLUMNS = 4;
export const MAX_LINES = 6;

/**
 * The starting point: a plain, left-aligned title-headline-subhead over a dotted
 * list of points.
 *
 * It is deliberately the most ORDINARY composition in the vocabulary, for two
 * reasons. It is what an author who switches a slide to Custom and changes nothing
 * should get — a slide that reads correctly, not a demonstration of the feature —
 * and it is what every safe-frame, overlap and density test measures when it walks
 * the layout list, so the default has to be the one that is unambiguously right.
 */
export const DEFAULT_CUSTOM_SPEC: CustomLayoutSpec = {
  v: 1,
  header: {
    title: true,
    headline: true,
    subhead: true,
    align: 'left',
    rule: true,
    icon: 'none',
    iconSize: 56,
    place: 'top',
    share: 0.38,
  },
  points: {
    arrange: 'stack',
    columns: 1,
    container: 'none',
    marker: 'dot',
    markerPlace: 'left',
    figure: false,
    connector: 'none',
    align: 'left',
    emphasis: 'body',
    maxLines: 3,
  },
};

// ── Normalisation ────────────────────────────────────────────────────────────

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function num(value: unknown, fallback: number, lo: number, hi: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, lo, hi) : fallback;
}

/**
 * Coerce anything into a spec the renderer can draw.
 *
 * TOTAL BY CONSTRUCTION: every field is resolved against the default, so this
 * accepts a partial spec (what the builder edits), a spec from an older version, a
 * spec with a value this build has never heard of, `undefined`, or a hand-edited
 * JSON blob — and returns something drawable in every case. That matters more here
 * than for most settings: a layout is read on the RENDER path, sixty times a
 * second and inside a video export, so an unexpected value must not be able to
 * produce a broken frame (or a thrown exception) two minutes into an encode.
 */
export function normalizeCustomSpec(raw: unknown): CustomLayoutSpec {
  const d = DEFAULT_CUSTOM_SPEC;
  if (!raw || typeof raw !== 'object') return d;
  const o = raw as { name?: unknown; header?: unknown; points?: unknown };
  const h = (o.header && typeof o.header === 'object' ? o.header : {}) as Record<string, unknown>;
  const p = (o.points && typeof o.points === 'object' ? o.points : {}) as Record<string, unknown>;
  const arrange = oneOf(p.arrange, ARRANGEMENTS, d.points.arrange);
  return {
    v: 1,
    name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 60) : undefined,
    header: {
      title: bool(h.title, d.header.title),
      headline: bool(h.headline, d.header.headline),
      subhead: bool(h.subhead, d.header.subhead),
      align: oneOf(h.align, TEXT_ALIGNS, d.header.align),
      rule: bool(h.rule, d.header.rule),
      icon: oneOf(h.icon, LEAD_ICONS, d.header.icon),
      iconSize: Math.round(num(h.iconSize, d.header.iconSize, ICON_MIN, ICON_MAX)),
      place: oneOf(h.place, HEADER_PLACES, d.header.place),
      share: num(h.share, d.header.share, SHARE_MIN, SHARE_MAX),
    },
    points: {
      arrange,
      // A stack is one column by definition — normalising it here means the
      // renderer and the geometry never disagree about what `columns` means.
      columns: arrange === 'stack' ? 1 : Math.round(num(p.columns, 2, 1, MAX_COLUMNS)),
      container: oneOf(p.container, CONTAINERS, d.points.container),
      marker: oneOf(p.marker, MARKERS, d.points.marker),
      markerPlace: oneOf(p.markerPlace, MARKER_PLACES, d.points.markerPlace),
      figure: bool(p.figure, d.points.figure),
      connector: oneOf(p.connector, CONNECTORS, d.points.connector),
      align: oneOf(p.align, TEXT_ALIGNS, d.points.align),
      emphasis: oneOf(p.emphasis, EMPHASES, d.points.emphasis),
      maxLines: Math.round(num(p.maxLines, d.points.maxLines, 1, MAX_LINES)),
    },
  };
}

/** Merge a partial edit into a spec, normalising the result. What the builder's
 *  controls call — each one changes ONE field and cannot produce an invalid spec. */
export function patchCustomSpec(
  spec: CustomLayoutSpec | undefined,
  patch: { name?: string; header?: Partial<CustomHeaderSpec>; points?: Partial<CustomPointsSpec> },
): CustomLayoutSpec {
  const base = normalizeCustomSpec(spec);
  return normalizeCustomSpec({
    ...base,
    ...(patch.name !== undefined ? { name: patch.name } : null),
    header: { ...base.header, ...patch.header },
    points: { ...base.points, ...patch.points },
  });
}

// ── The presets, expressed in the vocabulary ─────────────────────────────────

/**
 * Every built-in layout as a custom spec — the builder's "start from…" list.
 *
 * These are APPROXIMATIONS and the UI says so. A preset is a hand-tuned
 * composition: comparison's centre divider, quote's oversized glyphs, timeline's
 * measured tick spacing are all specific drawing, not spec values, and a
 * vocabulary broad enough to reproduce them exactly would have a knob per layout —
 * which is the thing this replaces. What a preset spec gives you is the same
 * SHAPE — the same header treatment, the same arrangement, the same marker and
 * type — as a starting point you can then take somewhere the presets do not go.
 */
export const PRESET_SPECS: Record<SlideLayout, Partial<CustomLayoutSpec>> = {
  'minimal-hero': {
    header: { title: true, headline: true, subhead: true, align: 'left', rule: true, icon: 'above', iconSize: 76, place: 'top', share: 0.38 },
    points: { arrange: 'stack', columns: 1, container: 'none', marker: 'dot', markerPlace: 'left', figure: false, connector: 'none', align: 'left', emphasis: 'body', maxLines: 3 },
  },
  spotlight: {
    header: { title: true, headline: true, subhead: true, align: 'center', rule: true, icon: 'none', iconSize: 56, place: 'centre', share: 0.38 },
    points: { arrange: 'stack', columns: 1, container: 'none', marker: 'none', markerPlace: 'above', figure: false, connector: 'none', align: 'center', emphasis: 'display', maxLines: 3 },
  },
  'bullet-list': {
    header: { title: true, headline: true, subhead: true, align: 'left', rule: true, icon: 'none', iconSize: 56, place: 'top', share: 0.38 },
    points: { arrange: 'stack', columns: 1, container: 'none', marker: 'dot', markerPlace: 'left', figure: false, connector: 'none', align: 'left', emphasis: 'body', maxLines: 2 },
  },
  'split-columns': {
    header: { title: true, headline: true, subhead: true, align: 'left', rule: true, icon: 'above', iconSize: 56, place: 'left', share: 0.38 },
    points: { arrange: 'stack', columns: 1, container: 'panel', marker: 'dot', markerPlace: 'left', figure: false, connector: 'none', align: 'left', emphasis: 'body', maxLines: 4 },
  },
  'feature-grid': {
    header: { title: true, headline: true, subhead: true, align: 'left', rule: true, icon: 'none', iconSize: 56, place: 'top', share: 0.38 },
    points: { arrange: 'grid', columns: 4, container: 'card', marker: 'icon', markerPlace: 'above', figure: false, connector: 'none', align: 'left', emphasis: 'body', maxLines: 6 },
  },
  'icon-row': {
    header: { title: true, headline: true, subhead: true, align: 'center', rule: true, icon: 'none', iconSize: 56, place: 'top', share: 0.38 },
    points: { arrange: 'row', columns: 4, container: 'none', marker: 'icon', markerPlace: 'above', figure: false, connector: 'none', align: 'center', emphasis: 'body', maxLines: 3 },
  },
  'process-flow': {
    header: { title: true, headline: true, subhead: true, align: 'left', rule: true, icon: 'none', iconSize: 56, place: 'top', share: 0.38 },
    points: { arrange: 'grid', columns: 4, container: 'card', marker: 'number', markerPlace: 'above', figure: false, connector: 'arrow', align: 'left', emphasis: 'body', maxLines: 4 },
  },
  timeline: {
    header: { title: true, headline: true, subhead: true, align: 'left', rule: true, icon: 'none', iconSize: 56, place: 'top', share: 0.38 },
    points: { arrange: 'stack', columns: 1, container: 'none', marker: 'dot', markerPlace: 'left', figure: false, connector: 'rail', align: 'left', emphasis: 'body', maxLines: 3 },
  },
  comparison: {
    header: { title: true, headline: true, subhead: true, align: 'center', rule: true, icon: 'none', iconSize: 56, place: 'top', share: 0.38 },
    points: { arrange: 'grid', columns: 2, container: 'panel', marker: 'none', markerPlace: 'above', figure: false, connector: 'none', align: 'center', emphasis: 'subhead', maxLines: 5 },
  },
  'data-focus': {
    header: { title: true, headline: true, subhead: true, align: 'center', rule: true, icon: 'above', iconSize: 56, place: 'top', share: 0.38 },
    points: { arrange: 'grid', columns: 2, container: 'panel', marker: 'number', markerPlace: 'left', figure: false, connector: 'none', align: 'left', emphasis: 'body', maxLines: 3 },
  },
  'big-stat': {
    header: { title: true, headline: true, subhead: true, align: 'center', rule: true, icon: 'none', iconSize: 56, place: 'centre', share: 0.38 },
    points: { arrange: 'stack', columns: 1, container: 'none', marker: 'none', markerPlace: 'above', figure: true, connector: 'none', align: 'center', emphasis: 'display', maxLines: 2 },
  },
  'stat-trio': {
    header: { title: true, headline: true, subhead: true, align: 'center', rule: true, icon: 'none', iconSize: 56, place: 'top', share: 0.38 },
    points: { arrange: 'row', columns: 3, container: 'panel', marker: 'none', markerPlace: 'above', figure: true, connector: 'none', align: 'center', emphasis: 'subhead', maxLines: 2 },
  },
  quote: {
    header: { title: true, headline: true, subhead: true, align: 'center', rule: false, icon: 'none', iconSize: 56, place: 'centre', share: 0.38 },
    points: { arrange: 'stack', columns: 1, container: 'none', marker: 'none', markerPlace: 'above', figure: false, connector: 'none', align: 'center', emphasis: 'display', maxLines: 3 },
  },
  'section-break': {
    header: { title: true, headline: true, subhead: true, align: 'center', rule: true, icon: 'none', iconSize: 56, place: 'centre', share: 0.38 },
    points: { arrange: 'stack', columns: 1, container: 'none', marker: 'none', markerPlace: 'above', figure: false, connector: 'none', align: 'center', emphasis: 'body', maxLines: 2 },
  },
};

/** A named preset as a full, normalised spec — the builder's seed. */
export function specFromPreset(layout: SlideLayout): CustomLayoutSpec {
  return normalizeCustomSpec({ ...PRESET_SPECS[layout], name: undefined });
}

// ── Geometry (pure) ──────────────────────────────────────────────────────────

/** Where the header composes, and how wide the content is beside it. */
export interface CustomFrames {
  /** The box handed to planHeader. Null when every tier is switched off — the
   *  points then get the whole frame, which is the honest reading of a header-less
   *  arrangement rather than a blank band where the header would have been. */
  header: Box | null;
  /** The box the points arrange in when the header does NOT sit above them
   *  (`place` left/right). Null for the stacked places, where the content band can
   *  only be known after the header is measured — see {@link contentBandBelow}. */
  content: Box | null;
}

/**
 * Split the frame between the header and the points, before any measuring.
 *
 * Only the SIDE-BY-SIDE cases can be resolved here: a header beside the content
 * takes a column whose width is a spec value, so both boxes are known up front. A
 * header ABOVE the content takes as much height as its words need, which is a
 * measurement — so `content` is null and the caller finishes the job with
 * {@link contentBandBelow} once planHeader has run. That asymmetry is the same one
 * the presets have (compare split-columns with feature-grid); making it explicit
 * here is what keeps the renderer from guessing a header height.
 */
export function customFrames(spec: CustomLayoutSpec, frame: Box, hasPoints: boolean): CustomFrames {
  const anyTier = spec.header.title || spec.header.headline || spec.header.subhead;
  if (!anyTier) return { header: null, content: frame };
  // A header with nothing beside it is not a column: with no points to share the
  // frame with, a side-by-side header would sit in 38% of the stage with the rest
  // empty, so it takes the whole frame instead.
  const side = (spec.header.place === 'left' || spec.header.place === 'right') && hasPoints;
  if (!side) return { header: frame, content: null };

  const g = gutter();
  const headW = Math.round((frame.w - g) * spec.header.share);
  const restW = frame.w - g - headW;
  const left = spec.header.place === 'left';
  return {
    header: { x: left ? frame.x : frame.x + restW + g, y: frame.y, w: headW, h: frame.h },
    content: { x: left ? frame.x + headW + g : frame.x, y: frame.y, w: restW, h: frame.h },
  };
}

/** The content band under a measured header: from `contentTop` to the foot of the
 *  frame. Never negative height — a header that has taken the whole frame leaves a
 *  zero-height band, and the caller skips the points rather than drawing them at a
 *  negative size. */
export function contentBandBelow(frame: Box, contentTop: number): Box {
  return { x: frame.x, y: contentTop, w: frame.w, h: Math.max(0, frame.y + frame.h - contentTop) };
}

/**
 * How many columns the points actually get.
 *
 * Never more than there are points (three points in a four-column grid is one
 * empty cell plus three narrow ones), and never more than {@link MAX_COLUMNS}. A
 * `row` is a single row of exactly `columns` cells, so its count is the same
 * expression — the difference between `row` and `grid` is whether the points WRAP,
 * which is the caller's business.
 */
export function effectiveColumns(spec: CustomLayoutSpec, count: number): number {
  if (spec.points.arrange === 'stack') return 1;
  return Math.max(1, Math.min(spec.points.columns, Math.max(1, count)));
}

/** Gap between point containers. Cards and panels sit on §4's grid gap; bare rows
 *  ride tighter, because there is no container edge for the gap to separate. */
export function pointGap(container: Container): number {
  // 8 rather than 12 for a bare row, because the gap is spent TWELVE times over on
  // a dense stack: at the maximum point count the wider figure took ~50px out of the
  // band, which is the difference between rows that hold a line of the smallest
  // legible size and rows that do not. bullet-list, the preset this mirrors, spends 6.
  return container === 'none' ? 8 : GRID_GAP;
}

/**
 * A one-line description of what a spec will draw, for the builder's summary and
 * for a slide's "Layout: …" readout. Written as English rather than as a field dump
 * because the spec is a composition, and the useful question is what it looks like.
 */
export function describeCustomSpec(spec: CustomLayoutSpec): string {
  const s = normalizeCustomSpec(spec);
  const tiers = [s.header.title && 'title', s.header.headline && 'headline', s.header.subhead && 'subhead'].filter(
    Boolean,
  ) as string[];
  const head = tiers.length
    ? `${tiers.join(' + ')} ${s.header.place === 'top' ? 'above' : s.header.place === 'centre' ? 'centred over' : `to the ${s.header.place} of`}`
    : 'no header,';
  const arrangement =
    s.points.arrange === 'stack'
      ? 'a stacked list'
      : s.points.arrange === 'row'
        ? `a row of ${s.points.columns}`
        : `a ${s.points.columns}-column grid`;
  const bits = [
    s.points.container !== 'none' && `${s.points.container === 'card' ? 'cards' : 'panels'}`,
    s.points.marker !== 'none' && `${s.points.marker} markers`,
    s.points.figure && 'figures',
    s.points.connector !== 'none' && `${s.points.connector === 'rail' ? 'a rail' : 'arrows'}`,
    s.points.emphasis !== 'body' && `${s.points.emphasis} type`,
  ].filter(Boolean) as string[];
  return `${head} ${arrangement}${bits.length ? ` · ${bits.join(', ')}` : ''}`;
}

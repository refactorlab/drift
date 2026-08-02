// THE SLIDE DESIGN SYSTEM — the master typography and layout ruleset, as code.
//
// WHY A MODULE AND NOT A STYLE GUIDE: every layout in slideRender carries its own
// hand-placed pixels (`drawWrapped(ctx, title, 88, 344, 1000, 66, 2)`). Those
// numbers encode a design system that exists only in whoever typed them — so the
// left rail is 88px in one layout and 104 in another, a headline sits 26px under
// its title here and 52 there, and a body column runs 96 characters wide because
// the stage happened to be that wide. Nothing is wrong enough to look broken; the
// deck just never reads as DESIGNED.
//
// This module is the single source of truth those numbers should derive from. It
// is pure arithmetic over boxes and font sizes — no canvas, no React, no theme —
// so it is unit-testable as a spec (see slideDesignSystem.test.ts, which is
// written to read as the ruleset itself), usable by the renderer, by the editor's
// design check, and by the slide-writing prompt, without any of those three
// disagreeing about what the rules ARE.
//
// NOT the Studio UI design system: `theme.css`'s --studio-* tokens style the
// EDITOR's chrome (panels, buttons, the app around the deck). This one governs
// what is painted INSIDE the 1280×720 slide canvas. They are different surfaces
// with different constraints and must not be merged.
//
// ── The ruleset, in the order the sections below implement it ────────────────
//   §1  Canvas & safety margins — 8% outer margin, 84% safe zone, min padding
//   §2  Typographic hierarchy   — L1 title → L4 caption, as ratios of L1
//   §3  Spatial rules           — header gaps, paragraph spacing, line length
//   §4  Multi-column & grid     — gutters, uniform card padding, one hard axis
//   §5  Execution constraints   — no collisions, no widows, anchoring
//
// Everything is expressed as a RATIO of the canvas or of L1 wherever the rule is
// relative, and only bottoms out in pixels at the two places the ruleset itself
// gives an absolute (32px element padding, 24px card padding). That is what lets
// the same rules hold on a 1280×720 stage, a 1920×1080 export, and a 4:5 crop.

/** The reference canvas — the stage the deck is composed on (slideRender's
 *  STAGE_WIDTH × STAGE_HEIGHT). Duplicated as a plain number pair rather than
 *  imported so this module stays free of the renderer: the dependency runs
 *  renderer → rules, never back. */
export const CANVAS = { width: 1280, height: 720 } as const;

/** An axis-aligned box in stage pixels. The unit every rule here speaks in. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

// ── §1 Canvas & safety margins ───────────────────────────────────────────────

/**
 * Non-negotiable outer margin, as a fraction of the canvas WIDTH — and the same
 * number of PIXELS on all four sides.
 *
 * WHY WIDTH AND NOT EACH AXIS. This used to be 8% of width horizontally and 8%
 * of HEIGHT vertically, which on a 16:9 stage is 102.4 across and 57.6 down —
 * two different margins wearing one number. A frame is not a percentage the eye
 * can see; it is a BAND OF AIR, and a band that is 102px wide at the sides and
 * 58px at the top and bottom does not read as a frame at all. It reads as type
 * that has drifted toward the top edge, which is exactly the defect this fixes.
 *
 * So the ruleset's "8% margin" is now one measurement taken once — 8% of the
 * width — and spent equally on all four sides. The safe zone is consequently
 * 84% wide and (on 16:9) 71.6% tall: the vertical zone is SMALLER than it was,
 * deliberately, and the ~90px it gives up is the air the composition was
 * borrowing from its own frame.
 *
 * The ratio still bottoms out in the same place on any canvas — a 1920×1080
 * export gets 153.6 all round, a 4:5 crop 86.4 — so a deck composed here is
 * correct wherever it is played.
 */
export const MARGIN_RATIO = 0.08;

/** The fraction of the WIDTH left for content: 1 − 2 × margin. Height keeps its
 *  own fraction, which depends on the aspect ratio — see {@link safeArea}. */
export const SAFE_RATIO = 1 - MARGIN_RATIO * 2;

/** The one margin, in pixels, spent on every side of `width`×any-height canvas. */
export function margin(width: number = CANVAS.width): number {
  return width * MARGIN_RATIO;
}

/**
 * Minimum padding between adjacent, NON-GROUPED visual elements.
 *
 * The ruleset gives this as "32px (or 4% of slide width)" — the two agree at an
 * 800px reference width, and on a wider stage the ratio is the honest reading of
 * the intent (spacing should scale with the canvas, or a 4K export looks cramped
 * at the same pixel gaps). So the rule is the ratio with the 32px absolute as a
 * floor: on the 1280 stage that is 51px, on a 640px thumbnail it is still 32.
 *
 * GROUPED elements — the cards of one grid, the rows of one list — are a set,
 * not neighbours, and use {@link GRID_GAP}; holding them 51px apart would break
 * the set into unrelated boxes, which is the opposite of what a grid claims.
 */
export const ELEMENT_PAD_RATIO = 0.04;
export const ELEMENT_PAD_MIN = 32;

/** Uniform internal padding for any card / container / background box (§4). */
export const CARD_PAD = 24;

/** Gap between members of one visual group (grid cells, list rows). Sits at the
 *  card-padding value on purpose: a cell's inside and the air between cells then
 *  come off the same tick of the spacing scale. */
export const GRID_GAP = 24;

/** Column gutter as a fraction of canvas width — §4's "at least 5%". */
export const GUTTER_RATIO = 0.05;

/** The safe content zone: the canvas inset by {@link margin} on all four sides. */
export function safeArea(width: number = CANVAS.width, height: number = CANVAS.height): Box {
  const m = margin(width);
  return {
    x: m,
    y: m,
    // Never inverted: a canvas narrower than two margins yields a zero-size zone
    // rather than a negative one, which every downstream `Math.max` then handles.
    w: Math.max(0, width - m * 2),
    h: Math.max(0, height - m * 2),
  };
}

/** The safe zone on the reference stage: {102.4, 102.4, 1075.2, 515.2}. */
export const SAFE: Box = safeArea();

/** Minimum padding between two adjacent, non-grouped elements on this canvas. */
export function elementPad(width: number = CANVAS.width): number {
  return Math.max(ELEMENT_PAD_MIN, Math.round(width * ELEMENT_PAD_RATIO));
}

/** Minimum gutter between columns on this canvas (§4). */
export function gutter(width: number = CANVAS.width): number {
  return Math.max(elementPad(width), Math.round(width * GUTTER_RATIO));
}

// ── §2 Typographic hierarchy ─────────────────────────────────────────────────
//
// One number — L1 — sets the whole page. Every other level is a RATIO of it, so
// a deck cannot drift into six unrelated font sizes, and shrinking the title to
// fit a long headline moves the entire hierarchy with it rather than inverting
// it (the failure where a "subtitle" ends up larger than the title it sits under
// because both were tuned by hand on different slides).
//
// The ruleset gives each level a BAND rather than a number. The defaults below
// sit mid-band, and {@link TYPE_BANDS} keeps the bands themselves available so
// the audit can check a hand-tuned size for compliance instead of demanding it
// equal the default.

/** Allowed size bands, as fractions of L1. */
export const TYPE_BANDS = {
  l2: [0.5, 0.65],
  l3: [0.35, 0.45],
  l4: [0.25, 0.3],
} as const;

// ── The five TIERS ───────────────────────────────────────────────────────────
//
// The four levels above are the RULE. These five tiers are the rule as the deck
// actually spends it — the named slots a slide has to fill and every layout has
// to render:
//
//   title     L1        the claim. One per slide, the largest thing on it.
//   headline  L2        the claim's framing, with the accent rule under it.
//   subhead   L3-high   the quieter second line of context.
//   body      L3-low    the points. Same reading band as the subhead, one notch
//                       down, because the two are never adjacent — the subhead
//                       sits in the header block and the points in the content
//                       band — so they are told apart by role, not by size.
//   caption   L4        eyebrows, ordinals, attributions, units.
//
// WHY FIVE AND NOT FOUR. §2 gives four levels and body copy needs two points in
// the L3 band, which is legal (0.386 and 0.43 are both inside [0.35, 0.45]) and
// is the difference between a deck with a hierarchy and a deck where the framing
// line and the bullets are indistinguishable.
//
// These ratios are the SOURCE and the four-level view below is derived from them,
// so there is one set of numbers rather than two that drift.

export type Tier = 'title' | 'headline' | 'subhead' | 'body' | 'caption';

/** Strongest → weakest. The order the monotonic clamp walks. */
export const TIER_ORDER: readonly Tier[] = ['title', 'headline', 'subhead', 'body', 'caption'] as const;

/** Each tier as a fraction of the title. Title is 1 by definition. */
export const TIER_RATIO: Record<Tier, number> = {
  title: 1,
  headline: 0.61,
  subhead: 0.43,
  body: 0.386,
  caption: 0.295,
};

/** Leading per tier. The two body-band tiers sit at 1.45 — deliberately never
 *  "tight": copy that is read WHILE being narrated needs the air to stay
 *  scannable. */
export const TIER_LEADING: Record<Tier, number> = {
  title: 1.12,
  headline: 1.2,
  subhead: 1.45,
  body: 1.45,
  caption: 1.35,
};

/**
 * The StyleKit font ROLE each tier draws through.
 *
 * Weight is deliberately NOT a number here. `StyleKit.font` already owns the
 * weight and the font stack per role (a print style sets a heavier title than a
 * soft one), so a tier that carried its own 600 would silently override the art
 * direction — two places deciding one thing. The tier says which role it is; the
 * kit says what that role looks like in this style.
 */
export const TIER_ROLE: Record<Tier, 'title' | 'headline' | 'body' | 'label'> = {
  title: 'title',
  headline: 'headline',
  subhead: 'body',
  body: 'body',
  caption: 'label',
};

/** Below these sizes type stops being legible on a projected or streamed slide,
 *  so every ratio and every user nudge yields to them. */
export const TIER_MIN_PX: Record<Tier, number> = {
  title: 24,
  headline: 18,
  subhead: 14,
  body: 12,
  caption: 11,
};

/** Lines a tier may run to before it stops being that tier. A title that needs
 *  three lines is a sentence; a point that needs four is a paragraph. */
export const TIER_MAX_LINES: Record<Tier, number> = {
  title: 2,
  headline: 2,
  subhead: 2,
  body: 3,
  caption: 1,
};

/**
 * The accent rule that underlines the HEADLINE tier — part of the tier, not of any
 * layout.
 *
 * Here rather than in the renderer because it is load-bearing GEOMETRY: `tierGaps`
 * already publishes the air above and below it, so the bar's own height has to come
 * off the same ruleset or a caller can compose the header's depth without it. Fixed
 * rather than derived from the type size: it is a graphic mark, and a rule that grew
 * with the headline would read as a second, competing underline at large sizes.
 */
export const RULE_H = 4;
export const RULE_W = 72;

/** Human names, so the editor's controls and the audit's messages use the same
 *  words the design system does. */
export const TIER_LABEL: Record<Tier, string> = {
  title: 'Title',
  headline: 'Headline',
  subhead: 'Subhead',
  body: 'Bullets',
  caption: 'Caption',
};

/** Allowed leading (line-height ÷ font size) bands per level. */
export const LEADING_BANDS = {
  l1: [1.1, 1.15],
  l2: [1.2, 1.2],
  l3: [1.4, 1.5],
  l4: [1.3, 1.4],
} as const;

/** Where in each band the system sits by default — the tier ratios, viewed as
 *  §2's four levels. Derived rather than typed so the two cannot disagree. */
export const TYPE_RATIO = {
  l2: TIER_RATIO.headline,
  l3: TIER_RATIO.subhead,
  l4: TIER_RATIO.caption,
} as const;

/** The leading the system uses, same four-level view. */
export const LEADING = {
  l1: TIER_LEADING.title,
  l2: TIER_LEADING.headline,
  l3: TIER_LEADING.subhead,
  l4: TIER_LEADING.caption,
} as const;

/** Weights per level: Bold/Heavy, Medium/Semi-bold, Regular, Light/Regular. The
 *  canvas takes its weight from {@link TIER_ROLE} via the StyleKit; this is the
 *  ruleset's statement of intent, which the audit checks a style against. */
export const WEIGHT = { l1: 700, l2: 600, l3: 400, l4: 400 } as const;

/** Legibility floors, four-level view of {@link TIER_MIN_PX}. */
export const MIN_SIZE = {
  l1: TIER_MIN_PX.title,
  l2: TIER_MIN_PX.headline,
  l3: TIER_MIN_PX.subhead,
  l4: TIER_MIN_PX.caption,
} as const;

/**
 * L1 as a fraction of canvas width: 3.4375% is exactly 44px on the 1280 stage.
 *
 * It was 4.2% (54px), which was minimal-hero's display size — and that is the
 * point of the change rather than a detail of it. Fourteen layouts each picked
 * their own L1 (34, 36, 38, 40, 46, 50, 54, 58), so the same title changed size
 * every time the layout changed and no two slides in a deck shared a hierarchy.
 * ONE number now sets every layout, and 44 is the size that holds a two-line
 * title inside the (newly uniform, and so shorter) frame while leaving a dense
 * twelve-point grid room to breathe. See {@link tierScale}.
 */
export const L1_RATIO = 0.034375;

export interface TypeScale {
  /** Font sizes, px. */
  l1: number;
  l2: number;
  l3: number;
  l4: number;
  /** Line heights, px. */
  lead1: number;
  lead2: number;
  lead3: number;
  lead4: number;
  /** Font weights. */
  weight1: number;
  weight2: number;
  weight3: number;
  weight4: number;
}

/** The four-level scale derived from a title size. */
export function typeScale(l1: number = titleSize()): TypeScale {
  const one = Math.max(MIN_SIZE.l1, Math.round(l1));
  const l2 = Math.max(MIN_SIZE.l2, Math.round(one * TYPE_RATIO.l2));
  const l3 = Math.max(MIN_SIZE.l3, Math.round(one * TYPE_RATIO.l3));
  const l4 = Math.max(MIN_SIZE.l4, Math.round(one * TYPE_RATIO.l4));
  return {
    l1: one,
    l2,
    l3,
    l4,
    lead1: Math.round(one * LEADING.l1),
    lead2: Math.round(l2 * LEADING.l2),
    lead3: Math.round(l3 * LEADING.l3),
    lead4: Math.round(l4 * LEADING.l4),
    weight1: WEIGHT.l1,
    weight2: WEIGHT.l2,
    weight3: WEIGHT.l3,
    weight4: WEIGHT.l4,
  };
}

/** The default L1 for a canvas width. */
export function titleSize(width: number = CANVAS.width): number {
  return Math.round(width * L1_RATIO);
}

// ── The LOCKED tier scale, and the user's control over it ────────────────────
//
// "Lock each one in at a good size for every layout type" is the requirement, and
// it is the right one: a deck whose title is 34px on one slide and 54 on the next
// has no hierarchy for the eye to learn, and no amount of per-slide tuning fixes
// that because the problem is the VARIANCE, not any one size.
//
// So the scale is locked — one set of sizes, every layout — and the control the
// user gets is over the SCALE ITSELF rather than over individual slides:
//
//   • a global multiplier, which moves all five tiers together and therefore
//     cannot break the hierarchy; and
//   • a per-tier multiplier, for the deck whose titles want to be a little
//     bigger, clamped so a lower tier can never render larger than a higher one.
//
// That second clamp is what makes the control safe to expose. Freedom to set any
// tier to any size is freedom to set the bullets larger than the title, which is
// the exact failure the lock exists to prevent — so the monotonic walk in
// `tierScale` is not a nicety, it is the reason the sliders can be there at all.

/**
 * The user's departure from the locked scale. Every field is a MULTIPLIER, and
 * absent means 1 — so `{}` and `undefined` both mean "the canonical scale", which
 * is what lets a deck saved before any of this existed load unchanged.
 */
export interface TypeSizing {
  /** Moves every tier together. The safe control: hierarchy is preserved by
   *  construction because all five sizes scale by the same factor. */
  scale?: number;
  /** Per-tier trim, applied on top of `scale`. Clamped against the tier above. */
  title?: number;
  headline?: number;
  subhead?: number;
  body?: number;
  caption?: number;
  /**
   * Air between POINTS, as a multiplier on {@link pointGap}'s default rhythm.
   *
   * A spacing dial rather than a size one, and it lives here because it belongs to
   * the same decision the author is making when they open Type: how this slide's
   * copy is set. Safe to expose freely — unlike a font size it cannot invert the
   * hierarchy, and the fit still shrinks the type to keep every point on the slide,
   * so the worst a generous setting can do is make a dense slide's type smaller.
   */
  pointGap?: number;
}

/** The global size presets the editor offers, and their labels. Five steps
 *  spanning ±20%: enough to matter on a projector, not enough to redesign the
 *  deck behind the user's back. */
export const SIZE_PRESETS = [
  { id: 'xs', label: 'XS', scale: 0.82 },
  { id: 's', label: 'S', scale: 0.9 },
  { id: 'm', label: 'M', scale: 1 },
  { id: 'l', label: 'L', scale: 1.1 },
  { id: 'xl', label: 'XL', scale: 1.2 },
] as const;

/** How far any multiplier may travel. Past ±30% the tier leaves its §2 band and
 *  the "hierarchy" the lock is protecting stops being one. */
export const SIZING_MIN = 0.7;
export const SIZING_MAX = 1.3;
/** One click of a per-tier stepper. */
export const SIZING_STEP = 0.05;

/** Clamp one multiplier, treating absent/NaN as "no change". */
export function clampSizing(mult: number | undefined): number {
  if (typeof mult !== 'number' || !Number.isFinite(mult)) return 1;
  return Math.min(SIZING_MAX, Math.max(SIZING_MIN, mult));
}

/** One tier, resolved to pixels. */
export interface TierStyle {
  tier: Tier;
  /** Font size, px. */
  px: number;
  /** Line height, px. */
  lead: number;
  /** The StyleKit role to draw it through (which supplies weight + stack). */
  role: 'title' | 'headline' | 'body' | 'label';
  /** Lines it may run to. */
  maxLines: number;
  /**
   * The tier ABOVE that is currently capping this one, or undefined when the tier is
   * rendering at the size its own dial asks for.
   *
   * Reported rather than merely applied because the clamp is invisible from the
   * outside and looks exactly like a broken control: a bullets dial pushed past its
   * subhead stops changing the number, and then moving the SUBHEAD moves the bullets
   * — which reads as "why did the bullets get bigger when I didn't touch them". The
   * hierarchy is right and stays; what was missing is the editor being able to say
   * so. Nothing in the renderer reads this.
   */
  clampedBy?: Tier;
}

export type TierScale = Record<Tier, TierStyle>;

/**
 * The deck's type scale: five tiers, locked, optionally nudged by the user.
 *
 * Order of operations, and each step earns its place:
 *   1. the title's size for this canvas (L1_RATIO × width) × the global scale,
 *   2. × the tier's ratio × the tier's own multiplier,
 *   3. floored at the tier's legibility minimum,
 *   4. capped at the tier ABOVE it — the monotonic walk, which is what makes the
 *      per-tier multipliers safe. A lower tier may equal its parent (two tiers at
 *      one size is a legitimate design) but can never exceed it, so the hierarchy
 *      cannot invert however the sliders are set.
 */
export function tierScale(sizing: TypeSizing = {}, width: number = CANVAS.width): TierScale {
  const base = titleSize(width) * clampSizing(sizing.scale);
  const out = {} as TierScale;
  let ceiling = Infinity;
  let above: Tier | undefined;
  for (const tier of TIER_ORDER) {
    const raw = Math.round(base * TIER_RATIO[tier] * clampSizing(sizing[tier]));
    const wanted = Math.max(TIER_MIN_PX[tier], raw);
    const px = Math.min(wanted, ceiling);
    out[tier] = {
      tier,
      px,
      lead: Math.round(px * TIER_LEADING[tier]),
      role: TIER_ROLE[tier],
      maxLines: TIER_MAX_LINES[tier],
      ...(px < wanted && above ? { clampedBy: above } : {}),
    };
    ceiling = px;
    above = tier;
  }
  return out;
}

/** The canonical locked scale on the reference stage: 44 / 27 / 19 / 17 / 13. */
export const TIERS: TierScale = tierScale();

/** Is this sizing the locked scale — i.e. has the user changed nothing? Drives
 *  the editor's "Reset" affordance and the "customised" badge. */
export function isLockedSizing(sizing: TypeSizing | undefined): boolean {
  if (!sizing) return true;
  return (
    TIER_ORDER.every((t) => clampSizing(sizing[t]) === 1) &&
    clampSizing(sizing.scale) === 1 &&
    clampPointGap(sizing.pointGap) === 1
  );
}

// ── How far body copy may shrink to fit ──────────────────────────────────────
//
// The one tier that CANNOT be strictly locked, and the reason is arithmetic
// rather than taste: a slide may carry twelve points, every one of them has to be
// on screen (the no-drop guarantee), and twelve points at the locked 17px do not
// fit a 515px band whatever the layout does with them. So the body tier is locked
// at its TOP and shrinks downward only as density forces it.
//
// Stating that as a ramp — rather than letting each layout invent its own, which
// is how the deck ended up with seven different ones ([22,20,18,17,16,15,14],
// [18,17,16,15,14,13], [16,15,14,13,12]…) — means a four-point grid and a
// four-point list pick the SAME size, which is the consistency the lock is for.

/** Sizes to try, largest first, for copy that must fit a measured box. Starts at
 *  the locked tier size and steps down 1px at a time to the legibility floor. */
export function bodyRamp(base: number = TIERS.body.px, floor: number = TIER_MIN_PX.body): number[] {
  const top = Math.max(floor, Math.round(base));
  const out: number[] = [];
  for (let px = top; px >= floor; px--) out.push(px);
  return out;
}

/**
 * The POINTS, set at another tier's weight in the hierarchy — spotlight's spotlit
 * sentences at display size, stat-trio's captions one notch up from body copy.
 *
 * ── WHY NOT JUST READ THE OTHER TIER ────────────────────────────────────────
 *
 * Those two layouts did exactly that (`bodyRamp(tiers.title.px)`,
 * `bodyRamp(tiers.subhead.px)`) and the intent was right: the points ARE the display
 * element on a spotlight, and a metrics caption is not body copy. What it cost was
 * the author's control — the Bullets dial moved nothing on either layout, measured
 * flat at 20px and 19px across the entire 0.7 → 1.3 range, while the SPACING around
 * them still changed. A slider that visibly does something other than what it says
 * is worse than one that is missing: "the size adjustment rules need to work exactly
 * as intended across all layout types otherwise they're pointless".
 *
 * A tier is a RATIO, not a size, so the fix is to keep the ratio and change what it
 * is a ratio OF. The points start from their own tier — the one the Bullets dial
 * moves — and are promoted by the ratio between the two tiers. At the locked scale
 * that is arithmetically the other tier's size (17 × 1 ÷ 0.386 = 44 = the title;
 * 17 × 0.43 ÷ 0.386 = 19 = the subhead), so an untouched deck renders to the pixel
 * as before, and the dial now moves the points on every layout.
 */
export function promotedBody(tier: Tier, tiers: TierScale = TIERS): number {
  return Math.max(TIER_MIN_PX.body, Math.round((tiers.body.px * TIER_RATIO[tier]) / TIER_RATIO.body));
}

/** Level names, and the map onto the renderer's existing font ROLES — so wiring
 *  a layout to the system is a rename rather than a rewrite of StyleKit.font. */
export type TypeLevel = 'l1' | 'l2' | 'l3' | 'l4';
export const LEVEL_ROLE: Record<TypeLevel, 'title' | 'headline' | 'body' | 'label'> = {
  l1: 'title',
  l2: 'headline',
  l3: 'body',
  l4: 'label',
};

/** Is a hand-picked size legal for its level, given the slide's L1? Used by the
 *  audit rather than by the renderer, which derives sizes and cannot be wrong. */
export function withinBand(level: Exclude<TypeLevel, 'l1'>, size: number, l1: number): boolean {
  const [lo, hi] = TYPE_BANDS[level];
  // The legibility floor is allowed to win — a tiny L1 would otherwise make every
  // compliant caption illegal.
  if (size === MIN_SIZE[level]) return true;
  const r = size / l1;
  return r >= lo - 1e-9 && r <= hi + 1e-9;
}

// ── §3 Spatial rules & vertical spacing ──────────────────────────────────────

/** Title → subtitle: half the title's line height. Tight on purpose — the two
 *  are ONE header block, and a full line of air between them reads as two
 *  unrelated statements. */
export function headerGap(s: TypeScale): number {
  return Math.round(s.lead1 * 0.5);
}

/** Header block → body: 1.5×–2× the BODY font size (not the title's), because
 *  the gap's job is to separate the block from the copy that follows it, and the
 *  eye measures that distance in the copy's own rhythm. */
export const HEADER_BODY_BAND = [1.5, 2] as const;
export function headerToBodyGap(s: TypeScale): number {
  return Math.round(s.l3 * 1.75);
}

/** Between two body blocks: exactly one body line height. Never a blank line —
 *  a double break is 2× and immediately reads as a missing paragraph. */
export function paragraphGap(s: TypeScale): number {
  return s.lead3;
}

// ── Air BETWEEN points, versus air WITHIN one ────────────────────────────────
//
// The one spacing rule that is about a RATIO rather than a distance, and the reason
// a list of points can read as a single broken paragraph even when every number in
// it looks reasonable on its own.
//
// A point that wraps has air between its own lines — the leading's slack, about 5px
// on 17px copy. The air BETWEEN two points has to be decisively larger than that or
// the eye cannot find the boundary, and a three-point slide reads as one paragraph
// someone has broken in odd places. The measured defect was 11px between against 5px
// within: greater, but not decisively, and on centred copy (where the ragged edges
// give no other cue) not enough to read as a break at all.
//
// So the gap is stated against the LINE HEIGHT, not as pixels: three quarters of a
// line, which lands the VISIBLE gap at roughly one full line once the rows' own
// leading slack is counted. That is §3's "one body line between two body blocks",
// expressed where it can actually be seen. It scales with the type — a dense slide
// that has shrunk to 12px gets proportionally tighter air, which keeps the rhythm
// recognisable at every density instead of only at the default size.

/** Air between two points, as a share of their line height. */
export const POINT_GAP_RATIO = 0.75;
/** Below this a gap stops being one. */
export const POINT_GAP_MIN = 4;

/** How far the author may push the point spacing. Wider than the type multipliers
 *  because air is safe to play with: unlike a font size it cannot break the
 *  hierarchy, and the fit still shrinks the type to hold every point. */
export const POINT_GAP_MULT_MIN = 0.5;
export const POINT_GAP_MULT_MAX = 2.5;
export const POINT_GAP_MULT_STEP = 0.25;

/** Clamp a point-spacing multiplier; absent/NaN means "the default rhythm". */
export function clampPointGap(mult: number | undefined): number {
  if (typeof mult !== 'number' || !Number.isFinite(mult)) return 1;
  return Math.min(POINT_GAP_MULT_MAX, Math.max(POINT_GAP_MULT_MIN, mult));
}

/**
 * The air between two points set at `lineHeightPx`, times the author's multiplier.
 *
 * Takes the LINE HEIGHT rather than the font size because that is what the gap is
 * being compared against — the air inside a wrapped point is a property of its
 * leading, so the rule that beats it has to be stated in the same unit.
 */
export function pointGap(lineHeightPx: number, mult: number | undefined = 1): number {
  return Math.max(POINT_GAP_MIN, Math.round(lineHeightPx * POINT_GAP_RATIO * clampPointGap(mult)));
}

/**
 * §3's four gaps in TIER terms — the set a three-tier header actually needs.
 *
 * Stated as one function returning all four rather than four functions each
 * taking the scale, because they are one rhythm: the header gap and the content
 * gap are chosen against each other (the block must cohere internally and
 * separate externally), and a caller that reached for one without the other is
 * how a layout ends up with a subhead closer to the grid than to its own title.
 */
/**
 * The body size the LAYOUT's rhythm is measured in — the locked tier moved by the
 * GLOBAL scale only, never by the per-tier trim.
 *
 * ── WHY THE RHYTHM CANNOT READ THE TRIM: a dial that resizes its own container ──
 *
 * `TierGaps.content` is the air between the header and the points, and §3 states it
 * in the points' own rhythm — which is right, and which quietly made the Bullets
 * slider a LAYOUT dial as well as a type dial. Turning the points down shrank that
 * gap, the gap is what the content band starts below, so the band grew — and every
 * layout fits its points to the band it is given. On a slide dense enough for the fit
 * to be the binding constraint rather than the tier, the extra room bought back a
 * whole size step: process-flow at six points measured 12 / 14 / 15 / 14 / 14 / 14 /
 * 14 px across multipliers 0.7 → 1.3, so dragging from 1.0 DOWN to 0.9 made the
 * bullets BIGGER. That is the reported "why is the bullet points increasing in size
 * when I slide their size down", and it is not a bug in any layout: it is a feedback
 * loop, and no amount of care inside the loop makes it monotone.
 *
 * So the loop is cut where it closes. The composition's spacing belongs to the DECK's
 * scale — the global size preset moves it, as it moves everything — and the per-tier
 * trim changes only the type it is applied to. A slider then does exactly what it
 * says: down is smaller, up is bigger, on every layout at every density.
 *
 * Unchanged for every deck that has not touched a per-tier dial, which is the whole
 * corpus: at trim 1 this IS `tierScale(sizing).body.px`.
 */
export function spacingBody(sizing: TypeSizing = {}, width: number = CANVAS.width): number {
  return Math.max(
    TIER_MIN_PX.body,
    Math.round(titleSize(width) * clampSizing(sizing.scale) * TIER_RATIO.body),
  );
}

export interface TierGaps {
  /** Title block → headline. Half a title line: they are ONE header block, and a
   *  full line of air between them reads as two unrelated statements. */
  header: number;
  /** Headline → the accent rule that underlines it. Half the headline's size —
   *  the rule belongs to the headline, so it sits inside the headline's rhythm.
   *
   *  This is the air the header SPENDS on the rule, not where the bar lands: see
   *  {@link ruleAir}, which splits that spend evenly above and below the bar. */
  rule: number;
  /** Header block → the content band. 1.75 BODY sizes, because the gap's job is
   *  to separate the block from the copy that follows, and the eye measures that
   *  distance in the copy's own rhythm rather than the title's. */
  content: number;
  /** Between two body blocks: one body line. */
  paragraph: number;
}

export function tierGaps(t: TierScale = TIERS, refBody: number = t.body.px): TierGaps {
  return {
    header: Math.round(t.title.lead * 0.5),
    rule: Math.round(t.headline.px * 0.5),
    // The one gap measured against a REFERENCE body size rather than the rendered
    // one — see spacingBody. It is the gap the content band starts below, so a gap
    // that read the Bullets trim would let that trim resize the band its own points
    // are fitted into. Defaults to the rendered size, so every existing caller (and
    // every deck at trim 1) is unchanged.
    content: Math.round(refBody * 1.75),
    paragraph: t.body.lead,
  };
}

/**
 * The air on EACH SIDE of the accent rule — the bar CENTRED in the gap it divides.
 *
 * A horizontal bar is not a line of type: type is read off its baseline and can sit
 * closer to what is above it than to what is below, but a 4px graphic mark in a
 * vertical stack is read off its own two edges, and unequal air reads unambiguously
 * as glued to the nearer block. The header spent {@link TierGaps.rule} above the bar
 * and `nextGap` below it — 14 and 25 on the reference scale — so the bar sat hard
 * against its headline with nearly twice as much air beneath it.
 *
 * This is a pure REDISTRIBUTION of that same spend: `air + RULE_H + air` is the band
 * the two gaps already occupied, so the header's depth, the subhead's position and
 * the content band's top are all unchanged — the bar simply moves to the middle of
 * its own gap. That is the whole property that makes the fix safe to apply to all
 * fifteen layouts at once.
 *
 * `nextGap` is whatever §3 puts under the header block: {@link TierGaps.header} when
 * a subhead follows (one block, tight), {@link TierGaps.content} when the points do.
 */
export function ruleAir(gaps: TierGaps, nextGap: number): number {
  return Math.round((gaps.rule + nextGap) / 2);
}

// Chrome → copy ──────────────────────────────────────────────────────────────
//
// The gap between a graphic that LABELS text and the text itself — an icon over
// a card's caption, a step badge over its sentence, a figure over its unit line.
// It is the smallest gap on a slide and the one that goes wrong most often, for
// two reasons that compound:
//
//   1. It is measured to the wrong edge. `fillText` takes a BASELINE, but what
//      the eye measures is the gap above the LETTERS — so "text one font size
//      below the icon" leaves a visible gap of only a QUARTER of the type size,
//      because the other three quarters are the ascent. Every layout that did
//      this inline got it wrong in the same direction: ~4px of air under a 48px
//      pictogram, which reads as the caption being glued to it.
//   2. It is typed as an absolute. A 20px gap is generous under a 24px dot and
//      cramped under a 72px pictogram, because the eye reads a gap RELATIVE to
//      the mass it separates — not in pixels.
//
// So the rule is stated optically and relative to the chrome: half the chrome's
// own size, floored by the copy's inter-line gap (below that the graphic reads as
// another line of the paragraph rather than as its label), and expressible as a
// MINIMUM so a container that pads more generously than this is still compliant.
//
// Callers convert to a baseline exactly once, at the draw, via the renderer's
// `baselineFor` — which is what {@link ASCENT_EM} is here for.

/** Share of the type size sitting ABOVE the baseline. ~0.75em is a fair mean for
 *  the sans/serif stacks in use, and the figure the renderer's baseline maths and
 *  the audit's text bands both model a line with — so it is defined once. */
export const ASCENT_EM = 0.75;

/**
 * The baseline for a line of `fontPx` type whose CAP HEIGHT sits flush on `top`.
 *
 * THE reason "flush to the frame" is not `y = safe.y`. `fillText` takes a
 * BASELINE, so drawing a title at the frame's top edge hangs three quarters of
 * the type ABOVE the frame — and the layouts that (correctly) refused to do that
 * compensated by typing a y that looked right, which is how every one of them
 * ended up 74–283px below the edge with no rule connecting the number to the
 * frame. Convert once, here, and "flush" becomes arithmetic instead of taste.
 *
 * The inverse of the same identity: {@link capTop}.
 */
export function flushBaseline(top: number, fontPx: number): number {
  return top + fontPx * ASCENT_EM;
}

/** Where the LETTERS of a line drawn at `baseline` actually start — the edge the
 *  eye measures a margin to. The inverse of {@link flushBaseline}. */
export function capTop(baseline: number, fontPx: number): number {
  return baseline - fontPx * ASCENT_EM;
}

/**
 * The optical bottom of a text block: `lines` lines led at `lineHeight` from a
 * first baseline of `baseline`, including the last line's descender.
 *
 * Stated once because every layout that stacks a subhead under a title needs it,
 * and each one that inlined it picked a different approximation.
 */
export function blockBottom(baseline: number, fontPx: number, lines = 1, lineHeight = fontPx): number {
  return baseline + Math.max(0, lines - 1) * lineHeight + fontPx * (1 - ASCENT_EM);
}

/** Top of a block `h` tall centred in `box` — §5's other anchor. Never negative:
 *  a block taller than the frame starts at the frame's edge and overflows
 *  downward, which is visible, rather than upward past the top, which is not. */
export function centreTop(box: Box, h: number): number {
  return box.y + Math.max(0, box.h - h) / 2;
}

/** Share of the chrome's own size that must clear it before the copy starts. */
export const CHROME_GAP_RATIO = 0.5;

/**
 * The air a HAND-PLACED graphic keeps from the copy it has been dragged beside — the
 * OPTICAL FLOOR, and deliberately the tightest gap in the ruleset.
 *
 * Every other gap here answers "how much air does this relationship need?". This one
 * answers a different question: "how little can the system insist on?" — because the
 * relationship has already been decided by the user's own hand. §1's `elementPad`
 * (51px on this stage) is the minimum between NON-GROUPED elements, and a mark
 * someone has dragged up against the title is the opposite of ungrouped: it is a
 * lockup they are composing by eye. Holding it 51px away means they can never place
 * it where they are trying to place it, and the system is overruling a decision it
 * was not asked about.
 *
 * So the floor is the smallest gap at which the graphic still reads as separate from
 * the type rather than as part of it: the copy's own inter-line gap. Below that the
 * mark reads as another line of the block. It scales with the type it clears — 20px
 * under a 44px title, more under a bigger one — so it is a rule and not a number.
 */
export function lockupGap(copyFontPx: number): number {
  return Math.max(1, Math.round(copyFontPx * (LEADING.l3 - 1)));
}

/**
 * Minimum optical gap between chrome `chromeSize` tall and the copy it labels —
 * from the chrome's bottom EDGE to the copy's CAP HEIGHT, not to its baseline.
 *
 * `max` caps it for a caller whose container cannot spare more (a dense card):
 * the pair must still read as one group inside its padding, so a gap wider than
 * the padding that holds them would break the group it is spacing.
 */
export function chromeToCopyGap(chromeSize: number, copyFontPx: number, max = Infinity): number {
  const byChrome = chromeSize * CHROME_GAP_RATIO;
  const byCopy = copyFontPx * (LEADING.l3 - 1);
  return Math.round(Math.min(Math.max(byChrome, byCopy), max));
}

/**
 * The air a BRAND MARK keeps from the composition it stands over — as above, so below.
 *
 * ── WHY THE MARK WAS BOTH TOO CLOSE AND TOO FAR, AT ONCE ────────────────────
 *
 * It was a CONSTANT, and worse, two different constants depending on how the mark got
 * where it is. A mark on a named anchor cleared §1's `elementPad` — 51px on this stage,
 * the minimum between two UNRELATED elements — and a mark the user had dragged cleared
 * {@link lockupGap}, 20px, the optical floor. Neither one reads the mark. Measured
 * across half-size to triple-size marks the anchored gap was 51px at every single size
 * and the dragged gap 20px at every single size, which is exactly the reported
 * "either it's too close or too far from the text elements": 51px under a 24px mark is
 * a hole, 20px under a 92px mark is a collision, and the same number produced both.
 *
 * The eye does not read a gap in pixels. It reads it against the MASS the gap
 * separates, which is the rule {@link chromeToCopyGap} already states for a pictogram
 * over its caption — a brand mark over a title is the same relationship, and there was
 * no reason for it to have its own arithmetic. So:
 *
 *   • half the mark's own height, so the air grows with the mark; and
 *   • never tighter than the header's own gap, so a small mark sits in the SAME
 *     rhythm as the type it leads — "it should be the same distance as the space
 *     between text", which is the composition reading as one stack rather than as a
 *     logo with a slide underneath it.
 *
 * On the reference scale that is 25px under a 48px mark (the title→headline gap, to
 * the pixel) and 46px under a 92px one. It is also strictly LESS than the old 51px for
 * any mark up to ~102px tall, which is the other half of the complaint: the band the
 * mark reserves is what pushes the composition down, and a composition pushed down is
 * a composition whose points shrink to fit what is left.
 *
 * One rule for both placements. A dragged mark is still the tightest thing on the
 * slide relative to its size — the user's own hand placed it — but "tight" now means
 * proportional rather than 20px under anything.
 */
export function markAir(markH: number, tiers: TierScale = TIERS, gaps: TierGaps = tierGaps(tiers)): number {
  return Math.max(gaps.header, chromeToCopyGap(markH, tiers.title.px));
}

// Line length ────────────────────────────────────────────────────────────────
//
// 60–75 characters per line is the readability band the ruleset sets, and on a
// 1280 stage it is the rule that bites hardest: the safe zone is 1075px wide and
// 22px body copy runs ~94 characters across it. The fix is not a smaller font —
// it is a NARROWER container, which is why this returns a width.

export const CPL = { min: 60, max: 75 } as const;

/** Mean glyph advance as a fraction of font size for the deck's sans/serif
 *  stacks. Only used when no real measurer is available; every caller that has a
 *  canvas should pass one, and the audit's own numbers come from real metrics. */
export const AVG_CHAR_EM = 0.52;

/** Width that holds `cpl` characters at `fontPx`. Pass `measure` (a real
 *  ctx.measureText) for true metrics; without it the 0.52em mean is used. */
export function lineWidthFor(fontPx: number, cpl: number = CPL.max, measure?: (s: string) => number): number {
  if (!measure) return fontPx * AVG_CHAR_EM * cpl;
  // A representative mixed-case sample rather than 'M' × n (which would measure
  // the widest glyph in the font and produce a uselessly narrow column) or 'x' × n
  // (the narrowest, and a column that overruns).
  const sample = 'the quick brown fox jumps over a lazy dog and ';
  const per = measure(sample) / sample.length;
  return per * cpl;
}

/** Narrow `w` until a line of `fontPx` copy holds at most CPL.max characters.
 *  Never widens: the safe zone still bounds everything. */
export function capLineWidth(w: number, fontPx: number, measure?: (s: string) => number): number {
  return Math.min(w, lineWidthFor(fontPx, CPL.max, measure));
}

/** How many characters actually fit one line of `fontPx` in `w`. */
export function charsPerLine(w: number, fontPx: number, measure?: (s: string) => number): number {
  const per = lineWidthFor(fontPx, 1, measure);
  return per > 0 ? Math.floor(w / per) : 0;
}

/** Pixel size out of a CSS font shorthand ("700 58px Inter, sans-serif").
 *  Lives here because the line-length rule is stated in ems, so anything
 *  applying it to a canvas has to get back to the size the context is set to. */
export function fontSizeOf(font: string): number {
  return Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
}

// ── §4 Multi-column & grid alignment ─────────────────────────────────────────

/** Inset a box by a uniform pad, or by per-side pads. Negative results are
 *  clamped to zero width/height rather than inverting the box. */
export function inset(box: Box, pad: number | { top?: number; right?: number; bottom?: number; left?: number }): Box {
  const p = typeof pad === 'number' ? { top: pad, right: pad, bottom: pad, left: pad } : pad;
  const top = p.top ?? 0;
  const right = p.right ?? 0;
  const bottom = p.bottom ?? 0;
  const left = p.left ?? 0;
  return {
    x: box.x + left,
    y: box.y + top,
    w: Math.max(0, box.w - left - right),
    h: Math.max(0, box.h - top - bottom),
  };
}

/** The content box inside a card — §4's uniform ≥24px internal padding. */
export function cardContent(card: Box, pad: number = CARD_PAD): Box {
  return inset(card, Math.max(CARD_PAD, pad));
}

/** Split a box into `n` equal columns separated by `g` (≥5% of canvas width).
 *  Equal columns, one gutter — the two properties that make a split read as a
 *  grid rather than as two boxes that happen to be side by side. */
export function columnsOf(box: Box, n: number, g: number = gutter()): Box[] {
  const count = Math.max(1, Math.floor(n));
  const gap = count > 1 ? Math.max(0, g) : 0;
  const w = (box.w - gap * (count - 1)) / count;
  return Array.from({ length: count }, (_, i) => ({ x: box.x + i * (w + gap), y: box.y, w, h: box.h }));
}

/** Split a box into `n` equal rows separated by `g`. */
export function rowsOf(box: Box, n: number, g: number = GRID_GAP): Box[] {
  const count = Math.max(1, Math.floor(n));
  const gap = count > 1 ? Math.max(0, g) : 0;
  const h = (box.h - gap * (count - 1)) / count;
  return Array.from({ length: count }, (_, i) => ({ x: box.x, y: box.y + i * (h + gap), w: box.w, h }));
}

/** The hard vertical axis every left-aligned block in a composition shares. Held
 *  as a function so a layout can never "nearly" align — it either passes the
 *  frame's axis through or it is off it, and the audit can tell. */
export function leftAxis(safe: Box = SAFE): number {
  return safe.x;
}

// ── §5 Layout execution constraints ──────────────────────────────────────────

/** Do two boxes share area? `tol` forgives sub-pixel abutment (two cells whose
 *  edges touch are adjacent, not overlapping). */
export function intersects(a: Box, b: Box, tol = 0.5): boolean {
  return (
    Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > tol &&
    Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > tol
  );
}

/** How far `inner` breaches each side of `outer`. All zeroes = compliant. */
export function overflow(outer: Box, inner: Box): { left: number; right: number; top: number; bottom: number } {
  return {
    left: Math.max(0, outer.x - inner.x),
    right: Math.max(0, inner.x + inner.w - (outer.x + outer.w)),
    top: Math.max(0, outer.y - inner.y),
    bottom: Math.max(0, inner.y + inner.h - (outer.y + outer.h)),
  };
}

/** Is `inner` entirely within `outer`? `tol` absorbs the ~0.5px slop of glyph
 *  metrics; a real breach is orders of magnitude bigger. */
export function contains(outer: Box, inner: Box, tol = 0.75): boolean {
  const o = overflow(outer, inner);
  return o.left <= tol && o.right <= tol && o.top <= tol && o.bottom <= tol;
}

/** Push a box back inside `outer`, shrinking it only if it is genuinely bigger.
 *
 *  The exact-fit case is short-circuited rather than computed: `outer.x + outer.w
 *  − w` with `w === outer.w` is algebraically `outer.x` but not in binary
 *  floating point (102.4 + 515.2 − 515.2 = 102.39999999999998), and a box that
 *  exactly fills the frame must land ON the frame, not a quarter-ulp inside it. */
export function clampToSafe(inner: Box, outer: Box = SAFE): Box {
  const w = Math.min(inner.w, outer.w);
  const h = Math.min(inner.h, outer.h);
  return {
    w,
    h,
    x: w >= outer.w ? outer.x : Math.min(Math.max(inner.x, outer.x), outer.x + outer.w - w),
    y: h >= outer.h ? outer.y : Math.min(Math.max(inner.y, outer.y), outer.y + outer.h - h),
  };
}

// Widows ─────────────────────────────────────────────────────────────────────
//
// A single word alone on the last line is the most common way a slide looks
// unfinished, and it is invisible until real font metrics wrap the real string —
// which is exactly why it survives review and ships. The ruleset's two remedies
// are "adjust the container width" and "rephrase"; rephrasing is the author's
// call, so this implements the mechanical half of the first: pull a word down,
// and failing that narrow the measure a few percent and re-wrap.

/** Word-wrap identical to the renderer's, kept here so the widow logic is
 *  testable without a canvas. Never drops a word: an unbreakably long one gets
 *  its own overflowing line. */
export function wrap(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines: string[] = [];
  let line = words[0];
  for (let i = 1; i < words.length; i++) {
    const candidate = `${line} ${words[i]}`;
    if (measure(candidate) <= maxWidth) line = candidate;
    else {
      lines.push(line);
      line = words[i];
    }
  }
  lines.push(line);
  return lines;
}

/** Is the last line a lone word after a line that had more? */
export function hasWidow(lines: string[]): boolean {
  if (lines.length < 2) return false;
  const last = lines[lines.length - 1].trim().split(/\s+/).filter(Boolean);
  return last.length === 1;
}

/**
 * Move one word down onto a widowed last line, if it still fits.
 *
 * Requires the previous line to hold at least two words: taking the only word
 * off the line above just moves the problem up, and a one-word line in the
 * MIDDLE of a paragraph is a different (and worse) defect than one at the end.
 * Returns the input untouched when the fix cannot be made — the caller then
 * tries {@link balancedWrap}'s narrower measure.
 */
export function pullWordDown(lines: string[], maxWidth: number, measure: (s: string) => number): string[] {
  if (!hasWidow(lines)) return lines;
  const prevIdx = lines.length - 2;
  const prev = lines[prevIdx].trim().split(/\s+/).filter(Boolean);
  if (prev.length < 2) return lines;
  const moved = prev[prev.length - 1];
  const nextLast = `${moved} ${lines[lines.length - 1].trim()}`;
  if (measure(nextLast) > maxWidth) return lines;
  const out = [...lines];
  out[prevIdx] = prev.slice(0, -1).join(' ');
  out[out.length - 1] = nextLast;
  return out;
}

/** How far the measure may be narrowed to break a stubborn widow. Beyond ~12%
 *  the column stops matching its neighbours and the cure is worse. */
export const WIDOW_NARROW_MAX = 0.12;

/**
 * Wrap `text` with no straggler on the last line, and no line over the measure.
 *
 * Order of remedies, cheapest first: wrap normally → pull a word down → narrow
 * the measure in 2% steps and re-wrap. If none of them clears the widow (a
 * two-word string that will not fit one line), the plain wrap is returned: the
 * ruleset's remaining remedy is to rephrase, which is not this function's to do.
 *
 * `width` in the result is what the caller should actually lay the block out in —
 * using it is what makes "adjust container width" real rather than advisory.
 */
export function balancedWrap(
  text: string,
  maxWidth: number,
  measure: (s: string) => number,
  maxLines = Infinity,
): { lines: string[]; width: number } {
  const first = wrap(text, maxWidth, measure);
  // A block that is about to be elided has no last line to widow — the "…" is
  // the visible end, and narrowing it would only elide more.
  if (!hasWidow(first) || first.length > maxLines) return { lines: first, width: maxWidth };

  const pulled = pullWordDown(first, maxWidth, measure);
  if (!hasWidow(pulled)) return { lines: pulled, width: maxWidth };

  for (let step = 0.02; step <= WIDOW_NARROW_MAX + 1e-9; step += 0.02) {
    const w = maxWidth * (1 - step);
    const lines = wrap(text, w, measure);
    // Narrowing must not COST a line — trading a widow for an extra row usually
    // overflows the container the block was fitted to.
    if (lines.length > first.length || lines.length > maxLines) continue;
    if (!hasWidow(lines)) return { lines, width: w };
    const p = pullWordDown(lines, w, measure);
    if (!hasWidow(p)) return { lines: p, width: w };
  }
  return { lines: first, width: maxWidth };
}

// Per-tier alignment ─────────────────────────────────────────────────────────
//
// Alignment used to belong to the LAYOUT: one value for the whole header, picked by
// the arrangement (minimal-hero left, big-stat centred), applied to all three tiers
// together. That is the right DEFAULT — a centred lockup wants its title and its
// headline on the same axis — and the wrong ceiling, for the same reason the fixed
// tiers replaced fourteen private type scales: the author could not choose. A centred
// title over a left-aligned body is a standard editorial move and there was no way to
// ask for it.
//
// So alignment resolves like every other design value: the tier's own setting wins,
// else the deck's, else the layout's. `right` exists because the ruleset's one hard
// axis (§4's left rail) is about a composition's SPINE, not about every line in it —
// a right-aligned subhead against a right-aligned mark is a deliberate lockup, and
// nothing downstream cares which edge a block is measured from.

export type TierAlign = 'left' | 'center' | 'right';

/**
 * Alignment per text tier. Absent means "follow the layout", which is what every deck
 * built before this did — so an old deck loads unchanged.
 *
 * ── THE POINTS TIER, AND WHAT HAPPENS TO ITS MARKER ─────────────────────────
 *
 * The three header tiers are pure type: a block, a measure, an axis, and moving the
 * axis is the whole change. A point is type PLUS chrome — a dot, an ordinal, a step
 * badge, a pictogram — so aligning it asks a question the header tiers never do, and
 * it has to be answered rather than left to fall out of the arithmetic:
 *
 *   left   the marker leads, as it always has.
 *   right  the row MIRRORS: text right-aligned, marker on the right of it. A marker
 *          is a reading cue, so it belongs on the edge the eye starts from.
 *   centre the marker is DROPPED. It is a hanging indent, and centred text has
 *          nothing for it to hang from — a dot floating beside the middle of a
 *          centred line reads as a mistake, not as a bullet. This is exactly what
 *          the layouts that centre by nature (icon-row's captions, a quote's strip)
 *          already do, so it is the deck's own convention rather than a new one.
 */
export type TierAlignment = Partial<Record<'title' | 'headline' | 'subhead' | 'body', TierAlign>>;

export const TIER_ALIGNS: readonly TierAlign[] = ['left', 'center', 'right'] as const;

/** Human labels, so the editor's control and any audit message use one vocabulary. */
export const TIER_ALIGN_LABEL: Record<TierAlign, string> = {
  left: 'Left',
  center: 'Centre',
  right: 'Right',
};

/**
 * Where a line drawn with `align` inside `box` should be anchored, and the
 * `textAlign` to set — the two must agree or the block lands a full measure away.
 *
 * One function because they are one decision. Every place that used
 * `centred ? x + w / 2 : x` had to be found and changed to add a third case; now
 * there is nothing to find.
 */
export function alignAnchor(box: { x: number; w: number }, align: TierAlign): number {
  if (align === 'center') return box.x + box.w / 2;
  if (align === 'right') return box.x + box.w;
  return box.x;
}

// Anchoring ──────────────────────────────────────────────────────────────────

export type Anchor = 'top-left' | 'center';

/** §2's cap on L1: 8–10 words, and never more than two lines. */
export const TITLE_MAX_WORDS = 10;
export const TITLE_MAX_LINES = 2;

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * A "dedicated single-phrase title slide" — the one composition the ruleset lets
 * centre both ways. Everything else anchors top-left, because a centred block
 * that isn't the whole slide leaves the eye no axis to return to.
 *
 * The test is that the slide IS a phrase: a short title, and nothing else with
 * body weight competing for the frame.
 */
export function isTitleSlide(content: { title?: string; headline?: string; bullets?: string[] }): boolean {
  const title = (content.title ?? '').trim();
  if (!title) return false;
  const points = (content.bullets ?? []).filter((b) => b.trim());
  if (points.length) return false;
  return wordCount(title) <= TITLE_MAX_WORDS;
}

export function anchorFor(content: { title?: string; headline?: string; bullets?: string[] }): Anchor {
  return isTitleSlide(content) ? 'center' : 'top-left';
}

// ── The composed frame ───────────────────────────────────────────────────────
//
// §4 asks for title, subtitle and body to be EXPLICIT layout containers rather
// than three independently-placed strings, so their spacing scales together.
// This is that container: give it the canvas and how many lines each block runs
// to, and it returns boxes that already satisfy §1 (inside the safe zone), §3
// (both gaps, and a body capped to 75 characters) and §4 (one hard left axis).
//
// A layout that composes through this cannot place a block that breaches the
// frame — which is the difference between a rule and a habit.

export interface SlideFrame {
  safe: Box;
  scale: TypeScale;
  /** Title block (L1). */
  title: Box;
  /** Subtitle block (L2). Zero-height when the slide has no subtitle. */
  subtitle: Box;
  /** Everything below the header — the body/content area (L3). */
  body: Box;
  /** The gaps actually applied, exposed so a layout can reuse them internally. */
  gaps: { header: number; body: number; paragraph: number };
  anchor: Anchor;
}

export function composeFrame(opts: {
  canvas?: { width: number; height: number };
  safe?: Box;
  /** Title size. Defaults to 4.2% of canvas width. */
  l1?: number;
  /** Lines the title will actually run to (measure it, then compose). 1–2. */
  titleLines?: number;
  subtitleLines?: number;
  hasSubtitle?: boolean;
  anchor?: Anchor;
  /** Real text measurer, so the body width cap uses true metrics. */
  measure?: (s: string) => number;
} = {}): SlideFrame {
  const canvas = opts.canvas ?? CANVAS;
  const safe = opts.safe ?? safeArea(canvas.width, canvas.height);
  const scale = typeScale(opts.l1 ?? titleSize(canvas.width));
  const titleLines = Math.min(TITLE_MAX_LINES, Math.max(1, Math.round(opts.titleLines ?? 1)));
  const hasSubtitle = opts.hasSubtitle ?? true;
  const subtitleLines = hasSubtitle ? Math.max(1, Math.round(opts.subtitleLines ?? 1)) : 0;

  const gaps = {
    header: headerGap(scale),
    body: headerToBodyGap(scale),
    paragraph: paragraphGap(scale),
  };

  const titleH = titleLines * scale.lead1;
  const subtitleH = subtitleLines * scale.lead2;

  const title: Box = { x: safe.x, y: safe.y, w: safe.w, h: titleH };
  const subtitle: Box = {
    x: safe.x,
    y: safe.y + titleH + (hasSubtitle ? gaps.header : 0),
    w: safe.w,
    h: subtitleH,
  };
  const headerBottom = subtitle.y + subtitleH;
  const body: Box = {
    x: safe.x,
    y: headerBottom + gaps.body,
    // The body is the one block the safe zone does NOT fully define: §3's line
    // length wins where it is narrower, and the block stays on the left axis
    // rather than centring in the leftover space.
    w: capLineWidth(safe.w, scale.l3, opts.measure),
    h: Math.max(0, safe.y + safe.h - (headerBottom + gaps.body)),
  };

  return { safe, scale, title, subtitle, body, gaps, anchor: opts.anchor ?? 'top-left' };
}

// ── Percentage geometry ──────────────────────────────────────────────────────
//
// The ruleset asks that layout be expressed in percentages rather than arbitrary
// absolutes — so it survives a change of canvas. The renderer works in stage
// pixels (canvas2d has no other unit), so the percentages are produced HERE, for
// the two consumers that genuinely need them: the design-check UI, which quotes
// a breach in the same units the rules are written in, and the slide-writing
// prompt, which is told to think in a percentage grid.

export interface PercentBox {
  left: string;
  top: string;
  width: string;
  height: string;
}

export function toPercent(box: Box, canvas: { width: number; height: number } = CANVAS): PercentBox {
  const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
  return {
    left: pct(box.x / canvas.width),
    top: pct(box.y / canvas.height),
    width: pct(box.w / canvas.width),
    height: pct(box.h / canvas.height),
  };
}

// ── Content capacity ─────────────────────────────────────────────────────────
//
// The last half of the ruleset is about what may be WRITTEN, and it exists
// because the alternative to a character cap is a font size that shrinks until
// the slide is compliant and unreadable. The caps below are DERIVED from the
// geometry above rather than picked — change the margin or the type scale and
// they move with it, which is the only way a limit stays true.

export interface ContentCaps {
  /** Words in a title (§2). */
  titleWords: number;
  /** Characters a title can hold in its two lines at L1. */
  titleChars: number;
  /** Characters a subtitle can hold in two lines at L2 — the HEADLINE tier. */
  subtitleChars: number;
  /** Characters the SUBHEAD tier can hold in the two lines it is allowed. */
  subheadChars: number;
  /** Characters per line of body copy (§3's readability band). */
  bodyCharsPerLine: number;
  /** Characters in one body point, at the lines a point is allowed. */
  bodyChars: number;
  /** Lines one body point may run to before it stops being a point. */
  bodyLines: number;
}

export const BODY_MAX_LINES = 3;

/**
 * What may be written, derived from what the design can hold.
 *
 * The two body-band tiers are read off {@link TIERS} rather than off the frame's
 * four-level scale, because that scale's L3 is the SUBHEAD and the points are set
 * one notch below it. Measuring the points at the subhead's size would quietly
 * over-state how much a bullet holds — a cap that is wrong in the generous
 * direction, which is the worst kind.
 */
export function contentCaps(
  frame: SlideFrame = composeFrame(),
  measure?: (s: string) => number,
  tiers: TierScale = TIERS,
): ContentCaps {
  const { scale, title, subtitle, body } = frame;
  const titlePerLine = charsPerLine(title.w, scale.l1, measure);
  const subtitlePerLine = charsPerLine(subtitle.w, scale.l2, measure);
  const subheadPerLine = Math.min(CPL.max, charsPerLine(subtitle.w, tiers.subhead.px, measure));
  const bodyPerLine = Math.min(CPL.max, charsPerLine(body.w, tiers.body.px, measure));
  return {
    titleWords: TITLE_MAX_WORDS,
    titleChars: titlePerLine * TITLE_MAX_LINES,
    subtitleChars: subtitlePerLine * 2,
    subheadChars: subheadPerLine * TIER_MAX_LINES.subhead,
    bodyCharsPerLine: bodyPerLine,
    bodyChars: bodyPerLine * 2,
    bodyLines: BODY_MAX_LINES,
  };
}

/**
 * The ruleset, compressed for the slide-writing prompt.
 *
 * Deliberately tiny. This is concatenated into a ~4k-token window shared with
 * the user's document (see presentation.SYSTEM), so every word here is a word
 * the model does not get to read of the text it is summarising. It states the
 * limits the WRITER controls — length — and says nothing about geometry, which
 * the renderer owns and the model cannot influence anyway.
 */
export function writerRules(caps: ContentCaps = contentCaps()): string {
  // Compressed rather than merely short. Adding the third tier pushed this past the
  // budget its own test enforces, and the right response to that is fewer words per
  // rule — not a bigger budget, because the budget IS the user's document.
  return [
    `title: <=${caps.titleWords} words, <=${caps.titleChars} chars, 2 lines.`,
    `headline: one sentence, <=${caps.subtitleChars} chars.`,
    `subhead: 2nd context line or "", <=${caps.subheadChars}.`,
    `bullets: <=${caps.bodyChars} chars each (~${caps.bodyCharsPerLine}/line, 2 lines).`,
    'no one-word last line; rephrase.',
  ].join(' ');
}

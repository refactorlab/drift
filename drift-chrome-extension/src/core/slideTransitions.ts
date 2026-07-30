// WHICH entrance a slide gets, chosen from how long that slide is on screen.
//
// slideChoreography answers WHEN each piece appears. This answers WHAT MOTION
// the slide itself arrives with — the other half of "transitions, programmatic".
//
// THE PROBLEM WITH ONE TRANSITION PER DECK (what this replaces): `theme.transition`
// applied a single choice to every slide, so the deck was tuned for its average
// slide and wrong at both ends. A `rotate-flip` takes ~0.85s to settle; on a 1.5s
// heading card that is more than half the slide's life spent as an unreadable
// smear, and the viewer never sees the settled frame at all. The same flip on a
// 20-second slide is a pleasant beat. Meanwhile thirty identical slide-lefts in a
// row stop reading as motion and start reading as a tic.
//
// THE RULE, and it is the only one that really matters:
//
//     a transition may spend at most MAX_TRANSITION_SHARE of the slide's
//     on-screen time settling.
//
// Everything else here is preference layered on top of that budget. The budget
// always wins, because a transition that outlives its slide is not a style
// choice — it is a bug that happens to look intentional.
//
// WHY 'none' IS NEVER CHOSEN AUTOMATICALLY: it is a legitimate deck-wide look (a
// calm, corporate cut), but as an AUTO pick on one slide inside a moving deck it
// reads as a dropped frame rather than a decision. Auto's floor is the cheapest
// motion that still reads, not the absence of motion. The user can still pin
// 'none' explicitly, per-slide or deck-wide — this only governs the auto path.
//
// DETERMINISM IS A HARD REQUIREMENT, not a nicety: renderFrame(t) must draw the
// same pixels every call or the video export stops being reproducible and the
// preview stops matching it. So variety comes from the slide's INDEX, never from
// a random source.
//
// Pure + framework-free → unit-tested in isolation (slideTransitions.test.ts).

import type { RenderLayout, TransitionType } from './presentation';

/**
 * How long each transition takes to visually SETTLE, in seconds — measured as
 * the point where the spring's displacement stops being noticeable, not where
 * the maths reaches exactly 1.0 (which is asymptotic and never arrives).
 *
 * These are ordering-sensitive, not physics: what matters is that a full-stage
 * translate costs more of the viewer's attention than a 4% scale, so they are
 * ranked by how big a visual event each one is.
 */
export const TRANSITION_SETTLE: Record<TransitionType, number> = {
  none: 0,

  // Camera — cost scales with how far the frame travels. A 4% scale is nearly
  // free; a full stage-width translate is the most expensive thing here.
  'fade-zoom': 0.45,
  'push-left': 0.5, // a 35% translate, not a full one
  'slide-up': 0.6,
  'slide-left': 0.65,
  'zoom-in': 0.7,

  // Reveal — the slide never moves, so the eye has nothing to track and these
  // read fast. Cheaper than their visual drama suggests, which is what makes
  // them the useful middle of the budget.
  'wipe-right': 0.5,
  'blinds': 0.55, // eight edges moving at once — busier than one
  iris: 0.6, // travels furthest (centre to corner)

  // Paper — a squash through near-zero is the biggest event on the list: the
  // slide is illegible until it is most of the way open, so its whole settle
  // time is time the viewer cannot read.
  'card-flip': 0.7, // squashes over the first HALF, so it rests sooner
  'fold-down': 0.8,
  'page-turn': 0.85,
  'rotate-flip': 0.85,
};

/** The share of a slide's life a transition may spend settling. Past roughly a
 *  third, the viewer spends more time watching movement than reading content —
 *  which inverts what the slide is for. */
export const MAX_TRANSITION_SHARE = 0.3;

/** What auto falls back to when the slide can afford nothing else. The cheapest
 *  motion that still reads as intentional. */
export const AUTO_FLOOR: TransitionType = 'fade-zoom';

/**
 * The pool auto draws from, ordered CHEAPEST FIRST — an ordering the test suite
 * pins against TRANSITION_SETTLE, because it is load-bearing twice over:
 * `affordableTransitions` filters against the budget, and the degradation path
 * takes the LAST (richest) entry that fits.
 *
 * All three families are mixed in rather than kept in blocks, so index rotation
 * moves between camera / paper / reveal instead of marching through one family
 * and then the next — a deck where every consecutive slide flips looks broken in
 * a way that alternating does not.
 *
 * 'none' is absent by construction — see the header.
 */
const POOL: TransitionType[] = [
  'fade-zoom',
  'push-left',
  'wipe-right',
  'blinds',
  'slide-up',
  'iris',
  'slide-left',
  'zoom-in',
  'card-flip',
  'fold-down',
  'page-turn',
  'rotate-flip',
];

/**
 * Layout → the motion that reinforces what the layout MEANS. Not decoration:
 *   • process-flow reads left→right, so it enters left→right; any other
 *     direction fights the arrows the layout just drew.
 *   • comparison must not bias a side. A directional slide makes whichever card
 *     arrives first look like the answer, so both fade in together instead.
 *   • data-focus is one number in the middle of the stage — a push-in points at
 *     it, which is the entire job of that layout.
 *   • minimal-hero is a headline, and headlines rise.
 * feature-grid and split-columns are deliberately absent: they carry no inherent
 * direction, so they take the rotation and give the deck its variety.
 */
const LAYOUT_AFFINITY: Partial<Record<RenderLayout, TransitionType>> = {
  'process-flow': 'slide-left',
  comparison: 'fade-zoom',
  'data-focus': 'zoom-in',
  'minimal-hero': 'slide-up',
};

/** A slide nobody narrates is a chapter card, and a push-in announces a chapter.
 *  Ranked ABOVE layout affinity because "this is a new section" is a stronger
 *  signal about what the slide is for than the arrangement of its text. */
const TITLE_CARD_PREFERENCE: TransitionType = 'zoom-in';

/** What auto needs to know about a slide. All optional but `layout`, so an
 *  untimed slide (a Design Studio thumbnail, a deck mid-build) still resolves. */
export interface TransitionContext {
  /** Any layout the renderer can draw — a preset or the user-composed one. A
   *  custom arrangement has no inherent direction (its author chose the
   *  composition, so we cannot infer what the motion should reinforce), so it
   *  simply falls through to the index rotation. */
  layout: RenderLayout;
  /** Seconds on screen. Undefined means "not timed yet" — see `affordable`. */
  duration?: number;
  index?: number;
  /** False for a slide no transcript segment landed in. */
  narrated?: boolean;
}

/**
 * The transitions a slide of this length can afford, cheapest first.
 *
 * An UNDEFINED duration returns the whole pool rather than the floor. That is a
 * deliberate asymmetry: unknown is not the same as short, and clamping an
 * untimed slide to the floor would make the Design Studio's preview show a
 * gentler transition than the finished deck actually uses — the preview would
 * lie about the export, which is the one thing this codebase's rendering model
 * exists to prevent.
 *
 * Never returns empty: a slide too short for anything still gets the floor,
 * because drawing no transition at all is not on the menu here.
 */
export function affordableTransitions(duration?: number): TransitionType[] {
  if (duration == null) return [...POOL];
  const budget = Math.max(0, duration) * MAX_TRANSITION_SHARE;
  const fits = POOL.filter((t) => TRANSITION_SETTLE[t] <= budget);
  return fits.length ? fits : [AUTO_FLOOR];
}

/**
 * Pick a slide's entrance.
 *
 * Preference order — first rule that produces an AFFORDABLE answer wins:
 *   1. it is a title card (no narration)  → push in
 *   2. its layout has an inherent motion  → use it
 *   3. otherwise                          → rotate by index, so neighbouring
 *                                           slides differ without randomness
 *
 * When a preference is priced out, we degrade to the RICHEST transition that
 * fits rather than to the floor — a 2-second slide that wanted a flip should
 * still get the most motion its budget allows, not the minimum.
 */
export function autoTransition(slide: TransitionContext): TransitionType {
  const fits = affordableTransitions(slide.duration);
  const afford = (t: TransitionType | undefined): TransitionType | null =>
    t && fits.includes(t) ? t : null;

  const preferred = slide.narrated === false ? TITLE_CARD_PREFERENCE : LAYOUT_AFFINITY[slide.layout];
  if (preferred) return afford(preferred) ?? fits[fits.length - 1];

  // Rotation. `index` is the slide's position, so the sequence is stable across
  // rebuilds and identical between the preview and the export.
  return fits[Math.abs(slide.index ?? 0) % fits.length];
}

/** True when this deck-level value means "decide per slide". Kept as a helper so
 *  the string literal lives in one place. */
export const AUTO_TRANSITION = 'auto';
export type TransitionSetting = TransitionType | typeof AUTO_TRANSITION;

/**
 * Resolve the deck-level setting for ONE slide. The single place the auto path
 * is entered, so a caller can never forget to handle 'auto' and end up passing
 * the literal string to the renderer as if it were a transition.
 */
export function resolveTransition(setting: TransitionSetting, slide: TransitionContext): TransitionType {
  return setting === AUTO_TRANSITION ? autoTransition(slide) : setting;
}

// Transitions, reveals and answer-feedback effects — as CSS.
//
// The deck's slideTransitions decides motion for a canvas it will later record
// frame by frame. This module decides motion for a live DOM, so it emits KEYFRAMES
// AND DURATIONS as text. That difference is not cosmetic; it changes one rule
// completely and adds two.
//
// ── WHAT DOES NOT TRANSFER: the time budget ─────────────────────────────────
// slideTransitions prices a transition against the slide's on-screen time
// (MAX_TRANSITION_SHARE) because a deck slide has a known lifespan — a 0.85s flip
// on a 1.5s card is most of that card spent unreadable. A quiz screen has NO
// duration: it lives until the learner acts. So there is nothing to take a share
// OF, and the budget is replaced by three hard rules:
//
//   1. CEILINGS. A screen transition may not exceed SCREEN_MAX_MS; a whole option
//      stagger may not exceed REVEAL_MAX_MS. Past that the author is making
//      somebody wait to answer a question, and delight has become friction.
//   2. NEVER BLOCK INPUT. Entrance animation is opacity/transform only. No
//      `pointer-events: none`, no disabled-until-settled. An option is answerable
//      on the first frame it exists, because a keyboard user may already be
//      tabbing.
//   3. ONE FLASH, EVER. WCAG 2.3.1 forbids more than three flashes a second, so
//      the answer-feedback pulse is a single ~0.7s event by construction and there
//      is deliberately no repeat-count to expose.
//
// ── WHY THE VOCABULARY IS DECLARED HERE AND NOT IMPORTED ────────────────────
// The names come from the deck on purpose — somebody who learned "slide-up" in the
// Design Studio should not meet a second dialect. But this module is part of the
// runtime that gets INLINED into an exported HTML file, and importing
// slideTransitions would drag its tables (and whatever they import) along for the
// ride. So the names are re-declared, and a test asserts every one of them exists
// in the deck's TRANSITION_SETTLE — the vocabularies cannot silently diverge.
//
// Pure: returns strings. Unit-tested by asserting the emitted CSS, which means
// motion is testable with no browser at all.

import type { SpringConfig } from './slideTheme';
import type { TransitionSetting } from './slideTransitions';
import type { FeedbackFx } from './quizCourse';

/** Screens the runtime can transition between. `'auto'` resolves per screen kind
 *  from this, not from an index — see `autoScreenTransition`. */
export type ScreenKind = 'cover' | 'video' | 'quiz' | 'unit-done' | 'results';

/** The transitions this runtime implements. A SUBSET of the deck's vocabulary:
 *  the paper-fold family (`page-turn`, `fold-down`, `rotate-flip`) is deliberately
 *  absent because it squashes content through near-zero, and a squashed radio
 *  group is unreadable at the moment somebody may be tabbing into it. */
export const QUIZ_TRANSITIONS = [
  'none',
  'fade-zoom',
  'slide-up',
  'slide-left',
  'push-left',
  'zoom-in',
  'wipe-right',
  'iris',
] as const;
export type QuizTransition = (typeof QUIZ_TRANSITIONS)[number];

/** Ceiling for a screen entrance. 450ms is about where a transition stops reading
 *  as "the page responded" and starts reading as "the page is loading". */
export const SCREEN_MAX_MS = 450;
/** Ceiling for the WHOLE option stagger — last option included. */
export const REVEAL_MAX_MS = 700;
/** The single feedback pulse. Matches the reference prototype's 0.72s. */
export const FEEDBACK_MS = 720;

/** Duration per transition, in ms, all inside SCREEN_MAX_MS. Ordered by how big a
 *  visual event each one is, the same ranking the deck uses. */
export const TRANSITION_MS: Record<QuizTransition, number> = {
  none: 0,
  'fade-zoom': 260,
  'wipe-right': 300,
  'slide-up': 320,
  'push-left': 340,
  iris: 360,
  'slide-left': 380,
  'zoom-in': 400,
};

/**
 * Which entrance each screen kind gets under `'auto'`.
 *
 * By KIND, not by index — and `video: 'none'` is the load-bearing entry. A moving
 * transition over the first frame of a video reads as a dropped frame or a
 * buffering stutter: the viewer cannot tell our animation from the player
 * misbehaving, so the honest choice is to not animate the player's arrival at all.
 *
 * The quiz gets `slide-up` because the content it replaces was below it in the
 * reading order; results get `zoom-in` because arriving somewhere is an event.
 */
export const AUTO_BY_SCREEN: Record<ScreenKind, QuizTransition> = {
  cover: 'fade-zoom',
  video: 'none',
  quiz: 'slide-up',
  'unit-done': 'fade-zoom',
  results: 'zoom-in',
};

/** Resolve a deck-style setting for one screen. The only place `'auto'` is
 *  entered, so no caller can pass the literal string on to the CSS. */
export function resolveScreenTransition(setting: TransitionSetting, screen: ScreenKind): QuizTransition {
  if (setting === 'auto') return AUTO_BY_SCREEN[screen];
  // A deck transition we do not implement (a paper fold) degrades to the nearest
  // camera move rather than to 'none' — the author asked for motion.
  return (QUIZ_TRANSITIONS as readonly string[]).includes(setting) ? (setting as QuizTransition) : 'fade-zoom';
}

// ── springs → beziers ────────────────────────────────────────────────────────

/**
 * A spring as a CSS timing function.
 *
 * CSS has no spring, and `linear()` interpolation is not universal enough to rely
 * on in an exported file that might open in an LMS's embedded browser. So the
 * spring's PERSONALITY is mapped onto a cubic-bezier: damping ratio decides how
 * much overshoot the curve carries, stiffness decides how hard it leaves the
 * start.
 *
 * This is an approximation and says so. It is the right trade because the
 * alternative — a JS-driven spring on every option of every question — costs a
 * rAF loop and main-thread work during the one interaction we most need to stay
 * responsive.
 */
export function springToBezier(spring: SpringConfig): string {
  const { stiffness, damping, mass } = spring;
  // Damping ratio ζ = c / (2·√(k·m)). ζ<1 underdamped (overshoots), ζ≥1 not.
  const zeta = damping / (2 * Math.sqrt(Math.max(1e-6, stiffness * mass)));
  // Overshoot: how far past 1 the curve's third control point reaches. Clamped so
  // a wild spring cannot throw an option off its own row.
  const overshoot = clamp(1 + (1 - clamp(zeta, 0.2, 1.4)) * 0.9, 1, 1.35);
  // A stiffer spring leaves the start faster → a smaller first x.
  const x1 = clamp(0.42 - stiffness / 1400, 0.12, 0.42);
  return `cubic-bezier(${round(x1)}, 0, ${round(clamp(1 - zeta * 0.4, 0.2, 0.9))}, ${round(overshoot)})`;
}

/** Spring → a duration in ms. A stiffer, heavier spring settles slower; the
 *  result is clamped into the screen budget so it can never break rule 1. */
export function springMs(spring: SpringConfig): number {
  const natural = 2 * Math.PI * Math.sqrt(Math.max(1e-6, spring.mass / Math.max(1e-6, spring.stiffness)));
  return Math.round(clamp(natural * 1000 * 0.55, 180, SCREEN_MAX_MS));
}

// ── stagger ──────────────────────────────────────────────────────────────────

export interface StaggerPlan {
  /** Delay before the FIRST option, ms. */
  lead: number;
  /** Delay added per subsequent option, ms. */
  step: number;
  /** The last option's total delay + its own duration. Always ≤ REVEAL_MAX_MS. */
  total: number;
  perItemMs: number;
}

/**
 * When each option arrives.
 *
 * `instant` is a real answer, not a degraded one — a form-like, calm quiz is a
 * legitimate look, and it is also what `prefers-reduced-motion` collapses to.
 *
 * The clamp is the interesting part: with 6 options and a 90ms step the last one
 * would land at 160+5×90+220 = 830ms, past REVEAL_MAX_MS. Rather than truncate the
 * list's animation (which would make the last options pop in inconsistently) the
 * step is COMPRESSED so the whole set still finishes inside the budget. Long lists
 * therefore animate faster, which is also what they should do.
 */
export function staggerPlan(reveal: 'stagger' | 'instant', staggerMs: number, count: number, itemMs = 220): StaggerPlan {
  if (reveal === 'instant' || count <= 1) return { lead: 0, step: 0, total: itemMs, perItemMs: itemMs };
  const lead = 60;
  const last = count - 1;
  const maxStep = Math.max(0, (REVEAL_MAX_MS - lead - itemMs) / Math.max(1, last));
  const step = Math.min(Math.max(0, staggerMs), maxStep);
  return { lead, step, total: Math.round(lead + step * last + itemMs), perItemMs: itemMs };
}

// ── CSS emission ─────────────────────────────────────────────────────────────

/**
 * The keyframes + the class that drives one screen entrance.
 *
 * `scoped` prefixes every selector so the same text is safe inside the extension's
 * side panel (where it must not leak into the studio's own styles) and inside a
 * standalone exported page.
 */
export function screenTransitionCss(t: QuizTransition, scope: string, easing: string): string {
  const ms = TRANSITION_MS[t];
  if (t === 'none' || ms === 0) return `${scope} .qz-screen { animation: none; }`;

  const name = `qz-in-${t}`;
  return [
    `@keyframes ${name} { ${KEYFRAME_BODY[t]} }`,
    `${scope} .qz-screen { animation: ${name} ${ms}ms ${easing} both; }`,
    // A reveal-family transition animates a clip-path, which creates a containing
    // block — so the screen must not also be the thing that scrolls, or the clip
    // freezes mid-scroll. Reveal families opt the screen out of scrolling and let
    // the option list own it (quizStyles pairs with this).
    isReveal(t) ? `${scope} .qz-screen { overflow: hidden; }` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function isReveal(t: QuizTransition): boolean {
  return t === 'wipe-right' || t === 'iris';
}

/** The `from`/`to` of each entrance. Kept as data so the test can assert the exact
 *  text, which is how motion stays testable without a browser. */
const KEYFRAME_BODY: Record<Exclude<QuizTransition, 'none'>, string> = {
  'fade-zoom': 'from { opacity: 0; transform: scale(0.96); } to { opacity: 1; transform: none; }',
  'slide-up': 'from { opacity: 0; transform: translateY(24px); } to { opacity: 1; transform: none; }',
  'slide-left': 'from { opacity: 0; transform: translateX(32px); } to { opacity: 1; transform: none; }',
  'push-left': 'from { opacity: 0; transform: translateX(18%); } to { opacity: 1; transform: none; }',
  'zoom-in': 'from { opacity: 0; transform: scale(0.9); } to { opacity: 1; transform: none; }',
  'wipe-right': 'from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); }',
  iris: 'from { clip-path: circle(0% at 50% 45%); } to { clip-path: circle(140% at 50% 45%); }',
};

/** The option-entrance keyframes + the per-item delay custom property hook. */
export function revealCss(plan: StaggerPlan, scope: string, easing: string): string {
  return [
    '@keyframes qz-option-in { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }',
    // `--i` is set per option by the runtime; the delay is computed in CSS so the
    // runtime writes one number per element instead of a full animation shorthand.
    `${scope} .qz-option {`,
    `  animation: qz-option-in ${plan.perItemMs}ms ${easing} both;`,
    `  animation-delay: calc(${plan.lead}ms + var(--i, 0) * ${plan.step}ms);`,
    '}',
    // RULE 2, in CSS: an entering option is fully interactive. Stated explicitly
    // because `pointer-events: none` during entrance is the obvious, wrong thing
    // to reach for and this is where somebody would reach for it.
    `${scope} .qz-option { pointer-events: auto; }`,
  ].join('\n');
}

/**
 * The answer-feedback effect.
 *
 * `flash` is a full-screen colour wash, `ring` is a glow on the panel, `shake` is
 * a lateral nudge. All are ONE shot of FEEDBACK_MS (rule 3) and all are killed
 * outright by reduced motion, because a colour wash is exactly what somebody with
 * vestibular sensitivity or photosensitivity asked not to receive.
 */
export function feedbackCss(fx: FeedbackFx, scope: string): string {
  if (fx === 'none') return '';
  const parts: string[] = [];

  if (fx === 'flash' || fx === 'flash+ring') {
    parts.push(
      // 14% → 36% → 56% → 0: two beats inside one event, which reads as emphasis
      // rather than as a strobe. Lifted from the reference prototype, which got
      // this right.
      '@keyframes qz-flash { 0% { opacity: 0; } 14% { opacity: 1; } 36% { opacity: .18; } 56% { opacity: .9; } 100% { opacity: 0; } }',
      `${scope} .qz-flash.on { animation: qz-flash ${FEEDBACK_MS}ms ease; }`,
    );
  }
  if (fx === 'ring' || fx === 'flash+ring') {
    parts.push(
      '@keyframes qz-ring-ok { 0%,100% { box-shadow: var(--qz-panel-shadow); } 30% { box-shadow: 0 0 0 4px var(--qz-success-ring), 0 0 70px var(--qz-success-glow); } 60% { box-shadow: 0 0 0 3px var(--qz-success-ring), 0 0 40px var(--qz-success-glow); } }',
      '@keyframes qz-ring-no { 0%,100% { box-shadow: var(--qz-panel-shadow); } 30% { box-shadow: 0 0 0 4px var(--qz-danger-ring), 0 0 70px var(--qz-danger-glow); } 60% { box-shadow: 0 0 0 3px var(--qz-danger-ring), 0 0 40px var(--qz-danger-glow); } }',
      `${scope} .qz-panel.pulse-ok { animation: qz-ring-ok ${FEEDBACK_MS}ms ease; }`,
      `${scope} .qz-panel.pulse-no { animation: qz-ring-no ${FEEDBACK_MS}ms ease; }`,
    );
  }
  if (fx === 'shake') {
    parts.push(
      '@keyframes qz-shake { 0%,100% { transform: none; } 15% { transform: translateX(-7px); } 35% { transform: translateX(6px); } 55% { transform: translateX(-4px); } 75% { transform: translateX(2px); } }',
      `${scope} .qz-panel.pulse-no { animation: qz-shake 420ms ease; }`,
    );
  }
  return parts.join('\n');
}

/**
 * The reduced-motion block.
 *
 * Emitted LAST so its specificity-equal rules win by order, and written to cover
 * `animation` and `transition` on everything under the scope rather than listing
 * the classes — a new animated element added later must be covered by default, not
 * by remembering to add it here.
 *
 * There is no author setting that can undo this. `motion.reduceMotion` ADDS the
 * same rules unconditionally; nothing removes them.
 */
export function reducedMotionCss(scope: string, always = false): string {
  const body = [
    `${scope} *, ${scope} *::before, ${scope} *::after {`,
    '  animation-duration: 1ms !important;',
    '  animation-iteration-count: 1 !important;',
    '  transition-duration: 1ms !important;',
    '  scroll-behavior: auto !important;',
    '}',
    // The flash is not slowed, it is REMOVED: a 1ms full-screen colour wash is
    // still a flash.
    `${scope} .qz-flash.on { animation: none !important; opacity: 0 !important; }`,
  ].join('\n');
  return always ? body : `@media (prefers-reduced-motion: reduce) {\n${body}\n}`;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

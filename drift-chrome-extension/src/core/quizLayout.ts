// A QUESTION IS A SLIDE: the layout vocabulary for one question, and the design
// system that keeps every arrangement legible.
//
// This module is the quiz's answer to slideDesignSystem + presentation's
// SLIDE_LAYOUTS, and it deliberately keeps three of the deck's principles and
// inverts one. Getting that inversion right is the whole reason this file exists
// rather than a `layout: string` field somewhere.
//
// ── KEPT: layout follows content SHAPE, not taste ───────────────────────────
// The deck asks the writer for a SHAPE ('steps', 'contrast') and maps it to
// layouts, because "is this a procedure or a comparison?" is a question about the
// text while "which of feature-grid or icon-row?" is a question about our
// renderer. A question's shape is even more objective: it falls out of how many
// options there are and how long they are. So `questionShape()` MEASURES, and
// `autoLayout()` maps. No guessing, no model, no randomness.
//
// ── KEPT: every layout earns its place ──────────────────────────────────────
// Six layouts, each covering a shape the others handle badly. A seventh that was
// "stack but centred" would give the picker more to scroll and the author more
// ways to be wrong.
//
// ── KEPT: nothing is ever clipped or dropped ────────────────────────────────
// The deck's bullet work landed on: content-size the container, shrink the type,
// grow the grid — never drop a point. Same rule here, and it matters MORE: a
// clipped slide is ugly, a clipped ANSWER is an unanswerable question. See
// `fitPlan()`.
//
// ── INVERTED: variety is a BUG here, not a feature ──────────────────────────
// The deck runs `diversifyLayouts` so thirty identical slides don't read as a tic.
// A quiz must do the OPPOSITE. The learner is being assessed: moving the answer
// targets between question 3 and question 4 makes them re-locate the click zone
// at the exact moment we are measuring their recall, and that cost lands on the
// slowest readers hardest. So `autoLayout` is a PURE function of one question's
// own shape — two questions with the same shape get the same layout on purpose,
// and there is deliberately no diversifier in this file to call.
//
// Pure + framework-free (no DOM, no CSS strings — that is quizStyles' job) so the
// decisions are unit-testable on their own.

import { optionTexts, type Question } from './quizCourse';

// ── the vocabulary ───────────────────────────────────────────────────────────

/** Arrangements the runtime knows how to draw. */
export const QUESTION_LAYOUTS = [
  /** Vertical full-width list. The workhorse, and the ONLY honest layout for
   *  sentence-length options — the reference prototype's arrangement. */
  'stack',
  /** Two-column card grid. Halves the vertical travel for terse options and reads
   *  as a set rather than a queue. */
  'grid',
  /** Two large panels side by side. True/false and this-or-that, where a vertical
   *  list makes the first option look like the default answer. */
  'duo',
  /** The prompt takes the upper stage at title tier with options in a compact row
   *  beneath. For one short, section-defining question that deserves the weight. */
  'hero',
  /** Prompt + media on one side, options on the other. Exists because a prompt
   *  carrying an image has nowhere to put it in any of the above. */
  'aside',
  /** Dense stack: smaller tier, tighter leading, no card chrome. For five or six
   *  options, where `stack` would push the last one below the fold. */
  'compact',
] as const;
export type QuestionLayout = (typeof QUESTION_LAYOUTS)[number];

/**
 * The author-composed arrangement — a seventh layout that is not a preset.
 *
 * DELIBERATELY OUTSIDE {@link QUESTION_LAYOUTS}, for the same reason the deck
 * keeps `custom` out of `SLIDE_LAYOUTS`: that list is the AUTO-PICKER's
 * vocabulary. Every entry has a shape it expresses and can be chosen for a
 * question nobody has looked at. A bespoke arrangement belongs to ONE question
 * because a person built it there, so nothing should ever assign it
 * automatically.
 */
export const CUSTOM_QUESTION_LAYOUT = 'custom';

/** What the runtime can draw: any preset, or the author's own. This is the type
 *  of every PINNED layout; `QuestionLayout` is what the auto-picker chooses from. */
export type RenderQuestionLayout = QuestionLayout | typeof CUSTOM_QUESTION_LAYOUT;

export const ALL_QUESTION_LAYOUTS: RenderQuestionLayout[] = [...QUESTION_LAYOUTS, CUSTOM_QUESTION_LAYOUT];

/** Human labels + one line of "when to use it", for the layout picker. Kept next
 *  to the definitions so a new layout cannot ship without an explanation. */
export const LAYOUT_INFO: Record<RenderQuestionLayout, { label: string; hint: string }> = {
  stack: { label: 'Stack', hint: 'Full-width list. The safe default, and the only good one for long answers.' },
  grid: { label: 'Grid', hint: 'Two columns of cards. Best for short answers — less to scan.' },
  duo: { label: 'Duo', hint: 'Two large panels. For true/false and either-or, where a list biases the first option.' },
  hero: { label: 'Hero', hint: 'Big prompt, compact answers. For one short question that carries a section.' },
  aside: { label: 'Aside', hint: 'Prompt and picture on one side, answers on the other.' },
  compact: { label: 'Compact', hint: 'Dense list. For five or six answers, or a long quiz.' },
  custom: { label: 'Custom', hint: 'Your own arrangement for this one question.' },
};

/** How an option is dressed. Orthogonal to layout: any style works in any
 *  arrangement, which is why it is a second axis and not more layouts. */
export const OPTION_STYLES = ['card', 'pill', 'plain', 'lettered'] as const;
export type OptionStyle = (typeof OPTION_STYLES)[number];

export const OPTION_STYLE_INFO: Record<OptionStyle, { label: string; hint: string }> = {
  card: { label: 'Card', hint: 'Bordered card with a letter badge. The reference look.' },
  pill: { label: 'Pill', hint: 'Rounded and compact. Good with Grid and Hero.' },
  plain: { label: 'Plain', hint: 'Text with a radio dot. Quietest, most form-like.' },
  lettered: { label: 'Lettered', hint: 'The letter badge does the work; minimal card.' },
};

// ── content shape: measured, never guessed ───────────────────────────────────

export const QUESTION_SHAPES = ['boolean', 'terse', 'phrase', 'sentence', 'many', 'media'] as const;
export type QuestionShape = (typeof QUESTION_SHAPES)[number];

/**
 * Thresholds in CHARACTERS, chosen from the shape of real content rather than
 * round numbers.
 *
 * `TERSE_MAX` (28) is a proper-noun answer — "Regina, Saskatchewan" is 20,
 * "Experience Specialist" is 21 — the class of answer that fits a grid cell on
 * one line at body tier.
 *
 * `PHRASE_MAX` (64) is a clause that still fits one line at full measure. Past
 * that an option wraps, and a wrapped option in a two-column grid produces cells
 * of unequal height, which reads as one answer being more important.
 *
 * The supplied Flamingo bank is mostly ABOVE 64 (its longest option is 178
 * characters), which is why `stack` is the default and not `grid`: the real
 * content decided that, not a preference.
 */
export const TERSE_MAX = 28;
export const PHRASE_MAX = 64;
/** Past this many options, `stack` pushes the last one off a laptop screen. */
export const MANY_FROM = 5;

export function questionShape(q: Question): QuestionShape {
  // Media wins: a prompt with a picture has to be arranged around the picture,
  // whatever its options look like.
  if (q.media) return 'media';
  if (q.kind === 'true-false') return 'boolean';
  const options = optionTexts(q);
  if (options.length >= MANY_FROM) return 'many';
  const longest = longestOption(options);
  if (options.length === 2 && longest <= PHRASE_MAX) return 'boolean';
  if (longest <= TERSE_MAX) return 'terse';
  if (longest <= PHRASE_MAX) return 'phrase';
  return 'sentence';
}

function longestOption(options: string[]): number {
  return options.reduce((n, o) => Math.max(n, o.trim().length), 0);
}

/**
 * Shape → the layout that expresses it.
 *
 * ONE layout per shape, not a pool. The deck maps a shape to several
 * interchangeable layouts precisely so the diversifier has somewhere to go; this
 * file has no diversifier (see the header), so a pool would be a menu nobody
 * reads from. The author can still pin any layout on any question — that is the
 * escape hatch, and it is explicit.
 */
export const SHAPE_LAYOUT: Record<QuestionShape, QuestionLayout> = {
  boolean: 'duo',
  terse: 'grid',
  phrase: 'stack',
  sentence: 'stack',
  many: 'compact',
  media: 'aside',
};

/**
 * The layout for one question: its pin, or the one its shape asks for.
 *
 * Deterministic and index-free. Two questions with the same shape resolve to the
 * same layout by construction, which is the point (header, "INVERTED").
 */
export function autoLayout(q: Question): QuestionLayout {
  return SHAPE_LAYOUT[questionShape(q)];
}

/**
 * The arrangement actually drawn, narrowest decision first:
 *   1. the question's own pin,
 *   2. the course's `layoutMode` pin,
 *   3. the shape's answer.
 *
 * A question's pin beats the course's on purpose: pinning the course is "make it
 * all look the same", and a question the author then deliberately re-pinned is a
 * later, more specific instruction.
 */
export function resolveQuestionLayout(
  q: Question,
  theme?: { layoutMode: 'auto' | RenderQuestionLayout },
): RenderQuestionLayout {
  if (q.layout) return q.layout;
  const mode = theme?.layoutMode ?? 'auto';
  return mode === 'auto' ? autoLayout(q) : mode;
}

/** Does this arrangement place options in columns? Drives the fit plan and the
 *  runtime's grid CSS. */
export function isColumnar(layout: RenderQuestionLayout): boolean {
  return layout === 'grid' || layout === 'duo' || layout === 'hero';
}

// ── the design system, expressed as ratios ───────────────────────────────────
//
// The deck composes onto a fixed 1280×720 canvas, so its design system does pixel
// arithmetic. A quiz runs at whatever size the viewport is — a side-panel preview
// at 380px and a projector at 2560px — so the SAME rules are expressed as ratios
// and clamps here, and quizStyles turns them into `clamp()` declarations. The
// numbers are lifted from slideDesignSystem deliberately: a course whose sections
// are presentations should not change typographic voice when the quiz starts.

/** 8% of the stage's WIDTH, spent equally on all four sides — the deck's rule,
 *  and for the deck's reason: a frame is a band of air, not a percentage per
 *  axis, so 8%-of-width vertically too or it stops reading as a frame. */
export const FRAME_RATIO = 0.08;

/** The panel never exceeds this, however wide the window gets. Past it the
 *  prompt's measure breaks (below) and the options become a long walk for the
 *  eye. The reference prototype uses 820px for exactly this reason. */
export const PANEL_MAX_PX = 880;

/** Prompt measure, in characters. 60–75ch is the readability band the deck's
 *  design system already enforces; a quiz prompt is read once, carefully, so it
 *  sits at the top of that band. */
export const PROMPT_MEASURE_CH = 72;
/** Options are scanned, not read, so they run slightly wider before wrapping. */
export const OPTION_MEASURE_CH = 80;

/**
 * Type tiers, as a fraction of the prompt (L1) size — the deck's TIER_RATIO
 * relationships, re-based on the prompt because a question has no title above it.
 */
export const QUIZ_TIER_RATIO = {
  /** the question prompt */
  prompt: 1,
  /** an option's text */
  option: 0.62,
  /** the eyebrow / counters / hints */
  meta: 0.46,
  /** the explanation and review copy */
  detail: 0.54,
} as const;
export type QuizTier = keyof typeof QUIZ_TIER_RATIO;

/** Legibility floors in px. Below these the type stops being readable on a phone,
 *  and every ratio and every author nudge yields to them — the deck's
 *  TIER_MIN_PX, one band tighter because this is read on a screen at arm's
 *  length rather than projected. */
export const QUIZ_TIER_MIN_PX: Record<QuizTier, number> = { prompt: 19, option: 15, meta: 12, detail: 13 };
/** Ceilings, so a 4K window does not produce a 90px question. */
export const QUIZ_TIER_MAX_PX: Record<QuizTier, number> = { prompt: 34, option: 21, meta: 15, detail: 18 };

/** Leading per tier. Options sit at 1.4: they are scanned in parallel, and tight
 *  leading makes a two-line option read as two options. */
export const QUIZ_TIER_LEADING: Record<QuizTier, number> = { prompt: 1.22, option: 1.4, meta: 1.35, detail: 1.5 };

/** Base prompt size as a fraction of the panel width, before clamping. Tuned so
 *  a full-width 880px panel lands at ~30px — the reference prototype's
 *  `clamp(21px, 2.6vw, 30px)`. */
export const PROMPT_WIDTH_RATIO = 0.0341;

export interface TierPx {
  min: number;
  ideal: number;
  max: number;
  leading: number;
}

/**
 * Resolve one tier to the three numbers a CSS `clamp()` needs.
 *
 * `scale` is the author's global type nudge (the deck's TypeSizing, collapsed to
 * one knob because a quiz has four tiers, not five, and per-tier trims here would
 * be a slider nobody could predict).
 */
export function tierPx(tier: QuizTier, scale = 1): TierPx {
  const s = Math.min(1.3, Math.max(0.7, scale));
  const idealAtMax = PANEL_MAX_PX * PROMPT_WIDTH_RATIO * QUIZ_TIER_RATIO[tier] * s;
  return {
    min: Math.round(QUIZ_TIER_MIN_PX[tier] * s * 10) / 10,
    ideal: Math.round(idealAtMax * 10) / 10,
    max: Math.round(QUIZ_TIER_MAX_PX[tier] * s * 10) / 10,
    leading: QUIZ_TIER_LEADING[tier],
  };
}

// ── the fit plan: how a layout absorbs more/longer options ───────────────────

export interface FitPlan {
  /** Columns the option list runs in. 1 = a stack. */
  columns: number;
  /** Multiplier applied to the option tier so a long list still fits without
   *  scrolling on a laptop. Never below `MIN_FIT_SCALE`. */
  optionScale: number;
  /** Gap between options, in px at the reference panel width. */
  gap: number;
  /** True when the list is expected to exceed the viewport and must scroll
   *  INSIDE its own container rather than pushing the footer off-screen. */
  scrolls: boolean;
}

/** The floor for `optionScale`. Past this, shrinking stops being a fit strategy
 *  and starts being an accessibility failure — so the list scrolls instead. */
export const MIN_FIT_SCALE = 0.86;

/**
 * How this many options, of this length, fit this layout — without dropping or
 * clipping anything.
 *
 * The escalation order is the deck's, and the order matters:
 *   1. use the columns the layout offers,
 *   2. tighten the gap,
 *   3. shrink the type — but only to MIN_FIT_SCALE,
 *   4. scroll the list inside its own box.
 *
 * Dropping an option is not on the list at any point. A slide that loses a bullet
 * is worse-looking; a question that loses an answer is broken.
 */
export function fitPlan(layout: RenderQuestionLayout, optionCount: number, longestChars: number): FitPlan {
  const n = Math.max(0, optionCount);

  // Columnar layouts collapse to one column when an option is too long to sit in
  // half the panel — an unequal-height grid reads as one answer mattering more.
  const wantsColumns = isColumnar(layout) && longestChars <= PHRASE_MAX;
  const columns = wantsColumns ? (layout === 'duo' ? 2 : Math.min(2, Math.max(1, Math.ceil(n / 2)))) : 1;

  const rows = Math.ceil(n / columns);
  const dense = layout === 'compact';

  let gap = dense ? 8 : 14;
  let optionScale = dense ? 0.94 : 1;

  // Rows past four start competing with the prompt and the footer for height.
  if (rows > 4) {
    gap = Math.max(6, gap - 2 * (rows - 4));
    optionScale = Math.max(MIN_FIT_SCALE, optionScale - 0.03 * (rows - 4));
  }

  return {
    columns,
    optionScale: Math.round(optionScale * 100) / 100,
    gap,
    // Six sentence-length options cannot fit any laptop viewport at a legible
    // size, so say so honestly and let the container scroll.
    scrolls: rows >= 6 || (rows >= 5 && longestChars > PHRASE_MAX),
  };
}

/** Convenience: the fit plan for a real question. */
export function fitPlanFor(q: Question, layout = resolveQuestionLayout(q)): FitPlan {
  const options = optionTexts(q);
  return fitPlan(layout, options.length, longestOption(options));
}

// ── widow control ────────────────────────────────────────────────────────────

/**
 * Bind the last two words of a prompt so it cannot end on an orphan.
 *
 * `text-wrap: pretty` handles this in newer engines and quizStyles asks for it,
 * but it is a hint, not a guarantee — and an exported course runs in whatever
 * browser the LMS opens. A non-breaking space is the belt to that suspenders, and
 * it costs one character.
 *
 * Only applied when there are ≥4 words: on "Where is Flamingo based?" binding the
 * last two would force an awkward early break instead of preventing a late one.
 */
export function bindWidow(text: string): string {
  const words = text.trim().split(/\s+/);
  if (words.length < 4) return text.trim();
  return `${words.slice(0, -1).join(' ')} ${words[words.length - 1]}`;
}

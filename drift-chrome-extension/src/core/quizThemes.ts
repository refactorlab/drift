// THE COURSE'S LOOK, as a catalogue of complete themes.
//
// ── WHY A WHOLE THEME AND NOT THREE COLOURS ─────────────────────────────────
//
// The deck's `THEME_PRESETS` are a background, an accent and a foreground, because a
// slide is a canvas composition whose art direction lives on a second axis
// (`VisualStyle`: texture, shape language, type pairing). A quiz is a DOM document with
// far fewer surfaces, and the things that actually distinguish one course's look from
// another's are not only its hue: the corner radius, the type, whether an answer is a
// card or a pill, and how loudly it reacts when you get one right. Splitting those
// across two pickers would multiply into combinations nobody previews and most of which
// are worse than either parent. So a preset here is the WHOLE look, and there is one
// axis.
//
// ── WHAT A PRESET MAY AND MAY NOT TOUCH ─────────────────────────────────────
//
// A preset owns the palette, the backdrop, the type, the shape and the motion feel. It
// does NOT touch the author's own content or their accessibility choices — the logo, a
// background photograph and its veil, `reduceMotion`, `typeScale` and `layoutMode` all
// survive a theme change untouched (see `applyQuizPreset`). Switching theme is meant to
// be a thing you can do freely and undo by switching back; a picker that silently
// deletes an uploaded logo is a picker nobody touches twice.
//
// ── THE CONTRAST FLOOR IS A TEST, NOT A GUIDELINE ───────────────────────────
//
// Every palette in here is measured against the colours it ACTUALLY RENDERS AS — the
// card is the surface at 66% over the backdrop, not the surface — and must clear WCAG AA
// for body text, its secondary text, its chips and its buttons. `quizThemes.test.ts`
// fails the build otherwise, and `e2e/quizThemes.spec.ts` re-measures the same thing from
// computed style in a real browser. A preset that ships a 3.9:1 body text is not a
// "bold choice", it is a defect in a compliance product that people are required to
// read.
//
// ── THE COLOUR-SAFE PRESET IS NOT DECORATION ────────────────────────────────
//
// Red/green for wrong/right is the single most common accessibility failure in quiz
// software, and around 1 in 12 men cannot separate that pair. The runtime never relies
// on colour alone (there is a ✓/✕ glyph and a text hint on every state), but the
// `colour-safe` presets go further and use a blue/orange pair that stays distinct under
// deuteranopia and protanopia.

import type { CourseMotion, CourseTheme, BackdropSpec } from './quizCourse';
import type { OptionStyle } from './quizLayout';
import {
  backdropBase,
  blend,
  contrastRatio,
  effectiveCard,
  inkOnBrand,
  isDarkTheme,
  warnColour,
  TINT_ALPHA,
} from './quizStyles';

/** The part of a theme a preset owns. Everything else on `CourseTheme` belongs to the
 *  author — see the module note. */
export interface QuizThemeLook {
  brand: string;
  brandStrong: string;
  ink: string;
  inkSoft: string;
  surface: string;
  success: string;
  danger: string;
  /** Amber-ish third state: the "2 tries" chip on the results screen. Optional on
   *  `CourseTheme` for back-compat; every preset sets one, because the hardcoded amber it
   *  replaced was unreadable on any dark palette. */
  warning: string;
  backdrop: BackdropSpec;
  fontStack: string;
  radius: number;
  radiusSm: number;
  optionStyle: OptionStyle;
  motion: Pick<CourseMotion, 'screenTransition' | 'reveal' | 'staggerMs' | 'spring' | 'feedback' | 'celebration'>;
}

export type QuizThemeFamily = 'clear' | 'deep' | 'editorial' | 'accessible';

export interface QuizThemePreset {
  id: string;
  name: string;
  /** One line, written for an author choosing between twenty-four of these. Says what
   *  it is FOR, not what colour it is — the swatch already shows the colour. */
  blurb: string;
  family: QuizThemeFamily;
  look: QuizThemeLook;
}

export const THEME_FAMILIES: Array<{ id: QuizThemeFamily; name: string; hint: string }> = [
  { id: 'clear', name: 'Bright', hint: 'Light, high-legibility palettes for everyday training.' },
  { id: 'deep', name: 'Deep', hint: 'Dark palettes — kinder on the eyes in a long session or a dim room.' },
  { id: 'editorial', name: 'Editorial', hint: 'Distinct type and shape rather than a different hue.' },
  { id: 'accessible', name: 'Accessible', hint: 'Extra-high contrast, and pairs that survive colour blindness.' },
];

// ── the shared vocabulary ────────────────────────────────────────────────────
//
// Fonts are SYSTEM STACKS ONLY. An exported course runs from file:// or inside an
// offline LMS, where a webfont either fails or hangs the first paint.

const SANS = '"Helvetica Neue", "HelveticaNeue", Helvetica, Arial, "Segoe UI", Roboto, sans-serif';
const SYSTEM = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif';
const GEOMETRIC = '"Avenir Next", Avenir, "Nunito Sans", "Segoe UI", system-ui, sans-serif';
const SERIF = 'Georgia, "Iowan Old Style", "Times New Roman", Times, serif';
const MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';
const GROTESK = '"Inter", "Helvetica Neue", "Segoe UI", Arial, sans-serif';

/** Motion FEELS, so twenty-four presets do not each invent their own physics. */
const FEEL = {
  lively: {
    screenTransition: 'auto',
    reveal: 'stagger',
    staggerMs: 90,
    spring: { stiffness: 100, damping: 14, mass: 0.6 },
    feedback: 'flash+ring',
    celebration: 'trophy-pop',
  },
  crisp: {
    screenTransition: 'auto',
    reveal: 'stagger',
    staggerMs: 55,
    spring: { stiffness: 150, damping: 18, mass: 0.5 },
    feedback: 'ring',
    celebration: 'trophy-pop',
  },
  calm: {
    screenTransition: 'auto',
    reveal: 'stagger',
    staggerMs: 120,
    spring: { stiffness: 70, damping: 16, mass: 0.8 },
    feedback: 'ring',
    celebration: 'trophy-pop',
  },
  quiet: {
    screenTransition: 'auto',
    reveal: 'instant',
    staggerMs: 0,
    spring: { stiffness: 120, damping: 20, mass: 0.5 },
    feedback: 'none',
    celebration: 'none',
  },
} satisfies Record<string, QuizThemeLook['motion']>;

/**
 * The right/wrong pair. `classic` is green/red; `safe` is the blue/orange pair that stays
 * separable for a red-green colour-blind learner.
 *
 * THE SHADES ARE CHOSEN BY THE CHIP, not by the tick. These colours are drawn as TEXT on
 * a wash of themselves (`--qz-success-tint` is the same colour at 14% over the card), and
 * a chip is 13px bold — normal text by WCAG's reckoning, so 4.5:1. That is why the light
 * set is a whole step darker than the obvious choice: green-700 on its own tint measures
 * 3.9:1 and green-800 measures 4.8:1. The dark set is a step LIGHTER for the same reason.
 */
const SIGNAL = {
  classic: { success: '#166534', danger: '#BE123C' },
  classicDark: { success: '#4ADE80', danger: '#FCA5A5' },
  safe: { success: '#1D4ED8', danger: '#9A3412' },
  safeDark: { success: '#7DD3FC', danger: '#FDBA74' },
} as const;

const WARN = { light: '#92400E', dark: '#FCD34D' } as const;

/** Ink pairs, so "body text and its quieter sibling" is one decision per palette
 *  rather than two guesses. */
const INK = {
  slate: { ink: '#111827', inkSoft: '#4B5563' },
  warm: { ink: '#1C1917', inkSoft: '#57534E' },
  navy: { ink: '#0F172A', inkSoft: '#475569' },
  onDark: { ink: '#F8FAFC', inkSoft: '#CBD5E1' },
  onDarkWarm: { ink: '#FDF7F2', inkSoft: '#D6C6BA' },
} as const;

function light(stops: string[], highlight = true): BackdropSpec {
  return { stops, highlight };
}
function dark(stops: string[]): BackdropSpec {
  // No bloom on a dark palette: the highlight is a white radial, and on a dark backdrop
  // it reads as a smudge rather than depth.
  return { stops, highlight: false };
}

/**
 * THE CATALOGUE.
 *
 * Ordered within each family from most conventional to most characterful, because the
 * grid is read left to right and the first thing an author sees should be the safe
 * choice.
 */
export const QUIZ_THEME_PRESETS: QuizThemePreset[] = [
  // ── Bright ────────────────────────────────────────────────────────────────
  {
    id: 'flamingo',
    name: 'Flamingo',
    blurb: 'The original. Warm pink on blush, friendly and unmistakably branded.',
    family: 'clear',
    look: {
      brand: '#D6006E',
      brandStrong: '#AE0059',
      ink: '#141414',
      inkSoft: '#55505A',
      surface: '#FFFFFF',
      ...SIGNAL.classic,
      warning: WARN.light,
      backdrop: light(['#F8D8E7', '#F5E3EE', '#F2ECF1']),
      fontStack: SANS,
      radius: 18,
      radiusSm: 14,
      optionStyle: 'card',
      motion: FEEL.lively,
    },
  },
  {
    id: 'harbour',
    name: 'Harbour',
    blurb: 'Corporate blue that nobody has ever been fired for. The safe default.',
    family: 'clear',
    look: {
      brand: '#1D4ED8',
      brandStrong: '#1E3A8A',
      ...INK.navy,
      surface: '#FFFFFF',
      ...SIGNAL.classic,
      warning: WARN.light,
      backdrop: light(['#DDE9FB', '#E8EFFA', '#F1F5F9']),
      fontStack: SYSTEM,
      radius: 14,
      radiusSm: 10,
      optionStyle: 'card',
      motion: FEEL.crisp,
    },
  },
  {
    id: 'lagoon',
    name: 'Lagoon',
    blurb: 'Teal and unhurried. Good for long onboarding where blue would feel cold.',
    family: 'clear',
    look: {
      brand: '#0F766E',
      brandStrong: '#115E59',
      ...INK.slate,
      surface: '#FFFFFF',
      ...SIGNAL.classic,
      warning: WARN.light,
      backdrop: light(['#D7F0EC', '#E4F4F1', '#F0F7F5']),
      fontStack: SYSTEM,
      radius: 18,
      radiusSm: 14,
      optionStyle: 'card',
      motion: FEEL.calm,
    },
  },
  {
    id: 'sage',
    name: 'Sage',
    blurb: 'Muted green on paper. Reads as considered rather than corporate.',
    family: 'clear',
    look: {
      brand: '#3F6212',
      brandStrong: '#365314',
      ink: '#1A2E05',
      inkSoft: '#4D5A3C',
      surface: '#FFFFFF',
      ...SIGNAL.classic,
      warning: WARN.light,
      backdrop: light(['#E7EDDF', '#EDF1E7', '#F4F6F0']),
      fontStack: GEOMETRIC,
      radius: 16,
      radiusSm: 12,
      optionStyle: 'card',
      motion: FEEL.calm,
    },
  },
  {
    id: 'lilac',
    name: 'Lilac',
    blurb: 'Soft violet. Distinct from every corporate blue without shouting.',
    family: 'clear',
    look: {
      brand: '#6D28D9',
      brandStrong: '#5B21B6',
      ...INK.slate,
      surface: '#FFFFFF',
      ...SIGNAL.classic,
      warning: WARN.light,
      backdrop: light(['#E7DEFB', '#EEE8FB', '#F5F2FC']),
      fontStack: GEOMETRIC,
      radius: 20,
      radiusSm: 15,
      optionStyle: 'pill',
      motion: FEEL.lively,
    },
  },
  {
    id: 'sunrise',
    name: 'Sunrise',
    blurb: 'Amber and optimistic. Suits induction and hospitality training.',
    family: 'clear',
    look: {
      brand: '#C2410C',
      brandStrong: '#9A3412',
      ...INK.warm,
      surface: '#FFFFFF',
      ...SIGNAL.classic,
      warning: WARN.light,
      backdrop: light(['#FDE4CE', '#FBEBDC', '#FAF2EA']),
      fontStack: GEOMETRIC,
      radius: 20,
      radiusSm: 15,
      optionStyle: 'card',
      motion: FEEL.lively,
    },
  },
  {
    id: 'clay',
    name: 'Clay',
    blurb: 'Earthy terracotta on warm sand. Human, and nothing like a bank.',
    family: 'clear',
    look: {
      brand: '#9F3D28',
      brandStrong: '#7C2D12',
      ...INK.warm,
      surface: '#FFFDFB',
      ...SIGNAL.classic,
      warning: WARN.light,
      backdrop: light(['#EFE0D4', '#F3E8DE', '#F8F1EA']),
      fontStack: SERIF,
      radius: 12,
      radiusSm: 9,
      optionStyle: 'card',
      motion: FEEL.calm,
    },
  },
  {
    id: 'graphite',
    name: 'Graphite',
    blurb: 'Neutral grey, no brand hue at all. The one to pick when the content is the point.',
    family: 'clear',
    look: {
      brand: '#1F2937',
      brandStrong: '#111827',
      ...INK.slate,
      surface: '#FFFFFF',
      ...SIGNAL.classic,
      warning: WARN.light,
      backdrop: light(['#E7E9EC', '#EEF0F2', '#F6F7F8']),
      fontStack: SANS,
      radius: 10,
      radiusSm: 8,
      optionStyle: 'plain',
      motion: FEEL.crisp,
    },
  },

  // ── Deep ──────────────────────────────────────────────────────────────────
  {
    id: 'midnight',
    name: 'Midnight',
    blurb: 'Navy and quiet. The dark theme to reach for first.',
    family: 'deep',
    look: {
      brand: '#60A5FA',
      brandStrong: '#93C5FD',
      ...INK.onDark,
      surface: '#FFFFFF',
      ...SIGNAL.classicDark,
      warning: WARN.dark,
      backdrop: dark(['#0B1220', '#111A2E', '#16203A']),
      fontStack: SYSTEM,
      radius: 14,
      radiusSm: 10,
      optionStyle: 'card',
      motion: FEEL.crisp,
    },
  },
  {
    id: 'obsidian',
    name: 'Obsidian',
    blurb: 'Near-black neutral. Maximum focus, minimum personality — deliberately.',
    family: 'deep',
    look: {
      brand: '#E5E7EB',
      brandStrong: '#FFFFFF',
      ...INK.onDark,
      surface: '#FFFFFF',
      ...SIGNAL.classicDark,
      warning: WARN.dark,
      backdrop: dark(['#0A0A0B', '#131316', '#1B1B20']),
      fontStack: SANS,
      radius: 8,
      radiusSm: 6,
      optionStyle: 'plain',
      motion: FEEL.quiet,
    },
  },
  {
    id: 'aurora',
    name: 'Aurora',
    blurb: 'Deep teal with a mint accent. Technical without going full terminal.',
    family: 'deep',
    look: {
      brand: '#5EEAD4',
      brandStrong: '#99F6E4',
      ...INK.onDark,
      surface: '#FFFFFF',
      ...SIGNAL.classicDark,
      warning: WARN.dark,
      backdrop: dark(['#04201F', '#072B2A', '#0B3634']),
      fontStack: SYSTEM,
      radius: 18,
      radiusSm: 14,
      optionStyle: 'card',
      motion: FEEL.crisp,
    },
  },
  {
    id: 'amethyst',
    name: 'Amethyst',
    blurb: 'Purple on aubergine. The showiest of the dark set.',
    family: 'deep',
    look: {
      brand: '#C4B5FD',
      brandStrong: '#DDD6FE',
      ...INK.onDark,
      surface: '#FFFFFF',
      ...SIGNAL.classicDark,
      warning: WARN.dark,
      backdrop: dark(['#180F2E', '#1F1440', '#271A4D']),
      fontStack: GEOMETRIC,
      radius: 20,
      radiusSm: 15,
      optionStyle: 'pill',
      motion: FEEL.lively,
    },
  },
  {
    id: 'ember',
    name: 'Ember',
    blurb: 'Warm coals. A dark theme that does not feel clinical.',
    family: 'deep',
    look: {
      brand: '#FDBA74',
      brandStrong: '#FED7AA',
      ...INK.onDarkWarm,
      surface: '#FFFFFF',
      ...SIGNAL.classicDark,
      warning: WARN.dark,
      backdrop: dark(['#1B0F0A', '#241511', '#2E1B15']),
      fontStack: GEOMETRIC,
      radius: 16,
      radiusSm: 12,
      optionStyle: 'card',
      motion: FEEL.lively,
    },
  },
  {
    id: 'forest-night',
    name: 'Forest Night',
    blurb: 'Deep green, low glare. Easy on the eyes for a course taken after a shift.',
    family: 'deep',
    look: {
      brand: '#86EFAC',
      brandStrong: '#BBF7D0',
      ...INK.onDark,
      surface: '#FFFFFF',
      ...SIGNAL.classicDark,
      warning: WARN.dark,
      backdrop: dark(['#0A1A12', '#0F2318', '#152D20']),
      fontStack: SYSTEM,
      radius: 16,
      radiusSm: 12,
      optionStyle: 'card',
      motion: FEEL.calm,
    },
  },
  {
    id: 'crimson-noir',
    name: 'Crimson Noir',
    blurb: 'Black with a red pulse. High drama — best on short, serious modules.',
    family: 'deep',
    look: {
      brand: '#FDA4AF',
      brandStrong: '#FECDD3',
      ...INK.onDark,
      surface: '#FFFFFF',
      ...SIGNAL.classicDark,
      warning: WARN.dark,
      backdrop: dark(['#170A0E', '#1F0D13', '#2A121A']),
      fontStack: SANS,
      radius: 12,
      radiusSm: 9,
      optionStyle: 'lettered',
      motion: FEEL.crisp,
    },
  },
  {
    id: 'slate-blue',
    name: 'Slate Blue',
    blurb: 'Desaturated and grown-up. The dark theme for a finance or legal course.',
    family: 'deep',
    look: {
      brand: '#93C5FD',
      brandStrong: '#BFDBFE',
      ...INK.onDark,
      surface: '#FFFFFF',
      ...SIGNAL.classicDark,
      warning: WARN.dark,
      backdrop: dark(['#111827', '#18202F', '#1F2937']),
      fontStack: SANS,
      radius: 10,
      radiusSm: 8,
      optionStyle: 'plain',
      motion: FEEL.quiet,
    },
  },

  // ── Editorial ─────────────────────────────────────────────────────────────
  {
    id: 'broadsheet',
    name: 'Broadsheet',
    blurb: 'Serif on off-white with square corners. Reads like a document, not an app.',
    family: 'editorial',
    look: {
      brand: '#7F1D1D',
      brandStrong: '#5F1414',
      ink: '#1A1A1A',
      inkSoft: '#4A4A4A',
      surface: '#FFFFFF',
      ...SIGNAL.classic,
      warning: WARN.light,
      backdrop: light(['#EFEBE3', '#F3F0EA', '#F8F6F2'], false),
      fontStack: SERIF,
      radius: 4,
      radiusSm: 3,
      optionStyle: 'lettered',
      motion: FEEL.quiet,
    },
  },
  {
    id: 'terminal',
    name: 'Terminal',
    blurb: 'Monospace and boxy. For engineering and security training that owns it.',
    family: 'editorial',
    look: {
      brand: '#15803D',
      brandStrong: '#166534',
      ink: '#0B1210',
      inkSoft: '#41524B',
      surface: '#FFFFFF',
      ...SIGNAL.classic,
      warning: WARN.light,
      backdrop: light(['#E3E9E5', '#EAEFEB', '#F2F5F3'], false),
      fontStack: MONO,
      radius: 2,
      radiusSm: 2,
      optionStyle: 'lettered',
      motion: FEEL.crisp,
    },
  },
  {
    id: 'bauhaus',
    name: 'Bauhaus',
    blurb: 'Primary blue, hard edges, no bloom. Structure over softness.',
    family: 'editorial',
    look: {
      brand: '#1E40AF',
      brandStrong: '#1E3A8A',
      ink: '#0A0A0A',
      inkSoft: '#454545',
      surface: '#FFFFFF',
      ...SIGNAL.classic,
      warning: WARN.light,
      backdrop: light(['#EDEDE9', '#F2F2EF', '#F7F7F5'], false),
      fontStack: GROTESK,
      radius: 0,
      radiusSm: 0,
      optionStyle: 'plain',
      motion: FEEL.crisp,
    },
  },
  {
    id: 'bubble',
    name: 'Bubble',
    blurb: 'Fully rounded pills and a bouncy feel. Made for early-career and retail training.',
    family: 'editorial',
    look: {
      brand: '#BE185D',
      brandStrong: '#9D174D',
      ...INK.slate,
      surface: '#FFFFFF',
      ...SIGNAL.classic,
      warning: WARN.light,
      backdrop: light(['#FCE1EC', '#F6E6F5', '#EFEAFB']),
      fontStack: GEOMETRIC,
      radius: 28,
      radiusSm: 22,
      optionStyle: 'pill',
      motion: FEEL.lively,
    },
  },
  {
    id: 'blueprint',
    name: 'Blueprint',
    blurb: 'Cyan on deep indigo with a technical grid feel. Manufacturing and field work.',
    family: 'editorial',
    look: {
      brand: '#67E8F9',
      brandStrong: '#A5F3FC',
      ...INK.onDark,
      surface: '#FFFFFF',
      ...SIGNAL.classicDark,
      warning: WARN.dark,
      backdrop: dark(['#0B1B3A', '#102247', '#152A55']),
      fontStack: MONO,
      radius: 4,
      radiusSm: 3,
      optionStyle: 'lettered',
      motion: FEEL.crisp,
    },
  },

  // ── Accessible ────────────────────────────────────────────────────────────
  {
    id: 'high-contrast-light',
    name: 'High Contrast',
    blurb: 'Black on white, no gradient, every ratio far past AA — and the blue/orange right-wrong pair, since one vision need often travels with another.',
    family: 'accessible',
    look: {
      brand: '#1F2937',
      brandStrong: '#000000',
      ink: '#000000',
      inkSoft: '#26292E',
      surface: '#FFFFFF',
      // Not green/red. Somebody who has reached for a high-contrast theme has told you
      // they have a vision need; handing them the one colour pair that fails for 1 in 12
      // people would be an odd way to answer that. Deep enough to hold >7:1 as chip text.
      success: '#1E3A8A',
      danger: '#7C2D12',
      warning: '#7A4100',
      backdrop: light(['#FFFFFF', '#FAFAFA'], false),
      fontStack: SYSTEM,
      radius: 8,
      radiusSm: 6,
      optionStyle: 'card',
      motion: FEEL.quiet,
    },
  },
  {
    id: 'high-contrast-dark',
    name: 'High Contrast Dark',
    blurb: 'White on near-black, for low vision, glare sensitivity and dim rooms. Blue/orange right-wrong pair.',
    family: 'accessible',
    look: {
      brand: '#F5F5F5',
      brandStrong: '#FFFFFF',
      ink: '#FFFFFF',
      inkSoft: '#E2E8F0',
      surface: '#FFFFFF',
      success: '#93C5FD',
      danger: '#FDBA74',
      warning: '#FCD34D',
      backdrop: dark(['#000000', '#0A0A0A']),
      fontStack: SYSTEM,
      radius: 8,
      radiusSm: 6,
      optionStyle: 'card',
      motion: FEEL.quiet,
    },
  },
  {
    id: 'colour-safe',
    name: 'Colour Safe',
    blurb: 'Right and wrong are blue and orange, not green and red — separable for the 1 in 12 who cannot tell those apart.',
    family: 'accessible',
    look: {
      // A NEUTRAL brand, on purpose and only here. Everywhere else the brand may share a
      // hue with "correct" harmlessly; in a palette whose whole promise is that colour
      // carries meaning, a blue button beside a blue tick spends the one signal twice.
      brand: '#334155',
      brandStrong: '#1E293B',
      ...INK.navy,
      surface: '#FFFFFF',
      ...SIGNAL.safe,
      warning: '#7A4100',
      backdrop: light(['#E8EDF5', '#EEF1F7', '#F5F7FA'], false),
      fontStack: SYSTEM,
      radius: 12,
      radiusSm: 9,
      optionStyle: 'card',
      motion: FEEL.crisp,
    },
  },
  {
    id: 'colour-safe-dark',
    name: 'Colour Safe Dark',
    blurb: 'The same blue/orange signalling on a dark palette.',
    family: 'accessible',
    look: {
      // Neutral, for the same reason as its light twin.
      brand: '#E2E8F0',
      brandStrong: '#F8FAFC',
      ...INK.onDark,
      surface: '#FFFFFF',
      ...SIGNAL.safeDark,
      warning: '#FCD34D',
      backdrop: dark(['#0C1220', '#141B2B']),
      fontStack: SYSTEM,
      radius: 12,
      radiusSm: 9,
      optionStyle: 'card',
      motion: FEEL.quiet,
    },
  },
];

export const DEFAULT_PRESET_ID = 'flamingo';

export function findPreset(id: string): QuizThemePreset | undefined {
  return QUIZ_THEME_PRESETS.find((p) => p.id === id);
}

export function presetsInFamily(family: QuizThemeFamily): QuizThemePreset[] {
  return QUIZ_THEME_PRESETS.filter((p) => p.family === family);
}

/**
 * Apply a preset to a theme.
 *
 * THE AUTHOR'S OWN WORK SURVIVES. A logo, a background photograph and its veil, the
 * type-size nudge, a pinned layout and `reduceMotion` are all carried across unchanged:
 * they are decisions about this course's content and this audience's needs, and a
 * palette has no business overwriting them. Everything else is replaced wholesale rather
 * than merged, so switching from a dark preset to a light one cannot leave a stray dark
 * ink behind — the failure mode of a "smart" merge, and impossible to debug from the
 * outside.
 *
 * Returns the theme unchanged for an unknown id, so a course saved with a preset that a
 * later build removed still loads.
 */
export function applyQuizPreset(theme: CourseTheme, id: string): CourseTheme {
  const preset = findPreset(id);
  if (!preset) return theme;
  const { look } = preset;
  return {
    ...theme,
    presetId: preset.id,
    brand: look.brand,
    brandStrong: look.brandStrong,
    ink: look.ink,
    inkSoft: look.inkSoft,
    surface: look.surface,
    success: look.success,
    danger: look.danger,
    warning: look.warning,
    backdrop: { stops: [...look.backdrop.stops], highlight: look.backdrop.highlight },
    fontStack: look.fontStack,
    radius: look.radius,
    radiusSm: look.radiusSm,
    optionStyle: look.optionStyle,
    motion: {
      ...theme.motion,
      ...look.motion,
      spring: { ...look.motion.spring },
      // NEVER from the preset. Somebody who asked for less motion asked the product, not
      // this palette.
      reduceMotion: theme.motion.reduceMotion,
    },
    // Untouched, and listed rather than spread so the omission is deliberate and visible:
    // logo, backgroundImage, backgroundScrim, typeScale, layoutMode.
  };
}

/**
 * Does this theme still match the preset it claims?
 *
 * The picker needs it to show "Custom" honestly once an author has nudged a colour — a
 * swatch that stays highlighted while the screen no longer looks like it is a small lie
 * that costs the author their bearings.
 */
export function matchesPreset(theme: CourseTheme, id = theme.presetId): boolean {
  const preset = findPreset(id);
  if (!preset) return false;
  const applied = applyQuizPreset(theme, id);
  return LOOK_KEYS.every((key) => JSON.stringify(applied[key]) === JSON.stringify(theme[key]));
}

/** Exactly the fields `applyQuizPreset` writes — the comparison and the write cannot
 *  drift, because a new look field that is not listed here fails `quizThemes.test.ts`. */
const LOOK_KEYS = [
  'brand',
  'brandStrong',
  'ink',
  'inkSoft',
  'surface',
  'success',
  'danger',
  'warning',
  'backdrop',
  'fontStack',
  'radius',
  'radiusSm',
  'optionStyle',
] as const satisfies ReadonlyArray<keyof CourseTheme>;

// ── the contrast contract ────────────────────────────────────────────────────
//
// ONE definition of "is this palette readable", used twice: `quizThemes.test.ts` runs it
// over the catalogue and fails the build, and the studio runs it over whatever the author
// has hand-mixed and shows them what is short. A separate implementation for each would
// mean shipping presets held to a standard the authors' own colours are not.
//
// EVERY PAIR IS MEASURED AS RENDERED. The card is the surface composited over the
// backdrop; a chip is its colour over a wash of itself over that card. Comparing the raw
// values instead — which is what the studio's old two-number readout did — flatters every
// palette whose backdrop is not its surface, i.e. all of them.

export interface ContrastCheck {
  id: string;
  /** Written for an author, not a spec: "Question text on a card". */
  label: string;
  ratio: number;
  min: number;
  ok: boolean;
  /** Why this pair, in one clause — shown when it fails. */
  where: string;
}

/**
 * WCAG 2.2 AA. 4.5:1 for text, 3:1 for a large or non-text element.
 *
 * The chips are 4.5 and not 3 deliberately: they are ~13px bold, and "large" starts at
 * 18.66px bold. Rounding that in our own favour would be marking our own homework.
 */
const AA_TEXT = 4.5;
const AA_LARGE = 3;

export function themeContrast(theme: CourseTheme): ContrastCheck[] {
  const card = effectiveCard(theme);
  const back = backdropBase(theme);
  const dark = isDarkTheme(theme);
  const warn = warnColour(theme);
  const chip = (colour: string, alpha: number) => contrastRatio(colour, blend(colour, alpha, card));

  const checks: Array<Omit<ContrastCheck, 'ok'>> = [
    { id: 'body', label: 'Question and answer text', ratio: contrastRatio(theme.ink, card), min: AA_TEXT, where: 'on a card' },
    { id: 'secondary', label: 'Secondary text', ratio: contrastRatio(theme.inkSoft, card), min: AA_TEXT, where: 'hints, counters and the review notes' },
    { id: 'backdrop', label: 'Text straight on the background', ratio: contrastRatio(theme.ink, back), min: AA_TEXT, where: 'headings outside a card' },
    { id: 'brand', label: 'Brand colour', ratio: contrastRatio(theme.brand, card), min: AA_LARGE, where: 'section titles, the progress bar, focus rings' },
    { id: 'button', label: 'Button label', ratio: contrastRatio(inkOnBrand(theme.brand), theme.brand), min: AA_TEXT, where: 'on the brand-filled button' },
    { id: 'correct', label: '“Correct” chip', ratio: chip(theme.success, TINT_ALPHA.success), min: AA_TEXT, where: 'the results breakdown' },
    { id: 'wrong', label: '“Wrong” chip', ratio: chip(theme.danger, TINT_ALPHA.danger), min: AA_TEXT, where: 'the results breakdown' },
    { id: 'retry', label: '“2 tries” chip', ratio: chip(warn, dark ? TINT_ALPHA.warnDark : TINT_ALPHA.warnLight), min: AA_TEXT, where: 'the results breakdown' },
  ];
  return checks.map((c) => ({ ...c, ok: c.ratio >= c.min }));
}

export function themeContrastProblems(theme: CourseTheme): ContrastCheck[] {
  return themeContrast(theme).filter((c) => !c.ok);
}

// ── colour vision ────────────────────────────────────────────────────────────

export type ColourVision = 'deuteranopia' | 'protanopia' | 'tritanopia';

/**
 * A colour as a dichromat sees it — Viénot, Brettel & Mollon (1999).
 *
 * Here so the `colour-safe` presets' promise is a MEASUREMENT rather than a claim in a
 * comment. Green/red is the pair that fails: simulate deuteranopia and a green tick and a
 * red cross collapse to two shades of the same mustard, roughly 1.1:1 apart. Blue/orange
 * survives, because deutan and protan vision keep the blue-yellow axis. The test asserts
 * both halves of that — the safe pair separates, the classic pair does not — so the
 * accessible family cannot quietly stop being accessible.
 *
 * The classic themes are NOT a defect for failing it: the runtime never encodes a state in
 * colour alone (there is a ✓/✕ glyph on the option and a worded chip in the report). This
 * is about which palette to hand somebody who has told you they need one.
 */
export function simulateColourVision(hex: string, kind: ColourVision): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  // sRGB → LMS (Hunt-Pointer-Estevez, as used by Viénot et al.)
  const [r, g, b] = rgb;
  const l = 17.8824 * r + 43.5161 * g + 4.11935 * b;
  const m = 3.45565 * r + 27.1554 * g + 3.86714 * b;
  const s = 0.0299566 * r + 0.184309 * g + 1.46709 * b;

  // Project onto the plane the missing cone cannot distinguish.
  const [l2, m2, s2] =
    kind === 'protanopia' ? [0 * l + 2.02344 * m - 2.52581 * s, m, s]
    : kind === 'deuteranopia' ? [l, 0.494207 * l + 0 * m + 1.24827 * s, s]
    : [l, m, -0.395913 * l + 0.801109 * m + 0 * s];

  const out: [number, number, number] = [
    0.080944448 * l2 - 0.130504409 * m2 + 0.116721066 * s2,
    -0.010248534 * l2 + 0.054019327 * m2 - 0.113614708 * s2,
    -0.000365297 * l2 - 0.004121615 * m2 + 0.693511405 * s2,
  ];
  return `#${out.map((c) => clampByte(c).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * How far apart two colours stay for a given kind of colour vision, 0–1.
 *
 * Euclidean in simulated sRGB, normalised. Crude next to CIEDE2000 and entirely adequate
 * for the question being asked, which is "could these two be confused", not "by how many
 * just-noticeable differences".
 */
export function colourSeparation(a: string, b: string, kind: ColourVision): number {
  const x = hexToRgb(simulateColourVision(a, kind)) ?? [0, 0, 0];
  const y = hexToRgb(simulateColourVision(b, kind)) ?? [0, 0, 0];
  const d = Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
  return Math.round((d / Math.hypot(255, 255, 255)) * 1000) / 1000;
}

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

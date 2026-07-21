// VISUAL STYLE — the deck's art direction, and the third axis of the template
// system.
//
// The other two already existed and are not this:
//   • SlideLayout  — WHERE content sits (minimal-hero, feature-grid, …). 6 of them.
//   • ThemePreset  — three hex colours.
//
// Neither can express the difference between a whiteboard sketch and a
// watercolour print, because that difference is not about arrangement or hue —
// it is about HOW things are drawn. Paper texture vs flat fill. A clean rounded
// card vs a wobbling hand-drawn box. A hairline rule vs a marker stroke.
//
// So a style is a third, ORTHOGONAL axis, and that orthogonality is the whole
// economic argument for it: the layouts draw through style-supplied primitives
// (see the StyleKit in slideRender), so N styles × 6 layouts costs N pieces of
// authoring rather than 6N. Hand-writing "whiteboard feature-grid" and "kawaii
// feature-grid" as separate code would be the version of this that rots.
//
// ── Why this is DATA and not a bag of functions ─────────────────────────────
// A deck exports to JSON with its theme embedded (buildPresentation.toFullJson),
// and that export has to survive a round trip. Painter closures don't serialise.
// So a style is a plain record of enums and numbers; slideRender owns the
// implementations and looks them up by those enums. Same reason the theme stores
// `presetId` rather than a preset object.

import type { TransitionType, SlideLayout } from './presentation';
import { COLOR_EFFECTS, getColorEffect, type ColorEffect } from './slideColorFx';

/** How the backdrop behind every slide is painted. */
export type BackdropKind =
  /** Flat fill. Nothing else. */
  | 'flat'
  /** A soft radial accent bloom — the original look. */
  | 'glow'
  /** Engineering-paper ruled grid. */
  | 'grid'
  /** Regular dot lattice; quieter than a grid. */
  | 'dots'
  /** Fibrous off-white paper, faintly mottled. */
  | 'paper'
  /** Offset-print dot screen. */
  | 'halftone'
  /** Two-tone diagonal wash, like wet pigment settling. */
  | 'wash'
  /** Darkened edges, bright centre. */
  | 'vignette';

/** The shape language for cards and panels. */
export type SurfaceKind =
  /** Rounded rect, subtle tint. The house default. */
  | 'soft'
  /** Square corners, hairline rule. */
  | 'sharp'
  /** Hand-drawn wobble — each edge is a slightly wrong line. */
  | 'sketch'
  /** Opaque card with a drop shadow, sitting above the page. */
  | 'card'
  /** Very round, thick friendly border. */
  | 'pill'
  /** No panel at all — content floats on the backdrop. */
  | 'none';

/** How rules, connectors and badge outlines are stroked. */
export type StrokeKind = 'clean' | 'sketch' | 'bold' | 'none';

export interface VisualStyle {
  id: string;
  /** Shown under the picker thumbnail. */
  name: string;
  /** One line explaining when to reach for it. */
  blurb: string;

  // Palette. A style owns its colours — picking "Whiteboard" and keeping a
  // midnight background would just be a broken whiteboard.
  background: string;
  accent: string;
  foreground: string;

  /** Headings. */
  fontDisplay: string;
  /** Body copy. Often the same stack; the print styles differ deliberately. */
  fontBody: string;

  backdrop: BackdropKind;
  /** 0–1. How loud the backdrop treatment is. */
  backdropIntensity: number;

  surface: SurfaceKind;
  /** Corner radius for panels, in stage pixels. */
  surfaceRadius: number;
  /** Panel fill alpha, against `foreground`. */
  surfaceFill: number;
  /** Panel stroke alpha. */
  surfaceStroke: number;

  stroke: StrokeKind;
  /** Uppercase the small eyebrow labels? Print styles do; soft styles don't. */
  upperLabels: boolean;
  /** Title weight — the sketch styles read better a notch lighter. */
  titleWeight: number;
  /** Film grain over the whole frame, 0–1. Sells the print/paper styles. */
  grain: number;

  /** The entry animation that suits this art direction. Auto-select uses it so a
   *  style choice brings its motion with it; the user can still override. */
  transition: TransitionType;

  /**
   * How the slide TEXT should sound in this style — fed to the slide-writing
   * prompt (see presentation.SYSTEM).
   *
   * This is the half of "template" that a renderer cannot do. A style is not
   * only a skin: a whiteboard deck and an archival one genuinely differ in how
   * their sentences are written, and painting informal words in a formal
   * typeface produces something that looks designed and reads wrong. So the
   * style reaches the AUTHOR as well as the painter.
   *
   * Kept to one clause because it is concatenated into a ~4k-token window
   * shared with the section text — every word here is a word the model doesn't
   * get to read of the user's document.
   */
  tone: string;

  /**
   * Layouts this art direction flatters, nudged into the prompt.
   *
   * A NUDGE, not a restriction: the brain still picks from the shape of the
   * content, because a comparison section wants `comparison` whatever the
   * style. This only breaks ties — which is why an empty/absent list is fine
   * and means "no opinion".
   */
  preferredLayouts?: SlideLayout[];
}

/**
 * The style catalogue.
 *
 * Ordered so the picker reads from most neutral to most characterful — a user
 * scanning the carousel meets "could go in a deck review" before "is a cartoon".
 */
export const VISUAL_STYLES: VisualStyle[] = [
  {
    id: 'classic',
    name: 'Classic',
    blurb: 'Clean dark deck. The safe choice for a work audience.',
    background: '#0b1122',
    accent: '#6366f1',
    foreground: '#f8fafc',
    fontDisplay: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    fontBody: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    backdrop: 'glow',
    backdropIntensity: 0.14,
    surface: 'soft',
    surfaceRadius: 20,
    surfaceFill: 0.04,
    surfaceStroke: 0.1,
    stroke: 'clean',
    upperLabels: true,
    titleWeight: 900,
    grain: 0,
    transition: 'fade-zoom',
    tone: 'plain, professional prose; no flourish',
    preferredLayouts: ['minimal-hero', 'feature-grid'],
  },
  {
    id: 'minimal-light',
    name: 'Minimal',
    blurb: 'White page, one accent. Gets out of the way.',
    background: '#f8fafc',
    accent: '#0f172a',
    foreground: '#0f172a',
    fontDisplay: '"Helvetica Neue", Helvetica, Arial, sans-serif',
    fontBody: '"Helvetica Neue", Helvetica, Arial, sans-serif',
    backdrop: 'flat',
    backdropIntensity: 0,
    surface: 'sharp',
    surfaceRadius: 0,
    surfaceFill: 0.03,
    surfaceStroke: 0.14,
    stroke: 'clean',
    upperLabels: true,
    titleWeight: 800,
    grain: 0,
    transition: 'slide-left',
    tone: 'spare and declarative; the fewest words that carry the point',
    preferredLayouts: ['minimal-hero', 'split-columns'],
  },
  {
    id: 'whiteboard',
    name: 'Whiteboard',
    blurb: 'Marker on a board. Reads as thinking out loud.',
    background: '#fbfbf7',
    accent: '#2563eb',
    foreground: '#1f2937',
    fontDisplay: '"Comic Sans MS", "Segoe Print", "Bradley Hand", cursive',
    fontBody: '"Comic Sans MS", "Segoe Print", "Bradley Hand", cursive',
    backdrop: 'dots',
    backdropIntensity: 0.5,
    surface: 'sketch',
    surfaceRadius: 14,
    surfaceFill: 0.02,
    surfaceStroke: 0.55,
    stroke: 'sketch',
    upperLabels: false,
    titleWeight: 700,
    grain: 0.03,
    transition: 'slide-up',
    tone: 'informal and conversational, like talking a colleague through it at a board',
    preferredLayouts: ['process-flow', 'comparison'],
  },
  {
    id: 'blueprint',
    name: 'Blueprint',
    blurb: 'Drafting paper and ruled grid. Good for architecture.',
    background: '#0d2137',
    accent: '#7dd3fc',
    foreground: '#e0f2fe',
    fontDisplay: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    fontBody: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    backdrop: 'grid',
    backdropIntensity: 0.4,
    surface: 'sharp',
    surfaceRadius: 2,
    surfaceFill: 0.05,
    surfaceStroke: 0.3,
    stroke: 'clean',
    upperLabels: true,
    titleWeight: 700,
    grain: 0.04,
    transition: 'wipe-right',
    tone: 'precise and technical; name components and relationships exactly',
    preferredLayouts: ['process-flow', 'split-columns'],
  },
  {
    id: 'kawaii',
    name: 'Kawaii',
    blurb: 'Soft pastels and fat round edges. Disarming.',
    background: '#fff7f2',
    accent: '#f472b6',
    foreground: '#4c3a44',
    fontDisplay: '"Trebuchet MS", "Segoe UI", system-ui, sans-serif',
    fontBody: '"Trebuchet MS", "Segoe UI", system-ui, sans-serif',
    backdrop: 'wash',
    backdropIntensity: 0.35,
    surface: 'pill',
    surfaceRadius: 34,
    surfaceFill: 0.07,
    surfaceStroke: 0.28,
    stroke: 'bold',
    upperLabels: false,
    titleWeight: 800,
    grain: 0,
    transition: 'zoom-in',
    tone: 'warm, friendly and encouraging; short and upbeat',
    preferredLayouts: ['feature-grid', 'minimal-hero'],
  },
  {
    id: 'watercolor',
    name: 'Watercolor',
    blurb: 'Washed pigment on cold-press paper. Calm and analogue.',
    background: '#f7f9f8',
    accent: '#5b8fa8',
    foreground: '#3d4b52',
    fontDisplay: 'Georgia, "Times New Roman", serif',
    fontBody: 'Georgia, "Times New Roman", serif',
    backdrop: 'wash',
    backdropIntensity: 0.5,
    surface: 'none',
    surfaceRadius: 0,
    surfaceFill: 0,
    surfaceStroke: 0,
    stroke: 'sketch',
    upperLabels: false,
    titleWeight: 700,
    grain: 0.07,
    transition: 'fade-zoom',
    tone: 'calm and reflective; unhurried, gentle phrasing',
    preferredLayouts: ['minimal-hero', 'split-columns'],
  },
  {
    id: 'retro-print',
    name: 'Retro print',
    blurb: 'Two-colour offset with a dot screen. Mid-century poster.',
    background: '#f4ece1',
    accent: '#c1462f',
    foreground: '#2f2a26',
    fontDisplay: '"Helvetica Neue", Helvetica, Arial, sans-serif',
    fontBody: '"Helvetica Neue", Helvetica, Arial, sans-serif',
    backdrop: 'halftone',
    backdropIntensity: 0.32,
    surface: 'sharp',
    surfaceRadius: 0,
    surfaceFill: 0.06,
    surfaceStroke: 0.35,
    stroke: 'bold',
    upperLabels: true,
    titleWeight: 900,
    grain: 0.1,
    transition: 'push-left',
    tone: 'bold and punchy, like poster copy; short declarative lines',
    preferredLayouts: ['data-focus', 'comparison'],
  },
  {
    id: 'heritage',
    name: 'Heritage',
    blurb: 'Engraved plate and aged stock. Serious and archival.',
    background: '#efe9dd',
    accent: '#6b5b47',
    foreground: '#332d25',
    fontDisplay: 'Georgia, "Times New Roman", serif',
    fontBody: 'Georgia, "Times New Roman", serif',
    backdrop: 'paper',
    backdropIntensity: 0.45,
    surface: 'sharp',
    surfaceRadius: 1,
    surfaceFill: 0.05,
    surfaceStroke: 0.32,
    stroke: 'clean',
    upperLabels: true,
    titleWeight: 700,
    grain: 0.12,
    transition: 'page-turn',
    tone: 'measured and formal; complete, considered sentences',
    preferredLayouts: ['split-columns', 'minimal-hero'],
  },
  {
    id: 'paper-craft',
    name: 'Paper-craft',
    blurb: 'Cut paper stacked in layers. Tactile, with real shadows.',
    background: '#eef2f5',
    accent: '#e08a3c',
    foreground: '#38414a',
    fontDisplay: '"Trebuchet MS", "Segoe UI", system-ui, sans-serif',
    fontBody: '"Trebuchet MS", "Segoe UI", system-ui, sans-serif',
    backdrop: 'flat',
    backdropIntensity: 0,
    surface: 'card',
    surfaceRadius: 12,
    surfaceFill: 1,
    surfaceStroke: 0,
    stroke: 'none',
    upperLabels: false,
    titleWeight: 800,
    grain: 0.05,
    transition: 'card-flip',
    tone: 'clear and tangible; concrete nouns over abstractions',
    preferredLayouts: ['feature-grid', 'process-flow'],
  },
  {
    id: 'neon',
    name: 'Neon',
    blurb: 'Saturated glow on near-black. High contrast, high energy.',
    background: '#07060f',
    accent: '#22d3ee',
    foreground: '#f0fdff',
    fontDisplay: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    fontBody: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    backdrop: 'vignette',
    backdropIntensity: 0.55,
    surface: 'soft',
    surfaceRadius: 16,
    surfaceFill: 0.06,
    surfaceStroke: 0.4,
    stroke: 'clean',
    upperLabels: true,
    titleWeight: 900,
    grain: 0.03,
    transition: 'iris',
    tone: 'urgent and high-contrast; lead with the consequence',
    preferredLayouts: ['data-focus', 'comparison'],
  },
  {
    id: 'terminal',
    name: 'Terminal',
    blurb: 'Phosphor green on black. For a deck about the machine.',
    background: '#04140b',
    accent: '#4ade80',
    foreground: '#dcfce7',
    fontDisplay: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    fontBody: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    backdrop: 'grid',
    backdropIntensity: 0.22,
    surface: 'sharp',
    surfaceRadius: 0,
    surfaceFill: 0.05,
    surfaceStroke: 0.35,
    stroke: 'clean',
    upperLabels: true,
    titleWeight: 700,
    grain: 0.06,
    transition: 'blinds',
    tone: 'terse and literal; use the exact technical names',
    preferredLayouts: ['process-flow', 'data-focus'],
  },
  {
    id: 'sunset',
    name: 'Sunset',
    blurb: 'Warm gradient dusk. Softer than Classic, still dark.',
    background: '#1c0f0a',
    accent: '#f97316',
    foreground: '#fff7ed',
    fontDisplay: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    fontBody: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    backdrop: 'wash',
    backdropIntensity: 0.42,
    surface: 'soft',
    surfaceRadius: 22,
    surfaceFill: 0.05,
    surfaceStroke: 0.12,
    stroke: 'clean',
    upperLabels: true,
    titleWeight: 900,
    grain: 0.02,
    transition: 'slide-up',
    tone: 'relaxed but confident; conversational without being casual',
    preferredLayouts: ['minimal-hero', 'feature-grid'],
  },
];

/** The style used when nothing has been chosen and auto-select is off. */
export const DEFAULT_STYLE_ID = 'classic';

/** Sentinel meaning "pick one for me". Stored in the theme like any other id, so
 *  a deck round-trips through JSON remembering that it was auto — not merely
 *  which style auto happened to land on. */
export const AUTO_STYLE_ID = 'auto';

export function getVisualStyle(id: string): VisualStyle {
  return VISUAL_STYLES.find((s) => s.id === id) ?? VISUAL_STYLES[0];
}

/**
 * A small deterministic string hash (FNV-1a).
 *
 * Auto-select has to be BOTH varied and reproducible: paste the same document
 * twice and you should get the same deck, because a "random" style that changed
 * under a rebuild would make every other setting feel unreliable too. Hashing
 * the document gives variety across inputs and stability within one — which is
 * what people actually mean by "surprise me", as opposed to Math.random(), which
 * would also break the video export (renderFrame must be a pure function of
 * time) and every snapshot test.
 */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Choose a style for a document.
 *
 * `hint` lets the brain steer — see pickStyleForContent — while the hash keeps
 * the fallback deterministic. Auto never returns 'custom' or another sentinel:
 * the result is always a real, renderable style.
 */
export function autoSelectStyle(seed: string, hint?: string): VisualStyle {
  if (hint) {
    const named = VISUAL_STYLES.find((s) => s.id === hint.trim().toLowerCase());
    if (named) return named;
  }
  return VISUAL_STYLES[hashString(seed) % VISUAL_STYLES.length];
}

/**
 * Keyword → style, for picking an art direction that suits the SUBJECT rather
 * than one drawn from a hat.
 *
 * Deliberately a lookup table and not an LLM call: it runs on every keystroke of
 * the estimate and must be instant and offline. The brain can still override by
 * passing an explicit hint to autoSelectStyle; this is the floor, not the
 * ceiling. Order matters — the first matching entry wins, so the more specific
 * subjects are listed first.
 */
const CONTENT_HINTS: { pattern: RegExp; style: string }[] = [
  { pattern: /\b(architect|infrastructur|schema|diagram|system design|topolog)/i, style: 'blueprint' },
  { pattern: /\b(terminal|cli|shell|command|bash|kernel|compiler)/i, style: 'terminal' },
  { pattern: /\b(brainstorm|workshop|retro|sketch|idea|whiteboard)/i, style: 'whiteboard' },
  { pattern: /\b(history|heritage|archive|tradition|founded|century)/i, style: 'heritage' },
  { pattern: /\b(launch|announce|campaign|brand|poster|marketing)/i, style: 'retro-print' },
  { pattern: /\b(children|kids|fun|game|playful|cute|mascot)/i, style: 'kawaii' },
  { pattern: /\b(nature|calm|wellness|mindful|garden|watercolou?r)/i, style: 'watercolor' },
  { pattern: /\b(security|threat|incident|breach|risk|attack)/i, style: 'neon' },
];

/**
 * Best-effort style suggestion from the document itself. Returns a style id, or
 * undefined when nothing matches strongly enough — in which case the caller
 * falls back to the seeded hash, which is still stable per document.
 */
export function pickStyleForContent(text: string): string | undefined {
  // Only the opening matters: a hint buried on page 40 is not what the deck is
  // about, and scanning a 200 KB paste on every keystroke would jank the field.
  const head = text.slice(0, 4000);
  return CONTENT_HINTS.find((h) => h.pattern.test(head))?.style;
}

/** The minimum of a brain this module needs — injected so it stays testable
 *  without a model, and so Gemini/Ollama/WebLLM all satisfy it. */
export interface StyleChooser {
  complete(
    messages: { role: 'system' | 'user' | 'assistant'; content: string }[],
    opts?: { maxTokens?: number; signal?: AbortSignal },
  ): Promise<string>;
}

/** Prompt kept tiny on purpose: this runs once per build, before the slide
 *  calls, and every token here competes with the document for the ~4k window. */
function stylePrompt(text: string): { role: 'system' | 'user'; content: string }[] {
  const catalogue = VISUAL_STYLES.map((s) => `${s.id} — ${s.blurb}`).join('\n');
  return [
    {
      role: 'system',
      content: [
        'Choose the visual style for a slide deck built from the document below.',
        'Reply with the style id ONLY — one word, no punctuation, no explanation.',
        'Styles:',
        catalogue,
      ].join('\n'),
    },
    { role: 'user', content: `Document opening:\n"""\n${text.slice(0, 1200)}\n"""\n\nStyle id:` },
  ];
}

/**
 * Ask the on-device brain which style suits the document.
 *
 * THE FALLBACK CHAIN IS THE POINT. A small local model asked an open question
 * will sometimes answer with a sentence, a style that doesn't exist, or nothing
 * at all — so this never lets the model's answer be load-bearing:
 *
 *   brain names a real style   → use it
 *   brain waffles / errors     → keyword table (pickStyleForContent)
 *   no keyword matches         → seeded hash, stable per document
 *
 * Every rung is deterministic except the first, so a deck ALWAYS gets a style
 * and the same document keeps getting the same one when the model is absent.
 * Never throws: a style choice must not be able to fail a build.
 */
export async function chooseStyleWithBrain(
  text: string,
  brain: StyleChooser | null | undefined,
  signal?: AbortSignal,
): Promise<VisualStyle> {
  if (brain) {
    try {
      const reply = await brain.complete(stylePrompt(text), { maxTokens: 12, signal });
      // Models like to answer "I'd pick blueprint." — take the first id that
      // appears anywhere in the reply rather than demanding a bare word.
      const said = reply.toLowerCase();
      const hit = VISUAL_STYLES.find((s) => said.includes(s.id));
      if (hit) return hit;
    } catch {
      /* fall through — a style is never worth failing the build over */
    }
  }
  return autoSelectStyle(text, pickStyleForContent(text));
}

/** The full design auto-select produces: everything the AI gets to decide, all
 *  drawn from CURATED OPTIONS. Note there is no raw colour here — the model
 *  picks a style (which brings a vetted palette) and a colour effect, never hex,
 *  because a model emitting its own colours is exactly how every deck ends up
 *  an unreadable mess (see presentation.ts's separation-of-concerns note). */
export interface DesignChoice {
  style: VisualStyle;
  colorEffect: ColorEffect;
}

/** ONE prompt, both decisions. The two catalogues are short and the reply is a
 *  handful of tokens, so asking for style AND effect together costs barely more
 *  than style alone — and it is genuinely one call, which is what the deck build
 *  wants before it starts writing slides. */
function designPrompt(text: string): { role: 'system' | 'user'; content: string }[] {
  const styles = VISUAL_STYLES.map((s) => `${s.id} — ${s.blurb}`).join('\n');
  const effects = COLOR_EFFECTS.map((e) => e.id).join(', ');
  return [
    {
      role: 'system',
      content: [
        'Choose the visual design for a slide deck built from the document below.',
        'Pick ONE style and ONE colour effect from the lists. Reply with just the two ids, e.g. "blueprint spotlight".',
        'STYLE (sets palette, type and texture):',
        styles,
        `EFFECT (a colour wash; use "none" for a plain backdrop): ${effects}`,
      ].join('\n'),
    },
    { role: 'user', content: `Document opening:\n"""\n${text.slice(0, 1200)}\n"""\n\nstyle and effect:` },
  ];
}

/**
 * Decide the WHOLE design for an auto-select build in a single AI call: a style
 * and a colour effect, each chosen from its catalogue.
 *
 * Same robustness contract as {@link chooseStyleWithBrain}, applied PER FIELD —
 * the two decisions fall back independently, so a reply that names a real style
 * but garbles the effect still yields a good style with a safe 'none' effect
 * rather than discarding the whole answer:
 *
 *   style:  brain's id → keyword table → seeded hash   (always a real style)
 *   effect: brain's id → 'none'                        (cosmetic; safe default)
 *
 * Never throws; with no brain it degrades to the deterministic style and no
 * effect, so an offline build still gets a sensible, stable design.
 */
export async function chooseDesignWithBrain(
  text: string,
  brain: StyleChooser | null | undefined,
  signal?: AbortSignal,
): Promise<DesignChoice> {
  let style = autoSelectStyle(text, pickStyleForContent(text));
  let colorEffect = getColorEffect('none');

  if (brain) {
    try {
      const said = (await brain.complete(designPrompt(text), { maxTokens: 24, signal })).toLowerCase();
      const s = VISUAL_STYLES.find((x) => said.includes(x.id));
      if (s) style = s;
      // Only a NON-none effect id counts as a choice — 'none' is the default, and
      // scanning for it would false-match the word "none" in a chatty reply.
      const e = COLOR_EFFECTS.find((x) => x.id !== 'none' && said.includes(x.id));
      if (e) colorEffect = e;
    } catch {
      /* keep the deterministic fallbacks — a design must not fail a build */
    }
  }
  return { style, colorEffect };
}

// Theme + layout → one stylesheet, as text.
//
// This is the CSS half of "a question is a slide". quizLayout owns the RULES (8%
// frame, four type tiers, 72ch measure, the fit escalation); this module turns them
// into declarations, and it is the only place in the runtime that knows CSS.
//
// THREE THINGS IT MUST GET RIGHT, in order of how badly each one bites:
//
//  1. SCOPING. The same text is injected into the extension's side panel — a page
//     with its own design system — and into a standalone exported file. So every
//     selector is prefixed with a scope class, and there is not one bare `body`,
//     `*` or element selector in here. A leaked `.option` rule would silently
//     restyle the studio.
//  2. TOKENS, NOT LITERALS. Colours land as custom properties on the scope root,
//     which is what lets the runtime re-theme a live preview by writing four
//     variables instead of regenerating and re-parsing a stylesheet on every
//     colour-picker drag.
//  3. FLUIDITY. The deck composes onto a fixed 1280×720 canvas and can do pixel
//     arithmetic. A quiz runs at 380px in a side panel and 2560px on a projector,
//     so every size is a `clamp()` derived from quizLayout's tiers — same ratios,
//     same floors, no measuring.
//
// Pure: in → strings. Tested by asserting the emitted text.

import {
  FRAME_RATIO,
  OPTION_MEASURE_CH,
  PANEL_MAX_PX,
  PROMPT_MEASURE_CH,
  tierPx,
  type FitPlan,
  type OptionStyle,
  type QuizTier,
  type RenderQuestionLayout,
} from './quizLayout';
import { feedbackCss, resolveScreenTransition, revealCss, reducedMotionCss, screenTransitionCss, springMs, springToBezier, staggerPlan, type ScreenKind } from './quizMotion';
import type { CourseTheme, ResolvedLook } from './quizCourse';

/** The scope class the runtime puts on its root element. Every selector below is
 *  prefixed with it. */
export const QZ_SCOPE = 'qz-root';

// ── colour helpers ───────────────────────────────────────────────────────────

/** #rgb / #rrggbb → [r,g,b]. Returns null for anything else so a bad value falls
 *  back rather than producing `rgba(NaN…)`. */
export function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1];
  if (h.length === 3) return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function rgba(hex: string, alpha: number): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${round(alpha)})`;
}

/** Darken toward black by `amount` (0–1). Used for the derived hover shade so an
 *  author who picks one brand colour still gets a press state. */
export function darken(hex: string, amount: number): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const f = 1 - Math.min(1, Math.max(0, amount));
  return `#${rgb.map((c) => Math.round(c * f).toString(16).padStart(2, '0')).join('')}`;
}

/** Relative luminance (WCAG 2.x). */
export function luminance(hex: string): number {
  const rgb = parseHex(hex) ?? [0, 0, 0];
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio between two hexes, 1–21. The number the design check reports —
 *  a ratio, not a pass/fail, because the author deserves to see how close it is. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

/** Is this palette light or dark? Decides scrims, shadows and the option card's
 *  base — a dark theme needs a lighter card, not a darker one. */
export function isDarkTheme(theme: Pick<CourseTheme, 'backdrop'>): boolean {
  const first = theme.backdrop.stops[0] ?? '#ffffff';
  return luminance(first) < 0.4;
}

/**
 * Ink that stays legible ON the brand colour — for a filled button's label.
 *
 * MEASURED, not guessed. This used to be `luminance(brand) > 0.45 ? dark : white`, and a
 * 0.45 threshold is far above the real crossover (~0.18): every mid-tone brand — a
 * blue-400, a soft coral, anything a dark palette uses as its accent — got WHITE text at
 * around 2.5:1, well under AA, on the most-clicked control in the product. Comparing the
 * two candidates cannot be wrong at any threshold, so it does not have one.
 */
export function inkOnBrand(brand: string): string {
  return contrastRatio('#141414', brand) >= contrastRatio('#ffffff', brand) ? '#141414' : '#ffffff';
}

/** `over` at `alpha` composited onto `base`, as a hex. Plain source-over — what the
 *  browser does when a translucent card sits on the backdrop. */
export function blend(over: string, alpha: number, base: string): string {
  const a = parseHex(over);
  const b = parseHex(base);
  if (!a || !b) return over;
  const k = Math.min(1, Math.max(0, alpha));
  const mix = a.map((c, i) => Math.round(c * k + b[i] * (1 - k)));
  return `#${mix.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * THE COLOUR A CARD ACTUALLY ENDS UP, which is the only one worth measuring contrast
 * against.
 *
 * `--qz-card` is the surface at 66% (10% on a dark palette) OVER the backdrop, so the
 * card is never the surface colour. The design check used to compare ink against the raw
 * surface and therefore reported a ratio nobody could see: on the default theme it read
 * white, while the card renders as the surface blended into pink. Optimistic by about
 * half a point there, and much worse for any palette whose backdrop is far from its
 * surface — which is exactly the case an author needs warning about.
 *
 * The alphas are read from the same place the tokens set them, so the check cannot drift
 * away from the render.
 */
export const CARD_ALPHA = { light: 0.66, dark: 0.1 } as const;

/** The alpha each state chip washes its own colour at. Exported for the same reason as
 *  `CARD_ALPHA`: the contrast check has to measure the wash the browser will paint, and a
 *  second copy of these numbers is a check that slowly stops being true. */
export const TINT_ALPHA = { success: 0.14, danger: 0.13, warnLight: 0.16, warnDark: 0.18 } as const;

export function effectiveCard(theme: Pick<CourseTheme, 'backdrop' | 'surface'>): string {
  const dark = isDarkTheme(theme);
  return blend(theme.surface, dark ? CARD_ALPHA.dark : CARD_ALPHA.light, backdropBase(theme));
}

/** The backdrop colour behind a card: the gradient's first stop, which is what the
 *  panel sits over at the top of every screen. */
export function backdropBase(theme: Pick<CourseTheme, 'backdrop'>): string {
  return theme.backdrop.stops[0] ?? '#ffffff';
}

// ── tokens ───────────────────────────────────────────────────────────────────

function clampFont(tier: QuizTier, scale: number): string {
  const { min, ideal, max } = tierPx(tier, scale);
  // CONTAINER-relative (`cqw`), not viewport-relative (`vw`), and that distinction is the
  // whole point of this function.
  //
  // With `vw`, type sized itself against the WINDOW while the 8% frame sized itself against
  // the PANEL — so the two halves of one design system disagreed. Measured in a real
  // browser: at a 1400px viewport, a 319px panel and a 788px panel both rendered the prompt
  // at 34px, while their frames correctly differed (30px vs 56px). The studio's embedded
  // preview therefore showed type scaled for the whole window inside a narrow panel, which
  // is exactly the "too big and cramped" look it had.
  //
  // `.qz-root` declares `container-type: inline-size`, so `cqw` resolves against the panel
  // in an embedded preview AND against the page in an exported course (where the root IS
  // the page). One rule, correct in both.
  //
  // Both ends stay absolute px: the floor is the legibility limit, the ceiling stops a 4K
  // display producing a 90px question.
  const cqw = round((ideal / PANEL_MAX_PX) * 100);
  return `clamp(${min}px, ${cqw}cqw, ${max}px)`;
}

/**
 * The custom properties. Written to the scope root, so re-theming a live preview
 * is four `style.setProperty` calls rather than a stylesheet rebuild.
 */
export function themeTokens(theme: CourseTheme): Record<string, string> {
  const dark = isDarkTheme(theme);
  const brandStrong = theme.brandStrong ?? darken(theme.brand, 0.18);
  const scale = theme.typeScale ?? 1;
  const spring = theme.motion.spring;

  return {
    '--qz-brand': theme.brand,
    '--qz-brand-strong': brandStrong,
    '--qz-brand-tint': rgba(theme.brand, 0.1),
    '--qz-brand-ink': inkOnBrand(theme.brand),
    '--qz-ink': theme.ink,
    '--qz-ink-soft': theme.inkSoft,
    '--qz-surface': theme.surface,
    // The card and panel are the surface at partial alpha over the backdrop — the
    // reference prototype's frosted look, and it is why the backdrop gradient
    // reads through the whole page instead of stopping at the panel's edge.
    '--qz-card': rgba(theme.surface, dark ? 0.1 : 0.66),
    '--qz-panel': rgba(theme.surface, dark ? 0.14 : 0.72),
    '--qz-line': rgba(theme.ink, dark ? 0.16 : 0.08),
    '--qz-success': theme.success,
    '--qz-success-tint': rgba(theme.success, TINT_ALPHA.success),
    '--qz-success-ring': rgba(theme.success, 0.6),
    '--qz-success-glow': rgba(theme.success, 0.45),
    '--qz-danger': theme.danger,
    '--qz-danger-tint': rgba(theme.danger, TINT_ALPHA.danger),
    '--qz-danger-ring': rgba(theme.danger, 0.6),
    '--qz-danger-glow': rgba(theme.danger, 0.4),
    // The third state. Derived when the theme predates the field — a dark palette needs
    // a LIGHT amber, and the literal it replaced (#B45309 on a 16% #F59E0B wash) was
    // invisible on one.
    '--qz-warn': warnColour(theme),
    '--qz-warn-tint': rgba(warnColour(theme), dark ? TINT_ALPHA.warnDark : TINT_ALPHA.warnLight),
    '--qz-radius': `${theme.radius}px`,
    '--qz-radius-sm': `${theme.radiusSm}px`,
    '--qz-font': theme.fontStack,
    // A shadow is an absence of light, so it is cast in BLACK regardless of the palette.
    // It used to be `rgba(ink, …)`, which is the same thing on a light theme (ink is
    // near-black) and a white 50% GLOW on a dark one — a halo around the panel that
    // nobody would have chosen, and that nothing caught because there were no dark themes.
    '--qz-panel-shadow': `0 18px 50px rgba(0, 0, 0, ${round(dark ? 0.55 : 0.12)})`,
    '--qz-frame': `${round(FRAME_RATIO * 100)}cqw`,
    '--qz-fs-prompt': clampFont('prompt', scale),
    '--qz-fs-option': clampFont('option', scale),
    '--qz-fs-meta': clampFont('meta', scale),
    '--qz-fs-detail': clampFont('detail', scale),
    '--qz-ease': springToBezier(spring),
    '--qz-dur': `${springMs(spring)}ms`,
    '--qz-backdrop': backdropValue(theme),
    // The image and its veil are separate tokens so the scrim slider can move without
    // re-reading (or re-encoding) a multi-megabyte data URI.
    '--qz-bg-image': theme.backgroundImage ? `url("${cssUrl(theme.backgroundImage)}")` : 'none',
    '--qz-bg-scrim': scrimColour(theme),
  };
}

/**
 * The amber third state, from the theme or derived.
 *
 * Derived rather than constant because "amber" is not one colour: on a light palette it
 * has to be dark enough to read as text on a pale wash, and on a dark one light enough
 * to read on a dark wash. One literal cannot be both, which is precisely how the old
 * hardcoded pair failed.
 */
export function warnColour(theme: Pick<CourseTheme, 'warning' | 'backdrop'>): string {
  if (theme.warning) return theme.warning;
  return isDarkTheme(theme) ? '#FCD34D' : '#B45309';
}

/**
 * The veil over a background image.
 *
 * A LIGHT theme veils with its own surface colour and a DARK theme with its ink —
 * which sounds obvious and is the thing that gets it wrong when you use black
 * everywhere: a 55% black wash over a photograph behind dark-on-light body copy makes
 * the copy unreadable rather than more readable. The veil has to move the background
 * TOWARDS the page's own base, not towards black.
 */
function scrimColour(theme: CourseTheme): string {
  const alpha = Math.min(0.95, Math.max(0, theme.backgroundScrim ?? 0.55));
  return rgba(isDarkTheme(theme) ? theme.ink : theme.surface, alpha);
}

/** Escape a data URI for use inside `url("…")`. Data URIs are base64 and contain no
 *  quotes in practice, but an SVG data URI is not base64 and absolutely can. */
function cssUrl(uri: string): string {
  return uri.replace(/["\\]/g, (ch) => `\\${ch}`);
}

function backdropValue(theme: CourseTheme): string {
  const stops = theme.backdrop.stops.length >= 2 ? theme.backdrop.stops : [theme.backdrop.stops[0] ?? '#fff', theme.surface];
  const pcts = stops.map((_, i) => Math.round((i / (stops.length - 1)) * 100));
  const linear = `linear-gradient(135deg, ${stops.map((c, i) => `${c} ${pcts[i]}%`).join(', ')})`;
  if (!theme.backdrop.highlight) return linear;
  // The prototype's top-right bloom, in front of the gradient.
  return `radial-gradient(1100px 720px at 82% 12%, ${rgba(theme.surface, 0.65)}, ${rgba(theme.surface, 0)} 60%), ${linear}`;
}

/** Tokens as a `style` attribute value, for the export's static HTML. */
export function tokensToInlineStyle(tokens: Record<string, string>): string {
  return Object.entries(tokens)
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
}

// ── the stylesheet ───────────────────────────────────────────────────────────

export interface StylesheetOptions {
  theme: CourseTheme;
  /** The look actually resolved for the current question, so the flash/ring
   *  effects match the per-question override rather than the course default. */
  look?: Pick<ResolvedLook, 'screenTransition' | 'reveal' | 'staggerMs' | 'feedback'>;
  screen?: ScreenKind;
  /** Longest option count in play, so the stagger budget is computed against the
   *  real list rather than an assumed four. */
  optionCount?: number;
  scope?: string;
}

/**
 * The whole stylesheet for one mount.
 *
 * Regenerated when the LAYOUT-affecting inputs change (transition, reveal,
 * feedback, option count) — not on every colour tweak, which is what the tokens
 * are for.
 */
export function buildStylesheet(opts: StylesheetOptions): string {
  const { theme } = opts;
  const scopeClass = opts.scope ?? QZ_SCOPE;
  const scope = `.${scopeClass}`;
  const look = opts.look ?? {
    screenTransition: theme.motion.screenTransition,
    reveal: theme.motion.reveal === 'narration' ? 'stagger' : theme.motion.reveal,
    staggerMs: theme.motion.staggerMs,
    feedback: theme.motion.feedback,
  };
  const reveal = look.reveal === 'narration' ? 'stagger' : look.reveal;
  const transition = resolveScreenTransition(look.screenTransition, opts.screen ?? 'quiz');
  const plan = staggerPlan(reveal, look.staggerMs, opts.optionCount ?? 4);
  const easing = 'var(--qz-ease)';

  return [
    base(scope),
    frame(scope),
    rail(scope),
    videoScreen(scope),
    questionScreen(scope),
    optionStyles(scope),
    feedbackStates(scope),
    resultsScreen(scope),
    screenTransitionCss(transition, scope, easing),
    revealCss(plan, scope, easing),
    feedbackCss(look.feedback, scope),
    // LAST: order decides which equal-specificity rule wins, and this one must.
    reducedMotionCss(scope, theme.motion.reduceMotion),
  ]
    .filter(Boolean)
    .join('\n\n');
}

function base(s: string): string {
  return [
    // `container-type: inline-size` is what makes `cqw` (used by --qz-frame) mean
    // "percent of the PANEL", not of the viewport. Without it a preview embedded
    // in a 380px side panel would take its 8% frame from the whole window and the
    // composition would be wrong in exactly the place nobody looks.
    `${s} {`,
    '  container-type: inline-size;',
    '  font-family: var(--qz-font);',
    '  color: var(--qz-ink);',
    '  background: var(--qz-backdrop);',
    '  -webkit-font-smoothing: antialiased;',
    '  text-rendering: optimizeLegibility;',
    '  display: flex;',
    '  flex-direction: column;',
    '  min-height: 100%;',
    '  position: relative;',
    '  isolation: isolate;',
    '}',
    `${s} *, ${s} *::before, ${s} *::after { box-sizing: border-box; }`,
    // Every element the runtime creates is reset here rather than relying on a
    // global reset, because in the extension there is no global reset to rely on.
    `${s} h1, ${s} h2, ${s} h3, ${s} p, ${s} ol, ${s} ul, ${s} fieldset, ${s} legend { margin: 0; padding: 0; border: 0; }`,
    `${s} ol, ${s} ul { list-style: none; }`,
    `${s} button { font: inherit; color: inherit; cursor: pointer; }`,
    // ── `hidden` HAS TO WIN, and only `!important` makes it. ──────────────────
    //
    // The UA sheet's `[hidden] { display: none }` is an attribute selector in the
    // user-agent origin, and ANY author `display` beats it — so `.qz-btn { display:
    // inline-flex }` quietly un-hid every control the runtime hides. Found by looking at
    // a screenshot: the "Next question" button was on screen beside "Check answer" from
    // the moment a question appeared, and clicking it walked straight past the question
    // WITHOUT ANSWERING IT. A gate that a stylesheet can open is not a gate, which is why
    // `advanceQuestion` now also refuses on its own (see quizRuntime) — this rule is the
    // visual half of that fix, not the whole of it.
    `${s} [hidden] { display: none !important; }`,
    // The one screen-reader-only utility, spelled out rather than imported: the
    // export cannot depend on the app's CSS.
    `${s} .qz-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }`,
    // WCAG 2.2 focus visibility: a 3px ring at 40% brand, offset so it never sits
    // on the element's own border and disappear.
    `${s} :focus-visible { outline: 3px solid ${'var(--qz-brand-tint)'}; outline: 3px solid color-mix(in srgb, var(--qz-brand) 45%, transparent); outline-offset: 3px; }`,
    // The background image is TWO pseudo-elements on the root: the picture, then the
    // veil. Painting it as an extra layer of the root's own `background` shorthand
    // would work too, but then the scrim would have to be baked into the same
    // declaration — and a scrim slider that rewrites a 2 MB url() sixty times a second
    // is not a slider, it is a stall.
    `${s}::before, ${s}::after { content: ''; position: absolute; inset: 0; pointer-events: none; z-index: -1; }`,
    `${s}::before { background-image: var(--qz-bg-image); background-size: cover; background-position: center; }`,
    `${s}::after { background: var(--qz-bg-scrim); }`,
    // No image → no layers at all, so a course without one pays nothing and the
    // gradient backdrop is untouched. Note the missing space before `::before`: with
    // one, this becomes a DESCENDANT selector and hides every pseudo-element in the
    // subtree — including the option cards' own decoration.
    `${s}:not([data-bg])::before, ${s}:not([data-bg])::after { display: none; }`,
    `${s} .qz-flash { position: absolute; inset: 0; z-index: 90; pointer-events: none; opacity: 0; }`,
    `${s} .qz-flash.ok { background: radial-gradient(circle at 50% 45%, var(--qz-success-ring), var(--qz-success-tint) 70%); }`,
    `${s} .qz-flash.no { background: radial-gradient(circle at 50% 45%, var(--qz-danger-ring), var(--qz-danger-tint) 70%); }`,
  ].join('\n');
}

function frame(s: string): string {
  return [
    // THE 8% FRAME. One measurement (of width), spent equally on all four sides —
    // the deck's rule and the deck's reason: a frame is a band of air, and 8% of
    // width across with 8% of height down is two margins wearing one number.
    `${s} .qz-stage {`,
    '  flex: 1;',
    '  display: flex;',
    '  flex-direction: column;',
    `  padding: clamp(16px, var(--qz-frame), 56px);`,
    `  max-width: ${PANEL_MAX_PX + 300}px;`,
    '  width: 100%;',
    '  margin: 0 auto;',
    '  gap: 14px;',
    '}',
    `${s} .qz-topbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }`,
    `${s} .qz-brandrow { display: flex; align-items: center; gap: 10px; min-width: 0; }`,
    // ── THE MARK IS PLACED, NOT REPAINTED ────────────────────────────────────
    //
    // This was a brand-coloured disc with the logo cropped to fill it, and both halves
    // of that were the course deciding things about someone else's artwork. The colour
    // showed THROUGH every transparent PNG — so choosing a brand colour silently
    // reskinned the logo, and a mark drawn in its own colours came out as a knockout
    // on magenta — and `cover` on a fixed square cropped the sides off any wordmark
    // that was not square to begin with.
    //
    // So: no plate, no crop. The row sets the mark's HEIGHT (which is what makes a
    // header line up) and the width follows the artwork's own ratio, `contain` so
    // nothing is ever cut. A logo that wants a circular badge behind it is a logo with
    // a circular badge in the file.
    `${s} .qz-logo { height: 34px; width: auto; max-width: 168px; display: flex; align-items: center; flex: none; }`,
    `${s} .qz-logo img { height: 100%; width: auto; max-width: 100%; object-fit: contain; display: block; }`,
    `${s} .qz-wordmark { font-weight: 700; font-size: var(--qz-fs-meta); letter-spacing: -0.01em; }`,
    `${s} .qz-unit-label { font-weight: 700; font-size: var(--qz-fs-meta); color: var(--qz-brand); letter-spacing: .08em; text-transform: uppercase; }`,
    `${s} .qz-eyebrow { color: var(--qz-brand); font-weight: 700; text-transform: uppercase; letter-spacing: .14em; font-size: var(--qz-fs-meta); }`,
    `${s} .qz-panel {`,
    '  width: 100%;',
    `  max-width: ${PANEL_MAX_PX}px;`,
    '  margin: 0 auto;',
    '  background: var(--qz-panel);',
    '  border: 1px solid var(--qz-line);',
    '  border-radius: calc(var(--qz-radius) + 8px);',
    '  padding: clamp(18px, 4cqw, 46px);',
    '  box-shadow: var(--qz-panel-shadow);',
    '  backdrop-filter: blur(6px);',
    '}',
    `${s} .qz-body { flex: 1; display: flex; align-items: center; justify-content: center; min-height: 0; }`,
    `${s} .qz-btn {`,
    '  font-weight: 700;',
    '  font-size: var(--qz-fs-option);',
    '  color: var(--qz-brand-ink);',
    '  background: var(--qz-brand);',
    '  border: none;',
    '  border-radius: 999px;',
    '  padding: 13px 26px;',
    '  display: inline-flex;',
    '  align-items: center;',
    '  gap: 8px;',
    `  box-shadow: 0 10px 24px color-mix(in srgb, var(--qz-brand) 28%, transparent);`,
    '  transition: transform 160ms var(--qz-ease), box-shadow 160ms var(--qz-ease), background 160ms var(--qz-ease);',
    '}',
    `${s} .qz-btn:hover:not(:disabled) { background: var(--qz-brand-strong); transform: translateY(-2px); }`,
    `${s} .qz-btn:active:not(:disabled) { transform: translateY(0); }`,
    `${s} .qz-btn:disabled { opacity: .5; cursor: default; box-shadow: none; }`,
    `${s} .qz-btn.ghost { background: transparent; color: var(--qz-brand); box-shadow: none; border: 2px solid color-mix(in srgb, var(--qz-brand) 35%, transparent); padding: 10px 20px; }`,
    `${s} .qz-btn.ghost:hover:not(:disabled) { background: var(--qz-brand-tint); transform: none; }`,
    `${s} .qz-badge-preview { position: absolute; top: 10px; right: 12px; z-index: 95; font-size: 11px; font-weight: 800; letter-spacing: .12em; padding: 4px 9px; border-radius: 999px; background: var(--qz-ink); color: var(--qz-surface); opacity: .82; }`,
  ].join('\n');
}

function rail(s: string): string {
  return [
    // THE UNIT RAIL — one dot per unit, never per question. It answers "where am I
    // in the course"; the bar under it answers "where am I in this quiz". Merging
    // them is how a learner loses the plot at unit 4.
    `${s} .qz-rail { display: flex; align-items: center; gap: 0; width: 100%; }`,
    `${s} .qz-rail-item { display: flex; align-items: center; flex: 1; min-width: 0; }`,
    `${s} .qz-rail-item:last-child { flex: none; }`,
    `${s} .qz-rail-dot {`,
    '  width: 12px; height: 12px; border-radius: 50%; flex: none;',
    '  border: 2px solid color-mix(in srgb, var(--qz-ink) 22%, transparent);',
    '  background: transparent;',
    '  transition: background 200ms var(--qz-ease), border-color 200ms var(--qz-ease), transform 200ms var(--qz-ease);',
    '}',
    `${s} .qz-rail-line { flex: 1; height: 3px; border-radius: 2px; background: color-mix(in srgb, var(--qz-ink) 12%, transparent); min-width: 8px; }`,
    `${s} .qz-rail-item.done .qz-rail-dot { background: var(--qz-brand); border-color: var(--qz-brand); }`,
    `${s} .qz-rail-item.done .qz-rail-line { background: var(--qz-brand); }`,
    // The "you are here" marker: bigger, ringed, and the only filled-with-a-halo
    // dot, so position reads at a glance without counting.
    `${s} .qz-rail-item.current .qz-rail-dot { background: var(--qz-brand); border-color: var(--qz-brand); transform: scale(1.34); box-shadow: 0 0 0 4px var(--qz-brand-tint); }`,
    `${s} .qz-rail-btn { background: none; border: 0; padding: 6px 2px; display: flex; align-items: center; }`,
    `${s} .qz-rail-btn:disabled { cursor: default; }`,
    `${s} .qz-rail-num { font-size: var(--qz-fs-meta); font-weight: 700; color: var(--qz-ink-soft); padding: 0 6px; }`,
    `${s} .qz-rail-item.current .qz-rail-num { color: var(--qz-brand); }`,
    `${s} .qz-rail-title { font-size: var(--qz-fs-meta); color: var(--qz-ink-soft); padding: 0 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 14ch; }`,
    // Compact fallback: below 768px (and past ~8 units) the rail is a counter plus
    // a bar. NEVER a horizontally scrolling rail — a progress indicator you have to
    // scroll to read is not a progress indicator.
    `${s} .qz-rail-compact { display: flex; align-items: center; gap: 10px; width: 100%; }`,
    `${s} .qz-rail-compact-label { font-size: var(--qz-fs-meta); font-weight: 700; color: var(--qz-brand); white-space: nowrap; }`,
    `${s} .qz-progress { height: 7px; border-radius: 999px; background: color-mix(in srgb, var(--qz-ink) 8%, transparent); overflow: hidden; flex: 1; }`,
    `${s} .qz-progress > i { display: block; height: 100%; width: 0; border-radius: 999px; background: linear-gradient(90deg, var(--qz-brand), color-mix(in srgb, var(--qz-brand) 55%, white)); transition: width 500ms var(--qz-ease); }`,
  ].join('\n');
}

function videoScreen(s: string): string {
  return [
    `${s} .qz-video-wrap { width: 100%; max-width: ${PANEL_MAX_PX + 160}px; margin: 0 auto; }`,
    `${s} .qz-video-frame { position: relative; width: 100%; aspect-ratio: 16 / 9; background: #000; border-radius: var(--qz-radius); overflow: hidden; box-shadow: var(--qz-panel-shadow); }`,
    `${s} .qz-video-frame > video, ${s} .qz-video-frame > canvas { width: 100%; height: 100%; display: block; object-fit: contain; background: #000; }`,
    `${s} .qz-video-note { margin-top: 12px; font-size: var(--qz-fs-meta); color: var(--qz-ink-soft); font-weight: 600; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }`,
    // The deck-backed unit's own transport, since a live-rendered presentation has
    // no native <video> controls to inherit.
    `${s} .qz-deck-bar { display: flex; align-items: center; gap: 10px; margin-top: 10px; }`,
    `${s} .qz-deck-bar .qz-progress { cursor: pointer; }`,
    `${s} .qz-time { font-size: var(--qz-fs-meta); color: var(--qz-ink-soft); font-variant-numeric: tabular-nums; white-space: nowrap; }`,
    `${s} .qz-iconbtn { width: 38px; height: 38px; border-radius: 50%; border: 0; background: var(--qz-brand); color: var(--qz-brand-ink); display: grid; place-items: center; flex: none; }`,
  ].join('\n');
}

function questionScreen(s: string): string {
  return [
    // MEASURE: the prompt is capped at 72ch because a line longer than that loses
    // the reader between the end of one line and the start of the next — and a lost
    // reader in an assessment reads the question twice.
    `${s} .qz-prompt {`,
    '  font-size: var(--qz-fs-prompt);',
    '  line-height: 1.22;',
    '  font-weight: 700;',
    '  letter-spacing: -0.01em;',
    `  max-width: ${PROMPT_MEASURE_CH}ch;`,
    '  margin: 10px 0 22px;',
    // `pretty` asks the engine for widow control; bindWidow() in quizLayout is the
    // belt to this suspenders for engines that ignore it.
    '  text-wrap: pretty;',
    '}',
    `${s} .qz-q > .qz-eyebrow { display: block; margin-bottom: 12px; }`,
    `${s} .qz-media { margin: 4px 0 16px; border-radius: var(--qz-radius-sm); overflow: hidden; background: var(--qz-card); }`,
    `${s} .qz-media img { display: block; width: 100%; max-height: 40cqh; object-fit: contain; }`,
    `${s} .qz-options { display: grid; }`,
    // The fit plan's numbers arrive as custom properties, so a re-fit is two
    // property writes rather than a stylesheet rebuild.
    `${s} .qz-options { grid-template-columns: repeat(var(--qz-cols, 1), minmax(0, 1fr)); gap: var(--qz-gap, 14px); }`,
    // ESCALATION STEP 4: the list scrolls INSIDE its own box. The footer (Check
    // answer, the hint, the rewatch button) must never be pushed off-screen — an
    // unreachable submit button is a broken question, and this is the rule that
    // guarantees it cannot happen however many options there are.
    `${s} .qz-options.scrolls { max-height: 52cqh; overflow-y: auto; padding-right: 4px; }`,
    `${s} .qz-foot { margin-top: 22px; min-height: 52px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }`,
    `${s} .qz-hint { font-size: var(--qz-fs-meta); font-weight: 600; color: var(--qz-ink-soft); flex: 1; min-width: 12ch; }`,
    `${s} .qz-hint.err { color: var(--qz-danger); }`,
    `${s} .qz-hint.ok { color: var(--qz-success); }`,
    `${s} .qz-explain { margin-top: 14px; font-size: var(--qz-fs-detail); line-height: 1.5; color: var(--qz-ink-soft); border-left: 3px solid var(--qz-brand); padding-left: 12px; }`,
    // ── layouts ──
    // Each is a handful of declarations because the work was done in quizLayout:
    // by the time we are here, the arrangement and its fit are already decided.
    `${s} .qz-q.layout-hero .qz-prompt { font-size: calc(var(--qz-fs-prompt) * 1.28); margin-bottom: 26px; }`,
    `${s} .qz-q.layout-duo .qz-option { min-height: 92px; align-items: center; justify-content: center; text-align: center; flex-direction: column; gap: 8px; }`,
    `${s} .qz-q.layout-duo .qz-option .qz-opt-label { font-weight: 700; }`,
    `${s} .qz-q.layout-compact .qz-option { padding: 10px 14px; }`,
    `${s} .qz-q.layout-compact .qz-opt-badge { width: 26px; height: 26px; font-size: 12px; }`,
    `${s} .qz-q.layout-aside { display: grid; gap: clamp(14px, 3cqw, 28px); }`,
    `@container (min-width: 620px) { ${s} .qz-q.layout-aside { grid-template-columns: 0.9fr 1.1fr; align-items: start; } }`,
    `${s} .qz-q.layout-aside .qz-media { margin: 0; }`,
  ].join('\n');
}

function optionStyles(s: string): string {
  return [
    // The option is a <label> wrapping a visually-hidden radio: real radio
    // semantics (a radiogroup, arrow-key movement, "3 of 4" announced) with the
    // reference prototype's card look. A <button> could not be any of that.
    `${s} .qz-option {`,
    '  position: relative;',
    '  display: flex;',
    '  align-items: center;',
    '  gap: 14px;',
    '  width: 100%;',
    '  text-align: left;',
    '  font-size: calc(var(--qz-fs-option) * var(--qz-opt-scale, 1));',
    '  line-height: 1.4;',
    '  cursor: pointer;',
    '  transition: transform 140ms var(--qz-ease), border-color 140ms var(--qz-ease), background 140ms var(--qz-ease), box-shadow 140ms var(--qz-ease);',
    '}',
    `${s} .qz-option input { position: absolute; opacity: 0; width: 1px; height: 1px; margin: 0; }`,
    `${s} .qz-opt-label { flex: 1; min-width: 0; max-width: ${OPTION_MEASURE_CH}ch; overflow-wrap: break-word; }`,
    `${s} .qz-opt-badge { flex: none; width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; font-size: .9em; color: var(--qz-brand); background: var(--qz-surface); border: 2px solid var(--qz-brand); transition: all 140ms var(--qz-ease); }`,
    `${s} .qz-opt-state { flex: none; width: 20px; text-align: center; font-weight: 700; opacity: 0; transition: opacity 150ms var(--qz-ease); }`,
    // style: card (the reference)
    `${s} .qz-options.style-card .qz-option, ${s} .qz-options.style-lettered .qz-option { background: var(--qz-card); border: 2px solid var(--qz-line); border-radius: var(--qz-radius-sm); padding: 15px 18px; }`,
    `${s} .qz-options.style-lettered .qz-option { background: transparent; border-color: transparent; padding: 10px 12px; }`,
    `${s} .qz-options.style-lettered .qz-opt-badge { background: var(--qz-brand); color: var(--qz-brand-ink); }`,
    // style: pill
    `${s} .qz-options.style-pill .qz-option { background: var(--qz-card); border: 2px solid var(--qz-line); border-radius: 999px; padding: 12px 20px; }`,
    `${s} .qz-options.style-pill .qz-opt-badge { width: 26px; height: 26px; }`,
    // style: plain — a real radio dot, drawn, so the quietest style still shows
    // selection without relying on the browser's own control.
    `${s} .qz-options.style-plain .qz-option { background: transparent; border: 0; padding: 8px 4px; }`,
    `${s} .qz-options.style-plain .qz-opt-badge { width: 20px; height: 20px; border-radius: 50%; background: transparent; font-size: 0; }`,
    `${s} .qz-options.style-plain .qz-option input:checked ~ .qz-opt-badge { background: var(--qz-brand); box-shadow: inset 0 0 0 3px var(--qz-surface); }`,
    // interaction states
    `${s} .qz-option:not(.disabled):hover { border-color: var(--qz-brand); background: var(--qz-surface); transform: translateY(-2px); box-shadow: 0 10px 26px color-mix(in srgb, var(--qz-brand) 14%, transparent); }`,
    `${s} .qz-option:not(.disabled):hover .qz-opt-badge { background: var(--qz-brand); color: var(--qz-brand-ink); }`,
    // `:has()` puts the focus ring on the CARD rather than on the invisible radio.
    // Without it a keyboard user sees no ring at all, which is the single most
    // common way a custom radio fails WCAG 2.4.7.
    `${s} .qz-option:has(input:focus-visible) { outline: 3px solid color-mix(in srgb, var(--qz-brand) 45%, transparent); outline-offset: 3px; }`,
    `${s} .qz-option:has(input:checked) { border-color: var(--qz-brand); background: var(--qz-surface); }`,
    `${s} .qz-option:has(input:checked) .qz-opt-badge { background: var(--qz-brand); color: var(--qz-brand-ink); }`,
    // answered states
    `${s} .qz-option.correct { border-color: var(--qz-success); background: var(--qz-success-tint); }`,
    `${s} .qz-option.correct .qz-opt-badge { background: var(--qz-success); border-color: var(--qz-success); color: #fff; }`,
    `${s} .qz-option.correct .qz-opt-state { opacity: 1; color: var(--qz-success); }`,
    `${s} .qz-option.wrong { border-color: var(--qz-danger); background: var(--qz-danger-tint); }`,
    `${s} .qz-option.wrong .qz-opt-badge { background: var(--qz-danger); border-color: var(--qz-danger); color: #fff; }`,
    `${s} .qz-option.wrong .qz-opt-state { opacity: 1; color: var(--qz-danger); }`,
    `${s} .qz-option.dim { opacity: .55; }`,
    `${s} .qz-option.disabled { cursor: default; }`,
  ].join('\n');
}

function feedbackStates(s: string): string {
  return [`${s} .qz-panel { transition: box-shadow 200ms var(--qz-ease); }`].join('\n');
}

function resultsScreen(s: string): string {
  return [
    `${s} .qz-results { text-align: center; }`,
    `${s} .qz-trophy { width: 74px; height: 74px; border-radius: 50%; margin: 0 auto 16px; display: grid; place-items: center; background: var(--qz-brand); color: var(--qz-brand-ink); box-shadow: 0 14px 34px color-mix(in srgb, var(--qz-brand) 32%, transparent); }`,
    `@keyframes qz-pop { from { transform: scale(.5); opacity: 0; } to { transform: scale(1); opacity: 1; } }`,
    `${s} .qz-trophy.pop { animation: qz-pop 500ms cubic-bezier(.2,1.3,.4,1) both; }`,
    `${s} .qz-results h2 { font-size: calc(var(--qz-fs-prompt) * 1.2); font-weight: 700; letter-spacing: -0.02em; margin-bottom: 6px; }`,
    `${s} .qz-results .qz-sub { color: var(--qz-ink-soft); font-size: var(--qz-fs-detail); margin: 0 auto 20px; max-width: 46ch; }`,
    `${s} .qz-stats { display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; margin-bottom: 22px; }`,
    `${s} .qz-stat { background: var(--qz-card); border: 1px solid var(--qz-line); border-radius: var(--qz-radius-sm); padding: 14px 20px; min-width: 108px; }`,
    `${s} .qz-stat b { display: block; font-size: calc(var(--qz-fs-option) * 1.3); font-weight: 700; color: var(--qz-brand); }`,
    `${s} .qz-stat small { color: var(--qz-ink-soft); font-size: var(--qz-fs-meta); font-weight: 600; text-transform: uppercase; letter-spacing: .06em; }`,
    // The count behind the percentage. Quieter than the label above it: it is there to
    // be checked, not read.
    `${s} .qz-stat-detail { display: block; margin-top: 2px; color: var(--qz-ink-soft); font-size: var(--qz-fs-meta); opacity: .75; font-variant-numeric: tabular-nums; }`,
    `${s} .qz-warn { color: var(--qz-danger); background: var(--qz-danger-tint); border-radius: 12px; padding: 10px 14px; font-size: var(--qz-fs-meta); font-weight: 600; margin: 0 auto 16px; max-width: 52ch; }`,
    `${s} .qz-section-title { text-align: left; font-size: var(--qz-fs-meta); font-weight: 700; text-transform: uppercase; letter-spacing: .12em; color: var(--qz-brand); margin: 14px 0 10px; }`,
    `${s} .qz-breakdown { text-align: left; display: flex; flex-direction: column; gap: 6px; margin-bottom: 18px; }`,
    `${s} .qz-brow { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 12px; background: var(--qz-card); border: 1px solid var(--qz-line); font-size: var(--qz-fs-meta); }`,
    `${s} .qz-brow .qn { font-weight: 700; flex: none; width: 34px; }`,
    `${s} .qz-brow .qt { flex: 1; color: var(--qz-ink-soft); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`,
    `${s} .qz-chip { flex: none; font-weight: 700; font-size: var(--qz-fs-meta); padding: 4px 10px; border-radius: 999px; }`,
    `${s} .qz-chip.g { background: var(--qz-success-tint); color: var(--qz-success); }`,
    `${s} .qz-chip.a { background: var(--qz-warn-tint); color: var(--qz-warn); }`,
    `${s} .qz-chip.r { background: var(--qz-danger-tint); color: var(--qz-danger); }`,
    `${s} .qz-review { text-align: left; display: flex; flex-direction: column; gap: 10px; margin-bottom: 18px; }`,
    `${s} .qz-rev { border: 1px solid var(--qz-line); border-left: 4px solid var(--qz-brand); background: var(--qz-card); border-radius: 12px; padding: 14px 16px; }`,
    `${s} .qz-rev .q { font-weight: 700; font-size: var(--qz-fs-detail); margin-bottom: 6px; }`,
    `${s} .qz-rev .a { font-size: var(--qz-fs-detail); color: var(--qz-ink-soft); }`,
    `${s} .qz-rev .a b { color: var(--qz-success); }`,
    `${s} .qz-rev .a.why { margin-top: 4px; font-weight: 600; color: var(--qz-ink); }`,
    `${s} .qz-perfect { text-align: center; color: var(--qz-success); font-weight: 700; background: var(--qz-success-tint); border-radius: 12px; padding: 16px; }`,
    `${s} .qz-attest { display: flex; gap: 10px; align-items: flex-start; text-align: left; background: var(--qz-card); border: 1px solid var(--qz-line); border-radius: var(--qz-radius-sm); padding: 14px 16px; margin-bottom: 16px; font-size: var(--qz-fs-detail); }`,
    `${s} .qz-actions { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; margin-top: 16px; }`,
    // The "Up next" handoff card, from the reference prototype: a play mark, a two-line
    // label, and the CTA. Left-aligned inside a centred results panel on purpose — it is
    // a row of content, not a heading.
    `${s} .qz-nextvid {`,
    '  display: flex; align-items: center; gap: 16px; text-align: left;',
    '  background: linear-gradient(135deg, color-mix(in srgb, var(--qz-brand) 10%, transparent), color-mix(in srgb, var(--qz-brand) 4%, transparent));',
    '  border: 1px solid color-mix(in srgb, var(--qz-brand) 20%, transparent);',
    '  border-radius: var(--qz-radius); padding: 18px 20px; margin-top: 8px;',
    '}',
    `${s} .qz-nextvid-play { width: 48px; height: 48px; border-radius: 50%; background: var(--qz-brand); color: var(--qz-brand-ink); display: grid; place-items: center; flex: none; box-shadow: 0 10px 22px color-mix(in srgb, var(--qz-brand) 30%, transparent); }`,
    `${s} .qz-nextvid-play .qz-glyph { width: 20px; height: 20px; }`,
    `${s} .qz-nextvid-txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }`,
    `${s} .qz-nextvid-txt small { text-transform: uppercase; letter-spacing: .1em; font-size: var(--qz-fs-meta); font-weight: 700; color: var(--qz-brand); }`,
    `${s} .qz-nextvid-txt b { font-size: var(--qz-fs-option); font-weight: 700; }`,
    `${s} .qz-tick { width: 58px; height: 58px; border-radius: 50%; margin: 0 auto 14px; display: grid; place-items: center; background: var(--qz-success); color: #fff; }`,
    // Glyphs. Sized in `em` so they scale with the button's own type rather than being
    // pinned to a px value that breaks at the type-scale extremes.
    `${s} .qz-glyph { width: 1.15em; height: 1.15em; flex: none; }`,
    `${s} .qz-trophy .qz-glyph, ${s} .qz-tick .qz-glyph { width: 46%; height: 46%; }`,
    `${s} .qz-arrow { margin-left: 2px; }`,
    // The Next button's arrival. `hidden` holds it out of the tab order until it is
    // real; this animates the moment it becomes real, with the prototype's ~260ms beat.
    '@keyframes qz-reveal { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }',
    `${s} .qz-btn.reveal { animation: qz-reveal 340ms var(--qz-ease) 260ms both; }`,
    // The between-units beat.
    `${s} .qz-done { text-align: center; }`,
    `${s} .qz-done .tick { width: 62px; height: 62px; border-radius: 50%; margin: 0 auto 14px; display: grid; place-items: center; background: var(--qz-success); color: #fff; }`,
    `${s} .qz-done h2 { font-size: calc(var(--qz-fs-prompt) * 1.05); font-weight: 700; margin-bottom: 6px; }`,
    `${s} .qz-done .upnext { color: var(--qz-ink-soft); font-size: var(--qz-fs-detail); margin-bottom: 18px; }`,
    `${s} .qz-cover { display: grid; gap: clamp(20px, 5cqw, 56px); align-items: center; }`,
    `@container (min-width: 760px) { ${s} .qz-cover { grid-template-columns: 1.05fr 0.95fr; } }`,
    `${s} .qz-cover h1 { font-weight: 700; letter-spacing: -0.025em; line-height: 1.05; font-size: calc(var(--qz-fs-prompt) * 1.85); }`,
    // VERTICAL RHYTHM for the cover's stack.
    //
    // The base reset zeroes every margin (this stylesheet is injected into pages with
    // no reset of their own, so it cannot rely on browser defaults) — which means every
    // gap in a stack has to be DECLARED. It was not, and a two-line headline set at
    // line-height 1.05 dropped its descenders straight onto the eyebrow beneath it.
    //
    // Set on the child rather than as a `gap` on the parent because `.qz-cover` is the
    // two-column grid, and its `gap` is the column gutter — reusing it for this would
    // couple the space under the headline to the space between the columns.
    `${s} .qz-cover .qz-eyebrow { display: block; margin-top: 0.9em; line-height: 1.4; }`,
    `${s} .qz-cover h1 + .qz-eyebrow { margin-top: 0.7em; }`,
    `${s} .qz-cover .lede { color: var(--qz-ink-soft); font-size: var(--qz-fs-detail); line-height: 1.5; margin: 12px 0 0; max-width: 46ch; }`,
    `${s} .qz-cover .rule { width: 62px; height: 5px; border-radius: 4px; background: var(--qz-brand); margin: 18px 0 0; }`,
    `${s} .qz-cover .cta { margin-top: 24px; display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }`,
    `${s} .qz-cover .meta { color: var(--qz-ink-soft); font-size: var(--qz-fs-meta); font-weight: 600; }`,
    `${s} .qz-cards { display: flex; flex-direction: column; gap: 14px; }`,
    `${s} .qz-infocard { background: var(--qz-card); border: 1px solid var(--qz-line); border-radius: var(--qz-radius); padding: 18px 20px; display: flex; align-items: center; gap: 14px; }`,
    `${s} .qz-infocard .dot { width: 11px; height: 11px; border-radius: 50%; background: var(--qz-brand); flex: none; }`,
    // The card's text is a COLUMN, declared. It used to be a block <b> next to an
    // inline <small> inside an inline <span> — legal, but the line boxes fight and the
    // two lines overlap. Nothing here may depend on inline/block defaults.
    `${s} .qz-infocard > span:last-child { display: flex; flex-direction: column; gap: 2px; min-width: 0; }`,
    `${s} .qz-infocard b { font-weight: 700; font-size: var(--qz-fs-option); line-height: 1.3; }`,
    `${s} .qz-infocard small { color: var(--qz-ink-soft); font-size: var(--qz-fs-meta); line-height: 1.35; }`,
    // The cover's setting of the same mark: taller, still its own aspect ratio, still
    // nothing painted behind it.
    `${s} .qz-logo.lg { height: 76px; width: auto; max-width: 320px; margin-bottom: 22px; }`,
  ].join('\n');
}

/** Per-question fit values, as inline custom properties. Written by the runtime on
 *  the options container so a re-fit never touches the stylesheet. */
export function fitVars(plan: FitPlan): Record<string, string> {
  return {
    '--qz-cols': String(plan.columns),
    '--qz-gap': `${plan.gap}px`,
    '--qz-opt-scale': String(plan.optionScale),
  };
}

/** The class list for one question's container. */
export function questionClasses(layout: RenderQuestionLayout): string {
  return `qz-q layout-${layout}`;
}

export function optionsClasses(style: OptionStyle, plan: FitPlan): string {
  return `qz-options style-${style}${plan.scrolls ? ' scrolls' : ''}`;
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

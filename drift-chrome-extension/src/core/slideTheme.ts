// The deck's LOOK — everything the brain is deliberately not allowed to decide.
//
// Two levels, and the distinction is the whole point:
//   • DeckTheme        — applies to every slide (colours, font, logo, physics).
//   • Slide.overrides  — pins ONE slide, leaving the rest on the theme.
// `resolveSlideStyle` merges them. An override is stored only when the user
// explicitly sets it, so switching the deck theme still moves every slide the
// user hasn't pinned — the behaviour you want from a template system, and the
// reason overrides are `undefined`-means-inherit rather than pre-filled copies.
//
// Pure data + pure merge → no DOM, no React, trivially testable.

import type { SlideLayout, TransitionType, Slide } from './presentation';
import type { VisualStyle } from './slideStyles';
import { resolveTransition, type TransitionSetting } from './slideTransitions';

/** A named starting point. The user can then tweak any colour freely — picking a
 *  preset just seeds the pickers, it does not lock them. */
export interface ThemePreset {
  id: string;
  name: string;
  background: string;
  accent: string;
  /** Body/heading text colour, so light presets stay readable. */
  foreground: string;
}

export const THEME_PRESETS: ThemePreset[] = [
  { id: 'neon-cyberpunk', name: 'Neon Cyberpunk', background: '#0b1122', accent: '#6366f1', foreground: '#f8fafc' },
  { id: 'royal-amethyst', name: 'Royal Amethyst', background: '#160d26', accent: '#ec4899', foreground: '#faf5ff' },
  { id: 'emerald-matrix', name: 'Emerald Matrix', background: '#061314', accent: '#06b6d4', foreground: '#ecfeff' },
  { id: 'corporate-slate', name: 'Corporate Slate', background: '#0f172a', accent: '#3b82f6', foreground: '#f1f5f9' },
  { id: 'sunset-ember', name: 'Sunset Ember', background: '#1c0f0a', accent: '#f97316', foreground: '#fff7ed' },
  { id: 'minimal-light', name: 'Minimal Light', background: '#f8fafc', accent: '#0f172a', foreground: '#0f172a' },
  // A second wave for range — two dark, two light, each a hue the first six do
  // not already own, so the grid rewards scrolling rather than repeating itself.
  { id: 'deep-ocean', name: 'Deep Ocean', background: '#04222b', accent: '#38bdf8', foreground: '#ecfeff' },
  { id: 'crimson-noir', name: 'Crimson Noir', background: '#1a0a0e', accent: '#f43f5e', foreground: '#fff1f2' },
  { id: 'forest-sage', name: 'Forest Sage', background: '#f2f5ef', accent: '#4d7c0f', foreground: '#1a2e05' },
  { id: 'slate-rose', name: 'Slate Rose', background: '#faf7f8', accent: '#be185d', foreground: '#1f2937' },
];

/** Font stacks offered in the picker. All are system-available or web-safe, so a
 *  deck renders identically without loading a remote font (which would also be a
 *  network dependency in the middle of a video export). */
export const FONT_CHOICES = [
  { id: 'system', name: 'System Sans', stack: 'system-ui, -apple-system, "Segoe UI", sans-serif' },
  { id: 'georgia', name: 'Georgia Serif', stack: 'Georgia, "Times New Roman", serif' },
  { id: 'mono', name: 'Monospace', stack: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace' },
  { id: 'helvetica', name: 'Helvetica Neue', stack: '"Helvetica Neue", Helvetica, Arial, sans-serif' },
];

/**
 * Where the logo sits. The eight named anchors are the corners plus the edge
 * mid-points (a 3×3 grid with the middle reserved for content). `'custom'` hands
 * placement to {@link DeckTheme.logoCustom} — a free position the user drags on
 * the preview. Kept as one flat union (rather than separate x/y enums) because
 * the renderer and the picker both switch on it directly.
 */
export type LogoPosition =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'center-left'
  | 'center-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right'
  | 'custom';

/** The eight named anchors, laid out as the 3×3 picker grid reads them (row
 *  major, `null` for the reserved centre cell). Shared by the UI so the grid and
 *  the type never drift apart. */
export const LOGO_ANCHOR_GRID: (Exclude<LogoPosition, 'custom'> | null)[] = [
  'top-left', 'top-center', 'top-right',
  'center-left', null, 'center-right',
  'bottom-left', 'bottom-center', 'bottom-right',
];

/** Spring physics for entrance animations (Remotion-style dampening). */
export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
}

export const DEFAULT_SPRING: SpringConfig = { stiffness: 100, damping: 14, mass: 0.6 };

/** How element entrances are timed. See {@link DeckTheme.revealMode}. */
export const REVEAL_MODES = ['narration', 'stagger', 'instant'] as const;
export type RevealMode = (typeof REVEAL_MODES)[number];

export const REVEAL_LABELS: Record<RevealMode, string> = {
  narration: 'On cue · follows the voice',
  stagger: 'Staggered · fixed rhythm',
  instant: 'All at once',
};

export interface DeckTheme {
  presetId: string;
  /**
   * The VISUAL STYLE — art direction (backdrop texture, shape language, grain,
   * type pairing). See slideStyles.ts for why this is a separate axis from both
   * `presetId` (three colours) and `layoutMode` (arrangement).
   *
   * Optional so every deck exported before styles existed still loads: absent
   * means 'classic', which reproduces the original look exactly.
   *
   * May hold AUTO_STYLE_ID, in which case the deck is remembering that the user
   * asked to be surprised — resolved to a concrete style at build time, not
   * here, so the choice survives a JSON round trip.
   */
  styleId?: string;
  background: string;
  accent: string;
  /** Optional SECONDARY and TERTIARY accents. Absent means the palette has a
   *  single accent — the original behaviour, and what keeps pre-existing decks
   *  rendering identically. When set, they blend into the colour wash (see
   *  slideColorFx.washStops), so the "third/fourth/fifth" swatch colours the
   *  background gradient rather than any one element. `accent3` is only
   *  meaningful alongside `accent2` (the UI adds them in order). */
  accent2?: string;
  accent3?: string;
  foreground: string;
  fontStack: string;
  /** Default entry animation; a slide may override it. `'auto'` hands the choice
   *  to {@link autoTransition}, which picks per slide from how long that slide is
   *  actually on screen — see slideTransitions for why one value cannot be right
   *  for both a 1.5s heading card and a 20s content slide. */
  transition: TransitionSetting;
  /** 'auto' keeps each slide's own (brain-chosen) layout; anything else pins the
   *  whole deck to one arrangement. */
  layoutMode: 'auto' | SlideLayout;
  spring: SpringConfig;
  /** Frames of delay between staggered elements (bullets, cards). Only consulted
   *  when an element has no narration cue to follow (see `revealMode`). */
  staggerFrames: number;
  /**
   * WHEN the pieces of a slide appear.
   *   • 'narration'  — each bullet, icon and connector lands as its own words are
   *                    spoken (slideChoreography). Falls back per-element to the
   *                    stagger when a slide has no narration.
   *   • 'stagger'    — fixed frame offsets between elements, ignoring the audio.
   *   • 'instant'    — the whole slide arrives at once, on the slide transition.
   * A deck that is read rather than watched may legitimately want 'instant';
   * this is a look, so like every other look it is the user's to choose.
   */
  revealMode: RevealMode;
  logoText: string;
  /** Data URI from an upload or a clipboard paste; null when unset. */
  logoImage: string | null;
  logoPosition: LogoPosition;
  /** Logo size as a multiple of the base (image 48px tall / text 15px). 1 = the
   *  original size. Optional so decks saved before it existed load unchanged
   *  (treated as 1). */
  logoScale?: number;
  /** Free placement (box CENTRE, normalised 0..1 of the 1280×720 stage) used
   *  only when `logoPosition === 'custom'`. Optional for the same back-compat
   *  reason; {@link logoBox} clamps it so the box always stays on stage. */
  logoCustom?: { x: number; y: number };
  /** Deck-wide background IMAGE (data URI), drawn cover-fit behind every slide
   *  under a readability scrim. Null when unset — the style's backdrop shows
   *  through. Validated to the 1280×720 stage at upload (see slideBackground). */
  backgroundImage: string | null;
  /** 0–1: how heavily the scrim darkens (dark themes) or lightens (light themes)
   *  the image so slide text stays legible. Higher = image more muted. */
  backgroundImageScrim: number;
  /** A COLOUR EFFECT laid over the backdrop — a directional accent gradient,
   *  optionally animated. 'none' (or absent) leaves the style's backdrop alone.
   *  See slideColorFx for the catalogue. */
  colorEffectId?: string;
  /** Draw the "slide 3 · 00:00:12 → 00:00:20" ribbon. Off for a clean export. */
  showTimecode: boolean;
}

export const DEFAULT_THEME: DeckTheme = {
  presetId: 'neon-cyberpunk',
  styleId: 'classic',
  background: '#0b1122',
  accent: '#6366f1',
  foreground: '#f8fafc',
  fontStack: FONT_CHOICES[0].stack,
  transition: 'auto',
  layoutMode: 'auto',
  spring: DEFAULT_SPRING,
  staggerFrames: 8,
  revealMode: 'narration',
  logoText: '',
  logoImage: null,
  logoPosition: 'top-right',
  logoScale: 1,
  logoCustom: { x: 0.5, y: 0.1 },
  backgroundImage: null,
  backgroundImageScrim: 0.55,
  colorEffectId: 'none',
  showTimecode: false,
};

/**
 * Adopt a visual style: its art direction, and its palette/font/transition as a
 * STARTING POINT the user can then edit.
 *
 * Seeding the colours here rather than reading them from the style at render
 * time is what makes the Colours tab keep working — once seeded, the theme's
 * copy is the user's, and switching style is the only thing that overwrites it.
 * That is the behaviour people expect from a template: picking a new one
 * restyles the deck, nudging a colour afterwards sticks.
 */
export function applyVisualStyle(theme: DeckTheme, style: VisualStyle): DeckTheme {
  return {
    ...theme,
    styleId: style.id,
    background: style.background,
    accent: style.accent,
    // A style defines a single accent, so adopting one starts from a clean
    // one-accent palette — leaving the previous style's extra accents would mix
    // two unrelated colour schemes.
    accent2: undefined,
    accent3: undefined,
    foreground: style.foreground,
    fontStack: style.fontDisplay,
    transition: style.transition,
  };
}

/**
 * Has the user edited this theme away from the style it claims to be?
 *
 * The picker needs this to stay honest. Adopting a style seeds the palette and
 * then hands ownership to the user, so after "pick Whiteboard, then change the
 * accent" the theme is no longer Whiteboard — and leaving that card lit would
 * be a small lie that compounds: switch away and back and you silently lose the
 * edit you forgot you'd made. Showing "Custom" instead makes the edit visible.
 *
 * Compares only what a style SEEDS. `transition` is excluded deliberately: it is
 * offered as its own control in the Motion tab, so changing it is not a
 * departure from the style.
 */
export function matchesVisualStyle(theme: DeckTheme, style: VisualStyle): boolean {
  return (
    theme.background === style.background &&
    theme.accent === style.accent &&
    // Extra accents are the user's addition, never part of a style — any set
    // means the palette has been customised away from the plain style.
    theme.accent2 === undefined &&
    theme.accent3 === undefined &&
    theme.foreground === style.foreground &&
    theme.fontStack === style.fontDisplay
  );
}

/** Apply a preset's colours to a theme, leaving every non-colour choice intact. */
export function applyPreset(theme: DeckTheme, presetId: string): DeckTheme {
  const preset = THEME_PRESETS.find((p) => p.id === presetId);
  if (!preset) return theme;
  return {
    ...theme,
    presetId: preset.id,
    background: preset.background,
    accent: preset.accent,
    // A preset is a complete palette; reset extra accents so it starts clean.
    accent2: undefined,
    accent3: undefined,
    foreground: preset.foreground,
  };
}

/**
 * What resolution needs off a slide. Only `layout` and `overrides` are required;
 * the timing fields are optional so an UNTIMED slide — a Design Studio thumbnail,
 * a deck mid-build, a slide in a unit test — still resolves rather than forcing
 * every caller to invent a duration. `affordableTransitions` treats an absent
 * duration as unknown, not as short.
 */
export type ResolvableSlide = Pick<Slide, 'layout' | 'overrides'> &
  Partial<Pick<Slide, 'index'>> & { duration?: number; narrated?: boolean };

/** The style a slide actually renders with. */
export interface ResolvedStyle {
  background: string;
  accent: string;
  /** Resolved extra accents (override → deck). Undefined = the palette has no
   *  such accent, so the wash uses fewer colours on this slide. */
  accent2?: string;
  accent3?: string;
  foreground: string;
  layout: SlideLayout;
  transition: TransitionType;
}

/**
 * Merge deck theme + per-slide overrides. Precedence, highest first:
 *   slide override → deck theme → the slide's own (brain-chosen) layout.
 *
 * Note `layoutMode: 'auto'` is what lets the brain's per-section layout choice
 * survive; pinning the deck layout overrides it, and a per-slide override beats
 * both — so the user always has the last word at whichever level they touched.
 */
export function resolveSlideStyle(slide: ResolvableSlide, theme: DeckTheme): ResolvedStyle {
  const o = slide.overrides ?? {};
  // Resolve the LAYOUT first: auto-transition keys off the layout the slide will
  // actually be drawn with, not the one the brain suggested. Pinning a slide to
  // process-flow should get you process-flow's left-to-right entrance too.
  const layout = o.layout ?? (theme.layoutMode === 'auto' ? slide.layout : theme.layoutMode);
  return {
    background: o.background ?? theme.background,
    accent: o.accent ?? theme.accent,
    accent2: o.accent2 ?? theme.accent2,
    accent3: o.accent3 ?? theme.accent3,
    foreground: o.foreground ?? theme.foreground,
    layout,
    transition:
      o.transition ??
      resolveTransition(theme.transition, {
        layout,
        duration: slide.duration,
        index: slide.index,
        narrated: slide.narrated,
      }),
  };
}

/** True when the slide pins anything of its own (drives the "customised" badge). */
export function hasOverrides(slide: Pick<Slide, 'overrides'>): boolean {
  return Object.values(slide.overrides ?? {}).some((v) => v !== undefined);
}

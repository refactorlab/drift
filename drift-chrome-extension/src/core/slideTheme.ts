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

export type LogoPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** Spring physics for entrance animations (Remotion-style dampening). */
export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
}

export const DEFAULT_SPRING: SpringConfig = { stiffness: 100, damping: 14, mass: 0.6 };

export interface DeckTheme {
  presetId: string;
  background: string;
  accent: string;
  foreground: string;
  fontStack: string;
  /** Default entry animation; a slide may override it. */
  transition: TransitionType;
  /** 'auto' keeps each slide's own (brain-chosen) layout; anything else pins the
   *  whole deck to one arrangement. */
  layoutMode: 'auto' | SlideLayout;
  spring: SpringConfig;
  /** Frames of delay between staggered elements (bullets, cards). */
  staggerFrames: number;
  logoText: string;
  /** Data URI from an upload or a clipboard paste; null when unset. */
  logoImage: string | null;
  logoPosition: LogoPosition;
  /** Draw the "slide 3 · 00:00:12 → 00:00:20" ribbon. Off for a clean export. */
  showTimecode: boolean;
}

export const DEFAULT_THEME: DeckTheme = {
  presetId: 'neon-cyberpunk',
  background: '#0b1122',
  accent: '#6366f1',
  foreground: '#f8fafc',
  fontStack: FONT_CHOICES[0].stack,
  transition: 'fade-zoom',
  layoutMode: 'auto',
  spring: DEFAULT_SPRING,
  staggerFrames: 8,
  logoText: '',
  logoImage: null,
  logoPosition: 'top-right',
  showTimecode: false,
};

/** Apply a preset's colours to a theme, leaving every non-colour choice intact. */
export function applyPreset(theme: DeckTheme, presetId: string): DeckTheme {
  const preset = THEME_PRESETS.find((p) => p.id === presetId);
  if (!preset) return theme;
  return {
    ...theme,
    presetId: preset.id,
    background: preset.background,
    accent: preset.accent,
    foreground: preset.foreground,
  };
}

/** The style a slide actually renders with. */
export interface ResolvedStyle {
  background: string;
  accent: string;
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
export function resolveSlideStyle(slide: Pick<Slide, 'layout' | 'overrides'>, theme: DeckTheme): ResolvedStyle {
  const o = slide.overrides ?? {};
  return {
    background: o.background ?? theme.background,
    accent: o.accent ?? theme.accent,
    foreground: theme.foreground,
    layout: o.layout ?? (theme.layoutMode === 'auto' ? slide.layout : theme.layoutMode),
    transition: o.transition ?? theme.transition,
  };
}

/** True when the slide pins anything of its own (drives the "customised" badge). */
export function hasOverrides(slide: Pick<Slide, 'overrides'>): boolean {
  return Object.values(slide.overrides ?? {}).some((v) => v !== undefined);
}

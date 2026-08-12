// THE THEME PICKER — twenty-five complete looks, in a grid you can read at a glance.
//
// ── THE SWATCH IS PAINTED BY THE RUNTIME, NOT BY THIS FILE ──────────────────
//
// Every tile sets the SAME custom properties the real course sets, straight out of
// `themeTokens()`, and then draws four elements with them: the backdrop, a card, an
// answer row and the primary button. So a swatch cannot flatter a theme — if the card
// composites to a muddy grey at 66% over that backdrop, the swatch is muddy grey too,
// because it is the same arithmetic. The alternative (hand-picking two colours per tile
// for the preview) is how a picker ends up promising something the page then does not
// deliver.
//
// It is a miniature and not a live `mountCourse`, and that is a considered trade: a real
// runtime per tile would be twenty-five stylesheets, twenty-five playback adapters and a
// re-parse each, for a 132px picture. The preview underneath the studio is one click away
// and is the real thing.
//
// ── WHY IT IS A RADIOGROUP AND NOT TWENTY-FIVE BUTTONS ──────────────────────
//
// Picking a theme is choosing one of a set, which is what a radiogroup means. Roving
// tabindex + arrow keys is the WAI-ARIA pattern for it: one Tab stop for the whole grid
// rather than twenty-five, arrows to browse, and a screen reader that announces "3 of 8"
// instead of reading out an undifferentiated wall of buttons. Twenty-five focus stops
// between the tabs and the colour pickers would make the keyboard path through this panel
// materially worse.

import { useMemo, useRef } from 'react';
import { themeTokens } from '../../core/quizStyles';
import { applyQuizPreset, matchesPreset, QUIZ_THEME_PRESETS, THEME_FAMILIES, type QuizThemePreset } from '../../core/quizThemes';
import type { CourseTheme } from '../../core/quizCourse';

export interface ThemeGalleryProps {
  theme: CourseTheme;
  onPick: (presetId: string) => void;
}

export function ThemeGallery({ theme, onPick }: ThemeGalleryProps) {
  // The author is "on" a preset only while they have not edited away from it. Saying
  // Harbour is selected when three of its colours have since been changed by hand is a
  // small lie that costs the author their bearings the moment they try to get back.
  const active = matchesPreset(theme) ? theme.presetId : null;
  const grid = useRef<HTMLDivElement>(null);

  return (
    <div className="cq-themes">
      {THEME_FAMILIES.map((family) => {
        const presets = QUIZ_THEME_PRESETS.filter((p) => p.family === family.id);
        if (!presets.length) return null;
        return (
          <section key={family.id} className="cq-theme-family">
            <h5 className="cq-theme-familyname">
              {family.name} <span>{family.hint}</span>
            </h5>
            <div className="cq-theme-grid" role="radiogroup" aria-label={`${family.name} themes`} ref={grid}>
              {presets.map((preset, i) => (
                <ThemeSwatch
                  key={preset.id}
                  preset={preset}
                  theme={theme}
                  selected={active === preset.id}
                  // Roving tabindex: the selected tile owns the Tab stop, or the first one
                  // when nothing is selected, so tabbing in never lands on a random tile.
                  tabIndex={active ? (active === preset.id ? 0 : -1) : i === 0 ? 0 : -1}
                  onPick={() => onPick(preset.id)}
                  onKeyDown={(e) => moveFocus(e, preset.id)}
                />
              ))}
            </div>
          </section>
        );
      })}
      {!active && (
        <p className="pv-note cq-theme-custom">
          <strong>Custom</strong> — this course has been tuned away from its theme. Picking one below replaces those colours; your logo,
          background picture and type size stay as they are.
        </p>
      )}
    </div>
  );

  /** Arrows move within the family grid; Home/End jump to its ends. */
  function moveFocus(e: React.KeyboardEvent<HTMLButtonElement>, id: string) {
    const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const group = (e.currentTarget.closest('[role="radiogroup"]') as HTMLElement | null) ?? null;
    const tiles = Array.from(group?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []);
    const from = tiles.findIndex((t) => t.dataset.preset === id);
    if (from < 0) return;
    e.preventDefault();
    const last = tiles.length - 1;
    const to =
      e.key === 'Home' ? 0
      : e.key === 'End' ? last
      : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? Math.min(last, from + 1)
      : Math.max(0, from - 1);
    tiles[to]?.focus();
  }
}

interface SwatchProps {
  preset: QuizThemePreset;
  theme: CourseTheme;
  selected: boolean;
  tabIndex: number;
  onPick: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
}

function ThemeSwatch({ preset, theme, selected, tabIndex, onPick, onKeyDown }: SwatchProps) {
  // Applied to THIS course's theme, not to a blank one: the author's own type scale and
  // any background picture they have set are part of what the theme will look like for
  // them. Memoised because it is ~30 property computations × 25 tiles.
  const style = useMemo(() => tokenStyle(applyQuizPreset(theme, preset.id)), [theme, preset.id]);

  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      tabIndex={tabIndex}
      data-preset={preset.id}
      className={`cq-theme${selected ? ' on' : ''}`}
      // The blurb is the tooltip AND the accessible description — a tile whose only label
      // is "Bauhaus" tells a screen-reader user nothing about what they are choosing.
      title={`${preset.name} — ${preset.blurb}`}
      aria-label={`${preset.name}. ${preset.blurb}`}
      onClick={onPick}
      onKeyDown={onKeyDown}
    >
      <span className="cq-theme-art" style={style} aria-hidden="true">
        <span className="cq-theme-card">
          <span className="cq-theme-line" />
          <span className="cq-theme-opt">
            <i>A</i>
            <em />
          </span>
          <span className="cq-theme-opt on">
            <i>B</i>
            <em />
          </span>
        </span>
        <span className="cq-theme-cta" />
      </span>
      <span className="cq-theme-name">{preset.name}</span>
    </button>
  );
}

/**
 * The tokens a swatch needs, as a React style object.
 *
 * A SUBSET of `themeTokens`, taken from it by key rather than rewritten: the fluid type
 * clamps and the 8% frame are sized in `cqw` against a container this miniature does not
 * have, so passing them through would set nonsense. Everything that decides how the
 * theme LOOKS comes across untouched.
 */
const SWATCH_TOKENS = [
  '--qz-backdrop',
  '--qz-card',
  '--qz-panel',
  '--qz-line',
  '--qz-ink',
  '--qz-ink-soft',
  '--qz-brand',
  '--qz-brand-ink',
  '--qz-brand-tint',
  '--qz-radius',
  '--qz-radius-sm',
  '--qz-font',
] as const;

export function tokenStyle(theme: CourseTheme): React.CSSProperties {
  const all = themeTokens(theme);
  const out: Record<string, string> = {};
  for (const key of SWATCH_TOKENS) out[key] = all[key];
  return out as React.CSSProperties;
}

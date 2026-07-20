// The Design Studio — one modal for every visual decision in the deck.
//
// THE CENTRAL UX IDEA: SCOPE, NOT DUPLICATION.
// "Change the deck's template" and "change just this slide's template" are the
// same controls pointed at different targets, so this modal has ONE set of
// controls and a scope switch at the top ("Whole deck" / "This slide"). The
// alternative — two panels with near-identical widgets — is what the inline
// editors were drifting toward, and it makes users hunt for which copy of the
// colour picker is the one that will do what they want.
//
// Scope maps directly onto the data model that already existed: deck scope
// writes DeckTheme, slide scope writes Slide.overrides. Setting a slide value
// PINS it; the "Follow deck" affordance clears it back to inheriting.
//
// EVERY CHOICE IS SHOWN, NOT DESCRIBED. Templates and colour themes render as
// real thumbnails of the user's own current slide via the shared renderer, so
// "Feature grid" is a picture of their content in a grid, not the words
// "Feature grid". Same for themes.
//
// EDITS ARE A DRAFT. The modal previews live but does not touch the deck until
// Apply; Cancel discards. That is what makes it safe to explore — you can try
// all six templates on the real slide and back out.

import { useEffect, useMemo, useState } from 'react';
import { SLIDE_LAYOUTS, TRANSITIONS, type SlideLayout, type SlideOverrides, type TransitionType } from '../../core/presentation';
import {
  FONT_CHOICES,
  THEME_PRESETS,
  applyPreset,
  resolveSlideStyle,
  DEFAULT_SPRING,
  type DeckTheme,
  type LogoPosition,
} from '../../core/slideTheme';
import type { TimedSlide } from '../../core/slideRender';
import { SlideThumb } from './SlideThumb';
import { LAYOUT_LABELS, TRANSITION_LABELS } from './ThemePanel';

type Scope = 'deck' | 'slide';
type Tab = 'templates' | 'colors' | 'motion' | 'brand';

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'templates', label: 'Templates', icon: '▦' },
  { id: 'colors', label: 'Colours', icon: '◐' },
  { id: 'motion', label: 'Motion', icon: '⟳' },
  { id: 'brand', label: 'Branding', icon: '◈' },
];

export interface DesignStudioProps {
  slide: TimedSlide;
  theme: DeckTheme;
  icons: Map<string, HTMLImageElement>;
  logo: HTMLImageElement | null;
  onApply: (theme: DeckTheme, overrides: SlideOverrides) => void;
  onClose: () => void;
}

export function DesignStudio({ slide, theme, icons, logo, onApply, onClose }: DesignStudioProps) {
  const [scope, setScope] = useState<Scope>('deck');
  const [tab, setTab] = useState<Tab>('templates');
  const [draftTheme, setDraftTheme] = useState<DeckTheme>(theme);
  const [draftOverrides, setDraftOverrides] = useState<SlideOverrides>(slide.overrides ?? {});

  // Escape closes — a modal that traps you is worse than no modal.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /** The slide as it currently looks with the pending draft applied. */
  const previewSlide = useMemo<TimedSlide>(() => ({ ...slide, overrides: draftOverrides }), [slide, draftOverrides]);

  /** What the preview actually resolves to right now (deck + slide merged). */
  const resolved = resolveSlideStyle(previewSlide, draftTheme);

  /** Write a value at the ACTIVE scope. At slide scope, `undefined` clears the
   *  pin so the slide follows the deck again. */
  const setLayout = (layout: SlideLayout | 'auto' | undefined) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, layoutMode: layout === undefined ? 'auto' : layout }));
    else setDraftOverrides((o) => ({ ...o, layout: layout === 'auto' ? undefined : layout }));
  };
  const setTransition = (transition: TransitionType | undefined) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, transition: transition ?? t.transition }));
    else setDraftOverrides((o) => ({ ...o, transition }));
  };
  const setColor = (key: 'background' | 'accent', value: string | undefined) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, [key]: value ?? t[key] }));
    else setDraftOverrides((o) => ({ ...o, [key]: value }));
  };

  const slidePinned = Object.values(draftOverrides).some((v) => v !== undefined);

  // Compare by VALUE, not identity. Two bugs hid in the identity version:
  // `slide.overrides ?? {}` allocated a fresh object on every render, so an
  // undefined-overrides slide read as permanently dirty; and setting a value
  // back to what it already was still counted as a change. Both of these make
  // the Apply button lie about whether anything is actually pending.
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const dirty = !same(draftTheme, theme) || !same(draftOverrides, slide.overrides ?? {});

  /** A theme with one field swapped, for rendering a "what would this look like" swatch. */
  const previewWith = (patch: Partial<DeckTheme>): DeckTheme => ({ ...draftTheme, ...patch });

  return (
    <div className="pv-modal-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pv-modal" role="dialog" aria-modal="true" aria-label="Design studio">
        <header className="pv-modal-head">
          <h3>Design</h3>
          <button className="iconbtn" onClick={onClose} title="Close (Esc)" aria-label="Close design studio">
            ✕
          </button>
        </header>

        {/* ── Scope: the one control that changes what everything else means ── */}
        <div className="pv-scope">
          <div className="pg-seg" role="tablist" aria-label="What these changes apply to">
            <button
              className={`pg-seg-btn ${scope === 'deck' ? 'active' : ''}`}
              role="tab"
              aria-selected={scope === 'deck'}
              onClick={() => setScope('deck')}
            >
              Whole deck
            </button>
            <button
              className={`pg-seg-btn ${scope === 'slide' ? 'active' : ''}`}
              role="tab"
              aria-selected={scope === 'slide'}
              onClick={() => setScope('slide')}
            >
              Slide {slide.index + 1} only
            </button>
          </div>
          <p className="pv-note">
            {scope === 'deck'
              ? 'Applies everywhere, except slides you have pinned individually.'
              : slidePinned
                ? 'This slide is pinned — it ignores deck changes for the values set here.'
                : 'This slide currently follows the deck. Changing anything here pins it.'}
          </p>
        </div>

        {/* ── Live preview of the pending draft ───────────────────────────── */}
        <div className="pv-modal-preview">
          <SlideThumb slide={previewSlide} theme={draftTheme} icons={icons} logo={logo} width={280} />
          {scope === 'slide' && slidePinned && (
            <button className="btn ghost pv-reset" onClick={() => setDraftOverrides({})}>
              Follow deck again
            </button>
          )}
        </div>

        <div className="pg-tabs pv-modal-tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              className={`pg-tab ${tab === t.id ? 'active' : ''}`}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
            >
              {t.icon} {t.label}
            </button>
          ))}
        </div>

        <div className="pv-modal-body">
          {/* ── Templates ─────────────────────────────────────────────────── */}
          {tab === 'templates' && (
            <>
              <p className="pv-note">Each swatch renders this slide's real content in that template.</p>
              <div className="pv-thumb-grid">
                {scope === 'deck' && (
                  <SlideThumb
                    slide={previewSlide}
                    theme={previewWith({ layoutMode: 'auto' })}
                    icons={icons}
                    logo={logo}
                    width={132}
                    label="Auto · per section"
                    selected={draftTheme.layoutMode === 'auto'}
                    onClick={() => setLayout('auto')}
                    title="Keep the layout chosen for each section individually"
                  />
                )}
                {scope === 'slide' && (
                  <SlideThumb
                    slide={{ ...previewSlide, overrides: { ...draftOverrides, layout: undefined } }}
                    theme={draftTheme}
                    icons={icons}
                    logo={logo}
                    width={132}
                    label="Follow deck"
                    selected={draftOverrides.layout === undefined}
                    onClick={() => setLayout('auto')}
                  />
                )}
                {SLIDE_LAYOUTS.map((layout) => (
                  <SlideThumb
                    key={layout}
                    slide={{ ...previewSlide, overrides: { ...draftOverrides, layout } }}
                    theme={draftTheme}
                    icons={icons}
                    logo={logo}
                    width={132}
                    label={LAYOUT_LABELS[layout]}
                    selected={resolved.layout === layout && (scope === 'deck' ? draftTheme.layoutMode === layout : draftOverrides.layout === layout)}
                    onClick={() => setLayout(layout)}
                  />
                ))}
              </div>
            </>
          )}

          {/* ── Colours ───────────────────────────────────────────────────── */}
          {tab === 'colors' && (
            <>
              {scope === 'deck' && (
                <>
                  <h4 className="pv-group-title">Themes</h4>
                  <div className="pv-thumb-grid">
                    {THEME_PRESETS.map((p) => (
                      <SlideThumb
                        key={p.id}
                        slide={previewSlide}
                        theme={applyPreset(draftTheme, p.id)}
                        icons={icons}
                        logo={logo}
                        width={132}
                        label={p.name}
                        selected={draftTheme.presetId === p.id}
                        onClick={() => setDraftTheme((t) => applyPreset(t, p.id))}
                      />
                    ))}
                  </div>
                </>
              )}

              <h4 className="pv-group-title">{scope === 'deck' ? 'Fine tune' : 'This slide'}</h4>
              <div className="pv-row">
                <label className="pv-field">
                  <span>Background</span>
                  <input
                    type="color"
                    value={scope === 'deck' ? draftTheme.background : (draftOverrides.background ?? draftTheme.background)}
                    onChange={(e) => setColor('background', e.target.value)}
                  />
                </label>
                <label className="pv-field">
                  <span>Accent</span>
                  <input
                    type="color"
                    value={scope === 'deck' ? draftTheme.accent : (draftOverrides.accent ?? draftTheme.accent)}
                    onChange={(e) => setColor('accent', e.target.value)}
                  />
                </label>
                {scope === 'deck' ? (
                  <label className="pv-field">
                    <span>Text</span>
                    <input
                      type="color"
                      value={draftTheme.foreground}
                      onChange={(e) => setDraftTheme((t) => ({ ...t, foreground: e.target.value }))}
                    />
                  </label>
                ) : (
                  <button
                    className="btn ghost pv-reset"
                    onClick={() => setDraftOverrides((o) => ({ ...o, background: undefined, accent: undefined }))}
                  >
                    Use deck colours
                  </button>
                )}
              </div>

              {scope === 'deck' && (
                <label className="pv-field wide">
                  <span>Font</span>
                  <select
                    className="model-select"
                    value={draftTheme.fontStack}
                    onChange={(e) => setDraftTheme((t) => ({ ...t, fontStack: e.target.value }))}
                  >
                    {FONT_CHOICES.map((f) => (
                      <option key={f.id} value={f.stack}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}

          {/* ── Motion ────────────────────────────────────────────────────── */}
          {tab === 'motion' && (
            <>
              <h4 className="pv-group-title">Transition</h4>
              <div className="pv-chip-grid">
                {scope === 'slide' && (
                  <button
                    className={`pv-optchip ${draftOverrides.transition === undefined ? 'selected' : ''}`}
                    onClick={() => setTransition(undefined)}
                  >
                    Follow deck
                  </button>
                )}
                {TRANSITIONS.map((t) => (
                  <button
                    key={t}
                    className={`pv-optchip ${resolved.transition === t && (scope === 'deck' || draftOverrides.transition === t) ? 'selected' : ''}`}
                    onClick={() => setTransition(t)}
                  >
                    {TRANSITION_LABELS[t]}
                  </button>
                ))}
              </div>
              <p className="pv-note">Play the deck to see transitions in motion — thumbnails show the settled frame.</p>

              {scope === 'deck' && (
                <>
                  <h4 className="pv-group-title">Feel</h4>
                  <label className="pv-field wide">
                    <span>Element stagger · {draftTheme.staggerFrames} frames</span>
                    <input
                      type="range"
                      min={0}
                      max={20}
                      step={1}
                      value={draftTheme.staggerFrames}
                      onChange={(e) => setDraftTheme((t) => ({ ...t, staggerFrames: Number(e.target.value) }))}
                    />
                  </label>
                  <div className="pv-row">
                    <label className="pv-field">
                      <span>Bounce</span>
                      <input
                        type="range"
                        min={4}
                        max={30}
                        step={1}
                        value={34 - draftTheme.spring.damping}
                        onChange={(e) =>
                          setDraftTheme((t) => ({ ...t, spring: { ...t.spring, damping: 34 - Number(e.target.value) } }))
                        }
                      />
                    </label>
                    <label className="pv-field">
                      <span>Speed</span>
                      <input
                        type="range"
                        min={40}
                        max={260}
                        step={5}
                        value={draftTheme.spring.stiffness}
                        onChange={(e) =>
                          setDraftTheme((t) => ({ ...t, spring: { ...t.spring, stiffness: Number(e.target.value) } }))
                        }
                      />
                    </label>
                    <button
                      className="btn ghost pv-reset"
                      onClick={() => setDraftTheme((t) => ({ ...t, spring: DEFAULT_SPRING, staggerFrames: 8 }))}
                    >
                      Reset
                    </button>
                  </div>
                  <p className="pv-note">
                    A longer stagger means more animated frames per slide, which makes video export a little slower.
                  </p>
                </>
              )}
            </>
          )}

          {/* ── Branding ──────────────────────────────────────────────────── */}
          {tab === 'brand' && (
            <>
              {scope === 'slide' ? (
                <p className="pv-note">
                  Branding is deck-wide — switch to <strong>Whole deck</strong> to change the logo.
                </p>
              ) : (
                <>
                  <label className="pv-field wide">
                    <span>Text logo</span>
                    <input
                      className="pv-input"
                      type="text"
                      placeholder="ACME INC"
                      value={draftTheme.logoText}
                      disabled={!!draftTheme.logoImage}
                      onChange={(e) => setDraftTheme((t) => ({ ...t, logoText: e.target.value }))}
                    />
                  </label>

                  <div
                    className="pv-logo-drop"
                    tabIndex={0}
                    onPaste={(e) => {
                      const item = [...(e.clipboardData?.items ?? [])].find((it) => it.type.startsWith('image/'));
                      const file = item?.getAsFile();
                      if (!file) return;
                      e.preventDefault();
                      const reader = new FileReader();
                      reader.onload = () =>
                        setDraftTheme((t) => ({ ...t, logoImage: typeof reader.result === 'string' ? reader.result : null }));
                      reader.readAsDataURL(file);
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const file = e.dataTransfer.files?.[0];
                      if (!file?.type.startsWith('image/')) return;
                      const reader = new FileReader();
                      reader.onload = () =>
                        setDraftTheme((t) => ({ ...t, logoImage: typeof reader.result === 'string' ? reader.result : null }));
                      reader.readAsDataURL(file);
                    }}
                  >
                    {draftTheme.logoImage ? (
                      <img className="pv-logo-preview" src={draftTheme.logoImage} alt="Logo preview" />
                    ) : (
                      <span className="pv-logo-hint">Drop or paste an image logo</span>
                    )}
                  </div>
                  {draftTheme.logoImage && (
                    <button className="btn ghost pv-reset" onClick={() => setDraftTheme((t) => ({ ...t, logoImage: null }))}>
                      Remove image logo
                    </button>
                  )}

                  <label className="pv-field wide">
                    <span>Position</span>
                    <select
                      className="model-select"
                      value={draftTheme.logoPosition}
                      onChange={(e) => setDraftTheme((t) => ({ ...t, logoPosition: e.target.value as LogoPosition }))}
                    >
                      <option value="top-left">Top left</option>
                      <option value="top-right">Top right</option>
                      <option value="bottom-left">Bottom left</option>
                      <option value="bottom-right">Bottom right</option>
                    </select>
                  </label>

                  <label className="pv-check">
                    <input
                      type="checkbox"
                      checked={draftTheme.showTimecode}
                      onChange={(e) => setDraftTheme((t) => ({ ...t, showTimecode: e.target.checked }))}
                    />
                    <span>Show slide number &amp; timecode</span>
                  </label>
                </>
              )}
            </>
          )}
        </div>

        {/* The preview above updates live, but nothing reaches the deck until
            Apply — so the footer has to say so, or a live-updating preview reads
            as "already saved" and the user closes and loses the change. */}
        <footer className="pv-modal-foot">
          <span className={`pv-dirty ${dirty ? 'on' : ''}`} aria-live="polite">
            {dirty ? '● Unsaved changes' : 'No changes yet'}
          </span>
          <button className="btn ghost" onClick={onClose}>
            {dirty ? 'Discard' : 'Close'}
          </button>
          <button className="btn" onClick={() => onApply(draftTheme, draftOverrides)} disabled={!dirty}>
            {dirty ? 'Apply changes' : 'Apply'}
          </button>
        </footer>
      </div>
    </div>
  );
}

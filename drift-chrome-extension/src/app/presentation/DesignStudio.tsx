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

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  SLIDE_LAYOUTS,
  TRANSITIONS,
  LAYOUT_LABELS,
  TRANSITION_LABELS,
  type SlideLayout,
  type SlideOverrides,
} from '../../core/presentation';
import {
  FONT_CHOICES,
  THEME_PRESETS,
  applyPreset,
  applyVisualStyle,
  resolveSlideStyle,
  DEFAULT_SPRING,
  REVEAL_MODES,
  REVEAL_LABELS,
  type DeckTheme,
  type LogoPosition,
} from '../../core/slideTheme';
import { AUTO_TRANSITION, type TransitionSetting } from '../../core/slideTransitions';
import type { TimedSlide } from '../../core/slideRender';
import { validateBackgroundImage, type BackgroundVerdict } from '../../core/slideBackground';
import { COLOR_EFFECTS } from '../../core/slideColorFx';
import {
  AUTO_STYLE_ID,
  autoSelectStyle,
  pickStyleForContent,
} from '../../core/slideStyles';
import { SlideThumb } from './SlideThumb';
import { StylePicker } from './StylePicker';
import { Tabs } from '../../ui/controls';

type Scope = 'deck' | 'slide';
type Tab = 'style' | 'templates' | 'colors' | 'motion' | 'brand';

// Ordered widest-decision-first: art direction, then arrangement, then the
// fine-tuning that only makes sense once those two are settled. Picking a style
// re-seeds the palette, so putting Colours before it would mean watching your
// own edits get overwritten.
const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'style', label: 'Style', icon: '✦' },
  { id: 'templates', label: 'Layout', icon: '▦' },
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
  const [tab, setTab] = useState<Tab>('style');
  const [draftTheme, setDraftTheme] = useState<DeckTheme>(theme);
  const [draftOverrides, setDraftOverrides] = useState<SlideOverrides>(slide.overrides ?? {});
  const logoFileRef = useRef<HTMLInputElement>(null);
  const bgFileRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // The upload verdict for the background image — the "pixel × pixel" feedback.
  // Seeded so a previously-set image still shows a status when the modal reopens
  // (we don't re-decode it, but we can say it's in place).
  const [bgVerdict, setBgVerdict] = useState<BackgroundVerdict | null>(
    theme.backgroundImage ? { ok: true, level: 'good', message: 'Background image in place', aspectMatches: true, highEnoughRes: true } : null,
  );

  /** File → data URL on the draft. Shared by all three ways a logo arrives
   *  (drop, paste, browse) so they can't drift apart. */
  const readLogo = (file: File) => {
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () =>
      setDraftTheme((t) => ({ ...t, logoImage: typeof reader.result === 'string' ? reader.result : null }));
    reader.readAsDataURL(file);
  };

  /** Read a background image AND measure it against the slide. Unlike the logo,
   *  this one decodes the file to get its natural pixel size, so the validator
   *  can tell the user whether it fits the 1280×720 stage before they commit. */
  const readBackground = (file: File) => {
    if (!file.type.startsWith('image/')) {
      setBgVerdict(validateBackgroundImage(0, 0));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUri = typeof reader.result === 'string' ? reader.result : null;
      if (!dataUri) return;
      const probe = new Image();
      probe.onload = () => {
        const verdict = validateBackgroundImage(probe.naturalWidth, probe.naturalHeight);
        setBgVerdict(verdict);
        // Store even a warn — cover-fit copes; the user has been told the trade.
        if (verdict.ok) setDraftTheme((t) => ({ ...t, backgroundImage: dataUri }));
      };
      probe.onerror = () => setBgVerdict(validateBackgroundImage(0, 0));
      probe.src = dataUri;
    };
    reader.readAsDataURL(file);
  };

  const clearBackground = () => {
    setBgVerdict(null);
    setDraftTheme((t) => ({ ...t, backgroundImage: null }));
  };

  // Escape closes — a modal that traps you is worse than no modal.
  //
  // Tab is the other half of that promise, and it was missing. `aria-modal`
  // tells assistive tech the rest of the page is inert, but it does NOT move
  // focus or contain it: tabbing off the last control landed on the studio
  // behind the backdrop, still visibly dimmed and unreachable by mouse. So we
  // move focus in on open, cycle it at the ends, and give it back to whatever
  // opened the modal on close — otherwise focus resets to <body> and the next
  // Tab starts from the top of the panel.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const root = dialogRef.current;

    // Focus the dialog itself rather than its first control: the first control
    // is a preset tile, and auto-selecting one would read as though the user
    // had already picked it.
    root?.focus();

    // `:not([hidden])` rather than an offsetParent/visibility test: the only
    // non-rendered control in here is the logo file input, which is `hidden`,
    // and attribute matching behaves the same everywhere. (offsetParent is a
    // layout question — it answers null for EVERY element under jsdom, and null
    // for fixed-position elements in a real browser, so filtering on it silently
    // collapsed the trap to a single element.)
    const FOCUSABLE = [
      'button:not([disabled])',
      '[href]',
      'input:not([disabled])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ]
      .map((s) => `${s}:not([hidden])`)
      .join(', ');

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !root) return;
      // Re-query every time: the tab panels swap their contents, so a list
      // captured on mount would be stale the moment the user changes tab.
      const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === root)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      // Restore only if focus is still ours to give. By the time this runs React
      // may already have detached the dialog, in which case focus has fallen
      // back to <body> — so accept that as "still ours" alongside the
      // not-yet-detached case. If something ELSE has deliberately taken focus,
      // leave it alone; stealing it back would be the ruder option.
      const active = document.activeElement;
      const ours = !active || active === document.body || (!!root && root.contains(active));
      if (ours && opener?.isConnected) opener.focus();
    };
  }, [onClose]);

  /** The slide as it currently looks with the pending draft applied. */
  const previewSlide = useMemo<TimedSlide>(() => ({ ...slide, overrides: draftOverrides }), [slide, draftOverrides]);

  // What auto-select hashes on. The slide's own words stand in for the document
  // here — the modal never sees the source markdown, and using the CONTENT means
  // the same deck keeps the same auto style rather than re-rolling on every open.
  const autoSeed = useMemo(
    () => `${slide.title}\n${slide.headline}\n${slide.sourceText ?? ''}`,
    [slide.title, slide.headline, slide.sourceText],
  );
  const autoPicked = useMemo(() => autoSelectStyle(autoSeed, pickStyleForContent(autoSeed)), [autoSeed]);

  /** What the preview actually resolves to right now (deck + slide merged). */
  const resolved = resolveSlideStyle(previewSlide, draftTheme);

  /** Write a value at the ACTIVE scope. At slide scope, `undefined` clears the
   *  pin so the slide follows the deck again. */
  const setLayout = (layout: SlideLayout | 'auto' | undefined) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, layoutMode: layout === undefined ? 'auto' : layout }));
    else setDraftOverrides((o) => ({ ...o, layout: layout === 'auto' ? undefined : layout }));
  };
  const setTransition = (transition: TransitionSetting | undefined) => {
    // 'auto' is a DECK-level concept only: a per-slide override exists to pin one
    // slide, and "pin this slide to whatever the algorithm would have picked" is
    // just not pinning it — which is what clearing the override already means.
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, transition: transition ?? t.transition }));
    else setDraftOverrides((o) => ({ ...o, transition: transition === AUTO_TRANSITION ? undefined : transition }));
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
      {/* tabIndex -1 so the dialog can take focus on open without becoming a
          tab stop of its own once the user starts moving through the controls. */}
      <div
        ref={dialogRef}
        className="pv-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Design studio"
        tabIndex={-1}
      >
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

        {/* Shared Tabs, not a hand-rolled strip: this one had the same gaps the
            others did — every tab its own stop, no arrow keys, aria-controls
            pointing nowhere. One implementation means fixing that once. */}
        <Tabs
          className="pg-tabs pv-modal-tabs"
          itemClassName="pg-tab"
          idPrefix="pv-design"
          label="Design section"
          options={TABS.map((t) => ({ id: t.id, label: `${t.icon} ${t.label}` }))}
          value={tab}
          onChange={setTab}
        />

        <div className="pv-modal-body">
          {/* ── Visual style ──────────────────────────────────────────────────
              The art direction: texture, shape language, type and grain. Every
              card is a REAL render of this slide in that style — the whole point
              of having one renderer is that a thumbnail can't lie about the
              export. Deck-scoped only: a style is a property of the deck, and a
              single slide in a different art direction reads as a mistake rather
              than as emphasis (that is what per-slide colour overrides are for). */}
          {tab === 'style' && (
            <>
              {scope === 'slide' ? (
                <p className="pv-note">
                  Visual style is deck-wide — switch to <strong>Whole deck</strong> to change it.
                </p>
              ) : (
                <>
                  <p className="pv-note">Sets the texture, shapes and type for every slide.</p>
                  <StylePicker
                    theme={draftTheme}
                    onChange={setDraftTheme}
                    slide={previewSlide}
                    icons={icons}
                    logo={logo}
                    autoPick={autoPicked}
                    onChooseCustom={() => setTab('colors')}
                    onChooseAuto={() =>
                      // Adopt the picked style's LOOK but remember it was auto, so
                      // a rebuild re-picks rather than freezing today's choice.
                      setDraftTheme((t) => ({ ...applyVisualStyle(t, autoPicked), styleId: AUTO_STYLE_ID }))
                    }
                  />
                  {draftTheme.styleId === AUTO_STYLE_ID && (
                    <p className="pv-note">
                      Auto picked <strong>{autoPicked.name}</strong> for this document. Rebuilding the same text picks
                      the same style; different text may pick another.
                    </p>
                  )}
                </>
              )}
            </>
          )}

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

              {/* ── Colour effect ─────────────────────────────────────────────
                  A directional accent gradient over the backdrop, some of them
                  animated. Deck-wide, so deck scope only — a single slide with a
                  drifting wash the others lack reads as a glitch, not emphasis. */}
              {scope === 'deck' && (
                <>
                  <h4 className="pv-group-title" style={{ marginTop: 8 }}>
                    Effect
                    <span className="pv-note-inline"> — direction &amp; motion of the colour wash</span>
                  </h4>
                  <div className="pv-chip-grid">
                    {COLOR_EFFECTS.map((fx) => (
                      <button
                        key={fx.id}
                        type="button"
                        className={`pv-optchip ${(draftTheme.colorEffectId ?? 'none') === fx.id ? 'selected' : ''}`}
                        title={fx.animate ? `${fx.name} · animated` : fx.name}
                        onClick={() => setDraftTheme((t) => ({ ...t, colorEffectId: fx.id }))}
                      >
                        {fx.name}
                        {fx.animate && <span className="pv-fx-motion" aria-label="animated"> ⟳</span>}
                      </button>
                    ))}
                  </div>
                </>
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
                {scope === 'deck' && (
                  <button
                    className={`pv-optchip ${draftTheme.transition === AUTO_TRANSITION ? 'selected' : ''}`}
                    onClick={() => setTransition(AUTO_TRANSITION)}
                  >
                    Auto · fits each slide
                  </button>
                )}
                {TRANSITIONS.map((t) => (
                  <button
                    key={t}
                    // Deck scope compares against the STORED setting, not the
                    // resolved one: under 'auto' the resolved value is whatever
                    // this particular slide got, and highlighting that chip would
                    // claim the whole deck was pinned to it.
                    className={`pv-optchip ${(scope === 'deck' ? draftTheme.transition === t : draftOverrides.transition === t) ? 'selected' : ''}`}
                    onClick={() => setTransition(t)}
                  >
                    {TRANSITION_LABELS[t]}
                  </button>
                ))}
              </div>
              <p className="pv-note">
                {draftTheme.transition === AUTO_TRANSITION && scope === 'deck'
                  ? `Each slide gets the richest entrance its length can carry — this one is “${TRANSITION_LABELS[resolved.transition]}”. Short heading cards stay subtle so the motion never outlives the slide.`
                  : 'Play the deck to see transitions in motion — thumbnails show the settled frame.'}
              </p>

              {scope === 'deck' && (
                <>
                  <h4 className="pv-group-title">Feel</h4>
                  <div className="pv-field wide">
                    <span>Reveal</span>
                    <div className="pv-optgrid">
                      {REVEAL_MODES.map((m) => (
                        <button
                          key={m}
                          className={`pv-optchip ${draftTheme.revealMode === m ? 'selected' : ''}`}
                          onClick={() => setDraftTheme((t) => ({ ...t, revealMode: m }))}
                        >
                          {REVEAL_LABELS[m]}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="pv-note">
                    On cue: each bullet, icon and arrow appears as the narrator reaches it. Slides with no narration fall
                    back to the stagger below.
                  </p>
                  <label className="pv-field wide">
                    <span>Element stagger · {draftTheme.staggerFrames} frames</span>
                    <input
                      type="range"
                      min={0}
                      max={20}
                      step={1}
                      value={draftTheme.staggerFrames}
                      onChange={(e) => setDraftTheme((t) => ({ ...t, staggerFrames: Number(e.target.value) }))}
                      disabled={draftTheme.revealMode === 'instant'}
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
                      onClick={() =>
                        setDraftTheme((t) => ({ ...t, spring: DEFAULT_SPRING, staggerFrames: 8, revealMode: 'narration' }))
                      }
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

                  {/* Three ways in, because a drop target that ONLY accepts a
                      drop is a dead end for anyone driving from the keyboard —
                      or on a laptop where the file is already in a Finder
                      window behind the browser. Click opens the picker, Enter
                      and Space do the same from the keyboard. */}
                  <div
                    className="pv-logo-drop"
                    role="button"
                    tabIndex={0}
                    aria-label="Add an image logo — drop, paste, or click to browse"
                    onClick={() => logoFileRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      logoFileRef.current?.click();
                    }}
                    onPaste={(e) => {
                      const item = [...(e.clipboardData?.items ?? [])].find((it) => it.type.startsWith('image/'));
                      const file = item?.getAsFile();
                      if (!file) return;
                      e.preventDefault();
                      readLogo(file);
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const file = e.dataTransfer.files?.[0];
                      if (file) readLogo(file);
                    }}
                  >
                    <input
                      ref={logoFileRef}
                      type="file"
                      accept="image/*"
                      hidden
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) readLogo(file);
                        e.target.value = ''; // allow re-picking the same file
                      }}
                    />
                    {draftTheme.logoImage ? (
                      <img className="pv-logo-preview" src={draftTheme.logoImage} alt="Logo preview" />
                    ) : (
                      <span className="pv-logo-hint">Drop, paste, or click to browse</span>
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

                  {/* ── Background image ──────────────────────────────────────
                      Deck-wide, drawn behind every slide under a scrim. The drop
                      zone reports the uploaded image's pixel size measured
                      against the 1280×720 stage, so "will it fit?" is answered
                      before Apply rather than discovered in the export. */}
                  <h4 className="pv-group-title" style={{ marginTop: 8 }}>
                    Background image
                  </h4>
                  <div
                    className="pv-logo-drop pv-bg-drop"
                    role="button"
                    tabIndex={0}
                    aria-label="Add a background image — drop, paste, or click to browse"
                    onClick={() => bgFileRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      bgFileRef.current?.click();
                    }}
                    onPaste={(e) => {
                      const item = [...(e.clipboardData?.items ?? [])].find((it) => it.type.startsWith('image/'));
                      const file = item?.getAsFile();
                      if (!file) return;
                      e.preventDefault();
                      readBackground(file);
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const file = e.dataTransfer.files?.[0];
                      if (file) readBackground(file);
                    }}
                  >
                    <input
                      ref={bgFileRef}
                      type="file"
                      accept="image/*"
                      hidden
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) readBackground(file);
                        e.target.value = '';
                      }}
                    />
                    {draftTheme.backgroundImage ? (
                      <img className="pv-bg-preview" src={draftTheme.backgroundImage} alt="Background preview" />
                    ) : (
                      <span className="pv-logo-hint">Drop, paste, or click — best at 1280×720 or 16:9</span>
                    )}
                  </div>

                  {bgVerdict && (
                    <p className={`pv-bg-verdict lvl-${bgVerdict.level}`} role="status">
                      {bgVerdict.level === 'good' ? '✓' : bgVerdict.level === 'warn' ? '⚠' : '✕'} {bgVerdict.message}
                    </p>
                  )}

                  {draftTheme.backgroundImage && (
                    <>
                      <label className="pv-field wide">
                        <span>Image dimming · {Math.round(draftTheme.backgroundImageScrim * 100)}%</span>
                        <input
                          type="range"
                          min={0}
                          max={0.9}
                          step={0.05}
                          value={draftTheme.backgroundImageScrim}
                          onChange={(e) =>
                            setDraftTheme((t) => ({ ...t, backgroundImageScrim: Number(e.target.value) }))
                          }
                        />
                      </label>
                      <button className="btn ghost pv-reset" onClick={clearBackground}>
                        Remove background image
                      </button>
                    </>
                  )}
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

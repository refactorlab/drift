// The LAYOUT BUILDER — compose a slide arrangement out of the parts the presets
// are made of.
//
// The fourteen templates are compositions somebody designed, and picking one means
// accepting all of it. This panel exposes the same parts as controls, so the deck
// can express arrangements the catalogue does not have: a two-column grid with
// ordinals instead of pictograms, a header down the right-hand side, figures in a
// row of panels, a stacked list with a timeline rail.
//
// THREE UX DECISIONS WORTH STATING, because each one is load-bearing:
//
//  1. YOU START FROM SOMETHING THAT WORKS. The first control is "Start from" — the
//     fourteen presets, each seeded as a spec (slideCustomLayout.specFromPreset).
//     A blank-slate builder makes the user responsible for a composition before
//     they know what the parts do; seeding means the first thing on screen is a
//     slide that already reads, and every change is a diff from it.
//
//  2. THE PREVIEW IS THE REAL RENDERER. Every card here is `renderFrame` drawing
//     THIS slide's actual content through the export path (SlideThumb), so a
//     composition cannot look one way in the builder and another in the video.
//     That is the same guarantee the template and style pickers already make, and
//     it is the reason this panel needs no mockups of its own.
//
//  3. CONTROLS ARE GROUPED BY WHAT THEY DECIDE, NOT BY DATA SHAPE. Header first
//     (which tiers, where, aligned how) then Points (arrangement, container,
//     marker, type) — widest decision first, exactly like the Design modal's tab
//     order, so the panel reads top-to-bottom as "compose the slide".
//
// Every edit goes through `patchCustomSpec`, which normalises: no control can put
// the renderer in a state it does not understand, and an out-of-range value is
// clamped at the source rather than defended against at the draw.

import { useState } from 'react';
import { Segmented, Toggle } from '../../ui/controls';
import { SlideThumb } from './SlideThumb';
import {
  ICON_MAX,
  ICON_MIN,
  MAX_COLUMNS,
  MAX_LINES,
  SHARE_MAX,
  SHARE_MIN,
  describeCustomSpec,
  patchCustomSpec,
  specFromPreset,
  type CustomLayoutSpec,
} from '../../core/slideCustomLayout';
import { LAYOUT_LABELS, SLIDE_LAYOUTS, CUSTOM_LAYOUT, type SlideLayout } from '../../core/presentation';
import type { TimedSlide } from '../../core/slideRender';
import type { DeckTheme } from '../../core/slideTheme';

export interface LayoutBuilderProps {
  /** The spec being edited — already resolved for the active scope. */
  spec: CustomLayoutSpec;
  onChange: (next: CustomLayoutSpec) => void;
  /** The slide the previews draw, so the composition is judged on real content. */
  slide: TimedSlide;
  theme: DeckTheme;
  icons: Map<string, HTMLImageElement>;
  logo: HTMLImageElement | null;
  /** 'slide' pins this arrangement to one slide; 'deck' makes it the deck's. */
  scope: 'deck' | 'slide';
  /** True when the slide is currently FOLLOWING the deck's arrangement — editing
   *  here will pin a copy to the slide, and the panel says so before it happens. */
  following?: boolean;
  /** Drop this slide's own arrangement and follow the deck's again. */
  onFollowDeck?: () => void;
}

/** Four presets worth offering as one-click starting points, before the full list
 *  — the compositions people actually reach for first. */
const QUICK_SEEDS: SlideLayout[] = ['bullet-list', 'feature-grid', 'split-columns', 'stat-trio'];

export function LayoutBuilder({
  spec,
  onChange,
  slide,
  theme,
  icons,
  logo,
  scope,
  following,
  onFollowDeck,
}: LayoutBuilderProps) {
  const [seedsOpen, setSeedsOpen] = useState(false);
  const h = spec.header;
  const p = spec.points;
  const patchHeader = (patch: Partial<CustomLayoutSpec['header']>) => onChange(patchCustomSpec(spec, { header: patch }));
  const patchPoints = (patch: Partial<CustomLayoutSpec['points']>) => onChange(patchCustomSpec(spec, { points: patch }));

  // The preview slide always renders THROUGH the custom layout, whatever the slide
  // is pinned to right now — otherwise the builder would show the old arrangement
  // until the user also pressed the Custom card, which reads as the controls not
  // working.
  const previewSlide: TimedSlide = { ...slide, overrides: { ...slide.overrides, layout: CUSTOM_LAYOUT, customLayout: spec } };

  return (
    <div className="pv-builder">
      <div className="pv-builder-head">
        <SlideThumb slide={previewSlide} theme={theme} icons={icons} logo={logo} width={196} label="Your arrangement" selected />
        <div className="pv-builder-summary">
          <p className="pv-builder-desc">{describeCustomSpec(spec)}</p>
          <p className="pv-note">
            {scope === 'deck'
              ? 'Every slide set to Custom uses this arrangement.'
              : following
                ? 'This slide follows the deck’s arrangement — changing anything here pins a copy to this slide.'
                : 'Pinned to this slide only.'}
          </p>
          {scope === 'slide' && !following && onFollowDeck && (
            <button className="btn ghost pv-mini" onClick={onFollowDeck}>
              Follow the deck’s arrangement
            </button>
          )}
        </div>
      </div>

      {/* ── Start from ─────────────────────────────────────────────────────── */}
      <h4 className="pv-group-title">Start from</h4>
      <div className="pv-builder-seeds">
        {QUICK_SEEDS.map((layout) => (
          <button key={layout} className="btn ghost pv-mini" onClick={() => onChange(specFromPreset(layout))}>
            {LAYOUT_LABELS[layout]}
          </button>
        ))}
        <button className="btn ghost pv-mini" onClick={() => setSeedsOpen((v) => !v)} aria-expanded={seedsOpen}>
          {seedsOpen ? 'Fewer' : 'All templates…'}
        </button>
      </div>
      {seedsOpen && (
        <div className="pv-thumb-grid">
          {SLIDE_LAYOUTS.map((layout) => (
            <SlideThumb
              key={layout}
              slide={{ ...slide, overrides: { ...slide.overrides, layout: CUSTOM_LAYOUT, customLayout: specFromPreset(layout) } }}
              theme={theme}
              icons={icons}
              logo={logo}
              width={116}
              label={LAYOUT_LABELS[layout]}
              onClick={() => {
                onChange(specFromPreset(layout));
                setSeedsOpen(false);
              }}
              title={`Start a custom arrangement from ${LAYOUT_LABELS[layout]}`}
            />
          ))}
        </div>
      )}
      {seedsOpen && (
        <p className="pv-note">
          A template’s parts, not its pixels: you get the same header treatment, arrangement, marker and type to edit
          from. Some templates draw details a composition can’t express (the pull-quote’s glyphs, the timeline’s ticks).
        </p>
      )}

      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <h4 className="pv-group-title">Header</h4>
      <div className="pv-builder-tiers">
        <Toggle checked={h.title} onChange={(v) => patchHeader({ title: v })}>
          Title
        </Toggle>
        <Toggle checked={h.headline} onChange={(v) => patchHeader({ headline: v })}>
          Headline
        </Toggle>
        <Toggle checked={h.subhead} onChange={(v) => patchHeader({ subhead: v })}>
          Subhead
        </Toggle>
        <Toggle checked={h.rule} onChange={(v) => patchHeader({ rule: v })}>
          Accent rule
        </Toggle>
      </div>
      <p className="pv-note">
        Switching a tier off hides it here — the words stay on the slide and in the narration, and come back when you
        switch it on.
      </p>

      <div className="pv-field wide">
        <span>Position</span>
        <Segmented
          label="Position"
          options={[
            { id: 'top', label: 'Above' },
            { id: 'left', label: 'Left' },
            { id: 'right', label: 'Right' },
            { id: 'centre', label: 'Centred' },
          ]}
          value={h.place}
          onChange={(id) => patchHeader({ place: id as CustomLayoutSpec['header']['place'] })}
        />
      </div>
      {(h.place === 'left' || h.place === 'right') && (
        <label className="pv-field wide">
          <span>Header column · {Math.round(h.share * 100)}% of the width</span>
          <input
            type="range"
            min={SHARE_MIN}
            max={SHARE_MAX}
            step={0.01}
            value={h.share}
            onChange={(e) => patchHeader({ share: Number(e.target.value) })}
          />
        </label>
      )}

      <div className="pv-field wide">
        <span>Text alignment</span>
        <Segmented
          label="Text alignment"
          options={[
            { id: 'left', label: 'Left' },
            { id: 'center', label: 'Centre' },
          ]}
          value={h.align}
          onChange={(id) => patchHeader({ align: id as 'left' | 'center' })}
        />
      </div>

      <div className="pv-field wide">
        <span>Lead pictogram</span>
        <Segmented
          label="Lead pictogram"
          options={[
            { id: 'none', label: 'None' },
            { id: 'above', label: 'Above' },
            { id: 'inline', label: 'Beside' },
          ]}
          value={h.icon}
          onChange={(id) => patchHeader({ icon: id as CustomLayoutSpec['header']['icon'] })}
        />
      </div>
      {h.icon !== 'none' && (
        <label className="pv-field wide">
          <span>Pictogram size · {h.iconSize}px</span>
          <input
            type="range"
            min={ICON_MIN}
            max={ICON_MAX}
            step={4}
            value={h.iconSize}
            onChange={(e) => patchHeader({ iconSize: Number(e.target.value) })}
          />
        </label>
      )}

      {/* ── Points ─────────────────────────────────────────────────────────── */}
      <h4 className="pv-group-title">Points</h4>
      <div className="pv-field wide">
        <span>Arrangement</span>
        <Segmented
          label="Arrangement"
          options={[
            { id: 'stack', label: 'Stack' },
            { id: 'grid', label: 'Grid' },
            { id: 'row', label: 'Row' },
          ]}
          value={p.arrange}
          onChange={(id) => patchPoints({ arrange: id as CustomLayoutSpec['points']['arrange'] })}
        />
      </div>
      {p.arrange !== 'stack' && (
        <label className="pv-field wide">
          <span>
            {p.arrange === 'row' ? 'Across' : 'Columns'} · {p.columns}
          </span>
          <input
            type="range"
            min={1}
            max={MAX_COLUMNS}
            step={1}
            value={p.columns}
            onChange={(e) => patchPoints({ columns: Number(e.target.value) })}
          />
        </label>
      )}

      <div className="pv-field wide">
        <span>Container</span>
        <Segmented
          label="Container"
          options={[
            { id: 'none', label: 'None' },
            { id: 'panel', label: 'Panel' },
            { id: 'card', label: 'Card' },
          ]}
          value={p.container}
          onChange={(id) => patchPoints({ container: id as CustomLayoutSpec['points']['container'] })}
        />
      </div>

      <div className="pv-field wide">
        <span>Marker</span>
        <Segmented
          label="Marker"
          options={[
            { id: 'none', label: 'None' },
            { id: 'dot', label: 'Dot' },
            { id: 'number', label: 'Number' },
            { id: 'icon', label: 'Icon' },
          ]}
          value={p.marker}
          onChange={(id) => patchPoints({ marker: id as CustomLayoutSpec['points']['marker'] })}
        />
      </div>
      {p.marker !== 'none' && (
        <div className="pv-field wide">
          <span>Marker position</span>
          <Segmented
            label="Marker position"
            options={[
              { id: 'left', label: 'Beside the text' },
              { id: 'above', label: 'Above it' },
            ]}
            value={p.markerPlace}
            onChange={(id) => patchPoints({ markerPlace: id as 'left' | 'above' })}
          />
        </div>
      )}

      <div className="pv-field wide">
        <span>Text alignment</span>
        <Segmented
          label="Text alignment"
          options={[
            { id: 'left', label: 'Left' },
            { id: 'center', label: 'Centre' },
          ]}
          value={p.align}
          onChange={(id) => patchPoints({ align: id as 'left' | 'center' })}
        />
      </div>

      <div className="pv-field wide">
        <span>Type size</span>
        <Segmented
          label="Type size"
          options={[
            { id: 'body', label: 'Body' },
            { id: 'subhead', label: 'Larger' },
            { id: 'display', label: 'Display' },
          ]}
          value={p.emphasis}
          onChange={(id) => patchPoints({ emphasis: id as CustomLayoutSpec['points']['emphasis'] })}
        />
      </div>
      <p className="pv-note">
        Steps of the deck’s own type scale — the points still shrink to fit, they just start from a different tier.
      </p>

      <label className="pv-field wide">
        <span>Lines per point · up to {p.maxLines}</span>
        <input
          type="range"
          min={1}
          max={MAX_LINES}
          step={1}
          value={p.maxLines}
          onChange={(e) => patchPoints({ maxLines: Number(e.target.value) })}
        />
      </label>

      <div className="pv-builder-tiers">
        <Toggle checked={p.figure} onChange={(v) => patchPoints({ figure: v })}>
          Numbers as figures
        </Toggle>
      </div>
      <div className="pv-field wide">
        <span>Connector</span>
        <Segmented
          label="Connector"
          options={[
            { id: 'none', label: 'None' },
            { id: 'arrow', label: 'Arrows' },
            { id: 'rail', label: 'Rail' },
          ]}
          value={p.connector}
          onChange={(id) => patchPoints({ connector: id as CustomLayoutSpec['points']['connector'] })}
        />
      </div>
      <p className="pv-note">
        Arrows join points across a row (a process); a rail runs down a single column (a timeline). Both appear as the
        narration travels between the two points they connect.
      </p>
    </div>
  );
}

// Deck-level styling: the template layer the user drives.
//
// Everything here writes to the DeckTheme, which every slide inherits unless it
// pins its own value. Picking a preset seeds the colour pickers rather than
// locking them, so "start from Corporate Slate, then make the accent our brand
// orange" is one obvious gesture rather than a fight with the template.

import { useRef } from 'react';
import {
  FONT_CHOICES,
  THEME_PRESETS,
  applyPreset,
  DEFAULT_SPRING,
  type DeckTheme,
  type LogoPosition,
} from '../../core/slideTheme';
import { SLIDE_LAYOUTS, TRANSITIONS, type SlideLayout, type TransitionType } from '../../core/presentation';

const LAYOUT_LABELS: Record<SlideLayout, string> = {
  'minimal-hero': 'Minimal hero',
  'split-columns': 'Split columns',
  'data-focus': 'Data focus',
  'feature-grid': 'Feature grid',
  'process-flow': 'Process flow',
  comparison: 'Comparison',
};

const TRANSITION_LABELS: Record<TransitionType, string> = {
  'slide-left': 'Slide in',
  'slide-up': 'Rise up',
  'zoom-in': 'Zoom in',
  'fade-zoom': 'Fade',
  'rotate-flip': 'Flip',
  none: 'None',
};

export interface ThemePanelProps {
  theme: DeckTheme;
  onChange: (theme: DeckTheme) => void;
}

export function ThemePanel({ theme, onChange }: ThemePanelProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const patch = (p: Partial<DeckTheme>) => onChange({ ...theme, ...p });

  const readImage = (file: File | null | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => patch({ logoImage: typeof reader.result === 'string' ? reader.result : null });
    reader.readAsDataURL(file);
  };

  return (
    <div className="pv-panel">
      {/* ── Colour ───────────────────────────────────────────────────── */}
      <section className="pv-group">
        <h4 className="pv-group-title">Theme</h4>
        <div className="pv-presets">
          {THEME_PRESETS.map((p) => (
            <button
              key={p.id}
              className={`pv-preset ${theme.presetId === p.id ? 'active' : ''}`}
              onClick={() => onChange(applyPreset(theme, p.id))}
              title={p.name}
            >
              <span className="pv-preset-swatch" style={{ background: p.background, borderColor: p.accent }}>
                <span style={{ background: p.accent }} />
              </span>
              <span className="pv-preset-name">{p.name}</span>
            </button>
          ))}
        </div>

        <div className="pv-row">
          <label className="pv-field">
            <span>Background</span>
            <input type="color" value={theme.background} onChange={(e) => patch({ background: e.target.value })} />
          </label>
          <label className="pv-field">
            <span>Accent</span>
            <input type="color" value={theme.accent} onChange={(e) => patch({ accent: e.target.value })} />
          </label>
          <label className="pv-field">
            <span>Text</span>
            <input type="color" value={theme.foreground} onChange={(e) => patch({ foreground: e.target.value })} />
          </label>
        </div>

        <label className="pv-field wide">
          <span>Font</span>
          <select className="model-select" value={theme.fontStack} onChange={(e) => patch({ fontStack: e.target.value })}>
            {FONT_CHOICES.map((f) => (
              <option key={f.id} value={f.stack}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      </section>

      {/* ── Layout + motion ──────────────────────────────────────────── */}
      <section className="pv-group">
        <h4 className="pv-group-title">Layout &amp; motion</h4>

        <label className="pv-field wide">
          <span>Slide template</span>
          <select
            className="model-select"
            value={theme.layoutMode}
            onChange={(e) => patch({ layoutMode: e.target.value as DeckTheme['layoutMode'] })}
          >
            <option value="auto">Auto — chosen per section</option>
            {SLIDE_LAYOUTS.map((l) => (
              <option key={l} value={l}>
                {LAYOUT_LABELS[l]}
              </option>
            ))}
          </select>
        </label>

        <label className="pv-field wide">
          <span>Transition</span>
          <select
            className="model-select"
            value={theme.transition}
            onChange={(e) => patch({ transition: e.target.value as TransitionType })}
          >
            {TRANSITIONS.map((t) => (
              <option key={t} value={t}>
                {TRANSITION_LABELS[t]}
              </option>
            ))}
          </select>
        </label>

        <label className="pv-field wide">
          <span>Stagger · {theme.staggerFrames} frames</span>
          <input
            type="range"
            min={0}
            max={20}
            step={1}
            value={theme.staggerFrames}
            onChange={(e) => patch({ staggerFrames: Number(e.target.value) })}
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
              // Lower damping = more overshoot, so the slider reads as "bounce"
              // with the value inverted — the user thinks in feel, not physics.
              value={34 - theme.spring.damping}
              onChange={(e) => patch({ spring: { ...theme.spring, damping: 34 - Number(e.target.value) } })}
            />
          </label>
          <label className="pv-field">
            <span>Speed</span>
            <input
              type="range"
              min={40}
              max={260}
              step={5}
              value={theme.spring.stiffness}
              onChange={(e) => patch({ spring: { ...theme.spring, stiffness: Number(e.target.value) } })}
            />
          </label>
          <button
            className="btn ghost pv-reset"
            onClick={() => patch({ spring: DEFAULT_SPRING, staggerFrames: 8 })}
            title="Reset motion"
          >
            Reset
          </button>
        </div>

        <label className="pv-check">
          <input type="checkbox" checked={theme.showTimecode} onChange={(e) => patch({ showTimecode: e.target.checked })} />
          <span>Show slide number &amp; timecode</span>
        </label>
      </section>

      {/* ── Branding ─────────────────────────────────────────────────── */}
      <section className="pv-group">
        <h4 className="pv-group-title">Logo</h4>

        <label className="pv-field wide">
          <span>Text logo</span>
          <input
            className="pv-input"
            type="text"
            placeholder="ACME INC"
            value={theme.logoText}
            disabled={!!theme.logoImage}
            onChange={(e) => patch({ logoText: e.target.value })}
          />
        </label>

        {/* Paste target: focus it and press ⌘V to drop an image straight in. */}
        <div
          className="pv-logo-drop"
          tabIndex={0}
          onPaste={(e) => {
            const item = [...(e.clipboardData?.items ?? [])].find((it) => it.type.startsWith('image/'));
            if (item) {
              readImage(item.getAsFile());
              e.preventDefault();
            }
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            readImage(e.dataTransfer.files?.[0]);
          }}
          onClick={() => fileRef.current?.click()}
        >
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              readImage(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          {theme.logoImage ? (
            <img className="pv-logo-preview" src={theme.logoImage} alt="Logo preview" />
          ) : (
            <span className="pv-logo-hint">Click, drop, or paste an image logo</span>
          )}
        </div>

        {theme.logoImage && (
          <button className="btn ghost pv-reset" onClick={() => patch({ logoImage: null })}>
            Remove image logo
          </button>
        )}

        <label className="pv-field wide">
          <span>Position</span>
          <select
            className="model-select"
            value={theme.logoPosition}
            onChange={(e) => patch({ logoPosition: e.target.value as LogoPosition })}
          >
            <option value="top-left">Top left</option>
            <option value="top-right">Top right</option>
            <option value="bottom-left">Bottom left</option>
            <option value="bottom-right">Bottom right</option>
          </select>
        </label>
      </section>
    </div>
  );
}

export { LAYOUT_LABELS, TRANSITION_LABELS };

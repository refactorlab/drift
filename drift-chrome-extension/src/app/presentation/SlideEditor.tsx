// Per-slide CONTENT editing — the words on the slide, and nothing else.
//
// Every visual decision (template, colours, transition, branding) lives in the
// Design modal, at whichever scope the user picks. This panel deliberately does
// NOT repeat those controls: two places to change the same thing is how users
// end up unsure which one wins. Text here, look there.

import { useState } from 'react';
import { MAX_BULLETS } from '../../core/presentation';
import { hasOverrides } from '../../core/slideTheme';
import { formatTimecode } from '../../core/slideTiming';
import type { TimedSlide } from '../../core/slideRender';

export interface SlideEditorProps {
  slide: TimedSlide;
  onChange: (patch: Partial<TimedSlide>) => void;
}

export function SlideEditor({ slide, onChange }: SlideEditorProps) {
  const [showSource, setShowSource] = useState(false);

  const setBullet = (i: number, text: string) => {
    const bullets = [...slide.bullets];
    bullets[i] = text;
    onChange({ bullets });
  };

  return (
    <div className="pv-panel">
      <section className="pv-group">
        <div className="pv-slide-head">
          <h4 className="pv-group-title">
            Slide {slide.index + 1}
            {hasOverrides(slide) && <span className="pv-badge pinned">customised</span>}
            <span className={`pv-badge ${slide.fromBrain ? 'ai' : ''}`}>{slide.fromBrain ? 'AI' : 'auto'}</span>
            {!slide.narrated && <span className="pv-badge warn">no narration</span>}
          </h4>
          <span className="pv-slide-time">
            {formatTimecode(slide.start)} → {formatTimecode(slide.end)} · {slide.duration.toFixed(1)}s
          </span>
        </div>

        {slide.headingPath.length > 0 && <div className="pv-crumb">{slide.headingPath.join(' › ')}</div>}
      </section>

      {/* ── Content ──────────────────────────────────────────────────── */}
      <section className="pv-group">
        <h4 className="pv-group-title">Content</h4>

        <label className="pv-field wide">
          <span>Title</span>
          <input className="pv-input" type="text" value={slide.title} onChange={(e) => onChange({ title: e.target.value })} />
        </label>

        <label className="pv-field wide">
          <span>Headline</span>
          <input
            className="pv-input"
            type="text"
            value={slide.headline}
            onChange={(e) => onChange({ headline: e.target.value })}
          />
        </label>

        <div className="pv-field wide">
          <span>Bullets</span>
          {slide.bullets.map((b, i) => (
            <div className="pv-bullet-row" key={i}>
              <input className="pv-input" type="text" value={b} onChange={(e) => setBullet(i, e.target.value)} />
              <button
                className="iconbtn"
                title="Remove bullet"
                disabled={slide.bullets.length <= 1}
                onClick={() => onChange({ bullets: slide.bullets.filter((_, k) => k !== i) })}
              >
                ✕
              </button>
            </div>
          ))}
          {slide.bullets.length < MAX_BULLETS && (
            <button className="btn ghost pv-reset" onClick={() => onChange({ bullets: [...slide.bullets, 'New point'] })}>
              + Add bullet
            </button>
          )}
        </div>

        <label className="pv-field wide">
          <span>Icon keywords</span>
          <input
            className="pv-input"
            type="text"
            value={slide.iconKeywords.join(', ')}
            placeholder="shield, database, clock"
            onChange={(e) => onChange({ iconKeywords: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })}
          />
        </label>
        <p className="pv-note">
          Icons are looked up on Iconify when the deck is built — rebuild to fetch artwork for new keywords.
        </p>
      </section>

      {/* Styling deliberately absent — it lives in the Design modal, which can
          target this slide or the whole deck. A "customised" badge above tells
          the user this slide is pinned; the modal is where they change it. */}

      {/* ── Provenance ───────────────────────────────────────────────── */}
      <section className="pv-group">
        <button className="btn ghost pv-reset" onClick={() => setShowSource((v) => !v)}>
          {showSource ? 'Hide' : 'Show'} the source this slide came from
        </button>
        {showSource && <pre className="pv-source">{slide.sourceText}</pre>}
      </section>
    </div>
  );
}

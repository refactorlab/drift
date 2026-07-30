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
import { CloseIcon, PlusIcon, TrashIcon } from '../../ui/icons';
import { AutoTextarea } from './AutoTextarea';
import { RawTextSplitter } from './RawTextSplitter';
import { SlideIconFields } from './SlideIconFields';
import type { HighlightSpan } from '../../core/slideSplit';

export interface SlideEditorProps {
  slide: TimedSlide;
  onChange: (patch: Partial<TimedSlide>) => void;
  /** Artwork the icon picker has already fetched. Handing it to the deck is what
   *  makes a picked icon appear on the slide immediately instead of at the next
   *  build — see PresentationTool.learnIcon. */
  onLearnIcon?: (name: string, svg: string) => void;
  /** How many slides the deck has (so the last slide hides its transition input
   *  and Remove is disabled at one slide). */
  slideCount: number;
  /** Deck length in seconds — the upper bound for a transition timestamp. */
  deckTotal: number;
  /** Set when THIS slide hands over to the next (its transition timestamp, s). */
  onSetEnd: (seconds: number) => void;
  /** Insert a blank, silent slide after this one. */
  onAddAfter: () => void;
  /** Remove this slide. */
  onRemove: () => void;
  /** Restore audio-synced timing across the deck. */
  onResetTimings?: () => void;
  /** False once a slide has been added/removed (no 1:1 build to reset from). */
  canResetTimings?: boolean;
  /** Split THIS slide into itself + one child per highlighted span of its raw
   *  source text. The audio is unchanged — children share this slide's window. */
  onSplit: (spans: HighlightSpan[]) => void;
}

export function SlideEditor({
  slide,
  onChange,
  onLearnIcon,
  slideCount,
  deckTotal,
  onSetEnd,
  onAddAfter,
  onRemove,
  onResetTimings,
  canResetTimings = true,
  onSplit,
}: SlideEditorProps) {
  const [showSource, setShowSource] = useState(false);
  const isLast = slide.index >= slideCount - 1;
  const clock = (sec: number) => formatTimecode(sec).slice(3, 8);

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
          <AutoTextarea value={slide.headline} onChange={(e) => onChange({ headline: e.target.value })} />
          <span className="pv-hint">
            Bold, with the accent rule under it. Write as much as the point needs — the slide reflows around it.
          </span>
        </label>

        {/* The third tier, offered here as well as in the design studio: this panel
            is a live editing surface, and a field that exists in one editor and not
            the other is a field people lose work in. */}
        <label className="pv-field wide">
          <span>Subhead</span>
          <AutoTextarea value={slide.subhead ?? ''} onChange={(e) => onChange({ subhead: e.target.value })} />
          <span className="pv-hint">The quiet third line. Leave it empty if the headline says it all.</span>
        </label>

        <div className="pv-field wide">
          <span>Bullets</span>
          {slide.bullets.map((b, i) => (
            <div className="pv-bullet-row" key={i}>
              <input className="pv-input" type="text" value={b} onChange={(e) => setBullet(i, e.target.value)} />
              <button
                className="iconbtn"
                title="Remove bullet"
                aria-label="Remove bullet"
                disabled={slide.bullets.length <= 1}
                onClick={() => onChange({ bullets: slide.bullets.filter((_, k) => k !== i) })}
              >
                <CloseIcon size={14} />
              </button>
            </div>
          ))}
          <div className="pv-bullet-add">
            <button
              className="btn ghost pv-reset"
              disabled={slide.bullets.length >= MAX_BULLETS}
              title={slide.bullets.length >= MAX_BULLETS ? `A slide holds at most ${MAX_BULLETS} points` : 'Add a point'}
              onClick={() => onChange({ bullets: [...slide.bullets, 'New point'] })}
            >
              <PlusIcon size={14} /> Add bullet
            </button>
            <span className="pv-bullet-count">
              {slide.bullets.length} of {MAX_BULLETS} bullets
            </span>
          </div>
          <p className="pv-note">
            Every layout fits all your points on the slide, shrinking the type and growing its grid as you add
            more — up to {MAX_BULLETS}.
          </p>
        </div>

        {/* Icons are PICKED, not described. The old control took keywords and
            resolved them at build time, so the only way to see what you'd got
            was to rebuild — see SlideIconFields for the whole story. */}
        <SlideIconFields
          iconKeywords={slide.iconKeywords}
          bullets={slide.bullets}
          suggestFrom={`${slide.title} ${slide.headline}`}
          onChange={(iconKeywords, learned) => {
            onChange({ iconKeywords });
            if (learned) onLearnIcon?.(learned.name, learned.svg);
          }}
        />
      </section>

      {/* ── Timing & slides ──────────────────────────────────────────────
          WHEN this slide hands over to the next, and manual add/remove. The
          audio is never touched here: moving the boundary only changes when the
          SLIDE switches, so the deck stays a gapless partition of the narration
          (see core/slideTimeline). */}
      <section className="pv-group">
        <h4 className="pv-group-title">Timing &amp; slides</h4>

        {isLast ? (
          <p className="pv-note">
            Last slide — it stays on screen until the narration ends ({clock(slide.end)}).
          </p>
        ) : (
          <div className="pv-field wide">
            <span>Transition to next slide · {clock(slide.end)}</span>
            <div className="pv-timing-row">
              <input
                type="range"
                min={0}
                max={deckTotal}
                step={0.05}
                value={Math.min(slide.end, deckTotal)}
                onChange={(e) => onSetEnd(Number(e.target.value))}
                aria-label="Transition timestamp (drag)"
              />
              <input
                className="pv-input pv-timing-num"
                type="number"
                min={0}
                max={deckTotal}
                step={0.1}
                value={Number(slide.end.toFixed(2))}
                aria-label="Transition timestamp in seconds"
                onChange={(e) => {
                  const v = e.target.valueAsNumber;
                  if (Number.isFinite(v)) onSetEnd(v);
                }}
              />
              <span className="pv-timing-unit">s</span>
            </div>
            <p className="pv-note">The voice keeps playing — this sets only when the slide changes.</p>
          </div>
        )}

        <div className="pv-row">
          <button className="btn ghost pv-reset" onClick={onAddAfter}>
            <PlusIcon size={14} /> Add slide after
          </button>
          <button
            className="btn ghost pv-reset danger"
            onClick={onRemove}
            disabled={slideCount <= 1}
            title={slideCount <= 1 ? 'A deck needs at least one slide' : 'Remove this slide'}
          >
            <TrashIcon size={14} /> Remove slide
          </button>
          {onResetTimings && (
            <button
              className="btn ghost pv-reset"
              onClick={onResetTimings}
              disabled={!canResetTimings}
              title={canResetTimings ? 'Restore audio-synced timing' : 'Unavailable after adding or removing a slide'}
            >
              Reset timings
            </button>
          )}
        </div>
      </section>

      {/* Styling deliberately absent — it lives in the Design modal, which can
          target this slide or the whole deck. A "customised" badge above tells
          the user this slide is pinned; the modal is where they change it. */}

      {/* ── Raw text & split into slides ─────────────────────────────────
          The verbatim source this slide came from, plus the tool to carve it
          into more slides by highlighting spans (RawTextSplitter → slideSplit).
          The audio never changes — new slides subdivide this one's window. */}
      <section className="pv-group">
        <button className="btn ghost pv-reset" onClick={() => setShowSource((v) => !v)}>
          {showSource ? 'Hide' : 'Show'} raw text &amp; split into slides
        </button>
        {showSource &&
          (slide.sourceText?.trim() ? (
            <RawTextSplitter sourceText={slide.sourceText} onSplit={onSplit} />
          ) : (
            <p className="pv-note">This slide has no source text to split (it was added, or has no narration).</p>
          ))}
      </section>
    </div>
  );
}

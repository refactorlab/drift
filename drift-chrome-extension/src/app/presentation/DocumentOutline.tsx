// The document outline — a scrollable table of contents for the deck.
//
// Editing narration slide-by-slide needs a way to GET to any slide quickly, and
// the transport strip under the stage (a row of numbered chips) doesn't scale to
// a 200-slide booklet or tell you what each slide is about. This is that: one
// scrollable list, every slide as a row showing its number, title, heading
// breadcrumb and timing. Click a row to select it — selection drives the studio's
// activeIndex, which seeks the deck (see DeckStage) — and the active row scrolls
// itself into view so following playback never loses the current slide off-screen.
//
// Read-only and presentational: it holds no state, just reflects the deck and
// reports clicks. Which slide is "the proper one" is the user's call; this makes
// that call one click from anywhere in the deck.

import { useEffect, useRef } from 'react';
import type { TimedSlide } from '../../core/slideRender';
import { formatTimecode } from '../../core/slideTiming';

export interface DocumentOutlineProps {
  slides: TimedSlide[];
  activeIndex: number;
  onSelect: (index: number) => void;
}

export function DocumentOutline({ slides, activeIndex, onSelect }: DocumentOutlineProps) {
  const activeRef = useRef<HTMLButtonElement>(null);

  // Keep the selected row visible as the selection moves — whether the user
  // clicked it here, picked it on the strip, or playback advanced onto it.
  // `nearest` so it never yanks the list further than needed. The method itself
  // is optional-chained: jsdom (and any non-DOM host) doesn't implement it, and a
  // missing scroll affordance must never crash the editor.
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex]);

  return (
    <div className="pv-outline" role="listbox" aria-label="Slides in the deck" aria-activedescendant={`pv-outline-${activeIndex}`}>
      {slides.map((s, i) => {
        const crumb = (s.headingPath ?? []).join(' › ');
        return (
          <button
            key={i}
            id={`pv-outline-${i}`}
            ref={i === activeIndex ? activeRef : undefined}
            type="button"
            role="option"
            aria-selected={i === activeIndex}
            className={`pv-outline-row ${i === activeIndex ? 'active' : ''} ${s.narrated ? '' : 'silent'}`}
            onClick={() => onSelect(i)}
          >
            <span className="pv-outline-n">{i + 1}</span>
            <span className="pv-outline-body">
              <span className="pv-outline-title">{s.title || `Slide ${i + 1}`}</span>
              {crumb && <span className="pv-outline-crumb">{crumb}</span>}
            </span>
            <span className="pv-outline-time">
              {formatTimecode(s.start).slice(3, 8)}
              {!s.narrated && <span className="pv-outline-silent" title="No narration"> · silent</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

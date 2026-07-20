// A miniature, static render of one slide — the preview primitive the design
// modal is built from.
//
// It calls the SAME `renderFrame` as the stage and the encoder, at a SETTLED
// timestamp (past the entrance animation), so a template swatch shows the real
// composition of the user's actual content rather than an illustration of it.
// This is the difference between "pick a template from six abstract diagrams"
// and "pick the one that looks right for THIS slide" — and it costs nothing,
// because the renderer already exists and is deterministic.

import { useEffect, useRef } from 'react';
import { renderFrame, STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide, type RenderAssets } from '../../core/slideRender';
import type { DeckTheme } from '../../core/slideTheme';

/** Seconds past a slide's start to sample. Comfortably beyond the spring and
 *  the staggered elements, so the thumbnail is the settled frame. */
const SETTLED_OFFSET = 6;

export interface SlideThumbProps {
  slide: TimedSlide;
  theme: DeckTheme;
  /** Rasterised icons, shared with the stage so nothing is fetched twice. */
  icons: Map<string, HTMLImageElement>;
  logo?: HTMLImageElement | null;
  /** Rendered width in CSS pixels; height follows 16:9. */
  width?: number;
  /** Marks the swatch as chosen. */
  selected?: boolean;
  label?: string;
  onClick?: () => void;
  title?: string;
}

export function SlideThumb({
  slide,
  theme,
  icons,
  logo = null,
  width = 150,
  selected = false,
  label,
  onClick,
  title,
}: SlideThumbProps) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const ctx = ref.current?.getContext('2d', { alpha: false });
    if (!ctx) return;
    const assets: RenderAssets = { theme, icons, logo };
    // Render the slide in isolation, based at t=0, so the sampled time is
    // always inside it regardless of where it sits in the real timeline.
    const solo: TimedSlide = { ...slide, start: 0, end: Math.max(1, slide.duration || 10) };
    renderFrame(ctx, [solo], Math.min(SETTLED_OFFSET, solo.end - 0.01), assets);
  }, [slide, theme, icons, logo]);

  const height = Math.round((width * STAGE_HEIGHT) / STAGE_WIDTH);
  const body = (
    <>
      <canvas
        ref={ref}
        className="pv-thumb-canvas"
        width={STAGE_WIDTH}
        height={STAGE_HEIGHT}
        style={{ width, height }}
      />
      {label && <span className="pv-thumb-label">{label}</span>}
    </>
  );

  if (!onClick) {
    return (
      <div className="pv-thumb" style={{ width }} title={title}>
        {body}
      </div>
    );
  }
  return (
    <button
      type="button"
      className={`pv-thumb interactive ${selected ? 'selected' : ''}`}
      style={{ width }}
      onClick={onClick}
      aria-pressed={selected}
      title={title ?? label}
    >
      {body}
    </button>
  );
}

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
import { renderFrame, STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide, type RenderAssets, type DecodedSlideImage } from '../../core/slideRender';
import type { DeckTheme } from '../../core/slideTheme';

/** Settle margin, in seconds, added AFTER the last element cue before sampling —
 *  comfortably beyond the spring and the staggered elements, so the thumbnail is
 *  the settled frame. For a cue-less slide this is the whole offset from t=0. */
const SETTLED_OFFSET = 6;

/**
 * Build the isolated, fully-settled frame to sample for a thumbnail of `slide`.
 *
 * A thumbnail renders the slide in ISOLATION — rebased to `start: 0` so the
 * sampled time lands inside it wherever the slide actually sits in the deck. The
 * catch is choreography: {@link SlideCues.at} holds ABSOLUTE deck seconds, and
 * the default reveal mode is `'narration'`, which keeps each element hidden until
 * its cue is reached. Rebasing `start` without ALSO rebasing the cues left every
 * element cued far in the future of the sampled frame, so any slide that began
 * past ~{@link SETTLED_OFFSET} into the deck painted all of its text at alpha 0 —
 * a blank thumbnail for every slide but the first.
 *
 * So: rebase the cues onto the same t=0 clock, and sample PAST the last of them
 * (plus the settle margin) rather than at a fixed offset — which also means a
 * slide whose content is cued late now shows fully, instead of mid-entrance.
 */
export function settledThumbFrame(slide: TimedSlide): { solo: TimedSlide; sampleAt: number } {
  const at: Record<string, number> = {};
  if (slide.cues) {
    for (const [key, sec] of Object.entries(slide.cues.at)) at[key] = Math.max(0, sec - slide.start);
  }
  const cues = slide.cues ? { ...slide.cues, at } : undefined;
  const sampleAt = Math.max(0, ...Object.values(at)) + SETTLED_OFFSET;
  const solo: TimedSlide = {
    ...slide,
    start: 0,
    // Long enough to hold the sample time even when the last cue lands near the
    // slide's real end — the thumbnail's clock is synthetic, not the deck's.
    end: Math.max(1, slide.duration || 10, sampleAt + 1),
    cues,
  };
  return { solo, sampleAt };
}

export interface SlideThumbProps {
  slide: TimedSlide;
  theme: DeckTheme;
  /** Rasterised icons, shared with the stage so nothing is fetched twice. */
  icons: Map<string, HTMLImageElement>;
  logo?: HTMLImageElement | null;
  /** Decoded per-slide images, keyed by SlideImage.id. Optional — a swatch that
   *  only compares style/layout can omit it (placed images are absolutely
   *  positioned, so they look the same in every layout anyway); the main preview
   *  passes it so what you place shows in the thumbnail too. */
  slideImages?: Map<string, DecodedSlideImage>;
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
  slideImages,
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
    const assets: RenderAssets = { theme, icons, logo, slideImages };
    // Isolated, fully-revealed frame — see settledThumbFrame for why the cues
    // have to be rebased alongside `start`, not just the timeline.
    const { solo, sampleAt } = settledThumbFrame(slide);

    // A GIF on the slide has to LOOP even in this otherwise-static thumbnail, so
    // when one is present we drive a rAF and pass the wall clock — the renderer
    // then advances the GIF frame while everything else stays on its settled
    // frame. No animated image → draw exactly once, as before.
    const animated = !!solo.images?.some((im) => slideImages?.get(im.id)?.animated);
    if (!animated) {
      renderFrame(ctx, [solo], sampleAt, assets);
      return;
    }
    let raf = 0;
    const tick = () => {
      renderFrame(ctx, [solo], sampleAt, assets, performance.now());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [slide, theme, icons, logo, slideImages]);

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

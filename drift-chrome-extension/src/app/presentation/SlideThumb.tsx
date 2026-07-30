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
import type { VectorIcon } from '../../core/iconVector';
import type { DeckTheme } from '../../core/slideTheme';

// The settled-frame calculation moved to core (`slideSettled`) once the
// Illustrator exporter needed the same still, and core cannot depend on a
// component. Re-exported under its original name so existing callers and tests
// keep working.
export { settledSlideFrame as settledThumbFrame, SETTLED_OFFSET } from '../../core/slideSettled';
import { settledSlideFrame } from '../../core/slideSettled';

export interface SlideThumbProps {
  slide: TimedSlide;
  theme: DeckTheme;
  /** Rasterised icons, shared with the stage so nothing is fetched twice. */
  icons: Map<string, HTMLImageElement>;
  /** Vector icon artwork, shared with the stage for the same reason — and needed
   *  for the same REASON the stage needs it: a slide that pins its own accent
   *  tints its icon per draw, which a pre-tinted bitmap cannot do. Without this a
   *  thumbnail would show the deck accent beside a preview showing the override. */
  iconVectors?: Map<string, VectorIcon>;
  logo?: HTMLImageElement | null;
  /** Decoded per-slide images, keyed by SlideImage.id. Optional — a swatch that
   *  only compares style/layout can omit it (placed images are absolutely
   *  positioned, so they look the same in every layout anyway); the main preview
   *  passes it so what you place shows in the thumbnail too. */
  slideImages?: Map<string, DecodedSlideImage>;
  /** Decoded PER-SLIDE logo marks, keyed by data URI. Needed whenever a slide
   *  pins a brand mark of its own — without it the renderer finds no bitmap for
   *  the pinned URI and draws the slide's text logo (or nothing) instead. */
  slideLogos?: Map<string, HTMLImageElement>;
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
  iconVectors,
  logo = null,
  slideImages,
  slideLogos,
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
    const assets: RenderAssets = { theme, icons, iconVectors, logo, slideImages, slideLogos };
    // Isolated, fully-revealed frame — see settledThumbFrame for why the cues
    // have to be rebased alongside `start`, not just the timeline.
    const { solo, sampleAt } = settledSlideFrame(slide);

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
  }, [slide, theme, icons, iconVectors, logo, slideImages, slideLogos]);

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

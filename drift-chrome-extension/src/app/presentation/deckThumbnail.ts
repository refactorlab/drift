// A tiny bitmap preview of a deck's first slide, for the library gallery card.
//
// It calls the SAME deterministic `renderFrame` the stage and the encoder use,
// at a SETTLED timestamp (past the entrance animation — see settledThumbFrame),
// so the card shows the real composition of the user's slide, not an icon.
//
// WHY render full-size then downscale (rather than scale the context): renderFrame
// draws in fixed 1280×720 stage coordinates and manages its own per-frame
// transforms for transitions; a base `ctx.scale` could be clobbered by an
// internal setTransform. Rendering at stage size into one canvas and `drawImage`-
// ing it into a small one is transform-proof, and the result is a ~few-KB WebP.

import { renderFrame, STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide, type RenderAssets } from '../../core/slideRender';
import { settledThumbFrame } from './SlideThumb';

/** Rendered width of the stored thumbnail, in device px. 480 keeps the WebP a few
 *  KB while staying crisp on a 2× card. Height follows the 16:9 stage. */
const THUMB_WIDTH = 480;

/**
 * Render `slide` (typically slide 1) to a small data-URI, or null if a 2D canvas
 * isn't available (e.g. jsdom in tests) — callers treat null as "no thumbnail".
 */
export function renderDeckThumbnail(
  slide: TimedSlide,
  assets: RenderAssets,
  width = THUMB_WIDTH,
): string | null {
  if (typeof document === 'undefined') return null;
  // Wrapped whole: jsdom (tests) THROWS on getContext rather than returning null,
  // and this runs inside the debounced save/backfill — a throw here must never
  // reject it. Any failure just means "no thumbnail this time".
  try {
    const full = document.createElement('canvas');
    full.width = STAGE_WIDTH;
    full.height = STAGE_HEIGHT;
    const fctx = full.getContext('2d', { alpha: false });
    if (!fctx) return null;

    // Isolated, fully-revealed frame — the cues are rebased alongside `start` so a
    // late-cued slide still paints its content (see settledThumbFrame).
    const { solo, sampleAt } = settledThumbFrame(slide);
    renderFrame(fctx, [solo], sampleAt, assets);

    const height = Math.round((width * STAGE_HEIGHT) / STAGE_WIDTH);
    const small = document.createElement('canvas');
    small.width = width;
    small.height = height;
    const sctx = small.getContext('2d', { alpha: false });
    if (!sctx) return null;
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(full, 0, 0, width, height);

    // Some canvases refuse WebP; PNG always works (just larger).
    try {
      return small.toDataURL('image/webp', 0.72);
    } catch {
      return small.toDataURL('image/png');
    }
  } catch {
    return null;
  }
}

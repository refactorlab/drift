// Per-slide image placement: the pure, DOM-free half.
//
// A user can paste, drop, or browse for an image and place it anywhere on a
// slide. Everything about WHERE it lands and HOW BIG it is is plain geometry on
// the fixed 1280×720 stage, so it lives here where it can be unit-tested without
// a canvas or a real <img> — mirroring slideBackground.ts.
//
// The image itself (decode, the actual drawImage, the file picker, the drag
// overlay) is DOM work and lives in useRenderAssets / the Design Studio / the
// renderer; this module never touches it.

import type { SlideImage } from './presentation';
import { STAGE_WIDTH, STAGE_HEIGHT } from './slideRender';

/** Most images a single slide will hold. A sanity cap, not a design limit — it
 *  stops a runaway paste-storm from bloating a deck, and keeps the overlay's
 *  handles reachable. */
export const MAX_SLIDE_IMAGES = 8;

/** Smallest box side, as a fraction of the stage. Below this the resize handle
 *  overlaps the box and the image is too small to see — so resizing stops here. */
export const SLIDE_IMAGE_MIN_FRAC = 0.05;

/** A freshly-added image fills this fraction of the stage WIDTH by default, then
 *  is capped to {@link DEFAULT_MAX_HEIGHT_FRAC} of the height so a tall image
 *  doesn't overflow the slide. Big enough to see and grab, small enough to leave
 *  the text room. */
const DEFAULT_WIDTH_FRAC = 0.42;
const DEFAULT_MAX_HEIGHT_FRAC = 0.7;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A rectangle in stage pixels. */
export interface StageRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The normalised rect of a slide image expressed in stage pixels — the space
 *  the renderer draws in and the overlay maps pointer coords into. */
export function imageStageRect(
  img: Pick<SlideImage, 'x' | 'y' | 'w' | 'h'>,
  stageW = STAGE_WIDTH,
  stageH = STAGE_HEIGHT,
): StageRect {
  return { x: img.x * stageW, y: img.y * stageH, w: img.w * stageW, h: img.h * stageH };
}

/**
 * Where a freshly-added image of natural size `naturalW × naturalH` should land:
 * centred on the stage, sized to a comfortable default that preserves the
 * image's own aspect and never overflows. Returns the geometry half of a
 * {@link SlideImage} (everything but `id`/`src`/`alt`).
 */
export function defaultImagePlacement(
  naturalW: number,
  naturalH: number,
): Pick<SlideImage, 'x' | 'y' | 'w' | 'h' | 'aspect'> {
  // Guard a zero/NaN dimension (an unreadable probe) with a square fallback, so
  // the image still places rather than collapsing to a line.
  const aspect = naturalW > 0 && naturalH > 0 ? naturalW / naturalH : 1;

  let wPx = STAGE_WIDTH * DEFAULT_WIDTH_FRAC;
  let hPx = wPx / aspect;
  const maxH = STAGE_HEIGHT * DEFAULT_MAX_HEIGHT_FRAC;
  if (hPx > maxH) {
    hPx = maxH;
    wPx = hPx * aspect;
  }

  return {
    x: (STAGE_WIDTH - wPx) / 2 / STAGE_WIDTH,
    y: (STAGE_HEIGHT - hPx) / 2 / STAGE_HEIGHT,
    w: wPx / STAGE_WIDTH,
    h: hPx / STAGE_HEIGHT,
    aspect,
  };
}

/**
 * Keep a normalised image rect fully on stage. Size is preserved where it fits;
 * an over-large box is shrunk to the stage first, then the top-left is pulled in
 * so the whole box is visible. Pure — the overlay calls it after every drag so a
 * gesture can never strand an image half (or wholly) off-slide.
 */
export function clampImageRect(img: SlideImage): SlideImage {
  const w = clamp(img.w, SLIDE_IMAGE_MIN_FRAC, 1);
  const h = clamp(img.h, SLIDE_IMAGE_MIN_FRAC, 1);
  const x = clamp(img.x, 0, 1 - w);
  const y = clamp(img.y, 0, 1 - h);
  return { ...img, x, y, w, h };
}

/** A destination rectangle in stage pixels. */
export interface ContainRect {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/**
 * Contain-fit `imgW×imgH` inside a stage-pixel box, centred, with NO distortion:
 * scale so the image fits entirely within the box, letterboxing the shorter
 * axis. This is `object-fit: contain` for canvas — the correct default for a
 * placed image, because the user sized the BOX and expects to see the WHOLE
 * picture inside it, never a stretched or cropped one.
 *
 * The renderer inlines the same maths (it must not import this DOM-adjacent
 * module), exactly as slideBackground.coverRect is the tested twin of the
 * background draw; this is the shared source of truth for the geometry.
 */
export function containRect(imgW: number, imgH: number, boxW: number, boxH: number): ContainRect {
  if (imgW <= 0 || imgH <= 0) return { dx: 0, dy: 0, dw: boxW, dh: boxH };
  const scale = Math.min(boxW / imgW, boxH / imgH);
  const dw = imgW * scale;
  const dh = imgH * scale;
  return { dx: (boxW - dw) / 2, dy: (boxH - dh) / 2, dw, dh };
}

/**
 * Resize a box by dragging its bottom-right corner to `(cornerXPx, cornerYPx)`
 * in stage pixels, keeping the top-left pinned and the aspect locked to
 * `img.aspect`. Clamped to the minimum side and to the stage edges. Pure, so the
 * overlay stays a thin pointer-to-geometry adapter.
 */
export function resizeFromCorner(img: SlideImage, cornerXPx: number, cornerYPx: number): SlideImage {
  const leftPx = img.x * STAGE_WIDTH;
  const topPx = img.y * STAGE_HEIGHT;
  const minWPx = SLIDE_IMAGE_MIN_FRAC * STAGE_WIDTH;

  // Drive width from the pointer, derive height from the locked aspect, then let
  // whichever edge hits the stage first cap the box (recomputing the other side
  // from the aspect so it never distorts).
  let wPx = Math.max(minWPx, cornerXPx - leftPx, (cornerYPx - topPx) * img.aspect);
  wPx = Math.min(wPx, STAGE_WIDTH - leftPx);
  let hPx = wPx / img.aspect;
  if (topPx + hPx > STAGE_HEIGHT) {
    hPx = STAGE_HEIGHT - topPx;
    wPx = hPx * img.aspect;
  }
  return { ...img, w: wPx / STAGE_WIDTH, h: hPx / STAGE_HEIGHT };
}

/** A collision-resistant id for a placed image. Kept out of the pure geometry
 *  above so tests stay deterministic; uses crypto when present, else a random +
 *  time fallback (both fine in the browser and in the test runner). */
export function newSlideImageId(): string {
  const c: Crypto | undefined = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return `img_${c.randomUUID()}`;
  return `img_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

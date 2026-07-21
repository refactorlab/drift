// Background-image support for slides: the pure, DOM-free half.
//
// A user can drop an image behind the deck. Two things have to be right and both
// are pure geometry, so they live here where they can be unit-tested without a
// canvas or a real <img>:
//   • validateBackgroundImage — does this image FIT the 1280×720 slide? The user
//     asked to see width×height validated against the slide, so this returns a
//     verdict with a level and a human line, not a silent accept.
//   • coverRect — where to draw it so it covers the stage without distortion.
//
// The image itself (decode, the actual drawImage, the file picker) is DOM work
// and lives in useRenderAssets / the Design Studio; this module never touches it.

import { STAGE_WIDTH, STAGE_HEIGHT } from './slideRender';

/** 16:9, the only aspect the stage is ever authored at. */
export const STAGE_ASPECT = STAGE_WIDTH / STAGE_HEIGHT;

export type BackgroundVerdict = {
  /** Usable at all? Only false for a zero/negative-dimension (unreadable) image —
   *  a cover-fit draw copes with any real image, so "wrong shape" is a warning,
   *  not a rejection. */
  ok: boolean;
  /** Drives the colour of the feedback chip. */
  level: 'good' | 'warn' | 'bad';
  /** One line the UI shows verbatim, e.g. "1920×1080 · matches the 16:9 slide". */
  message: string;
  /** The two things that can be individually wrong, exposed so a caller can
   *  render them as separate ticks if it wants to. */
  aspectMatches: boolean;
  highEnoughRes: boolean;
};

/** How close an image's aspect must be to 16:9 to count as "matches" — 2%, which
 *  forgives a 1920×1081 export but flags a 4:3 photo that would be cropped hard. */
const ASPECT_TOLERANCE = 0.02;

/**
 * Judge an uploaded image against the slide.
 *
 * The two independent questions a user actually has: "will it be cropped?"
 * (aspect) and "will it look soft?" (resolution). Both are answered, and the
 * overall level is the worse of the two — a pin-sharp 4:3 photo is still going
 * to lose its edges, and a perfectly-shaped 640×360 thumbnail is still going to
 * blur when blown up to 1280×720.
 */
export function validateBackgroundImage(width: number, height: number): BackgroundVerdict {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return {
      ok: false,
      level: 'bad',
      message: "That file could not be read as an image.",
      aspectMatches: false,
      highEnoughRes: false,
    };
  }

  const aspect = width / height;
  const aspectMatches = Math.abs(aspect - STAGE_ASPECT) / STAGE_ASPECT <= ASPECT_TOLERANCE;
  const highEnoughRes = width >= STAGE_WIDTH && height >= STAGE_HEIGHT;
  const dims = `${width}×${height}`;

  if (aspectMatches && highEnoughRes) {
    return { ok: true, level: 'good', message: `${dims} · matches the 16:9 slide`, aspectMatches, highEnoughRes };
  }

  // Name every problem, worst first, so the user knows exactly what to fix.
  const notes: string[] = [];
  if (!aspectMatches) notes.push('will be cropped to 16:9');
  if (!highEnoughRes) notes.push(`smaller than ${STAGE_WIDTH}×${STAGE_HEIGHT}, may look soft`);
  return { ok: true, level: 'warn', message: `${dims} · ${notes.join(' · ')}`, aspectMatches, highEnoughRes };
}

/** A destination rectangle on the stage. */
export type CoverRect = { dx: number; dy: number; dw: number; dh: number };

/**
 * Cover-fit `imgW×imgH` into `dstW×dstH`: scale so the image fully covers the
 * destination with NO distortion, centring and letting the overflowing axis
 * crop. This is `object-fit: cover` for canvas — the correct default for a
 * backdrop, because letterbox bars behind a slide look like a mistake.
 *
 * Returned as a destination rect (draw the whole image into it and clip to the
 * stage) rather than a source rect, so the caller does one `drawImage` with a
 * clip already in place.
 */
export function coverRect(imgW: number, imgH: number, dstW = STAGE_WIDTH, dstH = STAGE_HEIGHT): CoverRect {
  if (imgW <= 0 || imgH <= 0) return { dx: 0, dy: 0, dw: dstW, dh: dstH };
  const scale = Math.max(dstW / imgW, dstH / imgH);
  const dw = imgW * scale;
  const dh = imgH * scale;
  return { dx: (dstW - dw) / 2, dy: (dstH - dh) / 2, dw, dh };
}

// The browser's answer to "turn this live bitmap into PNG bytes".
//
// Split out from the PDF writer so that writer stays pure and testable: the DOM
// half is the `toPng` body below, and it is the only part that cannot run in a
// unit test. Everything it can fail at — no document, a canvas that refuses
// `toBlob`, a half-decoded image — resolves to null, which the writer reads as
// "skip this one image" rather than as an export failure.
//
// The DECISION of how many pixels to encode is deliberately NOT in that body. It
// is `pngPixelSize`, which is pure, exported and unit-tested, because it is the
// part with a rule in it — and the part that was quietly wrong.

import type { ImageEncoder } from './pdfSceneWriter';

/** Ceiling on either axis. Slide art is placed at ≤1280pt, so 2048 is already
 *  supersampled for print; beyond it the PDF grows for no visible gain. */
export const MAX_EDGE = 2048;

/**
 * How far past its placed size a VECTOR source is rendered.
 *
 * 4× of a 76pt icon is 304px, and 76pt at 300dpi is 317px — so this lands at
 * roughly print resolution, which is the point at which more pixels stop being
 * visible on paper.
 */
export const VECTOR_SUPERSAMPLE = 4;

export interface PixelSize {
  width: number;
  height: number;
}

/** The bitmap's own pixel dimensions, whichever kind of source it is. */
function intrinsicSize(source: CanvasImageSource): PixelSize | null {
  const candidate = source as Partial<HTMLImageElement & HTMLVideoElement & ImageBitmap & HTMLCanvasElement>;
  const width = candidate.naturalWidth || candidate.videoWidth || candidate.width || 0;
  const height = candidate.naturalHeight || candidate.videoHeight || candidate.height || 0;
  if (!width || !height) return null;
  return { width, height };
}

/**
 * Is this source RESOLUTION-FREE — an SVG rather than a grid of pixels?
 *
 * Sniffed off the source rather than passed in by the call site, because it is a
 * property of the image itself: `drawImage` on the recording surface has no idea
 * whether it was handed a photo or a glyph, and threading a flag down from every
 * caller would be one more thing to get wrong per caller.
 *
 * Anything without a `src` — an ImageBitmap, a VideoFrame, a canvas — is a real
 * bitmap by construction and answers false.
 */
export function isVectorSource(source: CanvasImageSource): boolean {
  const el = source as Partial<HTMLImageElement>;
  const src = el.currentSrc || el.src;
  if (typeof src !== 'string' || !src) return false;
  return /^data:image\/svg\+xml/i.test(src) || /\.svg(?:[?#]|$)/i.test(src);
}

/**
 * How many pixels to encode for a source placed at `placed` points.
 *
 * THE BUG THIS FIXES. The rule used to be "always prefer the source's own
 * resolution", on the reasoning that re-rastering down to the placed size bakes
 * in a resolution nobody can undo. That reasoning is exactly right for a PHOTO,
 * where intrinsic ≫ placed — and exactly backwards for an SVG, where intrinsic is
 * a nominal 24×24 and placed is 42–76pt. Preferring intrinsic was itself the thing
 * baking in the low resolution: a 24px PNG upscaled ~3× inside a document sold as
 * editable vector art.
 *
 * So the rule now splits on what the source IS:
 *   • vector — no native resolution to respect, so render at the placed size,
 *     supersampled, and never below the nominal intrinsic size;
 *   • bitmap — unchanged. Its intrinsic pixels are exactly its information
 *     content; upscaling one would add bytes and no detail.
 *
 * Both are capped at MAX_EDGE, uniformly, so aspect ratio survives.
 */
export function pngPixelSize(
  intrinsic: PixelSize | null,
  placed: PixelSize,
  vector: boolean,
): PixelSize {
  const fallback = {
    width: Math.max(1, Math.round(placed.width)),
    height: Math.max(1, Math.round(placed.height)),
  };
  // The source dictates the ASPECT even when it does not dictate the resolution.
  const source = intrinsic && intrinsic.width > 0 && intrinsic.height > 0 ? intrinsic : fallback;
  const longest = Math.max(source.width, source.height);

  let scale = 1;
  if (vector) {
    const wanted = Math.max(placed.width, placed.height) * VECTOR_SUPERSAMPLE;
    // `max(1, …)` — a vector placed SMALLER than its nominal box still encodes at
    // least its nominal pixels, so this can only ever add detail, never remove it.
    scale = Math.max(1, wanted / longest);
  }
  if (longest * scale > MAX_EDGE) scale = MAX_EDGE / longest;

  return {
    width: Math.max(1, Math.round(source.width * scale)),
    height: Math.max(1, Math.round(source.height * scale)),
  };
}

export function createCanvasImageEncoder(): ImageEncoder {
  return {
    async toPng(source, placedWidth, placedHeight) {
      if (typeof document === 'undefined') return null;
      try {
        const { width, height } = pngPixelSize(
          intrinsicSize(source),
          { width: placedWidth, height: placedHeight },
          isVectorSource(source),
        );

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        // `alpha: true` matters: icons and logos are transparent, and flattening
        // them onto black here would be visible on every artboard.
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        // Drawing an SVG source into a canvas this much larger than its nominal
        // box is what actually produces the extra detail: Chrome re-renders the
        // SVG at the destination rect rather than scaling its intrinsic bitmap.
        ctx.drawImage(source, 0, 0, width, height);

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!blob) return null;
        return new Uint8Array(await blob.arrayBuffer());
      } catch {
        return null;
      }
    },
  };
}

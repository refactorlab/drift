// Native-GIF preview layer.
//
// Canvas2D cannot LOOP a GIF: `drawImage(img)` samples one frame, and a detached
// <img> never advances — so animating a GIF on the canvas means decoding every
// frame (ImageDecoder) and re-drawing on a clock. That path is fragile and, in
// practice, was leaving the GIF frozen in the live preview.
//
// A DOM <img>, by contrast, loops a GIF forever, in every browser, for free. So
// in the PREVIEW we lay the animated images over the canvas as real <img>
// elements, positioned on the SAME normalised boxes the renderer uses. With
// object-fit:contain they land exactly where the canvas's contain-fit draw put
// the still, so the moving GIF sits precisely over (and hides) the frozen one
// underneath. pointer-events:none keeps the drag/resize overlay above fully
// interactive.
//
// The exporter still rasterises frames to the canvas (a video file has no DOM);
// that path is handled separately by the ImageDecoder decode + full-rate plan.

import { type CSSProperties } from 'react';
import type { SlideImage } from '../../core/presentation';

/** True for image sources a browser animates natively as a DOM <img>. A static
 *  PNG/JPEG is left to the canvas; only these containers can actually move. */
export function isAnimatedImageSrc(src: string): boolean {
  return /^data:image\/(gif|webp|apng)/i.test(src);
}

export function SlideGifOverlay({
  images,
  style,
  className = '',
}: {
  images?: SlideImage[];
  /** Position the layer over the drawn stage. The modal preview insets it 2px
   *  (the thumb canvas's transparent border); the deck stage fills its wrap via
   *  the `.pv-gif-fill` class. */
  style?: CSSProperties;
  className?: string;
}) {
  const gifs = (images ?? []).filter((im) => isAnimatedImageSrc(im.src));
  if (gifs.length === 0) return null;
  return (
    <div className={`pv-gif-layer ${className}`} style={style} aria-hidden>
      {gifs.map((im) => (
        <img
          key={im.id}
          src={im.src}
          alt=""
          draggable={false}
          style={{
            left: `${im.x * 100}%`,
            top: `${im.y * 100}%`,
            width: `${im.w * 100}%`,
            height: `${im.h * 100}%`,
          }}
        />
      ))}
    </div>
  );
}

// Turn the build's resolved icons + the current theme into the bitmaps the
// canvas renderer draws.
//
// Icons are TINTED at rasterise time, so the accent colour is baked into the
// bitmap rather than applied per frame (canvas2d has no cheap per-draw tint for
// an image). That means a change of accent re-rasterises — which is why this is
// a hook with a dependency on the accent alone, and not on the whole theme
// object: dragging the colour picker would otherwise re-decode every icon on
// every mousemove.

import { useEffect, useMemo, useRef, useState } from 'react';
import { rasterizeIcons, type ResolvedIcon } from '../../core/slideIcons';
import { parseIconVectors } from '../../core/iconVector';
import type { RenderAssets, DecodedSlideImage } from '../../core/slideRender';
import type { DeckTheme } from '../../core/slideTheme';

/** Decode a data-URI image once per change. Used for both the logo and the
 *  background — same decode, same teardown, so they can't drift. Exported so the
 *  Design Studio can decode its DRAFT logo the same way: the modal previews the
 *  draft, and the decoded bitmap has to follow the draft too, not the committed
 *  theme the parent already decoded. */
export function useDecodedImage(dataUri: string | null): HTMLImageElement | null {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!dataUri) {
      setImg(null);
      return;
    }
    let live = true;
    const el = new Image();
    el.onload = () => live && setImg(el);
    el.onerror = () => live && setImg(null);
    el.src = dataUri;
    return () => {
      live = false;
    };
  }, [dataUri]);
  return img;
}

/** The minimum a placed image needs to be decoded — its id and data URI. Kept
 *  narrow (not the whole SlideImage) so the hook's dependency key ignores the
 *  position/size that a drag changes on every pointer move. */
export interface SlideImageRef {
  id: string;
  src: string;
}

/** Data-URI mime types worth handing to ImageDecoder — the containers that CAN
 *  hold more than one frame. A JPEG is always still, so it skips straight to the
 *  cheap `<img>` path. */
const ANIMATABLE = /^data:image\/(gif|webp|apng|png)/i;

/** Decode a base64 data URI to its raw bytes + mime — WITHOUT fetch(). A Chrome
 *  extension page's CSP / context can make `fetch('data:…')` behave differently
 *  from a plain image load, and the decode's broad catch would then silently
 *  fall back to a frozen still; going straight through atob removes that whole
 *  class of failure. Returns null for a non-base64 or malformed URI. */
function dataUriToBytes(src: string): { data: ArrayBuffer; type: string } | null {
  const comma = src.indexOf(',');
  if (!src.startsWith('data:') || comma < 0) return null;
  const header = src.slice(5, comma); // e.g. "image/gif;base64"
  if (!/;base64$/i.test(header)) return null;
  const type = header.replace(/;base64$/i, '') || 'application/octet-stream';
  try {
    const bin = atob(src.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { data: bytes.buffer, type };
  } catch {
    return null;
  }
}

/** Decode one placed image to a still or (for a real GIF/animated file) a strip
 *  of frames with per-frame durations, so the renderer can loop it.
 *
 *  ImageDecoder (WebCodecs, present in this Chrome extension) is the only API
 *  that exposes a GIF's frames + timings to a canvas; a plain `<img>` hands the
 *  canvas one frame and never advances. Anything not animation-capable — or if
 *  ImageDecoder is missing / the decode throws — falls back to a single `<img>`,
 *  which is exactly the previous (still) behaviour, so nothing regresses. */
async function decodeSlideImage(src: string): Promise<DecodedSlideImage | null> {
  const asStill = () =>
    new Promise<DecodedSlideImage | null>((resolve) => {
      const el = new Image();
      el.onload = () =>
        resolve({ animated: false, source: el, width: el.naturalWidth || el.width, height: el.naturalHeight || el.height });
      el.onerror = () => resolve(null);
      el.src = src;
    });

  const Decoder = (globalThis as { ImageDecoder?: typeof ImageDecoder }).ImageDecoder;
  if (!ANIMATABLE.test(src)) return asStill();
  if (!Decoder) {
    // No frame decoder → the canvas/export can only show a still. The live
    // preview still LOOPS the GIF, because it lays it over the canvas as a DOM
    // <img> (see SlideGifOverlay) which never needed ImageDecoder.
    console.warn('[drift] ImageDecoder unavailable — GIFs will animate in the preview but export a single frame.');
    return asStill();
  }

  const parsed = dataUriToBytes(src);
  if (!parsed) {
    console.warn('[drift gif] could not read data URI bytes — exporting a single frame.');
    return asStill();
  }

  try {
    const decoder = new Decoder({ data: parsed.data, type: parsed.type });
    await decoder.tracks.ready;
    const count = decoder.tracks.selectedTrack?.frameCount ?? 1;
    // One frame → it's a still dressed as a GIF; use the cheap path.
    if (!count || count <= 1) {
      console.warn(`[drift gif] ImageDecoder reported ${count} frame(s) for ${parsed.type} — exporting a single frame.`);
      decoder.close();
      return asStill();
    }
    const frames: { bitmap: CanvasImageSource; durationMs: number }[] = [];
    let totalMs = 0;
    let width = 0;
    let height = 0;
    for (let i = 0; i < count; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      width ||= image.displayWidth || image.codedWidth;
      height ||= image.displayHeight || image.codedHeight;
      // VideoFrame.duration is microseconds; clamp so a 0-duration frame (some
      // GIFs) still advances rather than pinning the loop.
      const durationMs = Math.max(20, image.duration != null ? image.duration / 1000 : 100);
      // Snapshot to an ImageBitmap and release the VideoFrame — VideoFrames are a
      // scarce, must-close resource; ImageBitmaps are safe to hold for the deck.
      const bitmap = await createImageBitmap(image);
      image.close();
      frames.push({ bitmap, durationMs });
      totalMs += durationMs;
    }
    decoder.close();
    if (!frames.length) return asStill();
    return { animated: true, frames, totalMs, width, height };
  } catch (err) {
    // A decode failure here only costs the EXPORT its animation (the preview
    // still loops via the DOM <img>); surface it so it isn't a silent freeze.
    console.warn('[drift gif] frame decode failed; exporting a single frame instead.', err);
    return asStill();
  }
}

/**
 * Decode every per-slide image into a draw-ready record keyed by id — the same
 * off-the-render-path decode {@link useDecodedImage} does for the logo, but for
 * the whole deck's placed images at once (and GIF frames too), so both the live
 * preview and the exporter draw from the one {@link RenderAssets.slideImages} map.
 *
 * The work is keyed on id + a cheap signature of each data URI, NOT on the array
 * identity: dragging or resizing an image allocates fresh objects every frame
 * but changes neither id nor src, so it must not trigger a re-decode (that would
 * flash the preview on every pointer move). Adding, removing, or replacing an
 * image DOES change the key, and only then do we decode — holding the previous
 * map until the new set finishes so nothing blinks out mid-decode.
 */
export function useDecodedSlideImages(images: SlideImageRef[]): Map<string, DecodedSlideImage> {
  const [map, setMap] = useState<Map<string, DecodedSlideImage>>(new Map());

  const key = useMemo(
    () => images.map((i) => `${i.id}:${i.src.length}:${i.src.slice(0, 48)}`).join('|'),
    [images],
  );
  // Read the live list through a ref so the effect can depend on the content key
  // alone — the same render-loop guard useRenderAssets uses for its icon set.
  const imagesRef = useRef(images);
  imagesRef.current = images;

  useEffect(() => {
    const list = imagesRef.current;
    if (list.length === 0) {
      // Only publish a fresh empty map when we actually held entries, so a deck
      // that never has images doesn't re-render on every pass.
      setMap((prev) => (prev.size ? new Map() : prev));
      return;
    }
    let live = true;
    const next = new Map<string, DecodedSlideImage>();
    let pending = list.length;
    const settle = () => {
      // Swap in one batch, once every image has decoded or failed, so the
      // previous map (its bitmaps still valid) stays on screen until then.
      if (live && pending === 0) setMap(next);
    };
    for (const { id, src } of list) {
      void decodeSlideImage(src)
        .then((dec) => {
          if (dec) next.set(id, dec);
        })
        .finally(() => {
          pending -= 1;
          settle();
        });
    }
    return () => {
      live = false;
    };
  }, [key]);

  return map;
}

/**
 * Decode the deck's PER-SLIDE logo marks, keyed by their data URI.
 *
 * Keyed by URI and not by slide index on purpose: several slides commonly carry
 * the same partner mark, and one decode should serve them all — which also means
 * moving, duplicating or reordering slides costs nothing. Deduped before decoding
 * for the same reason.
 *
 * A plain `<img>` decode is right here (unlike a placed image): a brand mark is a
 * still, so there are no GIF frames to pull apart.
 */
export function useDecodedLogos(uris: (string | null | undefined)[]): Map<string, HTMLImageElement> {
  const [map, setMap] = useState<Map<string, HTMLImageElement>>(new Map());
  const unique = useMemo(
    () => [...new Set(uris.filter((u): u is string => !!u))].sort(),
    [uris],
  );
  // Content key, not array identity — the same render-loop guard the icon set and
  // the placed images use. A parent that rebuilds the list every pass must not
  // re-decode every pass.
  const key = unique.map((u) => `${u.length}:${u.slice(0, 48)}`).join('|');
  const listRef = useRef(unique);
  listRef.current = unique;

  useEffect(() => {
    const list = listRef.current;
    if (!list.length) {
      setMap((prev) => (prev.size ? new Map() : prev));
      return;
    }
    let live = true;
    const next = new Map<string, HTMLImageElement>();
    let pending = list.length;
    const settle = () => {
      // One batched swap, so the previous map's bitmaps stay on screen until the
      // new set is ready and no slide's mark blinks out mid-decode.
      if (live && pending === 0) setMap(next);
    };
    for (const uri of list) {
      const el = new Image();
      el.onload = () => {
        next.set(uri, el);
        pending -= 1;
        settle();
      };
      el.onerror = () => {
        pending -= 1;
        settle();
      };
      el.src = uri;
    }
    return () => {
      live = false;
    };
  }, [key]);

  return map;
}

/**
 * Build the renderer's asset bundle.
 *
 * The returned object's identity CHANGES whenever anything visual changes —
 * that is deliberate and load-bearing: the stage redraws by depending on this
 * object, so a "stable" identity would leave the preview frozen while the user
 * dragged a colour picker. Cheapness comes from the narrow dependency on the
 * expensive step instead: re-rasterising is keyed on `theme.accent` alone, so
 * editing a font or a logo never re-decodes a single icon.
 */
export function useRenderAssets(
  icons: Map<string, ResolvedIcon | null>,
  theme: DeckTheme,
  slideImages: SlideImageRef[] = [],
  /** Every per-slide logo data URI in the deck (`overrides.logoImage`). Defaults to
   *  none, so a caller that has no per-slide marks is unaffected. */
  slideLogoUris: (string | null | undefined)[] = [],
): RenderAssets {
  const [bitmaps, setBitmaps] = useState<Map<string, HTMLImageElement>>(new Map());
  const logo = useDecodedImage(theme.logoImage);
  const background = useDecodedImage(theme.backgroundImage);
  const decodedSlideImages = useDecodedSlideImages(slideImages);
  const decodedSlideLogos = useDecodedLogos(slideLogoUris);

  // Key the work on the icon set's CONTENTS, never on the Map's identity.
  //
  // This is not a micro-optimisation, it is a correctness guard. The effect
  // below calls setBitmaps, which re-renders the caller; if the effect also
  // depended on the Map's identity, ANY caller that passed a freshly-allocated
  // map (`build?.icons ?? new Map()` — the natural way to write the
  // before-a-deck-exists case) would spin: render → effect → setState → render.
  // That is an unrecoverable tab freeze, and it is far too easy to reintroduce
  // from the call site. Depending on a content key makes the hook immune to it.
  const iconKey = useMemo(() => [...icons.keys()].sort().join(' '), [icons]);
  const iconsRef = useRef(icons);
  iconsRef.current = icons;

  useEffect(() => {
    // Nothing to rasterise — keep the existing (empty) map identity so we don't
    // publish a new one and re-render for no reason.
    if (!iconKey) return;
    let live = true;
    void rasterizeIcons(iconsRef.current, theme.accent).then((m) => {
      if (live) setBitmaps(m);
    });
    return () => {
      live = false;
    };
  }, [iconKey, theme.accent]);

  // THE PREFERRED ROUTE: the same resolved SVG, parsed into geometry the renderer
  // strokes directly (core/iconVector.ts). A `useMemo` and not a `useState` +
  // effect like the rasteriser above, because this is pure, synchronous and
  // cheap — there is no image to decode, which is most of the point.
  //
  // Note what it is NOT keyed on: `theme.accent`. Colour is applied per draw now,
  // so dragging the accent picker re-renders the stage without re-parsing (or, as
  // the bitmaps must, re-decoding) a single icon.
  const iconVectors = useMemo(() => parseIconVectors(iconsRef.current), [iconKey]);

  return useMemo(
    () => ({
      theme,
      icons: bitmaps,
      iconVectors,
      logo,
      background,
      slideImages: decodedSlideImages,
      slideLogos: decodedSlideLogos,
    }),
    [theme, bitmaps, iconVectors, logo, background, decodedSlideImages, decodedSlideLogos],
  );
}

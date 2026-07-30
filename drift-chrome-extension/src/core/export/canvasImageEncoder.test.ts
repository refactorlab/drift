// The sizing rule, which is the part of the image encoder with a decision in it.
//
// Pure by design so it can be tested at all — the surrounding `toPng` needs a
// document and a working `toBlob`, and neither exists here.

import { describe, expect, it } from 'vitest';
import { MAX_EDGE, VECTOR_SUPERSAMPLE, isVectorSource, pngPixelSize } from './canvasImageEncoder';

const img = (src: string): CanvasImageSource => ({ src }) as unknown as CanvasImageSource;

describe('isVectorSource', () => {
  it('recognises the data URI the icon pipeline produces', () => {
    // svgToDataUri uses encodeURIComponent, not base64 — so the mime is followed
    // by `;charset=utf-8,` rather than `;base64,`. Both must match.
    expect(isVectorSource(img('data:image/svg+xml;charset=utf-8,%3Csvg%3E'))).toBe(true);
    expect(isVectorSource(img('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='))).toBe(true);
    expect(isVectorSource(img('DATA:IMAGE/SVG+XML,%3Csvg%3E'))).toBe(true);
  });

  it('recognises a .svg URL, including with a query or fragment', () => {
    expect(isVectorSource(img('https://example.com/logo.svg'))).toBe(true);
    expect(isVectorSource(img('https://example.com/logo.svg?v=2'))).toBe(true);
    expect(isVectorSource(img('https://example.com/logo.svg#icon'))).toBe(true);
  });

  it('says no to raster sources', () => {
    expect(isVectorSource(img('data:image/png;base64,iVBORw0KGgo='))).toBe(false);
    expect(isVectorSource(img('data:image/gif;base64,R0lGODlh'))).toBe(false);
    expect(isVectorSource(img('https://example.com/photo.jpg'))).toBe(false);
    // `svgomg.png` must not read as SVG just because the name contains "svg".
    expect(isVectorSource(img('https://example.com/svg-preview.png'))).toBe(false);
  });

  it('says no to a source with no src at all', () => {
    // An ImageBitmap, a VideoFrame or a canvas — real pixels by construction.
    expect(isVectorSource({ width: 10, height: 10 } as unknown as CanvasImageSource)).toBe(false);
    expect(isVectorSource({} as unknown as CanvasImageSource)).toBe(false);
  });

  it('prefers currentSrc, which is the URL actually loaded', () => {
    const el = { src: 'photo.jpg', currentSrc: 'logo.svg' } as unknown as CanvasImageSource;
    expect(isVectorSource(el)).toBe(true);
  });
});

describe('pngPixelSize — vector sources', () => {
  it('renders an icon at its PLACED size, supersampled — not its 24px nominal box', () => {
    // The bug: a 24×24 SVG placed at 76pt used to encode as a 24×24 PNG and get
    // upscaled ~3× by the PDF viewer.
    expect(pngPixelSize({ width: 24, height: 24 }, { width: 76, height: 76 }, true)).toEqual({
      width: 76 * VECTOR_SUPERSAMPLE,
      height: 76 * VECTOR_SUPERSAMPLE,
    });
  });

  it('scales up a small SVG logo the same way', () => {
    expect(pngPixelSize({ width: 24, height: 24 }, { width: 200, height: 200 }, true)).toEqual({
      width: 800,
      height: 800,
    });
  });

  it('never encodes a vector BELOW its nominal size', () => {
    // Placed smaller than it is authored: the rule may add detail, never remove
    // it, because a down-rastered icon is a resolution nobody can undo.
    expect(pngPixelSize({ width: 512, height: 512 }, { width: 16, height: 16 }, true)).toEqual({
      width: 512,
      height: 512,
    });
  });

  it('preserves aspect ratio when the viewBox is not square', () => {
    const out = pngPixelSize({ width: 100, height: 50 }, { width: 200, height: 100 }, true);
    expect(out.width / out.height).toBeCloseTo(2, 10);
    // Longest axis drives the supersample: 200 × 4 = 800.
    expect(out).toEqual({ width: 800, height: 400 });
  });

  it('caps at MAX_EDGE rather than growing the PDF without limit', () => {
    // A full-bleed SVG background placed at 1280pt would want 5120px.
    const out = pngPixelSize({ width: 16, height: 9 }, { width: 1280, height: 720 }, true);
    expect(Math.max(out.width, out.height)).toBe(MAX_EDGE);
    expect(out.width / out.height).toBeCloseTo(16 / 9, 6);
  });
});

describe('pngPixelSize — raster sources are unchanged', () => {
  it('keeps a photo at its intrinsic resolution', () => {
    expect(pngPixelSize({ width: 1600, height: 1200 }, { width: 600, height: 450 }, false)).toEqual({
      width: 1600,
      height: 1200,
    });
  });

  it('does NOT upscale a small bitmap, which would add bytes and no detail', () => {
    // The one thing the vector branch must not leak into: a 32px PNG logo placed
    // at 200pt is still 32px of information.
    expect(pngPixelSize({ width: 32, height: 32 }, { width: 200, height: 200 }, false)).toEqual({
      width: 32,
      height: 32,
    });
  });

  it('still caps an oversized photo at MAX_EDGE, aspect intact', () => {
    const out = pngPixelSize({ width: 6000, height: 3000 }, { width: 600, height: 300 }, false);
    expect(out).toEqual({ width: MAX_EDGE, height: MAX_EDGE / 2 });
  });
});

describe('pngPixelSize — degenerate input', () => {
  it('falls back to the placed size when the source will not say how big it is', () => {
    expect(pngPixelSize(null, { width: 120, height: 60 }, false)).toEqual({ width: 120, height: 60 });
  });

  it('supersamples the placed size when a vector reports no intrinsic size', () => {
    expect(pngPixelSize(null, { width: 50, height: 50 }, true)).toEqual({ width: 200, height: 200 });
  });

  it('treats a zero intrinsic axis as unknown', () => {
    expect(pngPixelSize({ width: 0, height: 0 }, { width: 40, height: 40 }, false)).toEqual({
      width: 40,
      height: 40,
    });
  });

  it('never returns a zero or fractional dimension', () => {
    const out = pngPixelSize({ width: 1, height: 1 }, { width: 0.2, height: 0.2 }, false);
    expect(out.width).toBeGreaterThanOrEqual(1);
    expect(out.height).toBeGreaterThanOrEqual(1);
    expect(Number.isInteger(out.width)).toBe(true);
    expect(Number.isInteger(out.height)).toBe(true);
  });
});

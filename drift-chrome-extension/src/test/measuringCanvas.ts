// A fake 2D context that RECORDS every text draw with enough metrics to reason
// about geometry — the only way a unit test can assert on layout without a real
// canvas.
//
// The one thing that matters here is that measureText scales with the current
// font size (~0.52 em/char is a fair mean for the sans/serif stacks used by the
// deck styles). A flat-width fake makes text never wrap, and wrapping is exactly
// the condition that produces the layout bugs worth catching — a title that
// wraps onto its headline, a label that grows past the frame edge.

import { STAGE_WIDTH, STAGE_HEIGHT } from '../core/slideRender';

export interface TextDraw {
  text: string;
  x: number;
  y: number;
  px: number;
  align: CanvasTextAlign;
  /** The baseline the draw was made with. Load-bearing: `y` means a different
   *  edge of the glyph box for each value, so a measurer that ignores it reports
   *  a `textBaseline: 'top'` draw as sitting 0.75em higher than it does. That is
   *  how the logo — drawn from its box's top-left — first appeared to breach the
   *  frame's top edge by 11px in a suite where it was perfectly placed. */
  baseline: CanvasTextBaseline;
}

/** A drawn image — an icon, in every layout that draws one — as the box it
 *  occupies. Recorded because the gap between a pictogram and the caption it
 *  labels is layout that can be wrong, and a text-only recorder cannot see it. */
export interface ImageDraw {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A filled or stroked PATH, as the box its geometry spans in stage coordinates.
 *
 *  Needed because an icon is no longer necessarily an image: it is drawn as real
 *  geometry when its artwork parsed (core/iconVector.ts), which is what puts
 *  editable icons in the PDF export. Without this, a deck rendering vector icons
 *  would record no icon at all here — and every chrome-gap assertion that exists
 *  to measure the space under a pictogram would go quietly vacuous, which is the
 *  precise failure the icon stub in presentationRender.e2e was added to end. */
export interface PathDraw {
  x: number;
  y: number;
  w: number;
  h: number;
  /** How the path was painted, so a test can tell icon strokes from panel fills. */
  kind: 'fill' | 'stroke';
}

/** Parse the pixel size out of a CSS font shorthand, e.g. "700 58px ...". */
export function fontPx(font: string): number {
  return Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
}

/** Mean advance width used by both the fake `measureText` and `xExtent`, so the
 *  width a layout FITS against and the width a test MEASURES never disagree. */
export const EM_RATIO = 0.52;

/** A `fillRect` — the accent rule, a timeline spine, a scrim — as the box it
 *  covers, in stage coordinates.
 *
 *  Recorded because the accent rule under the headline is GEOMETRY that can be
 *  wrong (it sat 14px under its headline and 25px above the next block, so it read
 *  as glued to the headline) and it is not text, so a text-only recorder is blind
 *  to it. Kept in its own array rather than folded into `paths`: every existing
 *  assertion about `paths` is about icon geometry, and a backdrop's full-stage fill
 *  would swamp them. */
export interface RectDraw {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function measuringContext(): {
  ctx: CanvasRenderingContext2D;
  draws: TextDraw[];
  images: ImageDraw[];
  paths: PathDraw[];
  rects: RectDraw[];
} {
  const draws: TextDraw[] = [];
  const images: ImageDraw[] = [];
  const paths: PathDraw[] = [];
  const rects: RectDraw[] = [];
  let font = '16px sans';
  let align: CanvasTextAlign = 'left';
  let baseline: CanvasTextBaseline = 'alphabetic';

  // THE TRANSFORM IS TRACKED, AND IT APPLIES TO PATH GEOMETRY ONLY.
  //
  // That split is not a shortcut, it is the distinction that makes this helper
  // work. What a caller passes to `fillText`/`drawImage` is ALREADY in layout
  // space — those are the coordinates the layout computed, and they are what a
  // layout assertion is about. Path points are not: a vector icon's geometry
  // arrives in the ICON'S OWN 0–24 viewBox, which is meaningless until the
  // placement transform (translate to the slot, scale the viewBox onto it) is
  // applied. Ignoring the matrix would record every icon in the stage's top-left
  // corner, on top of the title.
  //
  // Applying it to TEXT as well is actively wrong, and it was tried: the renderer
  // uses the same translate/scale calls for transitions and entrances, so a slide
  // sampled mid-wipe would report its whole body copy as breaching the frame. It
  // is not breaching anything — it is sliding. Layout is measured in the space the
  // layout computed, animation and all. Only `scale` and `translate` are tracked
  // because they are all the renderer ever applies (`setTransform` appears solely
  // as the identity reset).
  let m = { a: 1, d: 1, e: 0, f: 0 };
  const tx = (x: number): number => m.a * x + m.e;
  const ty = (y: number): number => m.d * y + m.f;

  // save/restore MUST be real. A layout that centres a badge number inside
  // save()/restore() and then draws body text expects `left` back; with no-op
  // restores the fake keeps `center` and reports that text as straddling the
  // draw point — a phantom off-frame overflow in a layout that is actually fine.
  // The baseline is captured for exactly the same reason, and the matrix now too.
  const stack: {
    font: string;
    align: CanvasTextAlign;
    baseline: CanvasTextBaseline;
    m: { a: number; d: number; e: number; f: number };
  }[] = [];
  const noop = () => {};

  // The path being built, in STAGE coordinates — points are transformed as they
  // arrive, exactly as a real canvas applies its matrix at path-construction
  // time rather than at fill/stroke time.
  let box: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  const grow = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    box = box
      ? {
          minX: Math.min(box.minX, x),
          minY: Math.min(box.minY, y),
          maxX: Math.max(box.maxX, x),
          maxY: Math.max(box.maxY, y),
        }
      : { minX: x, minY: y, maxX: x, maxY: y };
  };
  const emitPath = (kind: 'fill' | 'stroke'): void => {
    if (!box) return;
    paths.push({ x: box.minX, y: box.minY, w: box.maxX - box.minX, h: box.maxY - box.minY, kind });
  };
  const ctx = {
    canvas: { width: STAGE_WIDTH, height: STAGE_HEIGHT },
    set font(v: string) {
      font = v;
    },
    get font() {
      return font;
    },
    set textAlign(v: CanvasTextAlign) {
      align = v;
    },
    get textAlign() {
      return align;
    },
    set textBaseline(v: CanvasTextBaseline) {
      baseline = v;
    },
    get textBaseline() {
      return baseline;
    },
    save: () => {
      stack.push({ font, align, baseline, m: { ...m } });
    },
    restore: () => {
      const prev = stack.pop();
      if (prev) {
        font = prev.font;
        align = prev.align;
        baseline = prev.baseline;
        m = prev.m;
      }
    },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    globalAlpha: 1,
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetY: 0,
    measureText: (s: string) => ({ width: s.length * fontPx(font) * EM_RATIO }),
    fillText: (text: string, x: number, y: number) => {
      // USER SPACE, deliberately — see the transform note above. Not transformed.
      if (String(text).trim()) draws.push({ text: String(text), x, y, px: fontPx(font), align, baseline });
    },
    createRadialGradient: () => ({ addColorStop: noop }),
    createLinearGradient: () => ({ addColorStop: noop }),
    // Only the 5-argument form the renderer uses (image, x, y, w, h); the 3- and
    // 9-argument forms would need the image's natural size, which a stub does not
    // have, and nothing in the deck draws them.
    drawImage: (_img: unknown, x: number, y: number, w: number, h: number) => {
      // User space too, for the same reason, and so a bitmap icon's box is the
      // same number it has always been.
      if (typeof w === 'number' && typeof h === 'number') images.push({ x, y, w, h });
    },
    // Transformed, like path geometry and unlike text: a rect is drawn in the
    // caller's current space (the rule's wipe, a badge's scale), so the matrix is
    // what puts it where it lands on the stage.
    fillRect: (x: number, y: number, w: number, h: number) => {
      if (typeof w === 'number' && typeof h === 'number') {
        rects.push({ x: tx(x), y: ty(y), w: w * m.a, h: h * m.d });
      }
    },
    fill: () => emitPath('fill'),
    stroke: () => emitPath('stroke'),
    beginPath: () => {
      box = null;
    },
    closePath: noop,
    moveTo: (x: number, y: number) => grow(tx(x), ty(y)),
    lineTo: (x: number, y: number) => grow(tx(x), ty(y)),
    bezierCurveTo: (a: number, b: number, c: number, d: number, x: number, y: number) => {
      // The control hull bounds the curve — never tighter than the true extremum,
      // so an assertion built on this can over-report, never miss.
      grow(tx(a), ty(b));
      grow(tx(c), ty(d));
      grow(tx(x), ty(y));
    },
    quadraticCurveTo: (a: number, b: number, x: number, y: number) => {
      grow(tx(a), ty(b));
      grow(tx(x), ty(y));
    },
    arc: (x: number, y: number, r: number) => {
      grow(tx(x - r), ty(y - r));
      grow(tx(x + r), ty(y + r));
    },
    arcTo: (x1: number, y1: number, x2: number, y2: number) => {
      grow(tx(x1), ty(y1));
      grow(tx(x2), ty(y2));
    },
    rect: (x: number, y: number, w: number, h: number) => {
      grow(tx(x), ty(y));
      grow(tx(x + w), ty(y + h));
    },
    clip: noop,
    translate: (x: number, y: number) => {
      m = { ...m, e: m.e + m.a * x, f: m.f + m.d * y };
    },
    scale: (x: number, y: number) => {
      m = { ...m, a: m.a * x, d: m.d * y };
    },
    rotate: noop,
    setTransform: (a: number, _b: number, _c: number, d: number, e: number, f: number) => {
      m = { a, d, e, f };
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, draws, images, paths, rects };
}

/**
 * Vertical band a drawn line occupies — which edge `y` names depends on the
 * baseline the draw was made with, so this honours it:
 *
 *   • alphabetic / ideographic — `y` is the baseline: ~0.75em above, 0.25 below.
 *   • top / hanging           — `y` IS the top of the glyph box.
 *   • middle                  — `y` is the optical centre.
 *   • bottom                  — `y` is the bottom.
 *
 * Assuming `alphabetic` for everything (which this did) is not a rounding error,
 * it is a whole ascent out: the logo draws from its box's top-left, so it was
 * reported 11px higher than it is and looked like a frame breach. The same
 * mismeasurement applied, in the other direction, to every `middle`-baselined
 * timeline label and step badge.
 */
export function band(d: TextDraw): [number, number] {
  const asc = d.px * 0.75;
  const desc = d.px * 0.25;
  switch (d.baseline) {
    case 'top':
    case 'hanging':
      return [d.y, d.y + d.px];
    case 'middle':
      return [d.y - d.px / 2, d.y + d.px / 2];
    case 'bottom':
      return [d.y - d.px, d.y];
    default:
      return [d.y - asc, d.y + desc];
  }
}

/** Horizontal extent of a drawn line, honouring its text-align. Getting this
 *  right is what lets a test tell a two-column layout's side-by-side text (fine)
 *  from a single column's stacked text landing on itself (the bug). */
export function xExtent(d: TextDraw): [number, number] {
  const w = d.text.length * d.px * EM_RATIO;
  if (d.align === 'center') return [d.x - w / 2, d.x + w / 2];
  if (d.align === 'right') return [d.x - w, d.x];
  return [d.x, d.x + w];
}

/** A run of at least a few real characters — i.e. a block of prose, not a
 *  decorative single glyph (an arrow, a step number, a quote mark) that sits
 *  beside body text on purpose. */
export function isBody(d: TextDraw): boolean {
  return d.text.replace(/\s/g, '').length >= 3;
}

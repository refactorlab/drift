// The seam that lets one set of layout code paint to two very different targets.
//
// The slide layouts were written against `CanvasRenderingContext2D`. To also emit
// an editable vector PDF we need those exact same layouts to paint into a
// RECORDER instead of a bitmap — otherwise the PDF is a second implementation of
// every layout, and the two drift apart the first time someone edits one.
//
// So the layouts now depend on this narrow interface rather than on the concrete
// context. The crucial property: a real `CanvasRenderingContext2D` structurally
// SATISFIES `DrawingSurface`, so the existing raster path (stage, thumbnails,
// video encoder) passes its context straight through with no adapter, no wrapper
// and no runtime cost. Only the type moved.
//
// The member list is not a guess — it is exactly the surface the renderer uses,
// and nothing more. Deliberately absent, because no layout calls them: `rotate`,
// `transform`, `roundRect`, `strokeText`, `strokeRect`, `clearRect`, `ellipse`,
// `setLineDash`, `filter`, `globalCompositeOperation`, `createPattern`,
// `getImageData`. Keeping the interface honest about that is what makes a vector
// backend tractable at all — every member here has a sane PDF equivalent.
//
// `bezierCurveTo` and `lineCap` were on that absent list until slide icons became
// real geometry (core/iconVector.ts) instead of a placed bitmap. Both earned their
// place the same way everything else here did — something draws with them, and the
// PDF has a native equivalent (`c` and `J`). Cubics are how an SVG icon's curves
// and its elliptical arcs both arrive; round caps are half of what makes a
// stroke-drawn icon set look like itself rather than like sawn-off pipes.

/** The only thing any caller reads off a measurement. */
export interface TextMeasurement {
  readonly width: number;
}

/**
 * A 2D paint target.
 *
 * Structurally implemented by `CanvasRenderingContext2D` — that is a hard
 * requirement, enforced by `assertCanvasSatisfiesSurface` below, not a hope.
 */
export interface DrawingSurface {
  // ── Paint state ────────────────────────────────────────────────────────────
  // Every one of these is written by the renderer; only `globalAlpha` is ever
  // read back (layoutQuote dims with `*=`), which is why it must stay a number.

  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  /** Always `"{weight} {size}px {css stack}"`, built by `StyleKit.font`. */
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  globalAlpha: number;
  lineWidth: number;
  lineJoin: CanvasLineJoin;
  lineCap: CanvasLineCap;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetY: number;

  // ── Transform stack ────────────────────────────────────────────────────────
  // `setTransform` is only ever called as the identity reset.

  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;

  // ── Text ───────────────────────────────────────────────────────────────────

  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  measureText(text: string): TextMeasurement;

  // ── Shapes and bitmaps ─────────────────────────────────────────────────────
  // Only the 5-argument `drawImage` form is used (no source-rect cropping).

  fillRect(x: number, y: number, w: number, h: number): void;
  drawImage(image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void;

  // ── Paths ──────────────────────────────────────────────────────────────────

  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise?: boolean): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  rect(x: number, y: number, w: number, h: number): void;
  fill(): void;
  stroke(): void;
  clip(): void;

  // ── Gradients ──────────────────────────────────────────────────────────────
  // `createConicGradient` is optional because the renderer already feature-detects
  // it (older engines lack it) — so a surface may legitimately omit it.

  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): CanvasGradient;
  createConicGradient?(startAngle: number, x: number, y: number): CanvasGradient;
}

/**
 * Compile-time proof that the raster path still works without an adapter.
 *
 * If someone widens `DrawingSurface` with a member the real context lacks, this
 * stops compiling here rather than at every `renderFrame` call site.
 */
export type CanvasIsADrawingSurface = CanvasRenderingContext2D extends DrawingSurface ? true : never;
const _canvasSatisfiesSurface: CanvasIsADrawingSurface = true;
void _canvasSatisfiesSurface;

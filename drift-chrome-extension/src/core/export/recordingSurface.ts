// A DrawingSurface that writes down what it was asked to draw instead of drawing
// it — the half of the exporter that lets the real slide layouts produce vector
// output without a second implementation of any of them.
//
// Two things here are load-bearing and easy to get wrong:
//
// 1. TEXT MEASUREMENT IS INJECTED. The layouts fit and wrap text by asking the
//    surface how wide it is (`fitFont`, `wrapLines`). If this recorder answered
//    with browser metrics while the PDF then set the text in Helvetica, every
//    fitted line would be fitted against the wrong font and would overflow its
//    box in the export. So the measurer is the PDF's own font, and the layout the
//    recorder captures is a layout that is correct FOR THE PDF.
//
// 2. GEOMETRY IS RESOLVED EAGERLY. Canvas applies its transform when a call is
//    made, and its alignment and baseline when text is drawn. The recorder does
//    the same, so a scene node is always in final stage coordinates with nothing
//    left to interpret. That keeps the PDF writer trivial and keeps the scene
//    inspectable in a test.

import type { DrawingSurface, TextMeasurement } from './drawingSurface';
import { IDENTITY, apply, isAxisAligned, scaled, translated, uniformScale, type Affine } from './affine';
import { parseColor, withOpacity, isInvisible, type Rgba } from './color';
import { PathBuilder } from './pathBuilder';
import { alignOffset, baseFamilyFor, baselineOffsetEm, parseFontShorthand } from './fontSpec';
import type { SceneImage, SceneLayer, SceneNode, SceneText, VectorScene } from './vectorScene';

/** Width of a string in the font the PDF will actually use. */
export interface TextMeasurer {
  widthOf(text: string, size: number, weight: number, stack: string): number;
}

/** The four layers every slide is split into, painted bottom to top.
 *
 *  Content is bucketed by kind rather than strictly by draw order, because named
 *  layers are most of what makes the export pleasant to edit — being able to hide
 *  the texture or select all the type. The one visible consequence: a picture the
 *  user placed deliberately OVER a headline lands beneath it here. The video
 *  export is unaffected, and reordering two layers in Illustrator is one drag. */
const LAYER_BACKGROUND = 'Background';
const LAYER_SHAPES = 'Shapes';
const LAYER_PICTURES = 'Pictures';
const LAYER_TEXT = 'Text';

interface PaintState {
  fill: string | CanvasGradient | CanvasPattern;
  stroke: string | CanvasGradient | CanvasPattern;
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
  matrix: Affine;
}

function initialState(): PaintState {
  return {
    fill: '#000000',
    stroke: '#000000',
    font: '500 16px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetY: 0,
    matrix: IDENTITY,
  };
}

/**
 * A gradient the recorder can inspect.
 *
 * Structurally a `CanvasGradient` (that interface declares only `addColorStop`),
 * so it can be handed back from `createLinearGradient` and friends and assigned
 * to `fillStyle` exactly as the real thing is.
 *
 * PDF shadings are a real feature we could emit one day; until then a gradient
 * collapses to the colour at its midpoint. That keeps the backdrop present and
 * fully editable — one selectable, re-colourable shape — where dropping it would
 * leave a bare page and rasterising it would leave something nobody can edit.
 */
class RecordedGradient implements CanvasGradient {
  readonly stops: { offset: number; color: Rgba }[] = [];

  addColorStop(offset: number, color: string): void {
    const parsed = parseColor(color);
    if (parsed) this.stops.push({ offset, color: parsed });
  }

  /** The colour that best stands in for the whole ramp. */
  representative(): Rgba | null {
    if (!this.stops.length) return null;
    const sorted = [...this.stops].sort((a, b) => a.offset - b.offset);
    if (sorted.length === 1) return sorted[0].color;
    const target = 0.5;
    let lower = sorted[0];
    let upper = sorted[sorted.length - 1];
    for (let i = 0; i < sorted.length - 1; i += 1) {
      if (sorted[i].offset <= target && sorted[i + 1].offset >= target) {
        lower = sorted[i];
        upper = sorted[i + 1];
        break;
      }
    }
    const span = upper.offset - lower.offset;
    const t = span <= 0 ? 0 : (target - lower.offset) / span;
    return {
      r: lower.color.r + (upper.color.r - lower.color.r) * t,
      g: lower.color.g + (upper.color.g - lower.color.g) * t,
      b: lower.color.b + (upper.color.b - lower.color.b) * t,
      a: lower.color.a + (upper.color.a - lower.color.a) * t,
    };
  }
}

export interface RecordingSurfaceOptions {
  width: number;
  height: number;
  /** Artboard label. */
  title: string;
  measurer: TextMeasurer;
}

export class RecordingSurface implements DrawingSurface {
  private state: PaintState = initialState();
  private readonly stack: PaintState[] = [];
  private path = new PathBuilder();

  private readonly background: SceneNode[] = [];
  private readonly shapes: SceneNode[] = [];
  private readonly pictures: SceneNode[] = [];
  private readonly texts: SceneNode[] = [];
  /** Flips once anything that counts as content is drawn, which is how a backdrop
   *  fill is told apart from a panel fill without the recorder needing to know
   *  what a backdrop is. */
  private contentStarted = false;

  constructor(private readonly options: RecordingSurfaceOptions) {}

  scene(): VectorScene {
    const layers: SceneLayer[] = [
      { name: LAYER_BACKGROUND, nodes: this.background },
      { name: LAYER_SHAPES, nodes: this.shapes },
      { name: LAYER_PICTURES, nodes: this.pictures },
      { name: LAYER_TEXT, nodes: this.texts },
    ];
    return {
      width: this.options.width,
      height: this.options.height,
      title: this.options.title,
      layers: layers.filter((layer) => layer.nodes.length > 0),
    };
  }

  // ── Paint state ────────────────────────────────────────────────────────────

  get fillStyle(): string | CanvasGradient | CanvasPattern {
    return this.state.fill;
  }
  set fillStyle(value: string | CanvasGradient | CanvasPattern) {
    this.state.fill = value;
  }

  get strokeStyle(): string | CanvasGradient | CanvasPattern {
    return this.state.stroke;
  }
  set strokeStyle(value: string | CanvasGradient | CanvasPattern) {
    this.state.stroke = value;
  }

  get font(): string {
    return this.state.font;
  }
  set font(value: string) {
    this.state.font = value;
  }

  get textAlign(): CanvasTextAlign {
    return this.state.textAlign;
  }
  set textAlign(value: CanvasTextAlign) {
    this.state.textAlign = value;
  }

  get textBaseline(): CanvasTextBaseline {
    return this.state.textBaseline;
  }
  set textBaseline(value: CanvasTextBaseline) {
    this.state.textBaseline = value;
  }

  get globalAlpha(): number {
    return this.state.globalAlpha;
  }
  set globalAlpha(value: number) {
    this.state.globalAlpha = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
  }

  get lineWidth(): number {
    return this.state.lineWidth;
  }
  set lineWidth(value: number) {
    this.state.lineWidth = value;
  }

  get lineJoin(): CanvasLineJoin {
    return this.state.lineJoin;
  }
  set lineJoin(value: CanvasLineJoin) {
    this.state.lineJoin = value;
  }

  get lineCap(): CanvasLineCap {
    return this.state.lineCap;
  }
  set lineCap(value: CanvasLineCap) {
    this.state.lineCap = value;
  }

  // Shadows have no PDF equivalent pdf-lib can express. They are pure decoration
  // (one style's card lift), so they are accepted and discarded rather than
  // approximated with a grey smear.
  get shadowColor(): string {
    return this.state.shadowColor;
  }
  set shadowColor(value: string) {
    this.state.shadowColor = value;
  }

  get shadowBlur(): number {
    return this.state.shadowBlur;
  }
  set shadowBlur(value: number) {
    this.state.shadowBlur = value;
  }

  get shadowOffsetY(): number {
    return this.state.shadowOffsetY;
  }
  set shadowOffsetY(value: number) {
    this.state.shadowOffsetY = value;
  }

  // ── Transform stack ────────────────────────────────────────────────────────

  save(): void {
    this.stack.push({ ...this.state });
  }

  restore(): void {
    const previous = this.stack.pop();
    // An unbalanced restore is a no-op on a real canvas; matching that keeps the
    // recorder from turning a harmless renderer quirk into an export failure.
    if (previous) this.state = previous;
  }

  translate(x: number, y: number): void {
    this.state.matrix = translated(this.state.matrix, x, y);
  }

  scale(x: number, y: number): void {
    this.state.matrix = scaled(this.state.matrix, x, y);
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.state.matrix = { a, b, c, d, e, f };
  }

  // ── Text ───────────────────────────────────────────────────────────────────

  measureText(text: string): TextMeasurement {
    const { size, weight, stack } = parseFontShorthand(this.state.font);
    // Reported in the CURRENT user space, because that is the space the caller
    // does its arithmetic in — the same contract the canvas has.
    return { width: this.options.measurer.widthOf(text, size, weight, stack) };
  }

  fillText(text: string, x: number, y: number): void {
    if (!text) return;
    const color = this.resolve(this.state.fill);
    if (!color || isInvisible(color)) return;

    const { size, weight, stack } = parseFontShorthand(this.state.font);
    const family = baseFamilyFor(stack);
    const width = this.options.measurer.widthOf(text, size, weight, stack);

    // Resolve alignment and baseline in user space, THEN transform, so a scaled
    // context shifts the resolved origin rather than an unresolved one.
    const originX = x + alignOffset(this.state.textAlign, width);
    const originY = y + baselineOffsetEm(this.state.textBaseline, family) * size;
    const placed = apply(this.state.matrix, originX, originY);
    const scaleFactor = uniformScale(this.state.matrix);

    const node: SceneText = {
      kind: 'text',
      text,
      x: placed.x,
      y: placed.y,
      size: size * scaleFactor,
      weight,
      fontStack: stack,
      color,
      width: width * scaleFactor,
    };
    this.contentStarted = true;
    this.texts.push(node);
  }

  // ── Shapes and bitmaps ─────────────────────────────────────────────────────

  fillRect(x: number, y: number, width: number, height: number): void {
    const color = this.resolve(this.state.fill);
    if (!color || isInvisible(color) || width === 0 || height === 0) return;

    if (isAxisAligned(this.state.matrix)) {
      const a = apply(this.state.matrix, x, y);
      const b = apply(this.state.matrix, x + width, y + height);
      this.emitShape({
        kind: 'rect',
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        width: Math.abs(b.x - a.x),
        height: Math.abs(b.y - a.y),
        color,
      });
      return;
    }
    // Rotated or skewed: no longer a rectangle, so record the quad as a path.
    const quad = new PathBuilder();
    quad.moveTo(apply(this.state.matrix, x, y));
    quad.lineTo(apply(this.state.matrix, x + width, y));
    quad.lineTo(apply(this.state.matrix, x + width, y + height));
    quad.lineTo(apply(this.state.matrix, x, y + height));
    quad.close();
    this.emitShape({ kind: 'path', d: quad.toSvgPath(), fill: color });
  }

  drawImage(image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void {
    if (!image || dw === 0 || dh === 0) return;
    const a = apply(this.state.matrix, dx, dy);
    const b = apply(this.state.matrix, dx + dw, dy + dh);
    const node: SceneImage = {
      kind: 'image',
      source: image,
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(b.x - a.x),
      height: Math.abs(b.y - a.y),
      opacity: this.state.globalAlpha,
    };
    this.contentStarted = true;
    this.pictures.push(node);
  }

  // ── Paths ──────────────────────────────────────────────────────────────────

  beginPath(): void {
    this.path = new PathBuilder();
  }

  closePath(): void {
    this.path.close();
  }

  moveTo(x: number, y: number): void {
    this.path.moveTo(apply(this.state.matrix, x, y));
  }

  lineTo(x: number, y: number): void {
    this.path.lineTo(apply(this.state.matrix, x, y));
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.path.quadraticCurveTo(apply(this.state.matrix, cpx, cpy), apply(this.state.matrix, x, y));
  }

  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
    this.path.bezierCurveTo(
      apply(this.state.matrix, cp1x, cp1y),
      apply(this.state.matrix, cp2x, cp2y),
      apply(this.state.matrix, x, y),
    );
  }

  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise = false): void {
    this.path.arc(
      apply(this.state.matrix, x, y),
      radius * uniformScale(this.state.matrix),
      startAngle,
      endAngle,
      counterclockwise,
    );
  }

  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void {
    this.path.arcTo(
      apply(this.state.matrix, x1, y1),
      apply(this.state.matrix, x2, y2),
      radius * uniformScale(this.state.matrix),
    );
  }

  rect(x: number, y: number, width: number, height: number): void {
    this.path.rect(apply(this.state.matrix, x, y), width * this.state.matrix.a, height * this.state.matrix.d);
  }

  fill(): void {
    if (this.path.isEmpty()) return;
    const color = this.resolve(this.state.fill);
    if (!color || isInvisible(color)) return;
    this.emitShape({ kind: 'path', d: this.path.toSvgPath(), fill: color });
  }

  stroke(): void {
    if (this.path.isEmpty()) return;
    const color = this.resolve(this.state.stroke);
    if (!color || isInvisible(color)) return;
    this.emitShape({
      kind: 'path',
      d: this.path.toSvgPath(),
      stroke: color,
      lineWidth: Math.max(0.1, this.state.lineWidth * uniformScale(this.state.matrix)),
      // Recorded, not defaulted: an icon drawn at `stroke-linecap="round"` and
      // written out with butt caps is a visibly different drawing — every open
      // stroke end squares off. `butt` is the canvas default and also the PDF's,
      // so it costs nothing to carry the real value through.
      lineCap: this.state.lineCap,
    });
  }

  /** Clipping is accepted and ignored.
   *
   *  The only three call sites are transition wipes, and the export samples each
   *  slide at a SETTLED time where those clips cover the whole stage — so honouring
   *  them would change nothing, and a partial implementation could only ever
   *  remove artwork that belongs on the page. */
  clip(): void {}

  // ── Gradients ──────────────────────────────────────────────────────────────

  // The geometry arguments are accepted and ignored: a recorded gradient keeps
  // only its colour stops, because it is resolved to a single representative
  // colour rather than reproduced as a PDF shading. Declaring them anyway keeps
  // these signatures interchangeable with the canvas ones.
  createLinearGradient(_x0: number, _y0: number, _x1: number, _y1: number): CanvasGradient {
    return new RecordedGradient();
  }

  createRadialGradient(_x0: number, _y0: number, _r0: number, _x1: number, _y1: number, _r1: number): CanvasGradient {
    return new RecordedGradient();
  }

  createConicGradient(_startAngle: number, _x: number, _y: number): CanvasGradient {
    return new RecordedGradient();
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  /** A paint value → the flat colour to record, with `globalAlpha` folded in. */
  private resolve(paint: string | CanvasGradient | CanvasPattern): Rgba | null {
    let base: Rgba | null = null;
    if (typeof paint === 'string') base = parseColor(paint);
    else if (paint instanceof RecordedGradient) base = paint.representative();
    // A CanvasPattern (never used by the renderer) has no colour to extract.
    if (!base) return null;
    return withOpacity(base, this.state.globalAlpha);
  }

  private emitShape(node: SceneNode): void {
    (this.contentStarted ? this.shapes : this.background).push(node);
  }
}

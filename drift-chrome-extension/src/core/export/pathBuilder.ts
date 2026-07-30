// Canvas path commands → an SVG path string, which is the shape language pdf-lib
// speaks (`drawSvgPath`).
//
// Everything the renderer draws that is not text, a bitmap or an axis-aligned
// rectangle arrives here: the rounded panels (`arcTo`), the step badges (`arc`),
// the hand-drawn wobble (`quadraticCurveTo`) and the marker rules. Getting these
// into the PDF as real paths — rather than as a flattened picture — is what lets
// someone open the export and nudge a corner radius.
//
// Points arrive ALREADY transformed by the recorder's matrix, because a canvas
// applies its transform when the path command is issued, not when the path is
// filled. Radii arrive pre-scaled for the same reason.

import type { Point } from './affine';

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Two decimal places is ~0.01pt on a 1280pt stage — well below anything visible,
 *  and it keeps the content stream small. */
const round = (n: number): string => (Math.round(n * 100) / 100).toString();

const TAU = Math.PI * 2;

export class PathBuilder {
  private readonly parts: string[] = [];
  private current: Point | null = null;
  private subpathStart: Point | null = null;
  private box: Bounds | null = null;

  isEmpty(): boolean {
    return this.parts.length === 0;
  }

  bounds(): Bounds | null {
    return this.box;
  }

  toSvgPath(): string {
    return this.parts.join(' ');
  }

  moveTo(p: Point): void {
    this.parts.push(`M ${round(p.x)} ${round(p.y)}`);
    this.current = p;
    this.subpathStart = p;
    this.grow(p);
  }

  lineTo(p: Point): void {
    // A `lineTo` with no current point behaves as a `moveTo`, per the canvas spec.
    if (!this.current) {
      this.moveTo(p);
      return;
    }
    this.parts.push(`L ${round(p.x)} ${round(p.y)}`);
    this.current = p;
    this.grow(p);
  }

  quadraticCurveTo(control: Point, end: Point): void {
    if (!this.current) this.moveTo(control);
    this.parts.push(`Q ${round(control.x)} ${round(control.y)} ${round(end.x)} ${round(end.y)}`);
    this.current = end;
    // The control point is a loose bound — a quadratic never leaves the hull of
    // its three points, so including it can only over-estimate, never clip.
    this.grow(control);
    this.grow(end);
  }

  /**
   * Cubic bezier — the shape language SVG icon artwork is written in, and what an
   * elliptical arc is converted to on the way here (see core/iconVector.ts).
   *
   * Bounded by the control hull rather than the true curve extremum, exactly as
   * `quadraticCurveTo` is: a cubic never leaves the hull of its four points, so
   * this can over-estimate but never clip.
   */
  bezierCurveTo(control1: Point, control2: Point, end: Point): void {
    if (!this.current) this.moveTo(control1);
    this.parts.push(
      `C ${round(control1.x)} ${round(control1.y)} ${round(control2.x)} ${round(control2.y)} ${round(end.x)} ${round(end.y)}`,
    );
    this.current = end;
    this.grow(control1);
    this.grow(control2);
    this.grow(end);
  }

  close(): void {
    if (!this.parts.length) return;
    this.parts.push('Z');
    this.current = this.subpathStart;
  }

  rect(origin: Point, width: number, height: number): void {
    // A rect is its own closed subpath and leaves the current point at its origin.
    const { x, y } = origin;
    this.parts.push(
      `M ${round(x)} ${round(y)} L ${round(x + width)} ${round(y)} L ${round(x + width)} ${round(y + height)} L ${round(x)} ${round(y + height)} Z`,
    );
    this.current = origin;
    this.subpathStart = origin;
    this.grow(origin);
    this.grow({ x: x + width, y: y + height });
  }

  /**
   * Circular arc, canvas semantics: sweeps clockwise from `startAngle` unless
   * `counterclockwise`, and connects from the current point with a line first.
   */
  arc(center: Point, radius: number, startAngle: number, endAngle: number, counterclockwise = false): void {
    const at = (angle: number): Point => ({
      x: center.x + radius * Math.cos(angle),
      y: center.y + radius * Math.sin(angle),
    });

    const start = at(startAngle);
    if (this.current) this.lineTo(start);
    else this.moveTo(start);

    const sweepDelta = arcDelta(startAngle, endAngle, counterclockwise);
    const sweepFlag = counterclockwise ? 0 : 1;

    // SVG cannot express a 360° arc in one command — the endpoints coincide and
    // the arc degenerates to nothing — so a full circle is two half turns.
    if (Math.abs(sweepDelta) >= TAU - 1e-9) {
      const half = at(startAngle + (counterclockwise ? -Math.PI : Math.PI));
      this.arcSegment(half, radius, 0, sweepFlag);
      this.arcSegment(start, radius, 0, sweepFlag);
      this.current = start;
    } else {
      const end = at(endAngle);
      this.arcSegment(end, radius, Math.abs(sweepDelta) > Math.PI ? 1 : 0, sweepFlag);
      this.current = end;
    }

    // Bounding the whole circle rather than the swept span: cheap, and only ever
    // too generous.
    this.grow({ x: center.x - radius, y: center.y - radius });
    this.grow({ x: center.x + radius, y: center.y + radius });
  }

  /**
   * The rounded-corner primitive: line to where the fillet begins, then arc onto
   * the outgoing edge. This is what every panel corner in the deck is made of.
   */
  arcTo(control: Point, end: Point, radius: number): void {
    const from = this.current;
    if (!from) {
      this.moveTo(control);
      return;
    }

    const incoming = normalize(from.x - control.x, from.y - control.y);
    const outgoing = normalize(end.x - control.x, end.y - control.y);
    // Degenerate geometry (zero radius, coincident or collinear points) has no
    // fillet — the canvas spec says draw the corner square.
    if (!incoming || !outgoing || radius <= 0) {
      this.lineTo(control);
      return;
    }

    const cosTheta = clamp(incoming.x * outgoing.x + incoming.y * outgoing.y, -1, 1);
    const theta = Math.acos(cosTheta);
    if (theta < 1e-6 || Math.PI - theta < 1e-6) {
      this.lineTo(control);
      return;
    }

    const tangent = radius / Math.tan(theta / 2);
    const enter = { x: control.x + incoming.x * tangent, y: control.y + incoming.y * tangent };
    const exit = { x: control.x + outgoing.x * tangent, y: control.y + outgoing.y * tangent };

    this.lineTo(enter);
    // Cross product sign tells us which way the corner turns; in a y-down space a
    // negative cross is a clockwise turn, which is SVG's sweep-flag 1.
    const cross = incoming.x * outgoing.y - incoming.y * outgoing.x;
    this.arcSegment(exit, radius, 0, cross < 0 ? 1 : 0);
    this.current = exit;
  }

  private arcSegment(to: Point, radius: number, largeArc: 0 | 1, sweep: 0 | 1): void {
    this.parts.push(`A ${round(radius)} ${round(radius)} 0 ${largeArc} ${sweep} ${round(to.x)} ${round(to.y)}`);
    this.grow(to);
  }

  private grow(p: Point): void {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    if (!this.box) {
      this.box = { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
      return;
    }
    if (p.x < this.box.minX) this.box.minX = p.x;
    if (p.y < this.box.minY) this.box.minY = p.y;
    if (p.x > this.box.maxX) this.box.maxX = p.x;
    if (p.y > this.box.maxY) this.box.maxY = p.y;
  }
}

/** Signed sweep from `start` to `end`, following canvas direction rules. */
function arcDelta(start: number, end: number, counterclockwise: boolean): number {
  const raw = end - start;
  if (Math.abs(raw) >= TAU) return counterclockwise ? -TAU : TAU;
  if (counterclockwise) {
    let delta = raw;
    while (delta > 0) delta -= TAU;
    return delta;
  }
  let delta = raw;
  while (delta < 0) delta += TAU;
  return delta;
}

function normalize(x: number, y: number): Point | null {
  const length = Math.hypot(x, y);
  if (length < 1e-9) return null;
  return { x: x / length, y: y / length };
}

function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

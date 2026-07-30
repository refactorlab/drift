// SVG icon markup → canvas path commands, so a slide icon is STROKED as real
// geometry instead of blitted as a bitmap.
//
// WHY THIS EXISTS. Icons were always SVG at the source (see core/slideIcons.ts),
// and on a real canvas they were already crisp: Chrome re-renders an SVG `<img>`
// at the destination rect, so `drawImage(icon, x, y, 76, 76)` of a 24×24 icon is
// genuinely resolution-independent — measured, not assumed.
//
// The bitmap only becomes a problem where there is no rasteriser to be crisp ON:
// the Illustrator/PDF export records `drawImage` as a placed image, so every icon
// arrived in an "editable vector" document as an embedded PNG at the icon's own
// 24px intrinsic size, upscaled ~3× to its 42–76pt slot. Paths fix that at the
// root — `RecordingSurface` already turns path calls into `ScenePath` nodes, so an
// icon drawn through here lands in the PDF as editable geometry with no
// export-side special-casing at all.
//
// Three things fall out for free:
//   • tint becomes a `strokeStyle`, not a re-rasterise, so changing the accent no
//     longer re-decodes every icon (and a per-slide accent override finally
//     reaches its icon — the baked bitmap could never follow one);
//   • no `Image`, so icons draw in Node and the render tests can assert real icon
//     geometry instead of a stub;
//   • no decode step between resolve and draw.
//
// WHY NOT `DOMParser`. Two reasons, both load-bearing. It needs a DOM, which
// would keep icons untestable and unusable off the main thread; and it builds a
// live document out of third-party markup. A scanner that only ever READS
// geometry out of a fixed element whitelist cannot execute anything — there is no
// sink to execute into. `<script>`, `<style>`, `<foreignObject>`, event handlers
// and `href`s are not sanitised here, they are simply never looked at.
//
// EVERYTHING FAILS SOFT. Markup this cannot understand returns null, and the
// renderer falls back to the bitmap it already had. A new element in some future
// icon set degrades to today's behaviour, never to a blank slide.

import type { DrawingSurface } from './export/drawingSurface';

/** One canvas path command, in the icon's own viewBox coordinates.
 *
 *  Arcs and the shorthand curve commands are resolved away by the parser, so a
 *  consumer only ever has to replay these five. That is what keeps the draw loop
 *  below short enough to be obviously correct on both backends. */
export type IconOp =
  | { readonly op: 'M'; readonly x: number; readonly y: number }
  | { readonly op: 'L'; readonly x: number; readonly y: number }
  | {
      readonly op: 'C';
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly x: number;
      readonly y: number;
    }
  | { readonly op: 'Q'; readonly x1: number; readonly y1: number; readonly x: number; readonly y: number }
  | { readonly op: 'Z' };

/** One drawable element's geometry plus how it wants to be painted. */
export interface IconShape {
  readonly ops: readonly IconOp[];
  /** `fill` resolves to a paint (SVG's default is black, so ABSENT means filled —
   *  lucide sets `fill="none"` explicitly, filled sets rely on the default). */
  readonly filled: boolean;
  readonly stroked: boolean;
  /** In viewBox units. Scaled to destination units by the surface transform. */
  readonly strokeWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
}

/** A parsed icon: its viewBox and the shapes inside it, ready to replay. */
export interface VectorIcon {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly shapes: readonly IconShape[];
}

/** Circle/ellipse/rounded-rect as cubics: the classic 4-arc constant. */
const KAPPA = 0.5522847498307936;

/** SVG's own defaults for the presentation attributes we honour. `fill: 'black'`
 *  is the spec default and matters — a filled icon set never writes it. */
const ROOT_STYLE: ShapeStyle = {
  fill: 'black',
  stroke: 'none',
  strokeWidth: 1,
  lineCap: 'butt',
  lineJoin: 'miter',
};

interface ShapeStyle {
  fill: string;
  stroke: string;
  strokeWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
}

/** Elements that carry geometry. Everything else is ignored outright. */
const DRAWABLE = new Set(['path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon']);
/** Elements that only group and inherit style. */
const GROUPING = new Set(['g', 'svg']);

/** Matches one tag, tolerating `>` inside a quoted attribute value. */
const TAG = /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)\s*>/g;
const ATTR = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

/** "none"/"transparent"/empty means "do not paint"; anything else is a paint.
 *  The actual colour is deliberately discarded — see `drawVectorIcon`. */
function paints(value: string): boolean {
  const v = value.trim().toLowerCase();
  return v !== '' && v !== 'none' && v !== 'transparent';
}

function attrsOf(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  ATTR.lastIndex = 0;
  for (let m = ATTR.exec(raw); m; m = ATTR.exec(raw)) {
    out.set(m[1].toLowerCase(), (m[2] ?? m[3] ?? m[4] ?? '').trim());
  }
  return out;
}

/**
 * Resolve this element's style from its own attributes over the inherited one.
 *
 * `style="fill:none"` is read as well as `fill="none"`. Not because lucide uses it
 * — it doesn't — but because getting it wrong has an ugly, silent failure mode: a
 * missed `fill:none` turns a stroke drawing into a filled blob. Cheap insurance
 * for any set someone points `PREFIX` at later.
 */
function styleFrom(attrs: Map<string, string>, inherited: ShapeStyle): ShapeStyle {
  const css = new Map<string, string>();
  const inline = attrs.get('style');
  if (inline) {
    for (const decl of inline.split(';')) {
      const colon = decl.indexOf(':');
      if (colon > 0) css.set(decl.slice(0, colon).trim().toLowerCase(), decl.slice(colon + 1).trim());
    }
  }
  // CSS wins over the presentation attribute, per SVG's cascade.
  const read = (name: string): string | undefined => css.get(name) ?? attrs.get(name);

  const width = Number.parseFloat(read('stroke-width') ?? '');
  const cap = read('stroke-linecap');
  const join = read('stroke-linejoin');
  return {
    fill: read('fill') ?? inherited.fill,
    stroke: read('stroke') ?? inherited.stroke,
    strokeWidth: Number.isFinite(width) && width >= 0 ? width : inherited.strokeWidth,
    lineCap: cap === 'round' || cap === 'square' || cap === 'butt' ? cap : inherited.lineCap,
    lineJoin: join === 'round' || join === 'bevel' || join === 'miter' ? join : inherited.lineJoin,
  };
}

/**
 * A positional number/flag reader for path data.
 *
 * Deliberately NOT a global number regex. SVG permits arc flags packed together
 * (`a1 1 0 011 5 5` — flags `0`,`1`, then x `1`), and `/-?[\d.]+/g` reads `011`
 * as a single number, silently rotating and mis-sweeping the arc. Flags are read
 * one character at a time instead, which is the only correct way.
 *
 * It also handles the other two things path data does that a naive split cannot:
 * implicit separators between a number and a following `.` (`1.5.5` is two
 * numbers), and a leading sign as its own separator (`5-3` is two numbers).
 */
class PathScanner {
  private i = 0;
  constructor(private readonly s: string) {}

  private skip(): void {
    while (this.i < this.s.length) {
      const c = this.s[this.i];
      if (c === ' ' || c === ',' || c === '\t' || c === '\n' || c === '\r' || c === '\f') this.i += 1;
      else break;
    }
  }

  /** The next command letter, consumed. null when the next token is a number. */
  command(): string | null {
    this.skip();
    const c = this.s[this.i];
    if (c && /[a-zA-Z]/.test(c)) {
      this.i += 1;
      return c;
    }
    return null;
  }

  more(): boolean {
    this.skip();
    return this.i < this.s.length;
  }

  /** True when a number (not a command letter) comes next — drives the implicit
   *  repeat that lets `L 1 2 3 4` mean two line segments. */
  numberNext(): boolean {
    this.skip();
    const c = this.s[this.i];
    return !!c && (c === '-' || c === '+' || c === '.' || (c >= '0' && c <= '9'));
  }

  number(): number | null {
    this.skip();
    const start = this.i;
    if (this.s[this.i] === '-' || this.s[this.i] === '+') this.i += 1;
    while (this.i < this.s.length && this.s[this.i] >= '0' && this.s[this.i] <= '9') this.i += 1;
    if (this.s[this.i] === '.') {
      this.i += 1;
      while (this.i < this.s.length && this.s[this.i] >= '0' && this.s[this.i] <= '9') this.i += 1;
    }
    // Exponent, but only when it really is one: `1e5` yes, `1east` no.
    if (this.s[this.i] === 'e' || this.s[this.i] === 'E') {
      const mark = this.i;
      this.i += 1;
      if (this.s[this.i] === '-' || this.s[this.i] === '+') this.i += 1;
      if (this.s[this.i] >= '0' && this.s[this.i] <= '9') {
        while (this.i < this.s.length && this.s[this.i] >= '0' && this.s[this.i] <= '9') this.i += 1;
      } else {
        this.i = mark;
      }
    }
    if (this.i === start) return null;
    const n = Number.parseFloat(this.s.slice(start, this.i));
    return Number.isFinite(n) ? n : null;
  }

  /** One arc flag: a single `0` or `1` character. */
  flag(): 0 | 1 | null {
    this.skip();
    const c = this.s[this.i];
    if (c === '0' || c === '1') {
      this.i += 1;
      return c === '1' ? 1 : 0;
    }
    return null;
  }
}

/**
 * SVG elliptical arc → cubic segments (spec F.6.5, then a ≤90° cubic fit).
 *
 * Canvas has no elliptical-arc primitive that takes SVG's endpoint
 * parameterisation, and `DrawingSurface` deliberately exposes no general
 * transform, so an ellipse cannot be faked with a scaled circular `arc`. Cubics
 * are the one form both backends already speak.
 */
function arcToCubics(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  rotationDeg: number,
  largeArc: 0 | 1,
  sweep: 0 | 1,
  x2: number,
  y2: number,
): IconOp[] {
  // A zero radius is a straight line, per spec — not an error.
  if (rxIn === 0 || ryIn === 0) return [{ op: 'L', x: x2, y: y2 }];
  if (x1 === x2 && y1 === y2) return [];

  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  const phi = ((rotationDeg % 360) * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  // F.6.5.1 — into the ellipse's own frame.
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cosPhi * dx + sinPhi * dy;
  const y1p = -sinPhi * dx + cosPhi * dy;

  // F.6.6.2 — grow radii that are too small to span the chord.
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  // F.6.5.2 — the centre, in the ellipse frame.
  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p;
  const den = rx2 * y1p * y1p + ry2 * x1p * x1p;
  const co = (largeArc !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (co * rx * y1p) / ry;
  const cyp = (-co * ry * x1p) / rx;

  // F.6.5.3 — back to user space.
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  // F.6.5.5/6 — start angle and sweep.
  const angle = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const a = Math.acos(Math.max(-1, Math.min(1, len === 0 ? 1 : dot / len)));
    return ux * vy - uy * vx < 0 ? -a : a;
  };
  const sx = (x1p - cxp) / rx;
  const sy = (y1p - cyp) / ry;
  const ex = (-x1p - cxp) / rx;
  const ey = (-y1p - cyp) / ry;
  const theta = angle(1, 0, sx, sy);
  let delta = angle(sx, sy, ex, ey);
  if (!sweep && delta > 0) delta -= Math.PI * 2;
  if (sweep && delta < 0) delta += Math.PI * 2;

  // A cubic tracks an elliptical arc to within ~0.02% over 90°; beyond that the
  // error is visible, so split. `ceil` keeps every segment at or under 90°.
  const segments = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2)));
  const step = delta / segments;
  const t = (4 / 3) * Math.tan(step / 4);

  const at = (a: number): { x: number; y: number } => ({
    x: cx + rx * Math.cos(a) * cosPhi - ry * Math.sin(a) * sinPhi,
    y: cy + rx * Math.cos(a) * sinPhi + ry * Math.sin(a) * cosPhi,
  });
  const slope = (a: number): { x: number; y: number } => ({
    x: -rx * Math.sin(a) * cosPhi - ry * Math.cos(a) * sinPhi,
    y: -rx * Math.sin(a) * sinPhi + ry * Math.cos(a) * cosPhi,
  });

  const out: IconOp[] = [];
  for (let i = 0; i < segments; i += 1) {
    const a0 = theta + i * step;
    const a1 = a0 + step;
    const p0 = at(a0);
    const p1 = at(a1);
    const d0 = slope(a0);
    const d1 = slope(a1);
    out.push({
      op: 'C',
      x1: p0.x + t * d0.x,
      y1: p0.y + t * d0.y,
      x2: p1.x - t * d1.x,
      y2: p1.y - t * d1.y,
      // Land exactly on the commanded endpoint on the last segment, so a closed
      // outline closes rather than leaving a sub-pixel gap the stroke would show.
      x: i === segments - 1 ? x2 : p1.x,
      y: i === segments - 1 ? y2 : p1.y,
    });
  }
  return out;
}

/** Path data → ops. Returns [] for data it cannot read, which drops the shape
 *  rather than drawing a mangled one. */
export function parsePathData(d: string): IconOp[] {
  const scan = new PathScanner(d);
  const ops: IconOp[] = [];
  let cx = 0;
  let cy = 0;
  let startX = 0;
  let startY = 0;
  // Last control point, for S/T reflection. Null when the previous command was
  // not a curve of the matching kind — the spec then says use the current point.
  let lastCubicCtrl: { x: number; y: number } | null = null;
  let lastQuadCtrl: { x: number; y: number } | null = null;
  let previous = '';

  while (scan.more()) {
    let cmd = scan.command();
    if (cmd === null) {
      // An implicit repeat of the previous command. `M`/`m` repeat as `L`/`l`.
      if (!previous) return [];
      // `Z` takes no arguments, so it can never be the target of an implicit
      // repeat — treating it as one would consume nothing and spin forever on
      // trailing junk. Malformed data, so bail to the bitmap.
      if (previous === 'Z' || previous === 'z') return [];
      cmd = previous === 'M' ? 'L' : previous === 'm' ? 'l' : previous;
    }
    const rel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();
    // Path data must open with a moveto. Anything else leaves the first subpath's
    // origin undefined, and the two backends disagree about it: a canvas treats a
    // leading `lineTo` as a `moveTo`, while a bare `L` in recorded path data is
    // ambiguous. Rather than depend on that, treat it as malformed and let the
    // caller keep its bitmap.
    if (!ops.length && upper !== 'M') return [];
    const n = (): number | null => scan.number();

    switch (upper) {
      case 'M': {
        const x = n();
        const y = n();
        if (x === null || y === null) return [];
        cx = rel ? cx + x : x;
        cy = rel ? cy + y : y;
        startX = cx;
        startY = cy;
        ops.push({ op: 'M', x: cx, y: cy });
        lastCubicCtrl = lastQuadCtrl = null;
        break;
      }
      case 'L': {
        const x = n();
        const y = n();
        if (x === null || y === null) return [];
        cx = rel ? cx + x : x;
        cy = rel ? cy + y : y;
        ops.push({ op: 'L', x: cx, y: cy });
        lastCubicCtrl = lastQuadCtrl = null;
        break;
      }
      case 'H': {
        const x = n();
        if (x === null) return [];
        cx = rel ? cx + x : x;
        ops.push({ op: 'L', x: cx, y: cy });
        lastCubicCtrl = lastQuadCtrl = null;
        break;
      }
      case 'V': {
        const y = n();
        if (y === null) return [];
        cy = rel ? cy + y : y;
        ops.push({ op: 'L', x: cx, y: cy });
        lastCubicCtrl = lastQuadCtrl = null;
        break;
      }
      case 'C': {
        const a = n();
        const b = n();
        const c = n();
        const d2 = n();
        const e = n();
        const f = n();
        if (a === null || b === null || c === null || d2 === null || e === null || f === null) return [];
        const x1 = rel ? cx + a : a;
        const y1 = rel ? cy + b : b;
        const x2 = rel ? cx + c : c;
        const y2 = rel ? cy + d2 : d2;
        cx = rel ? cx + e : e;
        cy = rel ? cy + f : f;
        ops.push({ op: 'C', x1, y1, x2, y2, x: cx, y: cy });
        lastCubicCtrl = { x: x2, y: y2 };
        lastQuadCtrl = null;
        break;
      }
      case 'S': {
        const c = n();
        const d2 = n();
        const e = n();
        const f = n();
        if (c === null || d2 === null || e === null || f === null) return [];
        // Reflect the previous cubic's second control point about the current
        // point; with no previous cubic the control point IS the current point.
        const x1 = lastCubicCtrl ? 2 * cx - lastCubicCtrl.x : cx;
        const y1 = lastCubicCtrl ? 2 * cy - lastCubicCtrl.y : cy;
        const x2 = rel ? cx + c : c;
        const y2 = rel ? cy + d2 : d2;
        cx = rel ? cx + e : e;
        cy = rel ? cy + f : f;
        ops.push({ op: 'C', x1, y1, x2, y2, x: cx, y: cy });
        lastCubicCtrl = { x: x2, y: y2 };
        lastQuadCtrl = null;
        break;
      }
      case 'Q': {
        const a = n();
        const b = n();
        const e = n();
        const f = n();
        if (a === null || b === null || e === null || f === null) return [];
        const x1 = rel ? cx + a : a;
        const y1 = rel ? cy + b : b;
        cx = rel ? cx + e : e;
        cy = rel ? cy + f : f;
        ops.push({ op: 'Q', x1, y1, x: cx, y: cy });
        lastQuadCtrl = { x: x1, y: y1 };
        lastCubicCtrl = null;
        break;
      }
      case 'T': {
        const e = n();
        const f = n();
        if (e === null || f === null) return [];
        // Annotated, not inferred: `lastQuadCtrl` is reassigned from these two
        // below, so leaving them to inference makes the narrowing circular.
        const x1: number = lastQuadCtrl ? 2 * cx - lastQuadCtrl.x : cx;
        const y1: number = lastQuadCtrl ? 2 * cy - lastQuadCtrl.y : cy;
        cx = rel ? cx + e : e;
        cy = rel ? cy + f : f;
        ops.push({ op: 'Q', x1, y1, x: cx, y: cy });
        lastQuadCtrl = { x: x1, y: y1 };
        lastCubicCtrl = null;
        break;
      }
      case 'A': {
        const rx = n();
        const ry = n();
        const rot = n();
        const large = scan.flag();
        const sweep = scan.flag();
        const x = n();
        const y = n();
        if (rx === null || ry === null || rot === null || large === null || sweep === null || x === null || y === null) {
          return [];
        }
        const ex = rel ? cx + x : x;
        const ey = rel ? cy + y : y;
        ops.push(...arcToCubics(cx, cy, rx, ry, rot, large, sweep, ex, ey));
        cx = ex;
        cy = ey;
        lastCubicCtrl = lastQuadCtrl = null;
        break;
      }
      case 'Z': {
        ops.push({ op: 'Z' });
        cx = startX;
        cy = startY;
        lastCubicCtrl = lastQuadCtrl = null;
        break;
      }
      default:
        // An unknown command letter means we have lost sync with the data; the
        // rest of the string is no longer trustworthy.
        return [];
    }
    previous = cmd;
  }
  return ops;
}

/** Four cubics around an axis-aligned ellipse, clockwise from 3 o'clock. */
function ellipseOps(cx: number, cy: number, rx: number, ry: number): IconOp[] {
  if (!(rx > 0) || !(ry > 0)) return [];
  const ox = rx * KAPPA;
  const oy = ry * KAPPA;
  return [
    { op: 'M', x: cx + rx, y: cy },
    { op: 'C', x1: cx + rx, y1: cy + oy, x2: cx + ox, y2: cy + ry, x: cx, y: cy + ry },
    { op: 'C', x1: cx - ox, y1: cy + ry, x2: cx - rx, y2: cy + oy, x: cx - rx, y: cy },
    { op: 'C', x1: cx - rx, y1: cy - oy, x2: cx - ox, y2: cy - ry, x: cx, y: cy - ry },
    { op: 'C', x1: cx + ox, y1: cy - ry, x2: cx + rx, y2: cy - oy, x: cx + rx, y: cy },
    { op: 'Z' },
  ];
}

/** `<rect>`, with SVG's rx/ry mirroring rules for rounded corners. */
function rectOps(x: number, y: number, w: number, h: number, rxIn: number, ryIn: number): IconOp[] {
  if (!(w > 0) || !(h > 0)) return [];
  // Either radius alone implies the other, and each is clamped to half its side.
  let rx = Math.min(rxIn > 0 ? rxIn : ryIn > 0 ? ryIn : 0, w / 2);
  let ry = Math.min(ryIn > 0 ? ryIn : rxIn > 0 ? rxIn : 0, h / 2);
  if (!(rx > 0) || !(ry > 0)) rx = ry = 0;
  if (rx === 0) {
    return [
      { op: 'M', x, y },
      { op: 'L', x: x + w, y },
      { op: 'L', x: x + w, y: y + h },
      { op: 'L', x, y: y + h },
      { op: 'Z' },
    ];
  }
  const ox = rx * KAPPA;
  const oy = ry * KAPPA;
  return [
    { op: 'M', x: x + rx, y },
    { op: 'L', x: x + w - rx, y },
    { op: 'C', x1: x + w - rx + ox, y1: y, x2: x + w, y2: y + ry - oy, x: x + w, y: y + ry },
    { op: 'L', x: x + w, y: y + h - ry },
    { op: 'C', x1: x + w, y1: y + h - ry + oy, x2: x + w - rx + ox, y2: y + h, x: x + w - rx, y: y + h },
    { op: 'L', x: x + rx, y: y + h },
    { op: 'C', x1: x + rx - ox, y1: y + h, x2: x, y2: y + h - ry + oy, x, y: y + h - ry },
    { op: 'L', x, y: y + ry },
    { op: 'C', x1: x, y1: y + ry - oy, x2: x + rx - ox, y2: y, x: x + rx, y },
    { op: 'Z' },
  ];
}

/** `points="1,2 3,4"` → ops. `close` distinguishes polygon from polyline. */
function polyOps(points: string, close: boolean): IconOp[] {
  const scan = new PathScanner(points);
  const ops: IconOp[] = [];
  while (scan.numberNext()) {
    const x = scan.number();
    const y = scan.number();
    if (x === null || y === null) break;
    ops.push(ops.length === 0 ? { op: 'M', x, y } : { op: 'L', x, y });
  }
  if (ops.length < 2) return [];
  if (close) ops.push({ op: 'Z' });
  return ops;
}

function num(attrs: Map<string, string>, name: string, fallback = 0): number {
  const v = Number.parseFloat(attrs.get(name) ?? '');
  return Number.isFinite(v) ? v : fallback;
}

/** Geometry for one drawable element, or [] when it has none. */
function geometryFor(tag: string, attrs: Map<string, string>): IconOp[] {
  switch (tag) {
    case 'path':
      return parsePathData(attrs.get('d') ?? '');
    case 'circle': {
      const r = num(attrs, 'r');
      return ellipseOps(num(attrs, 'cx'), num(attrs, 'cy'), r, r);
    }
    case 'ellipse':
      return ellipseOps(num(attrs, 'cx'), num(attrs, 'cy'), num(attrs, 'rx'), num(attrs, 'ry'));
    case 'rect':
      return rectOps(
        num(attrs, 'x'),
        num(attrs, 'y'),
        num(attrs, 'width'),
        num(attrs, 'height'),
        num(attrs, 'rx', -1),
        num(attrs, 'ry', -1),
      );
    case 'line':
      return [
        { op: 'M', x: num(attrs, 'x1'), y: num(attrs, 'y1') },
        { op: 'L', x: num(attrs, 'x2'), y: num(attrs, 'y2') },
      ];
    case 'polyline':
      return polyOps(attrs.get('points') ?? '', false);
    case 'polygon':
      return polyOps(attrs.get('points') ?? '', true);
    default:
      return [];
  }
}

/** The icon's coordinate box: `viewBox` if present, else width/height, else 24². */
function boxOf(attrs: Map<string, string>): { left: number; top: number; width: number; height: number } {
  const vb = attrs.get('viewbox');
  if (vb) {
    const scan = new PathScanner(vb);
    const left = scan.number();
    const top = scan.number();
    const width = scan.number();
    const height = scan.number();
    if (left !== null && top !== null && width !== null && height !== null && width > 0 && height > 0) {
      return { left, top, width, height };
    }
  }
  const w = num(attrs, 'width', 24);
  const h = num(attrs, 'height', 24);
  return { left: 0, top: 0, width: w > 0 ? w : 24, height: h > 0 ? h : 24 };
}

/**
 * Parse `<svg>…</svg>` markup into replayable geometry, or null when there is
 * nothing drawable in it.
 *
 * Null is not an error path — it is the signal that the caller should keep using
 * the bitmap. Anything unrecognised (a `<use>` reference, a `<mask>`, a gradient
 * fill, a transform we don't apply) ends up here, and the icon still draws.
 */
export function parseIconSvg(svg: string): VectorIcon | null {
  if (!svg || svg.indexOf('<svg') < 0) return null;

  const shapes: IconShape[] = [];
  let box: { left: number; top: number; width: number; height: number } | null = null;
  // Inherited style, innermost last. Seeded with SVG's own defaults.
  const stack: ShapeStyle[] = [ROOT_STYLE];

  TAG.lastIndex = 0;
  for (let m = TAG.exec(svg); m; m = TAG.exec(svg)) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase().replace(/^svg:/, '');
    const selfClosing = m[4] === '/';

    if (closing) {
      // Only grouping elements ever pushed, so only they pop.
      if (GROUPING.has(tag) && stack.length > 1) stack.pop();
      continue;
    }

    const attrs = attrsOf(m[3]);

    // A `transform` on a group would move everything under it, and we do not
    // apply transforms. Rendering the children unmoved is silently WRONG art, so
    // bail to the bitmap instead. (Lucide has none; other sets do.)
    if (attrs.has('transform')) return null;

    if (GROUPING.has(tag)) {
      if (tag === 'svg' && !box) box = boxOf(attrs);
      const style = styleFrom(attrs, stack[stack.length - 1]);
      if (!selfClosing) stack.push(style);
      continue;
    }

    if (!DRAWABLE.has(tag)) continue;

    const style = styleFrom(attrs, stack[stack.length - 1]);
    const filled = paints(style.fill);
    const stroked = paints(style.stroke);
    // Invisible either way — keep it out of the scene rather than emitting a
    // node no backend will paint.
    if (!filled && !stroked) continue;

    const ops = geometryFor(tag, attrs);
    if (!ops.length) continue;

    shapes.push({
      ops,
      filled,
      stroked,
      strokeWidth: style.strokeWidth,
      lineCap: style.lineCap,
      lineJoin: style.lineJoin,
    });
  }

  if (!shapes.length) return null;
  return { ...(box ?? { left: 0, top: 0, width: 24, height: 24 }), shapes };
}

/** Parse a whole `keyword → markup` map, dropping what won't parse. Pure and
 *  synchronous — the point of paths is that there is no decode to await. */
export function parseIconVectors(icons: Iterable<[string, { svg: string } | null]>): Map<string, VectorIcon> {
  const out = new Map<string, VectorIcon>();
  for (const [keyword, icon] of icons) {
    if (!icon?.svg) continue;
    const parsed = parseIconSvg(icon.svg);
    if (parsed) out.set(keyword, parsed);
  }
  return out;
}

/**
 * Replay a parsed icon into `size`×`size` at (x, y), painted in `color`.
 *
 * THE COLOUR IN THE MARKUP IS IGNORED, deliberately. The bitmap path did the same
 * thing by a different route — `tint()` rewrote every `currentColor` to the accent
 * before rasterising — so this preserves the existing contract: an icon takes the
 * deck's (or the slide's) accent, and `fill="none"` still means unfilled. The only
 * markup that behaves differently is an icon with a hardcoded non-inheriting
 * colour, which lucide does not contain.
 *
 * The box is scaled per axis, matching what `drawImage(img, x, y, size, size)` did
 * with a non-square viewBox: stretch to fill. Every lucide icon is square, so in
 * practice the scale is uniform and stroke width scales with it — on the canvas
 * because that is what a scaled context does, and in the recorder because
 * `stroke()` multiplies `lineWidth` by `uniformScale(matrix)`. Neither backend
 * needed a line of new code for that.
 */
export function drawVectorIcon(
  ctx: DrawingSurface,
  icon: VectorIcon,
  x: number,
  y: number,
  size: number,
  color: string,
): void {
  if (!(size > 0) || !icon.shapes.length) return;
  const sx = size / icon.width;
  const sy = size / icon.height;

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(sx, sy);
  ctx.translate(-icon.left, -icon.top);

  for (const shape of icon.shapes) {
    ctx.beginPath();
    for (const op of shape.ops) {
      switch (op.op) {
        case 'M':
          ctx.moveTo(op.x, op.y);
          break;
        case 'L':
          ctx.lineTo(op.x, op.y);
          break;
        case 'C':
          ctx.bezierCurveTo(op.x1, op.y1, op.x2, op.y2, op.x, op.y);
          break;
        case 'Q':
          ctx.quadraticCurveTo(op.x1, op.y1, op.x, op.y);
          break;
        case 'Z':
          ctx.closePath();
          break;
      }
    }
    if (shape.filled) {
      ctx.fillStyle = color;
      ctx.fill();
    }
    if (shape.stroked) {
      ctx.strokeStyle = color;
      ctx.lineWidth = shape.strokeWidth;
      ctx.lineCap = shape.lineCap;
      ctx.lineJoin = shape.lineJoin;
      ctx.stroke();
    }
  }

  ctx.restore();
}

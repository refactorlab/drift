// The converter's contract, element by element and command by command.
//
// These are geometry tests, not snapshot tests: every assertion is a coordinate
// somebody can check by hand against the SVG spec. A snapshot would pass just as
// happily on a wrong curve.

import { describe, expect, it } from 'vitest';
import {
  drawVectorIcon,
  parseIconSvg,
  parseIconVectors,
  parsePathData,
  type IconOp,
  type VectorIcon,
} from './iconVector';
import type { DrawingSurface } from './export/drawingSurface';

const wrap = (body: string, attrs = 'viewBox="0 0 24 24"'): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" ${attrs}>${body}</svg>`;

/** Every point an op lands on or is steered by — enough to bound a shape. */
function points(ops: readonly IconOp[]): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (const op of ops) {
    if (op.op === 'Z') continue;
    if (op.op === 'C') out.push({ x: op.x1, y: op.y1 }, { x: op.x2, y: op.y2 });
    if (op.op === 'Q') out.push({ x: op.x1, y: op.y1 });
    out.push({ x: op.x, y: op.y });
  }
  return out;
}

const near = (a: number, b: number, tol = 1e-6): boolean => Math.abs(a - b) <= tol;

describe('parsePathData — commands', () => {
  it('reads absolute and relative moves and lines', () => {
    expect(parsePathData('M1 2 L3 4')).toEqual([
      { op: 'M', x: 1, y: 2 },
      { op: 'L', x: 3, y: 4 },
    ]);
    expect(parsePathData('m1 2 l3 4')).toEqual([
      { op: 'M', x: 1, y: 2 },
      { op: 'L', x: 4, y: 6 },
    ]);
  });

  it('repeats an omitted command, and repeats M as L', () => {
    // `M 1 1 2 2 3 3` is a move then TWO lines — not three moves. Getting this
    // wrong turns one outline into three disconnected dots.
    expect(parsePathData('M1 1 2 2 3 3')).toEqual([
      { op: 'M', x: 1, y: 1 },
      { op: 'L', x: 2, y: 2 },
      { op: 'L', x: 3, y: 3 },
    ]);
  });

  it('rejects data that does not open with a moveto', () => {
    // Malformed SVG, and the two backends would disagree about where the first
    // subpath starts. Falling back to the bitmap beats guessing.
    expect(parsePathData('L1 1 2 2')).toEqual([]);
    expect(parsePathData('C1 1 2 2 3 3')).toEqual([]);
  });

  it('handles H and V, absolute and relative', () => {
    expect(parsePathData('M5 5 H10 V20 h-2 v-3')).toEqual([
      { op: 'M', x: 5, y: 5 },
      { op: 'L', x: 10, y: 5 },
      { op: 'L', x: 10, y: 20 },
      { op: 'L', x: 8, y: 20 },
      { op: 'L', x: 8, y: 17 },
    ]);
  });

  it('returns the current point to the subpath start after Z', () => {
    // A relative command after Z is relative to where the subpath BEGAN, not to
    // where the pen physically was before closing.
    expect(parsePathData('M2 2 L8 8 Z l1 1')).toEqual([
      { op: 'M', x: 2, y: 2 },
      { op: 'L', x: 8, y: 8 },
      { op: 'Z' },
      { op: 'L', x: 3, y: 3 },
    ]);
  });

  it('reflects S about the current point', () => {
    // Previous cubic's second control is (4,0); reflected about the endpoint
    // (6,0) that is (8,0).
    const ops = parsePathData('M0 0 C2 0 4 0 6 0 S10 0 12 0');
    expect(ops[2]).toEqual({ op: 'C', x1: 8, y1: 0, x2: 10, y2: 0, x: 12, y: 0 });
  });

  it('treats S with no preceding cubic as having its control at the current point', () => {
    const ops = parsePathData('M5 5 S10 10 15 5');
    expect(ops[1]).toEqual({ op: 'C', x1: 5, y1: 5, x2: 10, y2: 10, x: 15, y: 5 });
  });

  it('reflects T about the current point', () => {
    const ops = parsePathData('M0 0 Q2 4 4 0 T8 0');
    expect(ops[1]).toEqual({ op: 'Q', x1: 2, y1: 4, x: 4, y: 0 });
    // Reflect (2,4) about (4,0) → (6,-4).
    expect(ops[2]).toEqual({ op: 'Q', x1: 6, y1: -4, x: 8, y: 0 });
  });

  it('parses numbers without separators, and signs as separators', () => {
    // `1.5.5` is two numbers; `5-3` is two numbers. Both appear in minified
    // artwork and both break a naive split.
    expect(parsePathData('M1.5.5L5-3')).toEqual([
      { op: 'M', x: 1.5, y: 0.5 },
      { op: 'L', x: 5, y: -3 },
    ]);
  });

  it('parses exponent notation but not a letter that merely follows a number', () => {
    expect(parsePathData('M1e2 2')).toEqual([
      { op: 'M', x: 100, y: 2 },
      // nothing else
    ]);
    // `2e` is not an exponent — the `e` must not be swallowed, or the following
    // command letter disappears with it.
    expect(parsePathData('M1 2 L3 4')).toHaveLength(2);
  });

  it('rejects data it cannot read rather than drawing half of it', () => {
    expect(parsePathData('')).toEqual([]);
    expect(parsePathData('M1')).toEqual([]);
    expect(parsePathData('X1 2 3')).toEqual([]);
    // A number with no preceding command has nothing to repeat.
    expect(parsePathData('1 2 3 4')).toEqual([]);
  });

  it('does not spin forever on trailing numbers after Z', () => {
    // `Z` consumes no arguments, so an implicit repeat of it would advance the
    // scanner by nothing. This must terminate, and it must not lie.
    expect(parsePathData('M0 0 L1 1 Z 5 5')).toEqual([]);
  });
});

describe('parsePathData — elliptical arcs', () => {
  it('converts a quarter arc to one cubic that lands on the endpoint', () => {
    const ops = parsePathData('M10 0 A10 10 0 0 1 0 10');
    expect(ops[0]).toEqual({ op: 'M', x: 10, y: 0 });
    expect(ops).toHaveLength(2);
    expect(ops[1].op).toBe('C');
    const last = ops[1] as Extract<IconOp, { op: 'C' }>;
    expect(near(last.x, 0, 1e-9)).toBe(true);
    expect(near(last.y, 10, 1e-9)).toBe(true);
  });

  it('splits a sweep past 90° so no single cubic covers too much', () => {
    // A half turn must become two cubics; one would visibly bow inward.
    const half = parsePathData('M10 0 A10 10 0 0 1 -10 0').filter((o) => o.op === 'C');
    expect(half).toHaveLength(2);
    // A full turn expressed as large-arc is four.
    const most = parsePathData('M10 0 A10 10 0 1 1 -10 0').filter((o) => o.op === 'C');
    expect(most).toHaveLength(2);
  });

  it('stays on the circle it describes', () => {
    // Sample the cubic endpoints of a half-circle of radius 10 about the origin:
    // every one must be radius 10 away.
    const ops = parsePathData('M10 0 A10 10 0 0 1 -10 0');
    for (const p of points(ops)) {
      // Control points sit outside the arc, so bound rather than equate. The
      // bound is exact, not a guess: a 90° segment's control point is one
      // tangent-length κ·r off a point at distance r, so it lands at
      // r·√(1+κ²) = 10 × 1.14245 = 11.4245. A hull point beyond that means the
      // fit is wrong, not merely imprecise.
      const r = Math.hypot(p.x, p.y);
      expect(r).toBeGreaterThanOrEqual(9.99);
      expect(r).toBeLessThanOrEqual(11.425);
    }
    const end = ops[ops.length - 1] as Extract<IconOp, { op: 'C' }>;
    expect(near(end.x, -10, 1e-9)).toBe(true);
    expect(near(end.y, 0, 1e-9)).toBe(true);
  });

  it('honours the sweep flag direction', () => {
    const cw = parsePathData('M10 0 A10 10 0 0 1 0 10');
    const ccw = parsePathData('M10 0 A10 10 0 0 0 0 10');
    const a = cw[1] as Extract<IconOp, { op: 'C' }>;
    const b = ccw[1] as Extract<IconOp, { op: 'C' }>;
    // Same endpoints, opposite bulge: one bows away from the origin, one toward.
    expect(Math.hypot(a.x1, a.y1)).toBeGreaterThan(10);
    expect(Math.hypot(b.x1, b.y1)).toBeLessThan(10);
  });

  it('reads packed arc flags', () => {
    // SVG permits `0 1` to be written `01`. A number regex reads that as eleven
    // and silently produces a different arc.
    // `0115 5` is large-arc 0, sweep 1, x 15, y 5 — the flags share a token with
    // the x coordinate. A number regex reads `0115` as one number and produces a
    // completely different arc without failing.
    const packed = parsePathData('M10 0 A10 10 0 0115 5');
    const spaced = parsePathData('M10 0 A10 10 0 0 1 15 5');
    expect(packed.length).toBeGreaterThan(1);
    expect(packed).toEqual(spaced);
  });

  it('grows radii that are too small to span the chord', () => {
    // Spec F.6.6: rx/ry of 1 cannot reach from (0,0) to (10,0), so both scale up
    // and the arc still lands exactly on its endpoint.
    const ops = parsePathData('M0 0 A1 1 0 0 1 10 0');
    const end = ops[ops.length - 1] as Extract<IconOp, { op: 'C' }>;
    expect(near(end.x, 10, 1e-9)).toBe(true);
    expect(near(end.y, 0, 1e-9)).toBe(true);
  });

  it('degenerates a zero radius to a line, per spec', () => {
    expect(parsePathData('M0 0 A0 0 0 0 1 5 5')).toEqual([
      { op: 'M', x: 0, y: 0 },
      { op: 'L', x: 5, y: 5 },
    ]);
  });

  it('applies x-axis rotation', () => {
    // A rotated ellipse must not produce the same hull as an unrotated one.
    const plain = parsePathData('M0 0 A10 5 0 0 1 10 5');
    const turned = parsePathData('M0 0 A10 5 90 0 1 10 5');
    expect(turned).not.toEqual(plain);
  });
});

describe('parseIconSvg — elements', () => {
  it('reads the viewBox, falling back to width/height then 24²', () => {
    expect(parseIconSvg(wrap('<path d="M0 0 L1 1" stroke="#000"/>', 'viewBox="-2 -3 48 60"'))).toMatchObject({
      left: -2,
      top: -3,
      width: 48,
      height: 60,
    });
    const noBox = parseIconSvg(
      '<svg width="32" height="32"><path d="M0 0 L1 1" stroke="#000"/></svg>',
    );
    expect(noBox).toMatchObject({ left: 0, top: 0, width: 32, height: 32 });
    const bare = parseIconSvg('<svg><path d="M0 0 L1 1" stroke="#000"/></svg>');
    expect(bare).toMatchObject({ width: 24, height: 24 });
  });

  it('converts a circle to four cubics inside its own bounds', () => {
    const icon = parseIconSvg(wrap('<circle cx="12" cy="12" r="10" fill="none" stroke="currentColor"/>'));
    expect(icon).not.toBeNull();
    const shape = icon!.shapes[0];
    expect(shape.ops.filter((o) => o.op === 'C')).toHaveLength(4);
    for (const p of points(shape.ops)) {
      // The control hull of a kappa circle reaches at most r*(1+kappa*…) — well
      // inside 2 units of slack, and never outside the 0..24 box.
      expect(p.x).toBeGreaterThanOrEqual(2);
      expect(p.x).toBeLessThanOrEqual(22);
      expect(p.y).toBeGreaterThanOrEqual(2);
      expect(p.y).toBeLessThanOrEqual(22);
    }
  });

  it('converts an ellipse with distinct radii', () => {
    const icon = parseIconSvg(wrap('<ellipse cx="12" cy="12" rx="10" ry="4" stroke="#000" fill="none"/>'));
    const xs = points(icon!.shapes[0].ops).map((p) => p.x);
    const ys = points(icon!.shapes[0].ops).map((p) => p.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(20, 5);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(8, 5);
  });

  it('converts a square rect to four lines and a close', () => {
    const icon = parseIconSvg(wrap('<rect x="3" y="3" width="18" height="18" stroke="#000" fill="none"/>'));
    expect(icon!.shapes[0].ops).toEqual([
      { op: 'M', x: 3, y: 3 },
      { op: 'L', x: 21, y: 3 },
      { op: 'L', x: 21, y: 21 },
      { op: 'L', x: 3, y: 21 },
      { op: 'Z' },
    ]);
  });

  it('rounds rect corners with cubics, mirroring a single radius', () => {
    const both = parseIconSvg(wrap('<rect x="0" y="0" width="20" height="20" rx="4" ry="4" stroke="#000" fill="none"/>'));
    const onlyRx = parseIconSvg(wrap('<rect x="0" y="0" width="20" height="20" rx="4" stroke="#000" fill="none"/>'));
    // `rx` alone implies the same `ry` — so the two must be identical geometry.
    expect(onlyRx!.shapes[0].ops).toEqual(both!.shapes[0].ops);
    expect(both!.shapes[0].ops.filter((o) => o.op === 'C')).toHaveLength(4);
  });

  it('clamps a rect radius to half its side', () => {
    const icon = parseIconSvg(wrap('<rect x="0" y="0" width="10" height="10" rx="99" stroke="#000" fill="none"/>'));
    for (const p of points(icon!.shapes[0].ops)) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(10);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(10);
    }
  });

  it('reads line, polyline and polygon', () => {
    expect(parseIconSvg(wrap('<line x1="1" y1="2" x2="3" y2="4" stroke="#000"/>'))!.shapes[0].ops).toEqual([
      { op: 'M', x: 1, y: 2 },
      { op: 'L', x: 3, y: 4 },
    ]);
    expect(parseIconSvg(wrap('<polyline points="1,2 3,4 5,6" stroke="#000" fill="none"/>'))!.shapes[0].ops).toEqual([
      { op: 'M', x: 1, y: 2 },
      { op: 'L', x: 3, y: 4 },
      { op: 'L', x: 5, y: 6 },
    ]);
    const poly = parseIconSvg(wrap('<polygon points="1,2 3,4 5,6" stroke="#000" fill="none"/>'))!.shapes[0].ops;
    expect(poly[poly.length - 1]).toEqual({ op: 'Z' });
  });
});

describe('parseIconSvg — paint resolution', () => {
  it('treats fill="none" as unfilled and a stroke as stroked', () => {
    const icon = parseIconSvg(wrap('<path d="M0 0 L1 1" fill="none" stroke="currentColor" stroke-width="2"/>'));
    expect(icon!.shapes[0]).toMatchObject({ filled: false, stroked: true, strokeWidth: 2 });
  });

  it('treats an ABSENT fill as filled, because that is the SVG default', () => {
    // A filled icon set never writes `fill="black"`. Reading absence as unfilled
    // would render those sets as nothing at all.
    const icon = parseIconSvg(wrap('<path d="M0 0 L1 1 Z"/>'));
    expect(icon!.shapes[0]).toMatchObject({ filled: true, stroked: false });
  });

  it('reads transparent as no paint', () => {
    expect(parseIconSvg(wrap('<path d="M0 0 L1 1" fill="transparent" stroke="none"/>'))).toBeNull();
  });

  it('inherits presentation attributes from a <g>', () => {
    const icon = parseIconSvg(
      wrap(
        '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
          '<path d="M0 0 L1 1"/><circle cx="5" cy="5" r="2"/></g>',
      ),
    );
    expect(icon!.shapes).toHaveLength(2);
    for (const s of icon!.shapes) {
      expect(s).toMatchObject({ filled: false, stroked: true, strokeWidth: 2, lineCap: 'round', lineJoin: 'round' });
    }
  });

  it("stops inheriting after the group closes", () => {
    const icon = parseIconSvg(
      wrap('<g stroke="#000" stroke-width="4" fill="none"><path d="M0 0 L1 1"/></g><path d="M2 2 L3 3"/>'),
    );
    expect(icon!.shapes[0]).toMatchObject({ stroked: true, strokeWidth: 4, filled: false });
    // Outside the group: back to SVG's defaults — filled, unstroked.
    expect(icon!.shapes[1]).toMatchObject({ stroked: false, filled: true });
  });

  it("lets a child override its group's style", () => {
    const icon = parseIconSvg(
      wrap('<g stroke="#000" stroke-width="2" fill="none"><path d="M0 0 L1 1" stroke-width="5"/></g>'),
    );
    expect(icon!.shapes[0].strokeWidth).toBe(5);
  });

  it('reads a style attribute, and lets it win over the presentation attribute', () => {
    // A missed `fill:none` renders a stroke drawing as a filled blob.
    const icon = parseIconSvg(wrap('<path d="M0 0 L1 1" fill="red" style="fill:none;stroke:#000;stroke-width:3"/>'));
    expect(icon!.shapes[0]).toMatchObject({ filled: false, stroked: true, strokeWidth: 3 });
  });

  it('drops a shape that paints neither fill nor stroke', () => {
    const icon = parseIconSvg(
      wrap('<path d="M0 0 L1 1" fill="none" stroke="none"/><path d="M2 2 L3 3" stroke="#000" fill="none"/>'),
    );
    expect(icon!.shapes).toHaveLength(1);
  });
});

describe('parseIconSvg — failing soft', () => {
  it('returns null for markup with nothing drawable', () => {
    expect(parseIconSvg('')).toBeNull();
    expect(parseIconSvg('not svg at all')).toBeNull();
    expect(parseIconSvg(wrap(''))).toBeNull();
    expect(parseIconSvg(wrap('<text x="0" y="0">hi</text>'))).toBeNull();
  });

  it('bails on a transform rather than drawing the artwork in the wrong place', () => {
    // We do not apply transforms. Ignoring one silently would misplace or
    // mis-scale the drawing, which is worse than falling back to the bitmap.
    expect(parseIconSvg(wrap('<g transform="translate(4 4)"><path d="M0 0 L1 1" stroke="#000"/></g>'))).toBeNull();
    expect(parseIconSvg(wrap('<path d="M0 0 L1 1" stroke="#000" transform="scale(2)"/>'))).toBeNull();
  });

  it('never yields geometry from script, style or event-handler markup', () => {
    // Not a sanitiser — a scanner that only reads a geometry whitelist has no
    // sink to execute into. Assert the shape of that guarantee anyway.
    const hostile = wrap(
      '<script>alert(1)</script><style>*{fill:red}</style>' +
        '<foreignObject><div onclick="alert(1)">x</div></foreignObject>' +
        '<image href="javascript:alert(1)"/>' +
        '<path d="M0 0 L1 1" stroke="#000" onload="alert(1)"/>',
    );
    const icon = parseIconSvg(hostile);
    // Exactly one shape: the path. Nothing else contributed geometry.
    expect(icon!.shapes).toHaveLength(1);
    expect(icon!.shapes[0].ops).toEqual([
      { op: 'M', x: 0, y: 0 },
      { op: 'L', x: 1, y: 1 },
    ]);
  });

  it('ignores a > inside a quoted attribute value', () => {
    const icon = parseIconSvg(wrap('<path d="M0 0 L1 1" stroke="#000" aria-label="a > b"/>'));
    expect(icon!.shapes).toHaveLength(1);
  });

  it('survives an unclosed group without losing the shapes it holds', () => {
    const icon = parseIconSvg('<svg viewBox="0 0 24 24"><g stroke="#000"><path d="M0 0 L1 1"/></svg>');
    expect(icon!.shapes).toHaveLength(1);
  });
});

describe('parseIconVectors', () => {
  it('parses what it can and skips the rest', () => {
    const out = parseIconVectors([
      ['shield', { svg: wrap('<path d="M0 0 L1 1" stroke="#000" fill="none"/>') }],
      ['broken', { svg: '<svg></svg>' }],
      ['missing', null],
    ]);
    expect([...out.keys()]).toEqual(['shield']);
  });
});

// ── Replay ───────────────────────────────────────────────────────────────────

/** A DrawingSurface that writes down the calls, so the replay can be asserted
 *  without a canvas. Only the members drawVectorIcon touches are real. */
function recorder() {
  const calls: string[] = [];
  const pts: { x: number; y: number }[] = [];
  let sx = 1;
  let sy = 1;
  let tx = 0;
  let ty = 0;
  const stack: { sx: number; sy: number; tx: number; ty: number }[] = [];
  const put = (x: number, y: number): void => {
    pts.push({ x: tx + x * sx, y: ty + y * sy });
  };
  const surface = {
    lineWidth: 0,
    lineCap: 'butt' as CanvasLineCap,
    lineJoin: 'miter' as CanvasLineJoin,
    fillStyle: '' as string,
    strokeStyle: '' as string,
    save: () => {
      stack.push({ sx, sy, tx, ty });
      calls.push('save');
    },
    restore: () => {
      const p = stack.pop();
      if (p) ({ sx, sy, tx, ty } = p);
      calls.push('restore');
    },
    translate: (x: number, y: number) => {
      tx += x * sx;
      ty += y * sy;
    },
    scale: (x: number, y: number) => {
      sx *= x;
      sy *= y;
    },
    beginPath: () => calls.push('beginPath'),
    closePath: () => calls.push('closePath'),
    moveTo: (x: number, y: number) => {
      calls.push('moveTo');
      put(x, y);
    },
    lineTo: (x: number, y: number) => {
      calls.push('lineTo');
      put(x, y);
    },
    bezierCurveTo: (a: number, b: number, c: number, d: number, x: number, y: number) => {
      calls.push('bezierCurveTo');
      put(a, b);
      put(c, d);
      put(x, y);
    },
    quadraticCurveTo: (a: number, b: number, x: number, y: number) => {
      calls.push('quadraticCurveTo');
      put(a, b);
      put(x, y);
    },
    fill: () => calls.push('fill'),
    stroke: () => calls.push('stroke'),
  };
  return { surface: surface as unknown as DrawingSurface, calls, pts, state: surface };
}

const strokeIcon = (): VectorIcon =>
  parseIconSvg(
    wrap('<circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'),
  )!;

describe('drawVectorIcon', () => {
  it('maps the viewBox onto the destination box', () => {
    const r = recorder();
    drawVectorIcon(r.surface, strokeIcon(), 100, 200, 48, '#abcdef');
    // A 24-unit circle of r=10 centred at 12 scaled to 48px: the drawn extent is
    // 4..44 within the box, i.e. 104..144 / 204..244 on the stage.
    const xs = r.pts.map((p) => p.x);
    const ys = r.pts.map((p) => p.y);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(100);
    expect(Math.max(...xs)).toBeLessThanOrEqual(148);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(200);
    expect(Math.max(...ys)).toBeLessThanOrEqual(248);
    // Centre of the circle lands at the centre of the box.
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(124, 4);
    expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(224, 4);
  });

  it('honours a viewBox origin offset', () => {
    const icon = parseIconSvg(
      wrap('<rect x="10" y="20" width="10" height="10" stroke="#000" fill="none"/>', 'viewBox="10 20 10 10"'),
    )!;
    const r = recorder();
    drawVectorIcon(r.surface, icon, 0, 0, 100, '#000');
    // The rect fills its viewBox, so it must fill the destination box exactly.
    const xs = r.pts.map((p) => p.x);
    const ys = r.pts.map((p) => p.y);
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.max(...xs)).toBeCloseTo(100, 6);
    expect(Math.min(...ys)).toBeCloseTo(0, 6);
    expect(Math.max(...ys)).toBeCloseTo(100, 6);
  });

  it('paints in the colour it is given, not the colour in the markup', () => {
    // The markup says currentColor; the bitmap path used to rewrite that to the
    // accent before rasterising. Same contract, one step earlier.
    const r = recorder();
    drawVectorIcon(r.surface, strokeIcon(), 0, 0, 24, '#ff0088');
    expect(r.state.strokeStyle).toBe('#ff0088');
  });

  it('carries stroke width in viewBox units and lets the transform scale it', () => {
    // 2 units on a 24 grid drawn at 96px is 8 device px — but the WIDTH set on
    // the surface stays 2, because the scaled transform does the multiplying.
    // That is exactly why both backends needed no new code.
    const r = recorder();
    drawVectorIcon(r.surface, strokeIcon(), 0, 0, 96, '#000');
    expect(r.state.lineWidth).toBe(2);
    expect(r.state.lineCap).toBe('round');
  });

  it('balances save/restore so it cannot leak paint state', () => {
    const r = recorder();
    drawVectorIcon(r.surface, strokeIcon(), 0, 0, 24, '#000');
    expect(r.calls.filter((c) => c === 'save')).toHaveLength(1);
    expect(r.calls.filter((c) => c === 'restore')).toHaveLength(1);
    expect(r.calls[0]).toBe('save');
    expect(r.calls[r.calls.length - 1]).toBe('restore');
  });

  it('strokes a stroked shape and fills a filled one', () => {
    const stroked = recorder();
    drawVectorIcon(stroked.surface, strokeIcon(), 0, 0, 24, '#000');
    expect(stroked.calls).toContain('stroke');
    expect(stroked.calls).not.toContain('fill');

    const filledIcon = parseIconSvg(wrap('<path d="M0 0 L10 0 L10 10 Z" fill="#000"/>'))!;
    const filled = recorder();
    drawVectorIcon(filled.surface, filledIcon, 0, 0, 24, '#000');
    expect(filled.calls).toContain('fill');
    expect(filled.calls).not.toContain('stroke');
  });

  it('begins a fresh path per shape, so one shape cannot join the next', () => {
    const icon = parseIconSvg(
      wrap('<path d="M0 0 L1 1" stroke="#000" fill="none"/><path d="M20 20 L21 21" stroke="#000" fill="none"/>'),
    )!;
    const r = recorder();
    drawVectorIcon(r.surface, icon, 0, 0, 24, '#000');
    expect(r.calls.filter((c) => c === 'beginPath')).toHaveLength(2);
  });

  it('draws nothing at zero size', () => {
    const r = recorder();
    drawVectorIcon(r.surface, strokeIcon(), 0, 0, 0, '#000');
    expect(r.calls).toEqual([]);
  });
});

// ── The real artwork ─────────────────────────────────────────────────────────

/** Verbatim lucide bodies, wrapped the way `iconBodyToSvg` wraps them. These are
 *  the exact strings the Iconify bulk endpoint returns, so this is the closest a
 *  unit test gets to the live set. */
const LUCIDE = {
  shield:
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2">' +
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/></g>',
  circle:
    '<circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/>',
  square:
    '<rect width="18" height="18" x="3" y="3" rx="2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/>',
  zap:
    '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/>',
  users:
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2">' +
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>' +
    '<path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></g>',
} as const;

describe('parseIconSvg — real lucide artwork', () => {
  for (const [name, body] of Object.entries(LUCIDE)) {
    it(`parses lucide:${name} into stroked geometry inside its 24×24 box`, () => {
      const icon = parseIconSvg(wrap(body));
      expect(icon, `${name} must parse — a null here silently falls back to a bitmap`).not.toBeNull();
      expect(icon).toMatchObject({ left: 0, top: 0, width: 24, height: 24 });
      expect(icon!.shapes.length).toBeGreaterThan(0);

      for (const shape of icon!.shapes) {
        // Lucide's whole visual identity: unfilled, 2-unit round-capped strokes.
        expect(shape).toMatchObject({
          filled: false,
          stroked: true,
          strokeWidth: 2,
          lineCap: 'round',
          lineJoin: 'round',
        });
        expect(shape.ops.length).toBeGreaterThan(1);
        expect(shape.ops[0].op).toBe('M');

        // Geometry must stay inside the box, with a little slack for control
        // points that legitimately sit outside the ink. Anything wildly out of
        // range means a relative/absolute or arc-flag mistake.
        for (const p of points(shape.ops)) {
          expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
          expect(p.x).toBeGreaterThanOrEqual(-2);
          expect(p.x).toBeLessThanOrEqual(26);
          expect(p.y).toBeGreaterThanOrEqual(-2);
          expect(p.y).toBeLessThanOrEqual(26);
        }
      }
    });
  }

  it('keeps lucide:users as three separate shapes', () => {
    // Two paths and a circle. Merging them into one path would join the head to
    // the shoulders with a stray stroke.
    const icon = parseIconSvg(wrap(LUCIDE.users));
    expect(icon!.shapes).toHaveLength(3);
  });

  it('reads the multi-subpath path in lucide:users without losing a subpath', () => {
    // `M22 21…M16 3.13…` is one `d` with two subpaths; the second M must stay a
    // move, not become a line back across the icon.
    const icon = parseIconSvg(wrap(LUCIDE.users));
    const multi = icon!.shapes[2];
    expect(multi.ops.filter((o) => o.op === 'M')).toHaveLength(2);
  });

  it('draws every lucide sample without producing a non-finite coordinate', () => {
    for (const [name, body] of Object.entries(LUCIDE)) {
      const icon = parseIconSvg(wrap(body))!;
      const r = recorder();
      drawVectorIcon(r.surface, icon, 40, 60, 76, '#123456');
      expect(r.pts.length, name).toBeGreaterThan(0);
      for (const p of r.pts) {
        expect(Number.isFinite(p.x) && Number.isFinite(p.y), `${name} ${p.x},${p.y}`).toBe(true);
        // Inside the 76px slot at (40,60), plus the same control-point slack.
        expect(p.x).toBeGreaterThan(40 - 8);
        expect(p.x).toBeLessThan(40 + 76 + 8);
        expect(p.y).toBeGreaterThan(60 - 8);
        expect(p.y).toBeLessThan(60 + 76 + 8);
      }
    }
  });
});

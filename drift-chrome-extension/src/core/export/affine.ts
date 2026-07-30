// The 2D affine transform the recorder maintains in place of the canvas's own.
//
// A canvas keeps a current transformation matrix and applies it to every
// coordinate you hand it. A recorder has to do the same arithmetic itself,
// because it stores geometry — and geometry recorded in the wrong space lands in
// the wrong place on the page.
//
// Full 6-value affine rather than the translate+scale pair the renderer actually
// uses today: the extra four multiplies cost nothing, and it means a transition
// that starts calling `rotate` tomorrow records correctly instead of silently
// painting askew.

/** Column-major 2×3 affine, matching the canvas `setTransform(a,b,c,d,e,f)` order. */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const IDENTITY: Affine = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** `outer ∘ inner` — apply `inner` first, then `outer`, as canvas nesting does. */
export function multiply(outer: Affine, inner: Affine): Affine {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    e: outer.a * inner.e + outer.c * inner.f + outer.e,
    f: outer.b * inner.e + outer.d * inner.f + outer.f,
  };
}

export function translated(m: Affine, x: number, y: number): Affine {
  return multiply(m, { a: 1, b: 0, c: 0, d: 1, e: x, f: y });
}

export function scaled(m: Affine, x: number, y: number): Affine {
  return multiply(m, { a: x, b: 0, c: 0, d: y, e: 0, f: 0 });
}

export interface Point {
  x: number;
  y: number;
}

export function apply(m: Affine, x: number, y: number): Point {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

/**
 * The uniform scale factor this matrix represents, for scaling lengths that have
 * no direction — a font size, a stroke width.
 *
 * `sqrt(|det|)` is the geometric mean of the two axis scales, which is the right
 * answer for a uniform scale (every scale the renderer applies is uniform) and a
 * reasonable compromise for a non-uniform one, where a single number cannot be
 * correct in both axes anyway.
 */
export function uniformScale(m: Affine): number {
  const determinant = Math.abs(m.a * m.d - m.b * m.c);
  return Math.sqrt(determinant) || 1;
}

/** True when the matrix only translates and scales — no rotation or skew. */
export function isAxisAligned(m: Affine): boolean {
  return Math.abs(m.b) < 1e-9 && Math.abs(m.c) < 1e-9;
}

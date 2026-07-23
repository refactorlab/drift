// Colour effects — a gradient wash the user lays over the deck, with a DIRECTION
// and optional MOTION. The pure, DOM-free half.
//
// This is a fourth pickable axis alongside style / layout / colours: "None" (the
// style's own backdrop shows through) plus a small catalogue of directional
// gradients, two of which drift over time. It composes ON TOP of whatever the
// visual style already paints, so it reads as an effect the user added rather
// than a different template.
//
// Everything here is geometry and is unit-tested without a canvas:
//   • effectAngle   — the gradient's angle at a given time (this is where the
//                     ANIMATION lives, and where determinism is guaranteed).
//   • gradientLine  — angle → the two endpoints a linear gradient runs between.
// The actual createLinearGradient / createConicGradient call is in slideRender.
//
// DETERMINISM IS NON-NEGOTIABLE. Animation is a pure function of `time`, never
// Date.now()/rAF — the video exporter renders each frame for a specific
// timestamp and MUST get identical pixels for that timestamp on every pass, and
// every snapshot test depends on the same property. An animated effect that
// looked at the wall clock would boil the export and flake the tests.

export type GradientDirection = 'diagonal' | 'horizontal' | 'vertical' | 'radial' | 'conic';

export interface ColorEffect {
  id: string;
  /** Shown in the picker. */
  name: string;
  direction: GradientDirection;
  /** Does the gradient move? */
  animate: boolean;
  /** Turns per MINUTE when animate is true (a full rotation / cycle). Small on
   *  purpose — a fast-spinning background is a distraction, not an effect. */
  speed: number;
  /** 0–1 opacity of the accent wash over the base backdrop. */
  intensity: number;
}

/** `none` is first and real: it means "no overlay", so the style's own backdrop
 *  is untouched. Everything after it is opt-in. */
export const COLOR_EFFECTS: ColorEffect[] = [
  { id: 'none', name: 'None', direction: 'diagonal', animate: false, speed: 0, intensity: 0 },
  { id: 'diagonal', name: 'Diagonal', direction: 'diagonal', animate: false, speed: 0, intensity: 0.28 },
  { id: 'horizontal', name: 'Horizontal', direction: 'horizontal', animate: false, speed: 0, intensity: 0.28 },
  { id: 'vertical', name: 'Vertical', direction: 'vertical', animate: false, speed: 0, intensity: 0.28 },
  { id: 'spotlight', name: 'Spotlight', direction: 'radial', animate: false, speed: 0, intensity: 0.35 },
  { id: 'sweep', name: 'Sweep', direction: 'conic', animate: false, speed: 0, intensity: 0.3 },
  { id: 'drift', name: 'Drift', direction: 'diagonal', animate: true, speed: 3, intensity: 0.3 },
  { id: 'aurora', name: 'Aurora', direction: 'conic', animate: true, speed: 2, intensity: 0.34 },
];

export const DEFAULT_COLOR_EFFECT_ID = 'none';

export function getColorEffect(id: string | undefined): ColorEffect {
  return COLOR_EFFECTS.find((e) => e.id === id) ?? COLOR_EFFECTS[0];
}

/** Base angle (degrees, 0 = left→right, growing clockwise) for a direction. */
const BASE_ANGLE: Record<GradientDirection, number> = {
  horizontal: 0,
  diagonal: 45,
  vertical: 90,
  radial: 0, // unused — radial is centre-out
  conic: 0, // the START angle of the sweep
};

/**
 * The effect's angle in degrees at `time` seconds.
 *
 * Static effects return their fixed base angle. Animated effects add
 * `speed` turns per minute, so the motion is a pure, continuous function of
 * time — the same timestamp always yields the same angle, which is exactly what
 * keeps the exported video from shimmering.
 */
export function effectAngle(effect: ColorEffect, time: number): number {
  const base = BASE_ANGLE[effect.direction];
  if (!effect.animate || effect.speed <= 0) return base;
  const turnsPerSecond = effect.speed / 60;
  return base + turnsPerSecond * Math.max(0, time) * 360;
}

/**
 * The gradient SHAPE actually drawn, which is not quite the same as the
 * {@link GradientDirection}: `conic` degrades to `linear` where the canvas
 * lacks `createConicGradient`, and the stop layout differs per shape. The
 * renderer resolves the direction to one of these before asking for stops.
 */
export type WashMode = 'linear' | 'radial' | 'conic';

/** One colour stop for the wash: a source colour (`hex`, still opaque) and the
 *  `alpha` to paint it at. The renderer turns this into `addColorStop`. Keeping
 *  the hex + alpha separate (rather than a pre-mixed rgba) lets the geometry
 *  stay DOM-free while the hex→rgba parsing lives with the canvas. */
export interface WashStop {
  offset: number;
  hex: string;
  alpha: number;
}

/**
 * Colour stops for the accent wash — the heart of the multi-accent feature.
 *
 * `accents` is the resolved palette, primary first (1–3 entries). With a SINGLE
 * accent this reproduces the original one-colour wash byte-for-byte, so every
 * deck built before extra accents existed renders identically:
 *   • linear  — accent → transparent-accent
 *   • radial  — accent → transparent-BACKGROUND (the background hue at the rim is
 *               what the old radial faded to; keeping it preserves the mix)
 *   • conic   — accent → clear → accent (the light-travelling sweep)
 *
 * With two or three accents the wash blends BETWEEN them: they spread evenly
 * across the gradient, then linear/radial fade out at the far edge while conic
 * loops back to the first accent for a seamless rotation. Empty `accents`
 * yields no stops (the caller skips painting).
 */
export function washStops(
  mode: WashMode,
  accents: string[],
  background: string,
  intensity: number,
): WashStop[] {
  const palette = accents.filter((c): c is string => !!c);
  if (palette.length === 0 || intensity <= 0) return [];
  const n = palette.length;

  if (mode === 'conic') {
    // A loop: the last stop must equal the first so the seam is invisible while
    // it rotates. One accent keeps the original accent→clear→accent sweep.
    if (n === 1) {
      return [
        { offset: 0, hex: palette[0], alpha: intensity },
        { offset: 0.5, hex: palette[0], alpha: 0 },
        { offset: 1, hex: palette[0], alpha: intensity },
      ];
    }
    const stops = palette.map((hex, i) => ({ offset: i / n, hex, alpha: intensity }));
    stops.push({ offset: 1, hex: palette[0], alpha: intensity });
    return stops;
  }

  // linear + radial: accents spread across [0, (n-1)/n], then fade to nothing at
  // the far edge. n === 1 collapses to a single accent stop at 0 — exactly the
  // original two-stop wash. Radial fades to the background hue (as it always
  // has); linear fades to the trailing accent so the wash dissolves into itself.
  const fadeHex = mode === 'radial' ? background : palette[n - 1];
  const stops = palette.map((hex, i) => ({ offset: n === 1 ? 0 : i / n, hex, alpha: intensity }));
  stops.push({ offset: 1, hex: fadeHex, alpha: 0 });
  return stops;
}

/** Endpoints of a linear gradient running through the stage centre at `angleDeg`,
 *  reaching the stage edges. Pure — the renderer feeds these to
 *  createLinearGradient. Length is clamped to the stage so the colour stops land
 *  where expected regardless of angle. */
export function gradientLine(
  angleDeg: number,
  w: number,
  h: number,
): { x0: number; y0: number; x1: number; y1: number } {
  const rad = (angleDeg * Math.PI) / 180;
  const cx = w / 2;
  const cy = h / 2;
  // Half-diagonal so the line always spans the whole stage at any angle.
  const half = Math.hypot(w, h) / 2;
  const dx = Math.cos(rad) * half;
  const dy = Math.sin(rad) * half;
  return { x0: cx - dx, y0: cy - dy, x1: cx + dx, y1: cy + dy };
}

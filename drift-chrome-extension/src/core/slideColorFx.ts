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

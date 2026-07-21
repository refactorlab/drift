// THE renderer. One canvas drawing function, driven by a TIMESTAMP.
//
// WHY ONE FUNCTION: the obvious design is a React component for the on-screen
// preview and a separate canvas routine for the video encoder. That guarantees
// the two drift — a layout tweak lands in the preview, ships to the export a
// week later, and "what I saw is not what I got" becomes a permanent class of
// bug. Here the preview is a <canvas> ticked by requestAnimationFrame and the
// exporter is the same canvas ticked by the audio clock. Both call `renderFrame`.
// Preview and export are identical BY CONSTRUCTION, not by discipline.
//
// WHY TIME AND NOT A FRAME INDEX: the deck's timings come from real measured
// audio (slideTiming), and the exporter's clock is the <audio> element's
// currentTime. Taking seconds means the renderer is correct under scrubbing,
// pausing, a dropped frame, and a non-30fps display, none of which a frame
// counter survives.
//
// Everything here is deterministic: renderFrame(t) draws the same pixels every
// time. That is what makes the export reproducible and the preview scrubbable.
// The pure helpers (spring, activeSlideAt, wrapLines) are unit-tested; the
// drawing itself is verified by eye in the preview.

import type { Slide, TransitionType } from './presentation';
import type { DeckTheme } from './slideTheme';
import { resolveSlideStyle } from './slideTheme';
import { formatTimecode, type SectionTiming } from './slideTiming';
import { CUE_HEADLINE, CUE_RULE, CUE_TITLE, cueBullet, cueLink, type SlideCues } from './slideChoreography';
import { getVisualStyle, type VisualStyle } from './slideStyles';
import { getColorEffect, effectAngle, gradientLine, type ColorEffect } from './slideColorFx';

/** 720p — the standard the canvas, the preview, and the MP4 all agree on. */
export const STAGE_WIDTH = 1280;
export const STAGE_HEIGHT = 720;
export const FPS = 30;

/** A slide with its place on the audio timeline — what the renderer consumes.
 *
 *  `cues` is OPTIONAL, and that is deliberate: every layout falls back to the
 *  frame stagger when a cue is missing, so a deck built before choreography
 *  existed (or one hand-authored in a test) still renders exactly as it did. */
export type TimedSlide = Slide & Omit<SectionTiming, 'sectionIndex'> & { cues?: SlideCues };

/** Everything the renderer needs beyond the deck itself. */
export interface RenderAssets {
  theme: DeckTheme;
  /** keyword → rasterised, tinted icon. Missing keys simply draw no icon. */
  icons: Map<string, HTMLImageElement>;
  /** Pre-decoded logo bitmap, or null when the logo is text-only/unset. */
  logo: HTMLImageElement | null;
  /** Pre-decoded background image, or null. Drawn cover-fit behind every slide
   *  under a scrim (theme.backgroundImageScrim) so text stays readable. Decoded
   *  off the render path in useRenderAssets, like the logo. */
  background?: HTMLImageElement | null;
}

// ── Pure timing/easing helpers ───────────────────────────────────────────────

/**
 * Damped-harmonic-oscillator spring easing — the closed-form solution, evaluated
 * at `frame` (30fps). Under- or critically damped depending on the config. Used
 * for entrances, so it starts at `from` and settles at `to`.
 *
 * NOTE ON "REMOTION": Remotion is NOT a dependency here and none of its code is
 * used. This is the same standard spring model its `spring()` helper implements
 * (and framer-motion, and iOS UIKit) — a mass on a spring with damping. It is
 * ~20 lines of physics, so vendoring a React video framework to get it would be
 * absurd. The earlier comment said "Remotion-style", which read as though we
 * depended on it; we don't, and this note exists so nobody goes looking.
 */
export function spring(opts: {
  frame: number;
  from?: number;
  to?: number;
  stiffness?: number;
  damping?: number;
  mass?: number;
}): number {
  const { frame, from = 0, to = 1, stiffness = 100, damping = 14, mass = 0.6 } = opts;
  if (frame <= 0) return from;

  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const t = frame / FPS;
  const delta = to - from;

  let value: number;
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const envelope = Math.exp(-zeta * w0 * t);
    value = to - envelope * (delta * Math.cos(wd * t) + ((zeta * w0 * delta) / wd) * Math.sin(wd * t));
  } else {
    value = to - delta * Math.exp(-w0 * t) * (1 + w0 * t);
  }
  return Number.isFinite(value) ? value : to;
}

/**
 * Index of the slide live at `time`, or -1 for an empty deck. Slides are
 * gapless and monotonic (slideTiming guarantees it), so the last slide whose
 * start is <= time wins; past the end we hold the final slide rather than
 * flashing to black.
 */
export function activeSlideAt(slides: Pick<TimedSlide, 'start' | 'end'>[], time: number): number {
  if (!slides.length) return -1;
  let idx = 0;
  for (let i = 0; i < slides.length; i++) {
    if (time >= slides[i].start) idx = i;
    else break;
  }
  return idx;
}

/** Word-wrap `text` to `maxWidth` using an injected measurer (so this is pure
 *  and testable without a canvas). Never drops a word — an unbreakably long word
 *  gets its own overflowing line rather than vanishing. */
export function wrapLines(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines: string[] = [];
  let line = words[0];
  for (let i = 1; i < words.length; i++) {
    const candidate = `${line} ${words[i]}`;
    if (measure(candidate) <= maxWidth) line = candidate;
    else {
      lines.push(line);
      line = words[i];
    }
  }
  lines.push(line);
  return lines;
}

/**
 * Apply a transition's transform to the context. Returns the alpha to use.
 *
 * Canvas2D has an affine matrix and no perspective, so nothing here can be a
 * true 3D rotation. Every "paper" transition below is therefore an honest fake:
 * a horizontal squash reads as a turn because the eye takes foreshortening as
 * the cue, and pairing the squash with a shading gradient (`page-turn`) sells
 * the fold that the matrix can't express. The alternative — a WebGL pass just
 * for slide transitions — would mean a second renderer to keep in sync with
 * this one, for an effect measured in a few hundred milliseconds.
 *
 * Transitions that need to PAINT (a shadow, a mask) rather than only transform
 * return their work through `overlay`, which the caller draws after the slide.
 */
function applyTransition(
  ctx: CanvasRenderingContext2D,
  transition: TransitionType,
  p: number,
): { alpha: number; overlay?: (ctx: CanvasRenderingContext2D) => void } {
  const cx = STAGE_WIDTH / 2;
  const cy = STAGE_HEIGHT / 2;
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

  switch (transition) {
    case 'slide-left':
      ctx.translate((1 - p) * STAGE_WIDTH, 0);
      return { alpha: 1 };

    case 'slide-up':
      ctx.translate(0, (1 - p) * STAGE_HEIGHT);
      return { alpha: 1 };

    case 'push-left':
      // Like slide-left but eased shorter and paired with a fade, so it reads as
      // the new slide SHOVING the old one rather than gliding over it.
      ctx.translate((1 - p) * STAGE_WIDTH * 0.35, 0);
      return { alpha: clamp01(p * 1.4) };

    case 'zoom-in': {
      const s = 0.6 + p * 0.4;
      ctx.translate(cx, cy);
      ctx.scale(s, s);
      ctx.translate(-cx, -cy);
      return { alpha: Math.min(1, p * 1.5) };
    }

    case 'fade-zoom': {
      const s = 0.96 + p * 0.04;
      ctx.translate(cx, cy);
      ctx.scale(s, s);
      ctx.translate(-cx, -cy);
      return { alpha: clamp01(p) };
    }

    case 'rotate-flip': {
      ctx.translate(cx, cy);
      ctx.scale(Math.max(0.02, p), 1);
      ctx.translate(-cx, -cy);
      return { alpha: 1 };
    }

    case 'card-flip': {
      // Squash through zero like rotate-flip, but only over the FIRST half of
      // the entrance, so the slide spends the rest of its time at rest. A flip
      // that eases all the way to the end reads as a wobble.
      const t = Math.min(1, p * 2);
      ctx.translate(cx, cy);
      ctx.scale(Math.max(0.02, t), 1);
      ctx.translate(-cx, -cy);
      return { alpha: clamp01(t * 1.6) };
    }

    case 'page-turn': {
      // Hinged at the LEFT edge, not the centre — that is what separates a page
      // turning from a card spinning. The shading gradient rides the leading
      // edge so the "paper" appears to curve away from the light.
      const t = clamp01(p);
      ctx.translate(0, cy);
      ctx.scale(Math.max(0.02, t), 1);
      ctx.translate(0, -cy);
      return {
        alpha: 1,
        overlay: (c) => {
          if (t >= 0.995) return;
          // Drawn in stage space AFTER the slide, so it shades the turned page
          // rather than being squashed along with it.
          const edge = STAGE_WIDTH * t;
          const g = c.createLinearGradient(Math.max(0, edge - 220), 0, edge, 0);
          g.addColorStop(0, 'rgba(0,0,0,0)');
          g.addColorStop(1, `rgba(0,0,0,${0.32 * (1 - t)})`);
          c.fillStyle = g;
          c.fillRect(0, 0, edge, STAGE_HEIGHT);
        },
      };
    }

    case 'fold-down': {
      // Vertical counterpart of page-turn, hinged at the top.
      const t = clamp01(p);
      ctx.translate(cx, 0);
      ctx.scale(1, Math.max(0.02, t));
      ctx.translate(-cx, 0);
      return { alpha: 1 };
    }

    case 'wipe-right': {
      // A reveal, so the slide must NOT move — clip instead of transform.
      const t = clamp01(p);
      ctx.beginPath();
      ctx.rect(0, 0, STAGE_WIDTH * t, STAGE_HEIGHT);
      ctx.clip();
      return { alpha: 1 };
    }

    case 'iris': {
      // Circular reveal from the centre. The radius has to reach the CORNER, not
      // the edge, or the last few frames leave the corners unpainted.
      const t = clamp01(p);
      const max = Math.hypot(cx, cy);
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1, max * t), 0, Math.PI * 2);
      ctx.clip();
      return { alpha: 1 };
    }

    case 'blinds': {
      // Horizontal slats opening together. One path with N rects, so it is a
      // single clip rather than N draws of the slide.
      const t = clamp01(p);
      const slats = 8;
      const h = STAGE_HEIGHT / slats;
      ctx.beginPath();
      for (let i = 0; i < slats; i++) ctx.rect(0, i * h, STAGE_WIDTH, h * t);
      ctx.clip();
      return { alpha: 1 };
    }

    default:
      return { alpha: 1 };
  }
}

// ── Drawing primitives ───────────────────────────────────────────────────────

/** Draw wrapped text from a baseline; returns the y just past the last line. */
function drawWrapped(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines = Infinity,
): number {
  const lines = wrapLines(text, maxWidth, (s) => ctx.measureText(s).width);
  const shown = lines.slice(0, maxLines);
  // Signal elision rather than silently cutting content off the slide.
  if (lines.length > shown.length && shown.length) shown[shown.length - 1] += '…';
  shown.forEach((line, i) => ctx.fillText(line, x, y + i * lineHeight));
  return y + shown.length * lineHeight;
}

/** Hex + alpha → rgba(), so we can tint with the accent at low opacity. */
function withAlpha(hex: string, alpha: number): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  if (!m) return hex;
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ── StyleKit: the art direction, applied ─────────────────────────────────────
//
// This is the seam that makes the style axis pay for itself. Layouts describe
// WHAT they want ("a panel here", "a step badge there", "title type") and the
// kit decides HOW it looks. So Whiteboard's wobbling hand-drawn box and
// Paper-craft's shadowed card are ONE change each, and every layout gets both —
// N styles × 6 layouts for N pieces of authoring.
//
// The rule that keeps it honest: a layout must never touch ctx.font, roundRect
// or strokeStyle directly. The moment one does, that layout silently stops
// responding to the style picker and only shows up when someone eyeballs that
// exact combination.

/** Deterministic ±1 jitter from an integer seed — the sketch styles' wobble.
 *  Must not be Math.random(): renderFrame has to draw identical pixels for the
 *  same timestamp or the exported video shimmers and the preview disagrees. */
function jitter(seed: number): number {
  const s = Math.sin(seed * 12.9898) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
}

/** Panel options. Everything is optional; the style supplies the defaults. */
interface PanelOpts {
  /** Override the fill (the comparison layout tints its two sides). */
  fill?: string;
  /** Override the stroke. */
  stroke?: string;
  /** Corner radius override, for a layout that genuinely needs a tighter box. */
  radius?: number;
}

export interface StyleKit {
  readonly style: VisualStyle;
  /** A card / container. The shape language lives here. */
  panel(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, o?: PanelOpts): void;
  /** The circular ordinal badge used by process-flow. */
  badge(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, colour: string): void;
  /** A filled accent rule (the underline under a headline). */
  rule(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, colour: string): void;
  /** Font string for a semantic role, so sizes stay coordinated per style. */
  font(role: 'title' | 'headline' | 'body' | 'label' | 'badge', size: number): string;
  /** Small eyebrow labels: uppercased in print styles, left alone in soft ones. */
  label(text: string): string;
}

/**
 * The visual style a theme actually renders with.
 *
 * The subtlety is precedence. A style OWNS its art direction (backdrop, shape,
 * grain) but only PROPOSES its colours and fonts, because the Colours tab lets
 * the user edit those directly. If the style always won, picking Whiteboard
 * would silently throw away a brand accent the user had set; if the theme always
 * won, switching style would change the texture but keep the old palette and
 * look broken. So: art direction from the style, palette and font from the
 * theme — which `applyVisualStyle` seeds FROM the style at pick time, making the
 * theme's copy the user's to edit afterwards.
 */
export function resolveVisualStyle(theme: DeckTheme): VisualStyle {
  const base = getVisualStyle(theme.styleId ?? 'classic');
  return {
    ...base,
    background: theme.background,
    accent: theme.accent,
    foreground: theme.foreground,
    // fontStack is the single font the theme exposes; a style that wants a
    // display/body split keeps its own pairing until the user overrides it.
    fontDisplay: theme.fontStack || base.fontDisplay,
    fontBody: theme.fontStack || base.fontBody,
  };
}

export function makeStyleKit(style: VisualStyle): StyleKit {
  const sketchy = style.surface === 'sketch';

  /** Trace a rounded rect, optionally with a hand-drawn wobble on each edge. */
  const trace = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
    if (!sketchy) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
      return;
    }
    // Seed off the geometry so a given panel always wobbles the same way —
    // a panel that re-wobbles per frame would boil, which looks like a bug
    // rather than like a hand.
    const seed = Math.round(x * 7 + y * 13 + w * 3 + h * 5);
    const j = (n: number) => jitter(seed + n) * 3;
    ctx.beginPath();
    ctx.moveTo(x + r + j(1), y + j(2));
    ctx.lineTo(x + w - r + j(3), y + j(4));
    ctx.quadraticCurveTo(x + w + j(5), y + j(6), x + w + j(7), y + r + j(8));
    ctx.lineTo(x + w + j(9), y + h - r + j(10));
    ctx.quadraticCurveTo(x + w + j(11), y + h + j(12), x + w - r + j(13), y + h + j(14));
    ctx.lineTo(x + r + j(15), y + h + j(16));
    ctx.quadraticCurveTo(x + j(17), y + h + j(18), x + j(19), y + h - r + j(20));
    ctx.lineTo(x + j(21), y + r + j(22));
    ctx.quadraticCurveTo(x + j(23), y + j(24), x + r + j(25), y + j(26));
    ctx.closePath();
  };

  return {
    style,

    panel(ctx, x, y, w, h, o = {}) {
      if (style.surface === 'none' && !o.fill) return; // content floats
      const r = o.radius ?? style.surfaceRadius;
      ctx.save();

      // Paper-craft's whole identity is that the card sits ABOVE the page, so
      // the shadow is the style, not a decoration.
      if (style.surface === 'card') {
        ctx.shadowColor = 'rgba(15, 23, 42, 0.22)';
        ctx.shadowBlur = 18;
        ctx.shadowOffsetY = 8;
      }

      trace(ctx, x, y, w, h, r);
      ctx.fillStyle =
        o.fill ??
        (style.surface === 'card'
          ? withAlpha(style.foreground, 0.06)
          : withAlpha(style.foreground, style.surfaceFill));
      ctx.fill();
      ctx.shadowColor = 'transparent'; // never let the stroke inherit the shadow

      const strokeColour = o.stroke ?? withAlpha(style.foreground, style.surfaceStroke);
      if (style.stroke !== 'none' && (o.stroke || style.surfaceStroke > 0)) {
        ctx.strokeStyle = strokeColour;
        ctx.lineWidth = style.stroke === 'bold' ? 3 : style.stroke === 'sketch' ? 2 : 1.5;
        ctx.lineJoin = 'round';
        ctx.stroke();
        // A second, offset pass is what reads as "drawn by hand" — one wobbly
        // outline just looks like a rendering error.
        if (style.stroke === 'sketch') {
          ctx.globalAlpha = 0.5;
          ctx.translate(1.2, 0.8);
          trace(ctx, x, y, w, h, r);
          ctx.stroke();
        }
      }
      ctx.restore();
    },

    badge(ctx, cx, cy, r, colour) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(colour, style.surface === 'card' ? 0.9 : 0.16);
      ctx.fill();
      if (style.stroke === 'bold' || style.stroke === 'sketch') {
        ctx.strokeStyle = withAlpha(colour, 0.8);
        ctx.lineWidth = style.stroke === 'bold' ? 3 : 2;
        ctx.stroke();
      }
      ctx.restore();
    },

    rule(ctx, x, y, w, h, colour) {
      ctx.save();
      ctx.fillStyle = colour;
      if (style.stroke === 'sketch') {
        // A marker rule tapers and overshoots; a rectangle reads as printed.
        ctx.beginPath();
        ctx.moveTo(x, y + h);
        ctx.quadraticCurveTo(x + w / 2, y + jitter(Math.round(x + w)) * 2, x + w, y + h * 0.6);
        ctx.lineTo(x + w, y + h * 1.6);
        ctx.quadraticCurveTo(x + w / 2, y + h * 1.8, x, y + h * 2);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillRect(x, y, w, h);
      }
      ctx.restore();
    },

    font(role, size) {
      const stack = role === 'title' || role === 'headline' ? style.fontDisplay : style.fontBody;
      const weight =
        role === 'title'
          ? style.titleWeight
          : role === 'headline'
            ? 700
            : role === 'label' || role === 'badge'
              ? 700
              : 500;
      return `${weight} ${size}px ${stack}`;
    },

    label(text) {
      return style.upperLabels ? text.toUpperCase() : text;
    },
  };
}

// ── Backdrops ────────────────────────────────────────────────────────────────

/** Paint the slide's backdrop. `accent`/`background` come from the RESOLVED
 *  style, so a per-slide colour override repaints the treatment too. */
function paintBackdrop(
  ctx: CanvasRenderingContext2D,
  style: VisualStyle,
  background: string,
  accent: string,
  foreground: string,
): void {
  ctx.save();
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
  const k = style.backdropIntensity;
  const cx = STAGE_WIDTH / 2;
  const cy = STAGE_HEIGHT / 2;

  switch (style.backdrop) {
    case 'glow': {
      const g = ctx.createRadialGradient(cx, cy, 80, cx, cy, 620);
      g.addColorStop(0, withAlpha(accent, k));
      g.addColorStop(1, withAlpha(accent, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
      break;
    }
    case 'vignette': {
      const g = ctx.createRadialGradient(cx, cy, 120, cx, cy, 780);
      g.addColorStop(0, withAlpha(accent, k * 0.3));
      g.addColorStop(0.6, withAlpha(accent, 0));
      g.addColorStop(1, `rgba(0,0,0,${k * 0.7})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
      break;
    }
    case 'grid': {
      ctx.strokeStyle = withAlpha(accent, k * 0.35);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= STAGE_WIDTH; x += 40) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, STAGE_HEIGHT);
      }
      for (let y = 0; y <= STAGE_HEIGHT; y += 40) {
        ctx.moveTo(0, y);
        ctx.lineTo(STAGE_WIDTH, y);
      }
      ctx.stroke();
      break;
    }
    case 'dots': {
      ctx.fillStyle = withAlpha(foreground, k * 0.25);
      for (let x = 32; x < STAGE_WIDTH; x += 32) {
        for (let y = 32; y < STAGE_HEIGHT; y += 32) {
          ctx.beginPath();
          ctx.arc(x, y, 1.6, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      break;
    }
    case 'halftone': {
      // Dot size falls off from the corner, which is what gives an offset print
      // its diagonal "screen" rather than a flat texture.
      ctx.fillStyle = withAlpha(accent, k);
      for (let x = 0; x < STAGE_WIDTH; x += 18) {
        for (let y = 0; y < STAGE_HEIGHT; y += 18) {
          const d = Math.hypot(x - STAGE_WIDTH, y) / Math.hypot(STAGE_WIDTH, STAGE_HEIGHT);
          const r = Math.max(0, 4.2 * (1 - d));
          if (r < 0.2) continue;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      break;
    }
    case 'wash': {
      const g = ctx.createLinearGradient(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
      g.addColorStop(0, withAlpha(accent, k * 0.5));
      g.addColorStop(0.5, withAlpha(accent, k * 0.12));
      g.addColorStop(1, withAlpha(accent, k * 0.42));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
      break;
    }
    case 'paper': {
      // Deterministic fibre flecks — same seed sequence every frame, so aged
      // stock doesn't crawl during playback.
      ctx.fillStyle = withAlpha(foreground, k * 0.09);
      for (let i = 0; i < 340; i++) {
        const x = ((jitter(i * 3 + 1) + 1) / 2) * STAGE_WIDTH;
        const y = ((jitter(i * 3 + 2) + 1) / 2) * STAGE_HEIGHT;
        ctx.fillRect(x, y, 1 + Math.abs(jitter(i)) * 2, 1);
      }
      break;
    }
    case 'flat':
    default:
      break;
  }
  ctx.restore();
}

/**
 * Paint the user's COLOUR EFFECT over the backdrop: a directional accent
 * gradient, optionally animated by `time`. Sits above the style's own backdrop
 * (and any background image) but below the content, tinting toward the slide's
 * resolved accent so a per-slide colour override moves the effect too.
 *
 * `createConicGradient` is guarded: it is unavailable on older canvas and on the
 * test fakes, so the 'conic' direction degrades to a linear wash at the same
 * angle rather than throwing — the effect still reads as directional.
 */
function paintColorEffect(
  ctx: CanvasRenderingContext2D,
  effect: ColorEffect,
  background: string,
  accent: string,
  time: number,
): void {
  if (effect.intensity <= 0) return;
  const cx = STAGE_WIDTH / 2;
  const cy = STAGE_HEIGHT / 2;
  const angle = effectAngle(effect, time);
  ctx.save();

  if (effect.direction === 'radial') {
    const g = ctx.createRadialGradient(cx, cy, 40, cx, cy, Math.hypot(cx, cy));
    g.addColorStop(0, withAlpha(accent, effect.intensity));
    g.addColorStop(1, withAlpha(background, 0));
    ctx.fillStyle = g;
  } else if (effect.direction === 'conic' && typeof ctx.createConicGradient === 'function') {
    const g = ctx.createConicGradient((angle * Math.PI) / 180, cx, cy);
    // A sweep: accent → clear → accent, so a rotating start-angle reads as light
    // travelling around the frame (the 'aurora' animation).
    g.addColorStop(0, withAlpha(accent, effect.intensity));
    g.addColorStop(0.5, withAlpha(accent, 0));
    g.addColorStop(1, withAlpha(accent, effect.intensity));
    ctx.fillStyle = g;
  } else {
    const { x0, y0, x1, y1 } = gradientLine(angle, STAGE_WIDTH, STAGE_HEIGHT);
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, withAlpha(accent, effect.intensity));
    g.addColorStop(1, withAlpha(accent, 0));
    ctx.fillStyle = g;
  }

  ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
  ctx.restore();
}

/** Film grain over the finished frame. Static, deterministic, and cheap: a
 *  sparse scatter rather than a per-pixel noise buffer, which at 1280×720×30fps
 *  would dominate the export. */
function paintGrain(ctx: CanvasRenderingContext2D, amount: number): void {
  if (amount <= 0) return;
  ctx.save();
  ctx.globalAlpha = Math.min(0.5, amount);
  ctx.fillStyle = '#000';
  const n = Math.round(amount * 2600);
  for (let i = 0; i < n; i++) {
    const x = ((jitter(i * 2 + 7) + 1) / 2) * STAGE_WIDTH;
    const y = ((jitter(i * 2 + 11) + 1) / 2) * STAGE_HEIGHT;
    ctx.fillRect(x, y, 1, 1);
  }
  ctx.restore();
}

/**
 * Draw a keyword's icon, optionally POPPING it in.
 *
 * `pop` is the owning element's entrance progress, reused rather than given a
 * cue of its own — an icon that arrives on a separate beat from the point it
 * illustrates reads as decoration, not as a label. Scaling about the icon's
 * centre from 70% gives it a motion character distinct from the text's rise
 * while keeping them one event.
 *
 * At pop >= 1 this is pixel-identical to a plain drawImage, so the SETTLED frame
 * — the one thumbnails and the last frame of a slide show — is unchanged.
 */
function drawIcon(
  ctx: CanvasRenderingContext2D,
  assets: RenderAssets,
  keyword: string | undefined,
  x: number,
  y: number,
  size: number,
  pop = 1,
): void {
  if (!keyword) return;
  const img = assets.icons.get(keyword.toLowerCase().trim().split(/\s+/)[0] ?? '');
  if (!img) return;
  if (pop >= 1) {
    ctx.drawImage(img, x, y, size, size);
    return;
  }
  const s = 0.7 + 0.3 * Math.max(0, Math.min(1, pop));
  const cx = x + size / 2;
  const cy = y + size / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(s, s);
  ctx.translate(-cx, -cy);
  ctx.drawImage(img, x, y, size, size);
  ctx.restore();
}

function drawLogo(ctx: CanvasRenderingContext2D, theme: DeckTheme, assets: RenderAssets, kit: StyleKit): void {
  const pad = 72;
  const right = theme.logoPosition.endsWith('right');
  const bottom = theme.logoPosition.startsWith('bottom');

  if (assets.logo) {
    const h = 48;
    const w = (assets.logo.width / Math.max(1, assets.logo.height)) * h;
    ctx.drawImage(assets.logo, right ? STAGE_WIDTH - pad - w : pad, bottom ? STAGE_HEIGHT - pad - h : pad, w, h);
    return;
  }
  if (!theme.logoText) return;
  ctx.save();
  ctx.fillStyle = withAlpha(theme.foreground, 0.75);
  ctx.font = kit.font('label', 15);
  ctx.textAlign = right ? 'right' : 'left';
  ctx.textBaseline = bottom ? 'bottom' : 'top';
  ctx.fillText(theme.logoText, right ? STAGE_WIDTH - pad : pad, bottom ? STAGE_HEIGHT - pad : pad);
  ctx.restore();
}

// ── Layouts ──────────────────────────────────────────────────────────────────

interface LayoutArgs {
  ctx: CanvasRenderingContext2D;
  slide: TimedSlide;
  style: ReturnType<typeof resolveSlideStyle>;
  theme: DeckTheme;
  /** The art direction. Layouts draw panels, badges, rules and type THROUGH this
   *  rather than touching the context directly — see makeStyleKit for why. */
  kit: StyleKit;
  assets: RenderAssets;
  /** Frames since this slide appeared — drives staggered entrances. */
  localFrame: number;
  /** Absolute deck time, seconds. Narration cues are absolute, so the layouts
   *  need the same clock rather than a slide-relative one. */
  time: number;
}

/** Spring progress for the nth staggered element — the no-narration rhythm. */
function stagger(a: LayoutArgs, n: number): number {
  return spring({ frame: a.localFrame - n * a.theme.staggerFrames, ...a.theme.spring });
}

/**
 * Spring progress for a NAMED element: 0 before its cue, settling at 1 after.
 *
 * This is the one function that makes the deck follow the voice, and every
 * layout goes through it. The fallback chain is per-element, not per-deck, which
 * is what lets a mostly-anchored slide keep its sync while one unmatched bullet
 * quietly rides the stagger instead:
 *
 *   theme 'instant'   → everything rides the slide's own entrance, no offsets.
 *   theme 'stagger'   → the fixed frame rhythm, narration ignored.
 *   cue present       → spring from the moment those words are spoken.
 *   cue absent        → the frame rhythm, i.e. exactly the old behaviour.
 *
 * `n` is the element's ordinal, used ONLY by the fallback paths.
 */
function reveal(a: LayoutArgs, key: string, n: number): number {
  const mode = a.theme.revealMode ?? 'narration';
  if (mode === 'instant') return spring({ frame: a.localFrame, ...a.theme.spring });
  if (mode === 'narration') {
    const at = a.slide.cues?.at[key];
    if (at != null) return spring({ frame: (a.time - at) * FPS, ...a.theme.spring });
  }
  return stagger(a, n);
}

/**
 * Draw `paint` with an entrance applied: fade in and rise `dy` pixels into place.
 *
 * Centralised so every element animates the SAME way. When each layout inlined
 * its own save/globalAlpha/translate the entrances drifted apart — some faded,
 * some slid, one forgot to restore — and adding a new one meant copying whichever
 * neighbour looked closest. One helper also means an element whose progress is 0
 * costs nothing to skip.
 */
function entering(a: LayoutArgs, key: string, n: number, dy: number, paint: (p: number) => void): void {
  const p = reveal(a, key, n);
  const { ctx } = a;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, p));
  if (dy) ctx.translate(0, (1 - p) * dy);
  paint(p);
  ctx.restore();
}

const CONTENT_LEFT = 88;

function layoutMinimalHero(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;
  // The title's own baseline decides where everything under it sits, so it is
  // measured here rather than inside the entrance closure — the layout must not
  // shift as the title animates in.
  ctx.font = kit.font('title', 54);
  const titleLines = Math.min(2, wrapLines(slide.title, 1000, (s) => ctx.measureText(s).width).length);
  const afterTitle = 344 + titleLines * 66;

  entering(a, CUE_TITLE, 0, 14, (p) => {
    drawIcon(ctx, a.assets, slide.iconKeywords[0], CONTENT_LEFT, 208, 76, p);
    ctx.fillStyle = style.accent;
    ctx.font = kit.font('title', 54);
    drawWrapped(ctx, slide.title, CONTENT_LEFT, 344, 1000, 66, 2);
  });

  entering(a, CUE_HEADLINE, 1, 12, () => {
    ctx.fillStyle = withAlpha(style.foreground, 0.92);
    ctx.font = kit.font('headline', 24);
    drawWrapped(ctx, slide.headline, CONTENT_LEFT, afterTitle + 26, 880, 34, 2);
  });

  // The rule WIPES rather than fades — its width is the progress, which reads as
  // an underline being drawn under the headline it belongs to.
  entering(a, CUE_RULE, 1, 0, (p) => {
    kit.rule(ctx, CONTENT_LEFT, afterTitle + 84, 96 * p, 6, style.accent);
  });

  if (slide.bullets[0]) {
    entering(a, cueBullet(0), 2, 16, () => {
      ctx.fillStyle = withAlpha(style.foreground, 0.72);
      ctx.font = kit.font('body', 19);
      drawWrapped(ctx, slide.bullets[0], CONTENT_LEFT, afterTitle + 140, 920, 30, 2);
    });
  }
}

function layoutSplitColumns(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;
  ctx.font = kit.font('title', 38);
  const titleLines = Math.min(3, wrapLines(slide.title, 400, (s) => ctx.measureText(s).width).length);
  const afterTitle = 292 + titleLines * 46;

  entering(a, CUE_TITLE, 0, 14, (p) => {
    drawIcon(ctx, a.assets, slide.iconKeywords[0], CONTENT_LEFT, 180, 56, p);
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 38);
    drawWrapped(ctx, slide.title, CONTENT_LEFT, 292, 400, 46, 3);
  });

  entering(a, CUE_HEADLINE, 1, 12, () => {
    ctx.fillStyle = style.accent;
    ctx.font = kit.font('label', 13);
    drawWrapped(ctx, kit.label(slide.headline), CONTENT_LEFT, afterTitle + 24, 400, 20, 3);
  });

  entering(a, CUE_RULE, 1, 0, (p) => {
    kit.rule(ctx, CONTENT_LEFT, afterTitle + 96, 48 * p, 4, style.accent);
  });

  const items = slide.bullets.slice(0, 4);
  const gap = 14;
  const cardH = Math.min(126, (472 - gap * (items.length - 1)) / Math.max(1, items.length));
  items.forEach((bullet, i) => {
    const y = 176 + i * (cardH + gap);
    entering(a, cueBullet(i), i, 22, () => {
      kit.panel(ctx, 560, y, 632, cardH);
      ctx.fillStyle = style.accent;
      ctx.beginPath();
      ctx.arc(596, y + cardH / 2, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = withAlpha(style.foreground, 0.92);
      ctx.font = kit.font('body', 17);
      drawWrapped(ctx, bullet, 626, y + cardH / 2 - 4, 528, 24, 3);
    });
  });
}

function layoutDataFocus(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;

  entering(a, CUE_HEADLINE, 1, 10, (p) => {
    ctx.textAlign = 'center';
    drawIcon(ctx, a.assets, slide.iconKeywords[0], STAGE_WIDTH / 2 - 28, 132, 56, p);
    ctx.fillStyle = style.accent;
    ctx.font = kit.font('label', 13);
    ctx.fillText(kit.label(slide.headline).slice(0, 64), STAGE_WIDTH / 2, 234);
  });

  entering(a, CUE_TITLE, 0, 14, () => {
    ctx.textAlign = 'center';
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 46);
    drawWrapped(ctx, slide.title, STAGE_WIDTH / 2, 300, 1000, 56, 2);
  });

  const items = slide.bullets.slice(0, 2);
  items.forEach((bullet, i) => {
    const x = items.length === 1 ? 340 : i === 0 ? 104 : 664;
    entering(a, cueBullet(i), i, 22, () => {
      kit.panel(ctx, x, 372, 512, 232);
      ctx.fillStyle = style.accent;
      ctx.font = kit.font('label', 14);
      ctx.fillText(`0${i + 1}`, x + 40, 420);
      ctx.fillStyle = withAlpha(style.foreground, 0.9);
      ctx.font = kit.font('body', 19);
      drawWrapped(ctx, bullet, x + 40, 464, 432, 28, 4);
    });
  });
}

function layoutFeatureGrid(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;
  entering(a, CUE_TITLE, 0, 12, () => {
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 34);
    drawWrapped(ctx, slide.title, CONTENT_LEFT, 168, 1100, 42, 1);
  });

  entering(a, CUE_HEADLINE, 1, 10, () => {
    ctx.fillStyle = withAlpha(style.foreground, 0.62);
    ctx.font = kit.font('body', 17);
    drawWrapped(ctx, slide.headline, CONTENT_LEFT, 202, 1000, 24, 1);
  });

  const items = slide.bullets.slice(0, 4);
  const count = Math.max(1, items.length);
  const gap = 20;
  const cardW = (STAGE_WIDTH - CONTENT_LEFT * 2 - gap * (count - 1)) / count;

  items.forEach((bullet, i) => {
    const x = CONTENT_LEFT + i * (cardW + gap);
    // The card's ICON shares the bullet's cue on purpose: a pictogram that
    // arrives on its own beat reads as decoration, not as a label for the point
    // being made. One cue, one idea.
    entering(a, cueBullet(i), i, 0, (p) => {
      const s = 0.96 + p * 0.04;
      ctx.translate(x + cardW / 2, 400);
      ctx.scale(s, s);
      ctx.translate(-(x + cardW / 2), -400);
      kit.panel(ctx, x, 250, cardW, 300, { stroke: withAlpha(style.accent, 0.28) });
      drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], x + 28, 282, 44, p);
      ctx.fillStyle = withAlpha(style.foreground, 0.88);
      ctx.font = kit.font('body', 17);
      drawWrapped(ctx, bullet, x + 28, 372, cardW - 56, 25, 6);
    });
  });
}

function layoutProcessFlow(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;
  entering(a, CUE_TITLE, 0, 12, () => {
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 34);
    drawWrapped(ctx, slide.title, CONTENT_LEFT, 160, 1100, 42, 1);
  });

  const items = slide.bullets.slice(0, 4);
  const count = Math.max(1, items.length);
  const arrow = 46;
  const cardW = (STAGE_WIDTH - CONTENT_LEFT * 2 - arrow * (count - 1)) / count;

  items.forEach((bullet, i) => {
    const x = CONTENT_LEFT + i * (cardW + arrow);
    entering(a, cueBullet(i), i, 0, (p) => {
      const s = 0.9 + p * 0.1;
      ctx.translate(x + cardW / 2, 372);
      ctx.scale(s, s);
      ctx.translate(-(x + cardW / 2), -372);

      kit.panel(ctx, x, 252, cardW, 240);
      // Step number badge — the ordering IS the message in a process layout.
      kit.badge(ctx, x + 44, 296, 20, style.accent);
      ctx.save();
      ctx.fillStyle = style.accent;
      ctx.font = kit.font('badge', 16);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), x + 44, 297);
      ctx.restore();

      drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], x + cardW - 68, 276, 40, p);
      ctx.fillStyle = withAlpha(style.foreground, 0.9);
      ctx.font = kit.font('body', 16);
      drawWrapped(ctx, bullet, x + 28, 366, cardW - 56, 23, 5);
    });

    // The connector is cued BETWEEN its two steps (see cueLink), so the arrow
    // draws while the narration is travelling from one step to the next — the
    // motion the diagram is trying to describe. Its `n + 0.5` fallback keeps the
    // same half-beat offset it always had when there is no narration.
    if (i < items.length - 1) {
      entering(a, cueLink(i), i + 0.5, 0, () => {
        ctx.fillStyle = style.accent;
        ctx.font = kit.font('headline', 26);
        ctx.textAlign = 'center';
        ctx.fillText('→', x + cardW + arrow / 2, 382);
      });
    }
  });
}

function layoutComparison(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;
  entering(a, CUE_TITLE, 0, 12, () => {
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 34);
    drawWrapped(ctx, slide.title, CONTENT_LEFT, 168, 1100, 42, 1);
  });

  entering(a, CUE_HEADLINE, 1, 10, () => {
    ctx.fillStyle = withAlpha(style.foreground, 0.62);
    ctx.font = kit.font('body', 17);
    drawWrapped(ctx, slide.headline, CONTENT_LEFT, 204, 1000, 24, 1);
  });

  const items = slide.bullets.slice(0, 2);
  items.forEach((bullet, i) => {
    const x = i === 0 ? CONTENT_LEFT : 664;
    entering(a, cueBullet(i), i, 0, (p) => {
      const s = 0.92 + p * 0.08;
      ctx.translate(x + 264, 400);
      ctx.scale(s, s);
      ctx.translate(-(x + 264), -400);
      // The two sides read as opposed: accent vs neutral, not two identical cards.
      const fill = i === 0 ? withAlpha(style.accent, 0.1) : withAlpha(style.foreground, 0.04);
      const stroke = i === 0 ? withAlpha(style.accent, 0.35) : withAlpha(style.foreground, 0.12);
      kit.panel(ctx, x, 250, 528, 306, { fill, stroke });
      drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], x + 40, 288, 42, p);
      ctx.fillStyle = withAlpha(style.foreground, 0.92);
      ctx.font = kit.font('body', 18);
      drawWrapped(ctx, bullet, x + 40, 374, 448, 27, 6);
    });
  });
}

/** A principle or quotation, set large and centred with oversized quote marks.
 *  No panel: the words ARE the slide, and boxing them makes them look like a
 *  caption for something missing. */
function layoutQuote(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;

  entering(a, CUE_TITLE, 0, 0, (p) => {
    ctx.save();
    ctx.textAlign = 'center';
    // The mark scales up as it fades in, which reads as the quote "opening".
    ctx.globalAlpha *= 0.35;
    ctx.fillStyle = style.accent;
    ctx.font = kit.font('title', 150 * (0.85 + p * 0.15));
    ctx.fillText('“', STAGE_WIDTH / 2, 250);
    ctx.restore();
  });

  entering(a, CUE_HEADLINE, 1, 16, () => {
    ctx.textAlign = 'center';
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 40);
    drawWrapped(ctx, slide.headline || slide.title, STAGE_WIDTH / 2, 344, 960, 54, 4);
  });

  entering(a, CUE_RULE, 2, 0, (p) => {
    kit.rule(ctx, STAGE_WIDTH / 2 - 60 * p, 470, 120 * p, 4, style.accent);
  });

  // Attribution — the title doubles as the source when a headline carried the
  // quote itself, so this never repeats what is already on screen.
  if (slide.title && slide.headline) {
    entering(a, cueBullet(0), 3, 12, () => {
      ctx.textAlign = 'center';
      ctx.fillStyle = withAlpha(style.foreground, 0.66);
      ctx.font = kit.font('label', 17);
      ctx.fillText(kit.label(slide.title), STAGE_WIDTH / 2, 522);
    });
  }
}

/**
 * The headline figure in a piece of text, or null when there isn't one.
 *
 * Extracted from the layout and exported because it is the one genuinely
 * fallible thing the `big-stat` layout does: the brain is told to choose this
 * layout only when a single number IS the point, but that is guidance, not a
 * guarantee, so this has to behave on text that doesn't cooperate.
 *
 * What it deliberately keeps together with the digits:
 *   • a leading currency symbol  — "$4.2M", not "4.2M"
 *   • a trailing unit or scale   — "99.9%", "12k", "3×"
 * Splitting either would strand the unit and print a number that means
 * something else entirely.
 *
 * What it deliberately rejects: years and other bare 4-digit integers when
 * something better is present, because "2024" is almost always context ("in
 * 2024, revenue grew 40%") rather than the statistic being made.
 *
 * The trailing `(?![A-Za-z])` is load-bearing and easy to lose. Without it the
 * scale suffix happily eats the first letter of the NEXT word — "40 minutes"
 * became "40 m", "8 kilobytes" became "8 k" — and the slide printed a figure in
 * units it had invented. A unit only counts when the number ends there.
 */
export function extractStat(text: string): string | null {
  const matches = [...text.matchAll(/[$£€]?\d[\d,]*(?:\.\d+)?\s?(?:%|k|K|m|M|bn|BN|x|×)?(?![A-Za-z])/g)]
    // `[\d,]*` is greedy enough to swallow the comma in "In 2024, revenue…",
    // which would print the sentence's punctuation as part of the figure.
    .map((m) => m[0].trim().replace(/[.,]+$/, ''))
    .filter(Boolean);
  if (!matches.length) return null;
  // Prefer a figure carrying a unit or symbol — that is the one being cited.
  const decorated = matches.find((m) => /[$£€%kKmMbBnNx×]/.test(m));
  if (decorated) return decorated;
  const notAYear = matches.find((m) => !/^(19|20)\d{2}$/.test(m));
  return notAYear ?? matches[0];
}

/** ONE number, as large as the stage allows. A "big number" layout whose number
 *  is buried in a sentence has missed its own point. */
function layoutBigStat(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;
  const stat = extractStat([slide.headline, ...slide.bullets].join(' '));

  entering(a, CUE_HEADLINE, 0, 12, () => {
    ctx.textAlign = 'center';
    ctx.fillStyle = style.accent;
    ctx.font = kit.font('label', 15);
    ctx.fillText(kit.label(slide.title.slice(0, 60)), STAGE_WIDTH / 2, 210);
  });

  entering(a, CUE_TITLE, 1, 0, (p) => {
    ctx.save();
    ctx.textAlign = 'center';
    // Counts up in SCALE rather than in value: animating the digits would mean
    // rendering a different number each frame, and a stat that reads 4.1 before
    // settling on 4.2 is a stat nobody can trust.
    const s = 0.82 + p * 0.18;
    ctx.translate(STAGE_WIDTH / 2, 372);
    ctx.scale(s, s);
    ctx.translate(-STAGE_WIDTH / 2, -372);
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 132);
    ctx.fillText(stat ?? slide.title.slice(0, 12), STAGE_WIDTH / 2, 392);
    ctx.restore();
  });

  entering(a, cueBullet(0), 2, 14, () => {
    ctx.textAlign = 'center';
    ctx.fillStyle = withAlpha(style.foreground, 0.8);
    ctx.font = kit.font('body', 21);
    drawWrapped(ctx, slide.bullets[0] ?? slide.headline, STAGE_WIDTH / 2, 470, 860, 30, 2);
  });
}

/** Ordered events on a horizontal spine. Distinct from process-flow: that one
 *  is about STEPS (each a box you complete), this is about WHEN (position on a
 *  line carries the meaning), so the rail is continuous and the nodes sit on it. */
function layoutTimeline(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;

  entering(a, CUE_TITLE, 0, 12, () => {
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 34);
    drawWrapped(ctx, slide.title, CONTENT_LEFT, 168, 1100, 42, 1);
  });

  const items = slide.bullets.slice(0, 4);
  const count = Math.max(1, items.length);
  const spineY = 372;
  const left = CONTENT_LEFT + 24;
  const span = STAGE_WIDTH - (CONTENT_LEFT + 24) * 2;
  const step = count > 1 ? span / (count - 1) : 0;

  // The rail WIPES in left-to-right ahead of the nodes, so the eye is already
  // travelling in reading order when the first node lands on it.
  entering(a, CUE_RULE, 0.5, 0, (p) => {
    kit.rule(ctx, left, spineY - 2, span * p, 4, withAlpha(style.accent, 0.45));
  });

  items.forEach((bullet, i) => {
    const x = count > 1 ? left + i * step : left + span / 2;
    entering(a, cueBullet(i), i + 1, 0, (p) => {
      kit.badge(ctx, x, spineY, 13 + p * 3, style.accent);
      ctx.save();
      ctx.fillStyle = style.accent;
      ctx.font = kit.font('badge', 13);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), x, spineY + 1);
      ctx.restore();

      // Alternate above/below the spine so four labels never collide.
      const above = i % 2 === 0;
      ctx.fillStyle = withAlpha(style.foreground, 0.88);
      ctx.font = kit.font('body', 16);
      ctx.textAlign = 'center';
      const lines = wrapLines(bullet, 240, (t) => ctx.measureText(t).width).slice(0, 3);
      const y = above ? spineY - 56 - (lines.length - 1) * 22 : spineY + 52;
      lines.forEach((line, k) => ctx.fillText(line, x, y + k * 22));
      ctx.textAlign = 'left';
    });
  });
}

/** A divider announcing the next part of the document. Deliberately sparse —
 *  its job is to give the viewer a beat, so anything more would defeat it. */
function layoutSectionBreak(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;

  // Measure the title's real height BEFORE drawing anything under it. The bug
  // this replaces pinned the headline at a fixed y that a two-line title sat on
  // top of; here the headline is placed below wherever the title actually ends.
  const TITLE_PX = 58;
  const TITLE_LH = 70;
  ctx.font = kit.font('title', TITLE_PX);
  const titleLines = Math.min(2, wrapLines(slide.title, 1040, (s) => ctx.measureText(s).width).length || 1);
  const titleTop = 384;
  const titleBottom = titleTop + (titleLines - 1) * TITLE_LH;

  entering(a, CUE_RULE, 0, 0, (p) => {
    // The rule sits a fixed gap ABOVE the title's cap height, so it rises with a
    // one-line title rather than floating far above a two-line one.
    kit.rule(ctx, STAGE_WIDTH / 2 - 140 * p, titleTop - TITLE_PX - 26, 280 * p, 3, withAlpha(style.accent, 0.7));
  });

  entering(a, CUE_TITLE, 1, 18, () => {
    ctx.textAlign = 'center';
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', TITLE_PX);
    drawWrapped(ctx, slide.title, STAGE_WIDTH / 2, titleTop, 1040, TITLE_LH, 2);
    ctx.textAlign = 'left';
  });

  if (slide.headline) {
    entering(a, CUE_HEADLINE, 2, 12, () => {
      ctx.textAlign = 'center';
      ctx.fillStyle = withAlpha(style.foreground, 0.62);
      ctx.font = kit.font('body', 19);
      drawWrapped(ctx, slide.headline, STAGE_WIDTH / 2, titleBottom + 52, 820, 28, 2);
      ctx.textAlign = 'left';
    });
  }
}

/** The plain vertical list. Unglamorous and the most reusable thing here — the
 *  set went a long time without one, which is why `items` sections all came out
 *  as the same card grid. */
function layoutBulletList(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;

  entering(a, CUE_TITLE, 0, 12, () => {
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 38);
    drawWrapped(ctx, slide.title, CONTENT_LEFT, 190, 1100, 46, 1);
  });

  entering(a, CUE_HEADLINE, 1, 10, () => {
    ctx.fillStyle = withAlpha(style.foreground, 0.62);
    ctx.font = kit.font('body', 18);
    drawWrapped(ctx, slide.headline, CONTENT_LEFT, 228, 1000, 26, 1);
  });

  const items = slide.bullets.slice(0, 4);
  items.forEach((bullet, i) => {
    const y = 306 + i * 74;
    entering(a, cueBullet(i), i + 1, 14, () => {
      // A marker per row rather than a panel per row: at four rows the panels
      // read as a table, which is a different claim about the content.
      kit.badge(ctx, CONTENT_LEFT + 10, y - 6, 7, style.accent);
      ctx.fillStyle = withAlpha(style.foreground, 0.9);
      ctx.font = kit.font('body', 21);
      drawWrapped(ctx, bullet, CONTENT_LEFT + 34, y, 1020, 30, 2);
    });
  });
}

/** Pictograms across the stage with short captions under them. For parallel
 *  items whose words are short enough that the icon carries the meaning. */
function layoutIconRow(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;

  entering(a, CUE_TITLE, 0, 12, () => {
    ctx.textAlign = 'center';
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 40);
    drawWrapped(ctx, slide.title, STAGE_WIDTH / 2, 216, 1080, 48, 1);
    ctx.textAlign = 'left';
  });

  const items = slide.bullets.slice(0, 4);
  const count = Math.max(1, items.length);
  const cell = (STAGE_WIDTH - CONTENT_LEFT * 2) / count;

  items.forEach((bullet, i) => {
    const cx = CONTENT_LEFT + cell * i + cell / 2;
    entering(a, cueBullet(i), i + 1, 16, (p) => {
      drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], cx - 34, 320, 68, p);
      ctx.textAlign = 'center';
      ctx.fillStyle = withAlpha(style.foreground, 0.88);
      ctx.font = kit.font('body', 17);
      drawWrapped(ctx, bullet, cx, 438, cell - 32, 24, 3);
      ctx.textAlign = 'left';
    });
  });
}

/** Three figures side by side — a metrics roundup, where `big-stat` would have
 *  to throw two of the three away. */
function layoutStatTrio(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;

  entering(a, CUE_TITLE, 0, 12, () => {
    ctx.textAlign = 'center';
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 36);
    drawWrapped(ctx, slide.title, STAGE_WIDTH / 2, 208, 1060, 44, 1);
    ctx.textAlign = 'left';
  });

  const items = slide.bullets.slice(0, 3);
  const count = Math.max(1, items.length);
  const cell = (STAGE_WIDTH - CONTENT_LEFT * 2) / count;

  items.forEach((bullet, i) => {
    const x = CONTENT_LEFT + cell * i;
    const cx = x + cell / 2;
    entering(a, cueBullet(i), i + 1, 18, () => {
      kit.panel(ctx, x + 10, 282, cell - 20, 240);
      const stat = extractStat(bullet);
      ctx.textAlign = 'center';
      ctx.fillStyle = style.accent;
      ctx.font = kit.font('title', stat ? 62 : 34);
      ctx.fillText(stat ?? String(i + 1), cx, 378);
      // The bullet minus its figure — repeating the number under itself wastes
      // the row and reads as a stutter.
      const caption = stat ? bullet.replace(stat, '').replace(/^[\s—–-]+/, '').trim() || bullet : bullet;
      ctx.fillStyle = withAlpha(style.foreground, 0.82);
      ctx.font = kit.font('body', 16);
      drawWrapped(ctx, caption, cx, 424, cell - 56, 23, 3);
      ctx.textAlign = 'left';
    });
  });
}

/** One sentence given the whole stage. The `idea` shape's alternative to
 *  minimal-hero: same job, opposite composition (centred, no icon, no rule). */
function layoutSpotlight(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;

  entering(a, CUE_TITLE, 0, 10, () => {
    ctx.textAlign = 'center';
    ctx.fillStyle = style.accent;
    ctx.font = kit.font('label', 16);
    ctx.fillText(kit.label(slide.title.slice(0, 60)), STAGE_WIDTH / 2, 244);
    ctx.textAlign = 'left';
  });

  entering(a, CUE_HEADLINE, 1, 20, () => {
    ctx.textAlign = 'center';
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 52);
    drawWrapped(ctx, slide.headline || slide.bullets[0] || slide.title, STAGE_WIDTH / 2, 350, 1000, 66, 3);
    ctx.textAlign = 'left';
  });

  entering(a, CUE_RULE, 2, 0, (p) => {
    kit.rule(ctx, STAGE_WIDTH / 2 - 48 * p, 522, 96 * p, 4, style.accent);
  });
}

const LAYOUTS = {
  'minimal-hero': layoutMinimalHero,
  'bullet-list': layoutBulletList,
  'icon-row': layoutIconRow,
  'stat-trio': layoutStatTrio,
  spotlight: layoutSpotlight,
  'split-columns': layoutSplitColumns,
  'data-focus': layoutDataFocus,
  'feature-grid': layoutFeatureGrid,
  'process-flow': layoutProcessFlow,
  comparison: layoutComparison,
  quote: layoutQuote,
  'big-stat': layoutBigStat,
  timeline: layoutTimeline,
  'section-break': layoutSectionBreak,
} as const;

// ── The entry point ──────────────────────────────────────────────────────────

/**
 * Draw the deck at `time` seconds onto a 1280×720 context. Deterministic: the
 * same time always yields the same pixels.
 *
 * Clears and repaints the full stage every call, so the caller never has to
 * think about residue from the previous frame.
 */
export function renderFrame(
  ctx: CanvasRenderingContext2D,
  slides: TimedSlide[],
  time: number,
  assets: RenderAssets,
): void {
  const { theme } = assets;

  // The art direction. The theme's own colours still WIN when the user has
  // touched them (resolveSlideStyle handles that) — the style supplies the
  // treatment: backdrop, shape language, type and grain.
  const visual = resolveVisualStyle(theme);
  const kit = makeStyleKit(visual);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);

  const idx = activeSlideAt(slides, time);
  if (idx < 0) return;
  const slide = slides[idx];
  const style = resolveSlideStyle(slide, theme);

  // Backdrop uses the SLIDE's resolved colours (a per-slide override must
  // repaint the treatment too, not just the text).
  paintBackdrop(ctx, visual, style.background, style.accent, style.foreground);

  // A user background image sits OVER the style texture (it is opaque cover-fit,
  // so the texture beneath is hidden) and UNDER a scrim tinted toward the theme
  // background — which darkens a dark theme and lightens a light one in one
  // stroke, and keeps the image tied to the palette so text stays legible.
  if (assets.background) {
    // The WHOLE block is guarded: a broken/half-decoded bitmap can throw on the
    // dimension reads as readily as on drawImage, and a background image must
    // never be able to abort a frame — it is decoration, not content.
    ctx.save();
    try {
      const img = assets.background;
      const iw = img.naturalWidth || img.width || STAGE_WIDTH;
      const ih = img.naturalHeight || img.height || STAGE_HEIGHT;
      // Cover-fit; the tested twin (with the rationale) is slideBackground.coverRect.
      const scale = Math.max(STAGE_WIDTH / iw, STAGE_HEIGHT / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      ctx.drawImage(img, (STAGE_WIDTH - dw) / 2, (STAGE_HEIGHT - dh) / 2, dw, dh);
      const scrim = Math.max(0, Math.min(1, theme.backgroundImageScrim ?? 0.55));
      if (scrim > 0) {
        ctx.fillStyle = withAlpha(style.background, scrim);
        ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
      }
    } catch {
      /* leave the style backdrop already painted beneath as the fallback */
    }
    ctx.restore();
  }

  // Colour effect over the backdrop (and image), under the content. Uses the
  // resolved accent so a per-slide colour override carries the effect with it.
  const effect = getColorEffect(theme.colorEffectId);
  if (effect.intensity > 0) paintColorEffect(ctx, effect, style.background, style.accent, time);

  const localFrame = Math.max(0, (time - slide.start) * FPS);
  const progress = spring({ frame: localFrame, ...theme.spring });

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const entrance = applyTransition(ctx, style.transition, progress);
  ctx.globalAlpha = entrance.alpha;

  if (theme.showTimecode) {
    ctx.fillStyle = withAlpha(style.foreground, 0.45);
    ctx.font = kit.font('label', 12);
    ctx.fillText(
      `${String(idx + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}  ·  ${formatTimecode(slide.start)} → ${formatTimecode(slide.end)}`,
      CONTENT_LEFT,
      72,
    );
  }

  drawLogo(ctx, theme, assets, kit);
  (LAYOUTS[style.layout] ?? layoutMinimalHero)({ ctx, slide, style, theme, kit, assets, localFrame, time });

  ctx.restore();

  // Grain sits over the finished frame, in stage space — inside the transition's
  // transform it would stretch with the slide and stop reading as film stock.
  if (visual.grain > 0) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    paintGrain(ctx, visual.grain);
    ctx.restore();
  }

  // The transition's own painting (page-turn's shading) goes on LAST and in
  // stage space — inside the save/restore it would be squashed by the same
  // transform it is meant to describe, which is the bug it exists to avoid.
  if (entrance.overlay) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    entrance.overlay(ctx);
    ctx.restore();
  }
}

/** Every icon keyword the deck will draw — what to preload before rendering. */
export function collectIconKeywords(slides: Pick<Slide, 'iconKeywords'>[]): string[] {
  return [...new Set(slides.flatMap((s) => s.iconKeywords).filter(Boolean))];
}

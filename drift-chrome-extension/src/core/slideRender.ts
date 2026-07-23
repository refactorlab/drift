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

import { MAX_BULLETS, type Slide, type TransitionType } from './presentation';
import type { DeckTheme } from './slideTheme';
import { resolveSlideStyle } from './slideTheme';
import { formatTimecode, type SectionTiming } from './slideTiming';
import { CUE_HEADLINE, CUE_RULE, CUE_TITLE, cueBullet, cueLink, type SlideCues } from './slideChoreography';
import { getVisualStyle, type VisualStyle } from './slideStyles';
import { getColorEffect, effectAngle, gradientLine, washStops, type ColorEffect, type WashMode } from './slideColorFx';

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

/** One frame of an animated image, with how long it shows (ms). */
export interface DecodedImageFrame {
  bitmap: CanvasImageSource;
  durationMs: number;
}

/**
 * A decoded per-slide image, ready to draw. Either a single still (PNG/JPEG, or a
 * GIF/WebP the decoder found to hold one frame) or an ANIMATED strip of frames
 * with per-frame durations and a total loop length — so a GIF loops on the canvas
 * (in the preview AND the exported video), which a plain `<img>` drawn once never
 * does. `width`/`height` are the natural pixel size, stored so the contain-fit
 * draw doesn't branch on the source kind. Produced off the render path in
 * useRenderAssets (ImageDecoder), like the logo and background.
 */
export type DecodedSlideImage =
  | { animated: false; source: CanvasImageSource; width: number; height: number }
  | { animated: true; frames: DecodedImageFrame[]; totalMs: number; width: number; height: number };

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
  /** Pre-decoded per-slide images, keyed by SlideImage.id (never the data URI).
   *  A missing id simply draws nothing — the slide's `images` still list it, but
   *  its bitmap is either still decoding or failed, and a placed image must never
   *  be able to abort a frame. Decoded off the render path in useRenderAssets. */
  slideImages?: Map<string, DecodedSlideImage>;
}

/** Which frame of an animated image shows at `ms` into its (looping) timeline. */
export function frameAtMs(dec: Extract<DecodedSlideImage, { animated: true }>, ms: number): CanvasImageSource {
  const { frames, totalMs } = dec;
  if (frames.length === 1 || totalMs <= 0) return frames[0].bitmap;
  // Wrap into [0, totalMs) so the GIF loops; the extra +totalMs guards a caller
  // that passes a negative clock.
  let t = ((ms % totalMs) + totalMs) % totalMs;
  for (const f of frames) {
    if (t < f.durationMs) return f.bitmap;
    t -= f.durationMs;
  }
  return frames[frames.length - 1].bitmap;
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
  accents: string[],
  time: number,
): void {
  if (effect.intensity <= 0) return;
  const cx = STAGE_WIDTH / 2;
  const cy = STAGE_HEIGHT / 2;
  const angle = effectAngle(effect, time);

  // Resolve the direction to the shape we can ACTUALLY draw: conic degrades to a
  // linear wash where the canvas lacks createConicGradient (older engines, the
  // test fakes). washStops then lays out the colour stops for that shape — with
  // one accent this is pixel-identical to the original single-colour wash; with
  // more it blends between them.
  const mode: WashMode =
    effect.direction === 'radial'
      ? 'radial'
      : effect.direction === 'conic' && typeof ctx.createConicGradient === 'function'
        ? 'conic'
        : 'linear';
  const stops = washStops(mode, accents, background, effect.intensity);
  if (stops.length === 0) return;

  ctx.save();
  let g: CanvasGradient;
  if (mode === 'radial') {
    g = ctx.createRadialGradient(cx, cy, 40, cx, cy, Math.hypot(cx, cy));
  } else if (mode === 'conic') {
    g = ctx.createConicGradient((angle * Math.PI) / 180, cx, cy);
  } else {
    const { x0, y0, x1, y1 } = gradientLine(angle, STAGE_WIDTH, STAGE_HEIGHT);
    g = ctx.createLinearGradient(x0, y0, x1, y1);
  }
  for (const s of stops) g.addColorStop(s.offset, withAlpha(s.hex, s.alpha));
  ctx.fillStyle = g;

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

/** Margin from the stage edge for the named anchors. */
export const LOGO_PAD = 72;
/** Base sizes at scale 1 — image box height and text cap size, in stage px. */
export const LOGO_BASE_IMAGE_H = 48;
export const LOGO_BASE_TEXT_PX = 15;

/**
 * Place a logo box of natural size `w`×`h` (already scaled) on the 1280×720
 * stage, returning its top-left corner. Pure and shared: the renderer draws
 * through it, and the design modal's drag overlay measures through it, so the
 * grab box and the exported frame can never disagree.
 *
 * For `'custom'`, {@link DeckTheme.logoCustom} is the box CENTRE — converted to
 * top-left here and clamped so the whole box stays on stage regardless of size.
 */
export function logoBox(
  theme: DeckTheme,
  w: number,
  h: number,
): { x: number; y: number; w: number; h: number } {
  const pos = theme.logoPosition;
  if (pos === 'custom') {
    const c = theme.logoCustom ?? { x: 0.5, y: 0.1 };
    const x = clamp(c.x * STAGE_WIDTH - w / 2, 0, Math.max(0, STAGE_WIDTH - w));
    const y = clamp(c.y * STAGE_HEIGHT - h / 2, 0, Math.max(0, STAGE_HEIGHT - h));
    return { x, y, w, h };
  }
  const x = pos.endsWith('left')
    ? LOGO_PAD
    : pos.endsWith('right')
      ? STAGE_WIDTH - LOGO_PAD - w
      : (STAGE_WIDTH - w) / 2;
  const y = pos.startsWith('top')
    ? LOGO_PAD
    : pos.startsWith('bottom')
      ? STAGE_HEIGHT - LOGO_PAD - h
      : (STAGE_HEIGHT - h) / 2;
  return { x, y, w, h };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function drawLogo(ctx: CanvasRenderingContext2D, theme: DeckTheme, assets: RenderAssets, kit: StyleKit): void {
  const scale = theme.logoScale ?? 1;

  if (assets.logo) {
    const h = LOGO_BASE_IMAGE_H * scale;
    const w = (assets.logo.width / Math.max(1, assets.logo.height)) * h;
    const box = logoBox(theme, w, h);
    ctx.drawImage(assets.logo, box.x, box.y, box.w, box.h);
    return;
  }
  if (!theme.logoText) return;
  ctx.save();
  const fontPx = LOGO_BASE_TEXT_PX * scale;
  ctx.font = kit.font('label', fontPx);
  const w = ctx.measureText(theme.logoText).width;
  // Draw from the top-left of the placed box so text and image share one anchor
  // model (align/baseline tricks would diverge from logoBox on the new anchors).
  const box = logoBox(theme, w, fontPx);
  ctx.fillStyle = withAlpha(theme.foreground, 0.75);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(theme.logoText, box.x, box.y);
  ctx.restore();
}

/**
 * Draw the slide's user-placed images. Each is drawn contain-fit inside its
 * normalised box (no distortion — the user sized the box, they expect the whole
 * picture in it), at the given entrance alpha, in array order so a later image
 * layers over an earlier one.
 *
 * The contain maths are the twin of {@link ./slideImages.containRect} — inlined
 * here because the renderer must not import that DOM-adjacent module, exactly as
 * the background draw inlines coverRect. Both the map lookup and the draw are
 * guarded: a still-decoding or broken bitmap draws nothing rather than throwing.
 */
function drawSlideImages(
  ctx: CanvasRenderingContext2D,
  slide: TimedSlide,
  assets: RenderAssets,
  alpha: number,
  animMs: number,
): void {
  const images = slide.images;
  if (!images || images.length === 0 || !assets.slideImages) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  for (const im of images) {
    const dec = assets.slideImages.get(im.id);
    if (!dec) continue;
    try {
      // An animated image picks its current frame off the loop clock; a still
      // draws its one source. Natural size comes off the decoded record, so a
      // GIF frame and a PNG size the same way.
      const source = dec.animated ? frameAtMs(dec, animMs) : dec.source;
      const boxX = im.x * STAGE_WIDTH;
      const boxY = im.y * STAGE_HEIGHT;
      const boxW = im.w * STAGE_WIDTH;
      const boxH = im.h * STAGE_HEIGHT;
      const iw = dec.width || boxW;
      const ih = dec.height || boxH;
      const scale = Math.min(boxW / iw, boxH / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      ctx.drawImage(source, boxX + (boxW - dw) / 2, boxY + (boxH - dh) / 2, dw, dh);
    } catch {
      /* skip a broken/half-decoded bitmap — the rest of the frame is unaffected */
    }
  }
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

// ── The no-drop guarantee: every point has a STATIC place ────────────────────
//
// A slide's layout is chosen from its content SHAPE, and diversifyLayouts shuffles
// layouts WITHIN a shape family for variety — so a multi-point `detail` slide can
// land on minimal-hero, a `stat` on big-stat. Every layout now RESERVES a place
// for each of its points (up to MAX_RENDERED_BULLETS) and shrinks its type and
// grows its grid to fit them (see fitFont / arrangeGrid / drawFittedList), so no
// point is dropped and none overflows — the points are all on screen at the end,
// each still revealed on its own narration cue. This replaced an earlier scheme
// that CYCLED a single placement through its points one at a time; static fit
// shows the whole slide at once, which is what a dense `items` slide wants.

/** The renderer shows at most this many bullets on one slide — the SAME cap the
 *  content pipeline clips to (presentation.MAX_BULLETS). */
const MAX_RENDERED_BULLETS = MAX_BULLETS;

// ── Responsive static fit ────────────────────────────────────────────────────
//
// "Show every point at once" (up to MAX_BULLETS) needs two things the layouts
// never had: an ARRANGEMENT that grows with the count — a 12-item grid is not a
// 4-item grid with smaller cells — and a FONT that shrinks to keep that
// arrangement legible. Both live here so the layouts share one fit policy rather
// than each inventing its own, the same economy argument as the StyleKit.
//
// The static positions are still REVEALED per narration cue (see `entering`): a
// bullet has a reserved slot from frame one but only fades in when its words are
// spoken, so "see everything at once" (the final frame) and "never before its
// cue" (during playback) are both true. Overflow is impossible by construction —
// a cell's font is chosen so its text fits the cell.

/** A cell's box within the stage, in reading order. */
interface Cell {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface GridArrangement {
  cols: number;
  rows: number;
  cells: Cell[];
}

/** Lay `count` cells out row-major inside `band`, `cols` wide with `gap` between.
 *  A short final row is CENTRED so a 10-of-12 grid doesn't strand a lopsided gap
 *  on the right — the difference between "designed" and "ran out of items". */
function arrangeGrid(
  count: number,
  band: { x: number; y: number; w: number; h: number },
  cols: number,
  gap: number,
): GridArrangement {
  const n = Math.max(1, count);
  const c = Math.max(1, Math.min(cols, n));
  const rows = Math.ceil(n / c);
  const cellW = (band.w - gap * (c - 1)) / c;
  const cellH = (band.h - gap * (rows - 1)) / rows;
  const cells: Cell[] = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / c);
    const col = i - c * row;
    const inRow = row === rows - 1 ? n - c * row : c;
    const rowW = cellW * inRow + gap * (inRow - 1);
    const x0 = band.x + (band.w - rowW) / 2;
    cells.push({ x: x0 + col * (cellW + gap), y: band.y + row * (cellH + gap), w: cellW, h: cellH });
  }
  return { cols: c, rows, cells };
}

/** The result of a fit: the largest legible font for a cell, and how many wrapped
 *  lines that font is allowed before `drawWrapped` elides with `…`. */
interface FontFit {
  font: number;
  lineH: number;
  maxLines: number;
}

/**
 * The shrink-to-fit the renderer was missing. Picks the LARGEST size in `ramp`
 * (tried high→low) at which EVERY one of `texts` wraps into a line count that
 * fits `cellH`, within `cellW`. One size for the whole set on purpose: a uniform
 * type scale is what makes a dense grid read as designed rather than as a ransom
 * note. Falls back to the smallest ramp size (with its own line budget) when even
 * that overflows — `drawWrapped` then elides, so content is signalled, never
 * silently dropped.
 *
 * `hardMaxLines` caps lines regardless of height (a caption that wraps to eight
 * lines is a paragraph, not a caption); the height budget usually bites first.
 */
function fitFont(
  ctx: CanvasRenderingContext2D,
  kit: StyleKit,
  role: 'title' | 'headline' | 'body' | 'label' | 'badge',
  texts: string[],
  cellW: number,
  cellH: number,
  hardMaxLines: number,
  ramp: number[],
  lineK = 1.32,
): FontFit {
  const nonEmpty = texts.filter((t) => t && t.trim());
  const sorted = [...ramp].sort((a, b) => b - a);
  for (const size of sorted) {
    const lineH = Math.round(size * lineK);
    // At least ONE line must fit the cell's HEIGHT, or this size is too tall
    // regardless of width — reject it rather than clamp maxLines to a line that
    // overflows the cell (which is what let a stacked list overlap).
    const maxLines = Math.min(hardMaxLines, Math.floor(cellH / lineH));
    if (maxLines < 1) continue;
    ctx.font = kit.font(role, size);
    const fits = nonEmpty.every(
      (t) => wrapLines(t, cellW, (s) => ctx.measureText(s).width).length <= maxLines,
    );
    if (fits) return { font: size, lineH, maxLines };
  }
  // Nothing fit even the smallest size — the box is genuinely too small. Return
  // the smallest at one line; callers that can (drawFittedList) fall back to
  // cycling, and drawWrapped elides, so this is signalled, never silently dropped.
  const min = sorted[sorted.length - 1];
  return { font: min, lineH: Math.round(min * lineK), maxLines: 1 };
}

/**
 * Render `indices` (into slide.bullets) as a fitted vertical list inside `box` —
 * one row each, centred in its row, revealed on its own cue.
 *
 * A slot that owns several points STACKS them and shows them all at once, the
 * type shrinking to fit, so nothing is dropped and nothing overflows. `drawRow`
 * paints one row given its cell and the shared fit, so a caller keeps its own
 * chrome (a dot, a number, an icon).
 *
 * THE LAST RESORT. When the box is too short to hold every row at even the
 * smallest ramp size (a hero layout handed a dozen long points), stacking them
 * would overlap — so the list falls back to CYCLING: every point takes the WHOLE
 * box in turn, crossfading in place as the narration reaches it. Same `drawRow`,
 * just handed the full box and a crossfade alpha, so the caller is none the wiser.
 * Layouts with room (the grids and lists) never reach this branch.
 */
function drawFittedList(
  a: LayoutArgs,
  indices: number[],
  box: { x: number; y: number; w: number; h: number },
  ramp: number[],
  hardMaxLines: number,
  drawRow: (text: string, index: number, cell: Cell, fit: FontFit) => void,
  // The role the CALLER draws with, so the fit is measured in the same type stack
  // it is rendered in — a title-stack list fitted as body would overflow.
  measureRole: 'title' | 'headline' | 'body' | 'label' | 'badge' = 'body',
): void {
  const { ctx, slide, kit } = a;
  const valid = indices.filter((i) => (slide.bullets[i] ?? '').trim());
  if (!valid.length) return;
  const { cells } = arrangeGrid(valid.length, box, 1, 8);
  const texts = valid.map((i) => slide.bullets[i]);
  const fit = fitFont(ctx, kit, measureRole, texts, box.w, cells[0].h - 4, hardMaxLines, ramp);

  // Static stacking is legible only if a row's cell can hold at least one line.
  if (cells[0].h >= fit.lineH) {
    valid.forEach((idx, k) => {
      entering(a, cueBullet(idx), idx, 12, () => drawRow(slide.bullets[idx], idx, cells[k], fit));
    });
    return;
  }

  // Cycle fallback: one point at a time gets the whole box, refit to that height.
  const whole: Cell = { x: box.x, y: box.y, w: box.w, h: box.h };
  const cycleFit = fitFont(ctx, kit, measureRole, texts, box.w, box.h - 4, hardMaxLines, ramp);
  if ((a.theme.revealMode ?? 'narration') === 'instant') {
    entering(a, cueBullet(valid[0]), valid[0], 12, () => drawRow(slide.bullets[valid[0]], valid[0], whole, cycleFit));
    return;
  }
  for (let k = 0; k < valid.length; k++) {
    const idx = valid[k];
    const enter = reveal(a, cueBullet(idx), idx);
    // The next point's arrival fades this one out, so the two cross over in place.
    const succ = k + 1 < valid.length ? reveal(a, cueBullet(valid[k + 1]), valid[k + 1]) : 0;
    const alpha = Math.max(0, Math.min(1, enter * (1 - succ)));
    if (alpha < 0.01) continue;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(0, (1 - Math.min(1, enter)) * 12);
    drawRow(slide.bullets[idx], idx, whole, cycleFit);
    ctx.restore();
  }
}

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

  // The supporting points sit beneath the rule as a fitted list: each reveals on
  // its own cue and all of them stay on screen, the type shrinking to fit rather
  // than cycling one at a time. A single-point hero is simply a one-row list.
  const bulletIdx = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim());
  const listTop = afterTitle + 118;
  const box = { x: CONTENT_LEFT, y: listTop, w: 940, h: Math.max(64, 662 - listTop) };
  const multi = bulletIdx.length > 1;
  drawFittedList(a, bulletIdx, box, [22, 20, 18, 17, 16, 15, 14], multi ? 2 : 3, (text, _index, cell, fit) => {
    const midY = cell.y + cell.h / 2;
    if (multi) {
      ctx.fillStyle = style.accent;
      ctx.beginPath();
      ctx.arc(cell.x + 5, midY, Math.max(3, Math.round(fit.font * 0.26)), 0, Math.PI * 2);
      ctx.fill();
    }
    const tx = multi ? cell.x + 24 : cell.x;
    const tw = cell.w - (multi ? 24 : 0);
    ctx.fillStyle = withAlpha(style.foreground, 0.72);
    ctx.font = kit.font('body', fit.font);
    const lines = Math.min(fit.maxLines, wrapLines(text, tw, (s) => ctx.measureText(s).width).length);
    const top = midY - ((lines - 1) * fit.lineH) / 2 + fit.font * 0.34;
    drawWrapped(ctx, text, tx, top, tw, fit.lineH, fit.maxLines);
  });
}

function layoutSplitColumns(a: LayoutArgs): void {
  const { ctx, slide, style, kit } = a;
  ctx.font = kit.font('title', 38);
  const titleLines = Math.min(3, wrapLines(slide.title, 400, (s) => ctx.measureText(s).width).length);
  const afterTitle = 292 + titleLines * 46;

  // The right-hand cards live in a fixed band and centre themselves in it. The
  // LEFT column must co-centre with that same band, or a short title floats up
  // top with dead space beneath it while the cards sit centred — the two halves
  // read as unrelated. Measure the left block (icon → rule) and shift it so its
  // centre lands on the band's centre: now both columns share one optical centre
  // and the composition reads as deliberate at any title length or bullet count.
  //
  // The band is centred on the STAGE middle (360) — BAND_TOP 124 + BAND_H/2 236 —
  // so the whole composition sits in the true vertical centre with equal margins
  // top and bottom, rather than riding low. Both columns follow this centre.
  const BAND_H = 472;
  const bandCenter = STAGE_HEIGHT / 2;
  const BAND_TOP = bandCenter - BAND_H / 2;
  const ICON_Y = 180;
  const leftBlockBottom = afterTitle + 100; // rule sits at afterTitle+96 (+4 tall)
  const dyLeft = bandCenter - (ICON_Y + leftBlockBottom) / 2;

  entering(a, CUE_TITLE, 0, 14, (p) => {
    drawIcon(ctx, a.assets, slide.iconKeywords[0], CONTENT_LEFT, ICON_Y + dyLeft, 56, p);
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 38);
    drawWrapped(ctx, slide.title, CONTENT_LEFT, 292 + dyLeft, 400, 46, 3);
  });

  entering(a, CUE_HEADLINE, 1, 12, () => {
    ctx.fillStyle = style.accent;
    ctx.font = kit.font('label', 13);
    drawWrapped(ctx, kit.label(slide.headline), CONTENT_LEFT, afterTitle + 24 + dyLeft, 400, 20, 3);
  });

  entering(a, CUE_RULE, 1, 0, (p) => {
    kit.rule(ctx, CONTENT_LEFT, afterTitle + 96 + dyLeft, 48 * p, 4, style.accent);
  });

  // The points fill a fixed band down the right side, one row each, centred in
  // the band. Up to four keep the CARD treatment (a panel per row); past that the
  // panels would read as a table, so the rows drop to a plain dot + text list — a
  // narrower cousin of bullet-list — and the type shrinks to fit (fitFont). Either
  // way every point has a static row and reveals on its own cue; nothing overflows
  // and nothing is dropped, 1 through 12.
  const items = slide.bullets.slice(0, MAX_RENDERED_BULLETS).filter((b) => b.trim());
  const count = Math.max(1, items.length);
  const usePanel = count <= 4;
  const rightBand = { x: 560, y: BAND_TOP, w: 632, h: BAND_H };
  const { cells } = arrangeGrid(count, rightBand, 1, usePanel ? 14 : 8);
  const dotX = cells[0].x + 22;
  const textX = cells[0].x + 44;
  const textW = rightBand.w - 44 - 20;
  const fit = fitFont(ctx, kit, 'body', items, textW, cells[0].h - (usePanel ? 12 : 4), usePanel ? 3 : 2, [17, 16, 15, 14, 13]);

  items.forEach((bullet, i) => {
    const cell = cells[i];
    const midY = cell.y + cell.h / 2;
    entering(a, cueBullet(i), i, 22, () => {
      if (usePanel) kit.panel(ctx, cell.x, cell.y, cell.w, cell.h);
      ctx.font = kit.font('body', fit.font);
      // Vertically centre the (possibly wrapped) text on the row and sit the dot
      // on that same optical centre, so dot and line read as one row.
      const lines = Math.min(fit.maxLines, wrapLines(bullet, textW, (s) => ctx.measureText(s).width).length);
      const textTop = midY - ((lines - 1) * fit.lineH) / 2 + fit.font * 0.34;
      ctx.fillStyle = style.accent;
      ctx.beginPath();
      ctx.arc(dotX, midY, Math.max(4, Math.round(fit.font * 0.32)), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = withAlpha(style.foreground, 0.92);
      drawWrapped(ctx, bullet, textX, textTop, textW, fit.lineH, fit.maxLines);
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

  // Two focus panels. Points are split CONTIGUOUSLY — first half left, second half
  // right — and each panel STACKS its share as a fitted numbered list (all shown at
  // once, type shrinking to fit) rather than cycling through them. The panel is
  // static chrome; it enters with its first owned point.
  const valid = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim()).slice(0, MAX_RENDERED_BULLETS);
  const n = valid.length;
  const slotCount = n <= 1 ? 1 : 2;
  const half = Math.ceil(n / slotCount);
  const panelW = 512;
  const numW = 42;
  for (let slot = 0; slot < slotCount; slot++) {
    const idxs = valid.slice(slot * half, slot * half + half);
    if (!idxs.length) continue;
    const px = slotCount === 1 ? 384 : slot === 0 ? 104 : 664;
    entering(a, cueBullet(idxs[0]), idxs[0], 22, () => kit.panel(ctx, px, 372, panelW, 232));
    const box = { x: px + 32 + numW, y: 388, w: panelW - 64 - numW, h: 204 };
    drawFittedList(a, idxs, box, [22, 20, 19, 18, 17, 16, 15, 14], 3, (text, index, cell, fit) => {
      const ord = valid.indexOf(index) + 1;
      const midY = cell.y + cell.h / 2;
      ctx.textAlign = 'left';
      ctx.fillStyle = style.accent;
      ctx.font = kit.font('label', Math.max(11, Math.round(fit.font * 0.75)));
      ctx.textBaseline = 'middle';
      ctx.fillText(ord < 10 ? `0${ord}` : String(ord), cell.x - numW, midY);
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = withAlpha(style.foreground, 0.9);
      ctx.font = kit.font('body', fit.font);
      const lines = Math.min(fit.maxLines, wrapLines(text, cell.w, (s) => ctx.measureText(s).width).length);
      const top = midY - ((lines - 1) * fit.lineH) / 2 + fit.font * 0.34;
      drawWrapped(ctx, text, cell.x, top, cell.w, fit.lineH, fit.maxLines);
    });
  }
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

  // A card per point, arranged as a balanced grid: one row up to four wide, then
  // two rows, then three (12 = 4×3). Card size, icon and type all scale to the
  // cell (fitFont), so the grid grows in DENSITY rather than shrinking every card
  // into a sliver the way the old single-row `cardW/count` did past four points.
  // The card's ICON shares the bullet's cue: a pictogram on its own beat reads as
  // decoration, not as a label — one cue, one idea. Static cells, per-card reveal.
  const items = slide.bullets.slice(0, MAX_RENDERED_BULLETS).filter((b) => b.trim());
  const count = Math.max(1, items.length);
  const rows = Math.ceil(count / 4);
  const cols = Math.ceil(count / rows);
  const band = { x: CONTENT_LEFT, y: 240, w: STAGE_WIDTH - CONTENT_LEFT * 2, h: 420 };
  const { cells } = arrangeGrid(count, band, cols, 20);
  const pad = Math.max(14, Math.round(Math.min(cells[0].w, cells[0].h) * 0.11));
  const iconSize = Math.max(24, Math.min(48, Math.round(cells[0].h * 0.26)));
  const fit = fitFont(ctx, kit, 'body', items, cells[0].w - pad * 2, cells[0].h - iconSize - pad * 2 - 12, 6, [18, 17, 16, 15, 14, 13, 12]);

  items.forEach((bullet, i) => {
    const cell = cells[i];
    const cxp = cell.x + cell.w / 2;
    const cyp = cell.y + cell.h / 2;
    entering(a, cueBullet(i), i, 0, (p) => {
      const s = 0.96 + p * 0.04;
      ctx.translate(cxp, cyp);
      ctx.scale(s, s);
      ctx.translate(-cxp, -cyp);
      kit.panel(ctx, cell.x, cell.y, cell.w, cell.h, { stroke: withAlpha(style.accent, 0.28) });
      drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], cell.x + pad, cell.y + pad, iconSize, p);
      ctx.fillStyle = withAlpha(style.foreground, 0.88);
      ctx.font = kit.font('body', fit.font);
      drawWrapped(ctx, bullet, cell.x + pad, cell.y + pad + iconSize + fit.font, cell.w - pad * 2, fit.lineH, fit.maxLines);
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

  // Steps flow left-to-right, wrapping into rows past five so a twelve-step
  // process is a 4×3 grid of numbered cards rather than twelve slivers. The step
  // NUMBER carries the order across a row break; the → connector is drawn only
  // between horizontally-adjacent cards. Card, badge, icon and type scale to the
  // cell (fitFont). The connector rides `cueLink` so it draws as the narration
  // travels between two steps — the motion the diagram describes.
  const items = slide.bullets.slice(0, MAX_RENDERED_BULLETS).filter((b) => b.trim());
  const count = Math.max(1, items.length);
  const perRow = count <= 5 ? count : 4;
  const rows = Math.ceil(count / perRow);
  const cols = Math.ceil(count / rows);
  const arrow = 40;
  const band = { x: CONTENT_LEFT, y: 236, w: STAGE_WIDTH - CONTENT_LEFT * 2, h: 420 };
  const { cells } = arrangeGrid(count, band, cols, arrow);
  const pad = Math.max(14, Math.round(Math.min(cells[0].w, cells[0].h) * 0.1));
  const badgeR = Math.max(13, Math.min(20, Math.round(cells[0].h * 0.1)));
  const iconSize = Math.max(22, Math.min(40, Math.round(cells[0].h * 0.19)));
  const fit = fitFont(ctx, kit, 'body', items, cells[0].w - pad * 2, cells[0].h - badgeR * 2 - pad * 2 - 8, 5, [16, 15, 14, 13, 12]);

  items.forEach((bullet, i) => {
    const cell = cells[i];
    const cxp = cell.x + cell.w / 2;
    const cyp = cell.y + cell.h / 2;
    entering(a, cueBullet(i), i, 0, (p) => {
      const s = 0.9 + p * 0.1;
      ctx.translate(cxp, cyp);
      ctx.scale(s, s);
      ctx.translate(-cxp, -cyp);

      kit.panel(ctx, cell.x, cell.y, cell.w, cell.h);
      // Step number badge — the ordering IS the message in a process layout.
      kit.badge(ctx, cell.x + pad + badgeR, cell.y + pad + badgeR, badgeR, style.accent);
      ctx.save();
      ctx.fillStyle = style.accent;
      ctx.font = kit.font('badge', Math.round(badgeR * 0.8));
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), cell.x + pad + badgeR, cell.y + pad + badgeR + 1);
      ctx.restore();

      drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], cell.x + cell.w - pad - iconSize, cell.y + pad, iconSize, p);
      ctx.fillStyle = withAlpha(style.foreground, 0.9);
      ctx.font = kit.font('body', fit.font);
      drawWrapped(ctx, bullet, cell.x + pad, cell.y + pad + badgeR * 2 + fit.font, cell.w - pad * 2, fit.lineH, fit.maxLines);
    });

    const sameRowNext = i < count - 1 && cells[i + 1].y === cell.y;
    if (sameRowNext) {
      entering(a, cueLink(i), i + 0.5, 0, () => {
        ctx.fillStyle = style.accent;
        ctx.font = kit.font('headline', Math.min(26, Math.round(arrow * 0.6)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('→', (cell.x + cell.w + cells[i + 1].x) / 2, cyp);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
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

  // Two opposed sides — accent vs neutral. Points split CONTIGUOUSLY (first half
  // one side, second half the other) and each side STACKS its share as a fitted
  // list under its icon, all shown at once, rather than cycling through them. The
  // panel + icon are static chrome (they enter with the side's first point).
  const valid = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim()).slice(0, MAX_RENDERED_BULLETS);
  const n = valid.length;
  const slotCount = n <= 1 ? 1 : 2;
  const half = Math.ceil(n / slotCount);
  for (let slot = 0; slot < slotCount; slot++) {
    const idxs = valid.slice(slot * half, slot * half + half);
    if (!idxs.length) continue;
    const x = slot === 0 ? CONTENT_LEFT : 664;
    entering(a, cueBullet(idxs[0]), idxs[0], 0, (p) => {
      const s = 0.92 + p * 0.08;
      ctx.translate(x + 264, 400);
      ctx.scale(s, s);
      ctx.translate(-(x + 264), -400);
      const fill = slot === 0 ? withAlpha(style.accent, 0.1) : withAlpha(style.foreground, 0.04);
      const stroke = slot === 0 ? withAlpha(style.accent, 0.35) : withAlpha(style.foreground, 0.12);
      kit.panel(ctx, x, 250, 528, 306, { fill, stroke });
      drawIcon(ctx, a.assets, slide.iconKeywords[idxs[0] + 1] ?? slide.iconKeywords[0], x + 40, 288, 42, p);
    });
    const multi = idxs.length > 1;
    const box = { x: x + 40, y: 356, w: 448, h: 184 };
    drawFittedList(a, idxs, box, [18, 17, 16, 15, 14, 13], multi ? 3 : 5, (text, _index, cell, fit) => {
      const midY = cell.y + cell.h / 2;
      if (multi) {
        ctx.fillStyle = slot === 0 ? style.accent : withAlpha(style.foreground, 0.5);
        ctx.beginPath();
        ctx.arc(cell.x + 4, midY, Math.max(3, Math.round(fit.font * 0.28)), 0, Math.PI * 2);
        ctx.fill();
      }
      const tx = multi ? cell.x + 22 : cell.x;
      const tw = cell.w - (multi ? 22 : 0);
      ctx.fillStyle = withAlpha(style.foreground, 0.92);
      ctx.font = kit.font('body', fit.font);
      const lines = Math.min(fit.maxLines, wrapLines(text, tw, (s) => ctx.measureText(s).width).length);
      const top = midY - ((lines - 1) * fit.lineH) / 2 + fit.font * 0.34;
      drawWrapped(ctx, text, tx, top, tw, fit.lineH, fit.maxLines);
    });
  }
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
  // quote itself, so this never repeats what is already on screen. It rides the
  // RULE's cue rather than bullet 0's: the bullets are the quotation's supporting
  // points now, and each keeps its own cue in the strip below.
  if (slide.title && slide.headline) {
    entering(a, CUE_RULE, 3, 12, () => {
      ctx.textAlign = 'center';
      ctx.fillStyle = withAlpha(style.foreground, 0.66);
      ctx.font = kit.font('label', 17);
      ctx.fillText(kit.label(slide.title), STAGE_WIDTH / 2, 522);
    });
  }

  // The quotation's supporting points sit centred below the attribution as a
  // fitted list — each revealed as the narration reaches it, all remaining on
  // screen, the type shrinking to fit rather than cycling. The words stay the focus.
  const quoteIdx = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim());
  drawFittedList(a, quoteIdx, { x: 190, y: 556, w: STAGE_WIDTH - 380, h: 116 }, [19, 18, 17, 16, 15, 14], 2, (text, _index, cell, fit) => {
    const midY = cell.y + cell.h / 2;
    ctx.textAlign = 'center';
    ctx.fillStyle = withAlpha(style.foreground, 0.7);
    ctx.font = kit.font('body', fit.font);
    const lines = Math.min(fit.maxLines, wrapLines(text, cell.w, (s) => ctx.measureText(s).width).length);
    const top = midY - ((lines - 1) * fit.lineH) / 2 + fit.font * 0.34;
    drawWrapped(ctx, text, cell.x + cell.w / 2, top, cell.w, fit.lineH, fit.maxLines);
    ctx.textAlign = 'left';
  });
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

  // The number leads and holds; the caption line beneath it CYCLES through the
  // slide's points, each crossfading in place as its words are spoken — so a stat
  // slide with several points keeps them all instead of showing only the first.
  const drawCaption = (text: string) => {
    ctx.textAlign = 'center';
    ctx.fillStyle = withAlpha(style.foreground, 0.8);
    ctx.font = kit.font('body', 21);
    drawWrapped(ctx, text, STAGE_WIDTH / 2, 470, 860, 30, 2);
    ctx.textAlign = 'left';
  };
  const captionIndices = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim());
  if (captionIndices.length <= 1) {
    const idx = captionIndices[0];
    if (idx != null) entering(a, cueBullet(idx), idx, 14, () => drawCaption(slide.bullets[idx]));
    else if (slide.headline) entering(a, cueBullet(0), 2, 14, () => drawCaption(slide.headline));
  } else {
    // Several points under one figure: a fitted centred list, all shown at once
    // beneath the number, rather than one caption cycling through them.
    drawFittedList(a, captionIndices, { x: 210, y: 452, w: STAGE_WIDTH - 420, h: 200 }, [21, 20, 18, 17, 16, 15, 14], 2, (text, _index, cell, fit) => {
      const midY = cell.y + cell.h / 2;
      ctx.textAlign = 'center';
      ctx.fillStyle = withAlpha(style.foreground, 0.8);
      ctx.font = kit.font('body', fit.font);
      const lines = Math.min(fit.maxLines, wrapLines(text, cell.w, (s) => ctx.measureText(s).width).length);
      const top = midY - ((lines - 1) * fit.lineH) / 2 + fit.font * 0.34;
      drawWrapped(ctx, text, cell.x + cell.w / 2, top, cell.w, fit.lineH, fit.maxLines);
      ctx.textAlign = 'left';
    });
  }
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

  const items = slide.bullets.slice(0, MAX_RENDERED_BULLETS).filter((b) => b.trim());
  const count = Math.max(1, items.length);

  // Up to five events read best on a HORIZONTAL spine — the spacing carries the
  // meaning. Past that the alternating labels would collide, so the spine turns
  // VERTICAL (nodes down the left, labels to their right), which scales cleanly to
  // twelve. Both branches place every node statically and reveal each on its cue.
  if (count <= 5) {
    const spineY = 372;
    const left = CONTENT_LEFT + 24;
    const span = STAGE_WIDTH - (CONTENT_LEFT + 24) * 2;
    const step = count > 1 ? span / (count - 1) : 0;
    const labelW = count > 1 ? Math.min(240, step - 20) : 240;

    // The rail WIPES in left-to-right ahead of the nodes, so the eye is already
    // travelling in reading order when the first node lands on it.
    entering(a, CUE_RULE, 0.5, 0, (p) => {
      kit.rule(ctx, left, spineY - 2, span * p, 4, withAlpha(style.accent, 0.45));
    });

    const fit = fitFont(ctx, kit, 'body', items, labelW, 66, 3, [16, 15, 14, 13]);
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

        // Alternate above/below the spine so the labels never collide.
        const above = i % 2 === 0;
        ctx.fillStyle = withAlpha(style.foreground, 0.88);
        ctx.font = kit.font('body', fit.font);
        ctx.textAlign = 'center';
        const lines = wrapLines(bullet, labelW, (t) => ctx.measureText(t).width).slice(0, fit.maxLines);
        const y = above ? spineY - 44 - (lines.length - 1) * fit.lineH : spineY + 46;
        lines.forEach((line, k) => ctx.fillText(line, x, y + k * fit.lineH));
        ctx.textAlign = 'left';
      });
    });
    return;
  }

  // Vertical spine: one row per event, node on the rail, label to its right.
  const top = 214;
  const bottom = 662;
  const spineX = CONTENT_LEFT + 26;
  const rowH = (bottom - top) / count;
  const nodeR = Math.max(9, Math.min(14, Math.round(rowH * 0.22)));
  const labelX = spineX + 42;
  const labelW = STAGE_WIDTH - labelX - CONTENT_LEFT;
  const fit = fitFont(ctx, kit, 'body', items, labelW, rowH - 6, 2, [18, 17, 16, 15, 14, 13]);

  entering(a, CUE_RULE, 0.5, 0, (p) => {
    ctx.fillStyle = withAlpha(style.accent, 0.4);
    ctx.fillRect(spineX - 2, top, 4, (bottom - top) * p);
  });

  items.forEach((bullet, i) => {
    const cy = top + rowH * (i + 0.5);
    entering(a, cueBullet(i), i + 1, 0, (p) => {
      kit.badge(ctx, spineX, cy, nodeR + p * 2, style.accent);
      ctx.save();
      ctx.fillStyle = style.accent;
      ctx.font = kit.font('badge', Math.round(nodeR * 0.85));
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), spineX, cy + 1);
      ctx.restore();

      ctx.fillStyle = withAlpha(style.foreground, 0.88);
      ctx.font = kit.font('body', fit.font);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const lines = wrapLines(bullet, labelW, (t) => ctx.measureText(t).width).slice(0, fit.maxLines);
      const y0 = cy - ((lines.length - 1) * fit.lineH) / 2;
      lines.forEach((line, k) => ctx.fillText(line, labelX, y0 + k * fit.lineH));
      ctx.textBaseline = 'alphabetic';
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

  // A divider is deliberately sparse — but when one carries points (a shuffled
  // `divider` slide can), they sit centred below the headline as a fitted list,
  // each revealed as it is spoken. No-ops for the usual point-free break, so its
  // calm holds.
  const dividerIdx = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim());
  drawFittedList(a, dividerIdx, { x: 230, y: titleBottom + 92, w: STAGE_WIDTH - 460, h: 120 }, [18, 17, 16, 15, 14], 2, (text, _index, cell, fit) => {
    const midY = cell.y + cell.h / 2;
    ctx.textAlign = 'center';
    ctx.fillStyle = withAlpha(style.foreground, 0.66);
    ctx.font = kit.font('body', fit.font);
    const lines = Math.min(fit.maxLines, wrapLines(text, cell.w, (s) => ctx.measureText(s).width).length);
    const top = midY - ((lines - 1) * fit.lineH) / 2 + fit.font * 0.34;
    drawWrapped(ctx, text, cell.x + cell.w / 2, top, cell.w, fit.lineH, fit.maxLines);
    ctx.textAlign = 'left';
  });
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

  // Every point gets its own row in one column: the stage is wide (1104px), so a
  // short point stays a single readable line even at twelve rows. The band is
  // divided evenly by the count and the type shrinks a notch per density band
  // (fitFont), so the list never marches off the bottom the way the old fixed
  // `306 + i*74` pitch did past four rows. Positions are static; each row still
  // reveals on its own cue.
  const items = slide.bullets.slice(0, MAX_RENDERED_BULLETS).filter((b) => b.trim());
  const count = Math.max(1, items.length);
  const band = { x: CONTENT_LEFT, y: 296, w: STAGE_WIDTH - CONTENT_LEFT * 2, h: 372 };
  const { cells } = arrangeGrid(count, band, 1, 6);
  const markerGap = 34;
  const textW = cells[0].w - markerGap;
  const fit = fitFont(ctx, kit, 'body', items, textW, cells[0].h, 2, [21, 20, 18, 17, 16, 15, 14, 13]);

  items.forEach((bullet, i) => {
    const cell = cells[i];
    // Baseline sits one ascent below the cell top; the marker rides that line's
    // optical centre. A marker per row rather than a panel per row: rows of
    // panels read as a table, a different claim about the content.
    const baseline = cell.y + fit.font;
    entering(a, cueBullet(i), i + 1, 14, () => {
      kit.badge(ctx, cell.x + 8, baseline - fit.font * 0.32, Math.max(5, Math.round(fit.font * 0.3)), style.accent);
      ctx.fillStyle = withAlpha(style.foreground, 0.9);
      ctx.font = kit.font('body', fit.font);
      drawWrapped(ctx, bullet, cell.x + markerGap, baseline, textW, fit.lineH, fit.maxLines);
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

  // A single row of pictograms up to six wide; past that it wraps into a balanced
  // grid (two rows of up to six) rather than squeezing twelve cells into one
  // unreadable row. The icon scales with its cell and the caption shrinks to fit
  // (fitFont), so an eight-item icon-row is a smaller version of a four-item one,
  // not a broken one. Static cells, per-icon reveal.
  const items = slide.bullets.slice(0, MAX_RENDERED_BULLETS).filter((b) => b.trim());
  const count = Math.max(1, items.length);
  const rows = Math.ceil(count / 6);
  const cols = Math.ceil(count / rows);
  const band = { x: CONTENT_LEFT, y: 288, w: STAGE_WIDTH - CONTENT_LEFT * 2, h: 372 };
  const { cells } = arrangeGrid(count, band, cols, 24);
  const iconSize = Math.max(30, Math.min(72, Math.round(cells[0].h * 0.42)));
  const fit = fitFont(ctx, kit, 'body', items, cells[0].w - 20, cells[0].h - iconSize - 20, 3, [18, 17, 16, 15, 14, 13, 12]);

  items.forEach((bullet, i) => {
    const cell = cells[i];
    const cx = cell.x + cell.w / 2;
    entering(a, cueBullet(i), i + 1, 16, (p) => {
      drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], cx - iconSize / 2, cell.y + 4, iconSize, p);
      ctx.textAlign = 'center';
      ctx.fillStyle = withAlpha(style.foreground, 0.88);
      ctx.font = kit.font('body', fit.font);
      drawWrapped(ctx, bullet, cx, cell.y + iconSize + 26, cell.w - 16, fit.lineH, fit.maxLines);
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

  // Up to three figure columns. Points split CONTIGUOUSLY across the columns and
  // each column STACKS its share (figure over caption) rather than cycling — so a
  // metrics slide with more than three figures shrinks each figure to fit its
  // stacked cell instead of hiding the extras. The panel is static chrome.
  const valid = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim()).slice(0, MAX_RENDERED_BULLETS);
  const n = Math.max(1, valid.length);
  const slotCount = Math.min(3, n);
  const colW = (STAGE_WIDTH - CONTENT_LEFT * 2) / slotCount;
  const per = Math.ceil(n / slotCount);
  for (let slot = 0; slot < slotCount; slot++) {
    const idxs = valid.slice(slot * per, slot * per + per);
    if (!idxs.length) continue;
    const x = CONTENT_LEFT + colW * slot;
    entering(a, cueBullet(idxs[0]), idxs[0] + 1, 18, () => kit.panel(ctx, x + 10, 282, colW - 20, 240));
    const box = { x: x + 18, y: 300, w: colW - 36, h: 204 };
    const many = idxs.length;
    drawFittedList(a, idxs, box, [30, 26, 22, 20, 18, 16, 14], 2, (text, index, cell, fit) => {
      const stat = extractStat(text);
      const cx = cell.x + cell.w / 2;
      const midY = cell.y + cell.h / 2;
      const statFont = Math.min(Math.round(cell.h * 0.46), many === 1 ? 58 : many === 2 ? 40 : 30);
      // The point minus its figure — repeating the number under itself reads as a stutter.
      const caption = stat ? text.replace(stat, '').replace(/^[\s—–-]+/, '').trim() || text : text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = style.accent;
      ctx.font = kit.font('title', stat ? statFont : Math.round(statFont * 0.62));
      ctx.fillText(stat ?? String(index + 1), cx, midY - 4);
      ctx.fillStyle = withAlpha(style.foreground, 0.82);
      ctx.font = kit.font('body', fit.font);
      drawWrapped(ctx, caption, cx, midY + fit.font + 6, cell.w - 8, fit.lineH, fit.maxLines);
      ctx.textAlign = 'left';
    });
  }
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

  // The whole stage IS the placement. Each point takes it in turn, crossfading in
  // place as the narration moves from one to the next — the spotlight literally
  // moving between the slide's points. With no points it falls back to the headline.
  const drawHero = (text: string) => {
    ctx.textAlign = 'center';
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', 50);
    drawWrapped(ctx, text, STAGE_WIDTH / 2, 350, 1000, 64, 3);
    ctx.textAlign = 'left';
  };
  const heroIndices = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim());
  if (heroIndices.length <= 1) {
    const idx = heroIndices[0];
    if (idx != null) entering(a, cueBullet(idx), idx, 20, () => drawHero(slide.bullets[idx]));
    else entering(a, CUE_HEADLINE, 1, 20, () => drawHero(slide.headline || slide.title));
  } else {
    // Several points: the spotlight widens to hold them all as a fitted centred
    // list, the type shrinking with the count, rather than moving between them.
    drawFittedList(
      a,
      heroIndices,
      { x: 140, y: 290, w: STAGE_WIDTH - 280, h: 208 },
      [40, 34, 30, 26, 22, 20, 18],
      2,
      (text, _index, cell, fit) => {
        const midY = cell.y + cell.h / 2;
        ctx.textAlign = 'center';
        ctx.fillStyle = style.foreground;
        ctx.font = kit.font('title', fit.font);
        const lines = Math.min(fit.maxLines, wrapLines(text, cell.w, (s) => ctx.measureText(s).width).length);
        const top = midY - ((lines - 1) * fit.lineH) / 2 + fit.font * 0.34;
        drawWrapped(ctx, text, cell.x + cell.w / 2, top, cell.w, fit.lineH, fit.maxLines);
        ctx.textAlign = 'left';
      },
      'title',
    );
  }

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
  /** Wall clock (ms) that drives ANIMATED image (GIF) frame selection, so a GIF
   *  loops on its own timeline independent of the paused deck. Omitted on the
   *  export/test path, where it falls back to `time*1000` — which makes GIFs
   *  animate across the exported video's frames for free. */
  nowMs?: number,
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

  // Per-slide MOTION + colour effect resolve the same way colours do: an override
  // wins, else the deck value. Built once and threaded wherever the render reads
  // motion (the entrance spring, and element choreography via LayoutArgs.theme)
  // or the colour wash — so pinning a slide's feel/effect carries into the
  // export, and clearing it falls straight back to the deck.
  const motionTheme: DeckTheme = {
    ...theme,
    revealMode: slide.overrides?.revealMode ?? theme.revealMode,
    staggerFrames: slide.overrides?.staggerFrames ?? theme.staggerFrames,
    spring: slide.overrides?.spring ?? theme.spring,
    colorEffectId: slide.overrides?.colorEffectId ?? theme.colorEffectId,
  };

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
  const effect = getColorEffect(motionTheme.colorEffectId);
  // The resolved accent palette, primary first — a per-slide override moves the
  // whole wash with it. Absent extras drop out, so a one-accent deck washes with
  // one colour exactly as before.
  const washAccents = [style.accent, style.accent2, style.accent3].filter((c): c is string => !!c);
  if (effect.intensity > 0) paintColorEffect(ctx, effect, style.background, washAccents, time);

  const localFrame = Math.max(0, (time - slide.start) * FPS);
  const progress = spring({ frame: localFrame, ...motionTheme.spring });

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
  (LAYOUTS[style.layout] ?? layoutMinimalHero)({ ctx, slide, style, theme: motionTheme, kit, assets, localFrame, time });

  // User-placed images sit ON TOP of the slide's own content, inside the
  // transition group so they ride the same entrance the text does. They are the
  // one visual the user positions by hand — showing them above, the way every
  // slide editor floats an inserted picture, keeps "what I placed is what I see"
  // true. globalAlpha is reasserted to the entrance value because a layout may
  // have left it elsewhere; each draw is guarded because, like the background, a
  // half-decoded bitmap is decoration and must never abort the frame. The GIF
  // clock is the wall clock when given (so it loops while paused), else deck ms.
  drawSlideImages(ctx, slide, assets, entrance.alpha, nowMs ?? time * 1000);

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

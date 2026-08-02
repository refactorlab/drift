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
import {
  contentBandBelow,
  customFrames,
  effectiveColumns,
  normalizeCustomSpec,
  pointGap as containerGap,
  type CustomLayoutSpec,
} from './slideCustomLayout';
import type { DeckTheme, LogoPosition, ResolvedLogo } from './slideTheme';
import { resolveSlideLogo, resolveSlideStyle } from './slideTheme';
import { formatTimecode, type SectionTiming } from './slideTiming';
import { CUE_HEADLINE, CUE_RULE, CUE_SUBHEAD, CUE_TITLE, cueBullet, cueLink, type SlideCues } from './slideChoreography';
import { getVisualStyle, type VisualStyle } from './slideStyles';
import { getColorEffect, effectAngle, gradientLine, washStops, type ColorEffect, type WashMode } from './slideColorFx';
// The layouts paint through this narrow interface rather than through
// `CanvasRenderingContext2D` itself, so the SAME layout code can also paint into
// the vector recorder the Illustrator export is built on. A real 2D context
// satisfies it structurally, so every existing caller — the stage, the
// thumbnails, both video encoders — passes its context through unchanged.
import type { DrawingSurface } from './export/drawingSurface';
// Icons are drawn as real geometry through this, not blitted as bitmaps — which
// is what puts editable icon artwork in the PDF export instead of an embedded
// 24px PNG, and what lets a per-slide accent override reach its own icon.
import { drawVectorIcon, type VectorIcon } from './iconVector';
// THE RULESET. Margins, the type scale, the gaps between blocks and the
// readable line length are all DERIVED from this module rather than typed into
// each layout — so "8% margin" and "body is 40% of the title" are facts with one
// definition, checkable by slideDesignAudit and true on any canvas size.
import {
  ASCENT_EM,
  CARD_PAD,
  CPL,
  GRID_GAP,
  RULE_H,
  RULE_W,
  SAFE,
  TIER_LEADING,
  TIER_MAX_LINES,
  blockBottom,
  bodyRamp,
  capLineWidth,
  centreTop,
  chromeToCopyGap,
  elementPad,
  flushBaseline,
  fontSizeOf,
  inset,
  alignAnchor,
  lineWidthFor,
  clampPointGap,
  markAir,
  pointGap,
  promotedBody,
  gutter as columnGutter,
  pullWordDown,
  ruleAir,
  spacingBody,
  tierGaps,
  tierScale,
  type Box,
  type TierAlign,
  type TierGaps,
  type TierScale,
} from './slideDesignSystem';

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
  /** keyword → rasterised, tinted icon. Missing keys simply draw no icon.
   *  The FALLBACK route now — see `iconVectors`. */
  icons: Map<string, HTMLImageElement>;
  /** keyword → parsed vector artwork, PREFERRED over `icons` when present.
   *
   *  Optional so every existing caller keeps working unchanged and simply keeps
   *  drawing bitmaps. Parsed synchronously off the resolved SVG (there is no
   *  decode to await, unlike a bitmap), so unlike every other asset here this one
   *  is never "still loading". */
  iconVectors?: Map<string, VectorIcon>;
  /** Pre-decoded logo bitmap, or null when the logo is text-only/unset. */
  logo: HTMLImageElement | null;
  /** Pre-decoded PER-SLIDE logo bitmaps, keyed by their data URI (not by slide
   *  index — several slides may carry the same partner mark, and one decode should
   *  serve them all). A missing key simply draws the slide's text logo, or nothing:
   *  a still-decoding brand mark must never abort a frame, exactly as with
   *  `slideImages`. Decoded off the render path in useRenderAssets. */
  slideLogos?: Map<string, HTMLImageElement>;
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

/**
 * Word-wrap `text` to `maxWidth` using an injected measurer (so this is pure and
 * testable without a canvas). Never drops a word.
 *
 * A word LONGER than the line is broken across lines, character by character,
 * rather than given its own overflowing line. That used to be the behaviour, and
 * it is the one hole through which real content could still escape the safe
 * frame: wrapping only breaks on whitespace, so anything with no spaces in it —
 * a URL, a commit hash, a long identifier, the `=====` rule a real fixture
 * carries — walked straight off the stage no matter what width the layout had
 * fitted for. Every layout wraps through here, so breaking it here is what makes
 * the frame guarantee unconditional instead of "as long as the words are short".
 */
export function wrapLines(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];

  /** Split a single over-long word into the widest pieces that each fit. */
  const shatter = (word: string): string[] => {
    const pieces: string[] = [];
    let piece = '';
    for (const ch of word) {
      if (piece && measure(piece + ch) > maxWidth) {
        pieces.push(piece);
        piece = ch;
      } else {
        piece += ch;
      }
    }
    // A single character wider than the line can't be broken any further; it
    // still has to be emitted, or the word would silently vanish.
    if (piece) pieces.push(piece);
    return pieces;
  };

  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate) <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    if (measure(word) <= maxWidth) {
      line = word;
      continue;
    }
    // Over-long: lay down every full piece and carry the remainder, so the next
    // word can still share that last line.
    const pieces = shatter(word);
    lines.push(...pieces.slice(0, -1));
    line = pieces[pieces.length - 1] ?? '';
  }
  if (line) lines.push(line);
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
  ctx: DrawingSurface,
  transition: TransitionType,
  p: number,
): { alpha: number; overlay?: (ctx: DrawingSurface) => void } {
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

/**
 * The widest a block may be set at the context's CURRENT font — §3's 60–75
 * character band, measured rather than assumed.
 *
 * `capLineWidth` can work from the font SIZE alone (0.52em is a fair mean), and
 * that is what the pure design system does when no canvas is available. But the
 * deck's styles ship genuinely different stacks — a condensed display face and a
 * wide serif differ by ~15% in mean advance — so the size-only estimate can put a
 * column at 71 characters in one style and 79 in another, and 79 is outside the
 * rule. Here there IS a canvas, so the real mean advance is measured.
 *
 * Cached per surface AND per font string, because this is called for every block
 * of every frame: at 30fps a measureText per draw is avoidable work, and the
 * answer only changes when the font string does. The WeakMap keys on the surface
 * so the vector recorder and the 2D canvas cannot inherit each other's metrics.
 */
const advanceCache = new WeakMap<object, Map<string, number>>();
function readableWidth(ctx: DrawingSurface, maxWidth: number): number {
  const font = ctx.font;
  let perFont = advanceCache.get(ctx as object);
  if (!perFont) {
    perFont = new Map();
    advanceCache.set(ctx as object, perFont);
  }
  let advance = perFont.get(font);
  if (advance == null) {
    advance = lineWidthFor(fontSizeOf(font), 1, (s) => ctx.measureText(s).width);
    perFont.set(font, advance);
  }
  return Math.min(maxWidth, advance * CPL.max);
}

/**
 * Draw wrapped text from a baseline; returns the y just past the last line.
 *
 * NO STRAGGLERS (§5). A block whose last line is a single word looks unfinished,
 * and it is invisible until real font metrics wrap the real string — which is
 * exactly why it survives review and ships. Every block on every slide goes
 * through here, so the remedy lives here too: pull the previous line's last word
 * down onto the widow, when it still fits the measure. It is a REBREAK, never a
 * rewrite — the same words in the same order, so nothing is dropped, nothing is
 * invented, and a block with no widow is untouched.
 *
 * Elided blocks are left alone: their visible end is the "…", so there is no
 * paragraph end to strand, and rebreaking would only push more text out of view.
 */
function drawWrapped(
  ctx: DrawingSurface,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines = Infinity,
): number {
  const measure = (s: string) => ctx.measureText(s).width;
  // §3, applied where the pixels are: no line may run past the readable measure
  // for the size the context is currently set to. Enforcing it HERE rather than
  // at fifteen call sites is what makes it a property of the deck instead of a
  // habit — and it can only ever NARROW, so a container already inside the band
  // is untouched. The fit primitives measure against the same cap, so the line
  // count a layout reserved height for is the line count that gets drawn.
  const width = readableWidth(ctx, maxWidth);
  const lines = wrapLines(text, width, measure);
  const shown = lines.length > maxLines ? lines.slice(0, maxLines) : pullWordDown(lines, width, measure);
  // Signal elision rather than silently cutting content off the slide — and make
  // ROOM for the mark. Appending "…" to a line that already fills the measure
  // pushes it past the frame: the last line of an elided block is by definition
  // the one nearest the width, so this was the one case where a compliant layout
  // still painted outside its own container (stat-trio, 5px, on a title long
  // enough to elide). Give back whole words until the mark fits, then characters
  // if a single word is still too wide.
  if (lines.length > shown.length && shown.length) {
    let last = shown[shown.length - 1];
    while (last && measure(`${last}…`) > width) {
      last = (last.includes(' ') ? last.slice(0, last.lastIndexOf(' ')) : last.slice(0, -1)).trimEnd();
    }
    shown[shown.length - 1] = `${last}…`;
  }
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

/** Perceived lightness of a hex colour, 0 (black) → 1 (white). sRGB luma
 *  weights: the eye reads green as far brighter than blue at equal value. */
function luminance(hex: string): number {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  if (!m) return 0.5;
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * A text colour that stays legible on a SOLID fill of `on`.
 *
 * Prefers the deck's own `preferred` colour (the slide background, so a numeral
 * knocked out of an accent disc reads as part of the palette rather than as a
 * stray white dot) and falls back to plain white/near-black when that would
 * land too close in lightness to be read at badge size.
 */
function readableInk(on: string, preferred?: string): string {
  const lit = luminance(on);
  if (preferred && Math.abs(luminance(preferred) - lit) > 0.4) return preferred;
  return lit > 0.6 ? '#111827' : '#ffffff';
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
  panel(ctx: DrawingSurface, x: number, y: number, w: number, h: number, o?: PanelOpts): void;
  /** The circular ordinal badge used by process-flow and the timeline nodes.
   *  OPAQUE by contract — see the implementation for why that matters. */
  badge(ctx: DrawingSurface, cx: number, cy: number, r: number, colour: string): void;
  /** The text colour that stays legible ON a solid `colour` — the ink for a
   *  badge's numeral. */
  ink(colour: string): string;
  /** A filled accent rule (the underline under a headline). */
  rule(ctx: DrawingSurface, x: number, y: number, w: number, h: number, colour: string): void;
  /** Font string for a semantic role, so sizes stay coordinated per style. */
  font(role: 'title' | 'headline' | 'body' | 'label' | 'badge', size: number): string;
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
  const trace = (ctx: DrawingSurface, x: number, y: number, w: number, h: number, r: number) => {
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

    // SOLID, deliberately. A badge is the one shape that sits ON something else —
    // a timeline rail runs through it, a step card sits under it — and a
    // translucent disc let the rail show straight through the numeral, so the
    // two fought and neither read. An opaque disc occludes whatever it covers
    // (including a background image, which a knock-out in the theme colour would
    // not), which is what makes the node read as a node rather than as a stain
    // on the line. The numeral goes on in `ink` for guaranteed contrast — the
    // old accent-on-accent numeral was invisible on the card styles.
    badge(ctx, cx, cy, r, colour) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = colour;
      ctx.fill();
      if (style.stroke === 'bold' || style.stroke === 'sketch') {
        ctx.strokeStyle = withAlpha(colour, 0.8);
        ctx.lineWidth = style.stroke === 'bold' ? 3 : 2;
        ctx.stroke();
      }
      ctx.restore();
    },

    ink(colour) {
      return readableInk(colour, style.background);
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
  };
}

// ── Backdrops ────────────────────────────────────────────────────────────────

/** Paint the slide's backdrop. `accent`/`background` come from the RESOLVED
 *  style, so a per-slide colour override repaints the treatment too. */
function paintBackdrop(
  ctx: DrawingSurface,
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
  ctx: DrawingSurface,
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
  // Bound once rather than probed twice: the surface only OPTIONALLY provides a
  // conic gradient, and capturing it here is what lets both the mode decision and
  // the construction below share one narrowing.
  const conic = typeof ctx.createConicGradient === 'function' ? ctx.createConicGradient.bind(ctx) : null;
  const mode: WashMode =
    effect.direction === 'radial'
      ? 'radial'
      : effect.direction === 'conic' && conic
        ? 'conic'
        : 'linear';
  const stops = washStops(mode, accents, background, effect.intensity);
  if (stops.length === 0) return;

  ctx.save();
  let g: CanvasGradient;
  if (mode === 'radial') {
    g = ctx.createRadialGradient(cx, cy, 40, cx, cy, Math.hypot(cx, cy));
  } else if (mode === 'conic' && conic) {
    g = conic((angle * Math.PI) / 180, cx, cy);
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
function paintGrain(ctx: DrawingSurface, amount: number): void {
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
/** The one normalisation of a model-written keyword into a lookup key. Both maps
 *  are keyed by it, so vectors and bitmaps can never disagree about a hit. */
function iconKey(keyword: string): string {
  return keyword.toLowerCase().trim().split(/\s+/)[0] ?? '';
}

/** The parsed VECTOR artwork for a keyword, or null. Preferred over the bitmap —
 *  see drawIcon. */
function iconVectorFor(assets: RenderAssets, keyword: string | undefined): VectorIcon | null {
  if (!keyword) return null;
  return assets.iconVectors?.get(iconKey(keyword)) ?? null;
}

/** The bitmap a keyword resolves to, or null. Still the fallback path. */
function iconFor(assets: RenderAssets, keyword: string | undefined): HTMLImageElement | null {
  if (!keyword) return null;
  return assets.icons.get(iconKey(keyword)) ?? null;
}

/** Will an icon actually be DRAWN for this keyword, by either route?
 *
 *  Exposed to the layouts because a composition that HANGS from its icon has to
 *  know whether the slot is really occupied: reserving the icon's band for an icon
 *  that will not draw leaves an unexplained gap at the top of the frame. It must
 *  consider both routes or a vector-only deck would reserve nothing and draw
 *  icons on top of its own headline. */
function hasIcon(assets: RenderAssets, keyword: string | undefined): boolean {
  return !!iconVectorFor(assets, keyword) || !!iconFor(assets, keyword);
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
 * VECTOR FIRST, BITMAP SECOND. Real geometry is preferred wherever it parsed
 * (core/iconVector.ts), because a placed bitmap is only as good as the backend
 * rasterising it: on a canvas Chrome re-renders the SVG at the destination rect
 * and both routes look the same, but the PDF/Illustrator recorder can only embed
 * a `drawImage` as a pixel image — at the icon's own 24px intrinsic size, in a
 * document whose whole selling point is editable vector art. The fallback stays
 * for artwork the parser declines (a transform, a gradient, a `<use>`), so a
 * future icon set degrades to the previous behaviour rather than to a blank slot.
 *
 * `tint` is the colour to paint with, and it is why this takes a colour at all:
 * the bitmap has the accent BAKED IN at rasterise time, so it could never follow
 * a per-slide accent override. The vector route can, so it does — callers pass
 * the slide's resolved accent, which for a slide with no override is the deck
 * accent the bitmap was already tinted with.
 */
function drawIcon(
  ctx: DrawingSurface,
  assets: RenderAssets,
  keyword: string | undefined,
  x: number,
  y: number,
  size: number,
  pop = 1,
  tint?: string,
): void {
  const vector = iconVectorFor(assets, keyword);
  const img = vector ? null : iconFor(assets, keyword);
  if (!vector && !img) return;

  // The pop is a scale about the icon's own centre. Applied here rather than
  // inside drawVectorIcon so both routes animate identically.
  const popped = pop < 1;
  if (popped) {
    const s = 0.7 + 0.3 * Math.max(0, Math.min(1, pop));
    const cx = x + size / 2;
    const cy = y + size / 2;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(s, s);
    ctx.translate(-cx, -cy);
  }

  if (vector) drawVectorIcon(ctx, vector, x, y, size, tint ?? assets.theme.accent);
  else if (img) ctx.drawImage(img, x, y, size, size);

  if (popped) ctx.restore();
}

/**
 * The named anchors place the logo FLUSH in the safe frame — the frame IS the
 * margin, and a second margin inside it is an offset nobody chose.
 *
 * It was a typed 72 on both axes, which was wrong in both directions at once:
 * 30px OUTSIDE the frame horizontally (SAFE_X is 102.4 — the one thing the frame
 * forbids, and it happened on every layout, in every deck with a logo), and 14px
 * INSIDE it vertically (SAFE_Y is 57.6 — the "nearly aligned" look the frame
 * exists to prevent). Both are now the frame's own edges, so the mark lands on
 * the same line the type does.
 *
 * Kept as a per-axis pair even though the frame's four margins are now ONE number
 * (see slideDesignSystem.MARGIN_RATIO): both read off SAFE, so they cannot drift
 * from it, and a non-uniform frame on some future canvas would need the pair back.
 */
export const LOGO_PAD_X = SAFE.x;
export const LOGO_PAD_Y = SAFE.y;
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
  /** Structural, not `DeckTheme`: the same maths places a PER-SLIDE logo, whose
   *  settings come off the slide's overrides rather than the deck. A DeckTheme
   *  satisfies this, so every existing caller passes one through unchanged. */
  placement: { logoPosition: LogoPosition; logoCustom?: { x: number; y: number } },
  w: number,
  h: number,
): { x: number; y: number; w: number; h: number } {
  const pos = placement.logoPosition;
  if (pos === 'custom') {
    const c = placement.logoCustom ?? { x: 0.5, y: 0.1 };
    // Clamped to the SAFE FRAME, not the stage. A free drag is still a placement
    // inside the composition, and the frame's whole job is that nothing leaves it —
    // the stage clamp let a dragged mark (and the default {0.5, 0.1}, which lands
    // at y=48) sit 10px above the frame's top edge, which is exactly the breach the
    // named anchors were just fixed for.
    const x = clamp(c.x * STAGE_WIDTH - w / 2, SAFE.x, Math.max(SAFE.x, SAFE.x + SAFE.w - w));
    const y = clamp(c.y * STAGE_HEIGHT - h / 2, SAFE.y, Math.max(SAFE.y, SAFE.y + SAFE.h - h));
    return { x, y, w, h };
  }
  const x = pos.endsWith('left')
    ? LOGO_PAD_X
    : pos.endsWith('right')
      ? STAGE_WIDTH - LOGO_PAD_X - w
      : (STAGE_WIDTH - w) / 2;
  const y = pos.startsWith('top')
    ? LOGO_PAD_Y
    : pos.startsWith('bottom')
      ? STAGE_HEIGHT - LOGO_PAD_Y - h
      : (STAGE_HEIGHT - h) / 2;
  return { x, y, w, h };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Where the logo lands, and what it is — or null when there is no logo.
 *
 * Split out from the draw because {@link contentFrame} has to reserve exactly the
 * band the mark occupies, and a second copy of the sizing maths would be a second
 * chance to disagree with it. The image branch needs no context; the text branch
 * measures, so it borrows one and puts the font back.
 */
function logoPlacement(
  ctx: DrawingSurface,
  logo: ResolvedLogo,
  image: HTMLImageElement | null,
  kit: StyleKit,
): { box: Box; image: HTMLImageElement | null; fontPx: number; text: string } | null {
  if (logo.hidden) return null;
  const scale = logo.scale;
  const place = { logoPosition: logo.position, logoCustom: logo.custom };
  if (image) {
    const h = LOGO_BASE_IMAGE_H * scale;
    const w = (image.width / Math.max(1, image.height)) * h;
    return { box: logoBox(place, w, h), image, fontPx: 0, text: '' };
  }
  if (!logo.text) return null;
  const fontPx = LOGO_BASE_TEXT_PX * scale;
  ctx.save();
  ctx.font = kit.font('label', fontPx);
  const w = ctx.measureText(logo.text).width;
  ctx.restore();
  return { box: logoBox(place, w, fontPx), image: null, fontPx, text: logo.text };
}

function drawLogo(
  ctx: DrawingSurface,
  foreground: string,
  kit: StyleKit,
  placed: ReturnType<typeof logoPlacement>,
): void {
  if (!placed) return;
  const { box, image } = placed;
  if (image) {
    ctx.drawImage(image, box.x, box.y, box.w, box.h);
    return;
  }
  ctx.save();
  // Draw from the top-left of the placed box so text and image share one anchor
  // model (align/baseline tricks would diverge from logoBox on the new anchors).
  ctx.font = kit.font('label', placed.fontPx);
  ctx.fillStyle = withAlpha(foreground, 0.75);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(placed.text, box.x, box.y);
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
  ctx: DrawingSurface,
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

export interface LayoutArgs {
  ctx: DrawingSurface;
  slide: TimedSlide;
  style: ReturnType<typeof resolveSlideStyle>;
  theme: DeckTheme;
  /** The art direction. Layouts draw panels, badges, rules and type THROUGH this
   *  rather than touching the context directly — see makeStyleKit for why. */
  kit: StyleKit;
  assets: RenderAssets;
  /**
   * The box this layout composes in — the safe frame, less any band the logo or
   * the slide-number readout has taken off its top or bottom edge. THE vertical
   * origin: a layout reads `frame.y` instead of typing the y that used to clear a
   * logo by eye, so with no chrome the composition is flush to the frame and with
   * chrome every layout clears it by the same measured gap. See contentFrame.
   */
  frame: Box;
  /**
   * The LOCKED type scale this slide renders at — resolved once per frame from
   * the deck's sizing and any per-slide override (see renderFrame).
   *
   * A layout reads sizes from here and NEVER picks its own. That is the whole
   * change: fourteen layouts used to each declare an L1 (34, 36, 38, 40, 46, 50,
   * 54, 58) and derive a private hierarchy from it, so the same title changed
   * size whenever the arrangement changed and a deck had no scale for the eye to
   * learn. One scale, threaded in, means switching a slide's layout rearranges it
   * without re-typesetting it.
   */
  tiers: TierScale;
  /** §3's gaps at this scale, so a layout never recomputes them. */
  gaps: TierGaps;
  /**
   * The author's air-between-points multiplier, already resolved (slide override →
   * deck → 1). Threaded as the MULTIPLIER rather than as a finished gap because the
   * gap is a share of the line height and the fit does not know that height until it
   * has chosen a size — see FlowOpts.gapOf.
   */
  pointSpacing: number;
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

// ── The stagger's ordinal comes from the ELEMENT, not from the caller ─────────
//
// The fallback rhythm (no narration, or a cue the ladder could not place) is
// `localFrame - n * staggerFrames`, and `n` used to be whatever integer each layout
// passed by hand. They disagreed: feature-grid, minimal-hero, spotlight and
// comparison passed `i` for their points, so the FIRST point's offset was zero —
// which is the slide's own entrance spring, exactly. bullet-list, timeline and
// icon-row passed `i + 1`. Same deck, same theme, and "does the first bullet arrive
// with the slide" answered differently per layout, which is precisely what "the
// first bullet on each layout type appears when the whole slide comes in" describes.
//
// So the ordinal is DERIVED from the cue key: the header owns the first steps in the
// order the eye reads it, and the points start after it. One rhythm, fifteen layouts.
//
// The steps counted are the ones the slide ACTUALLY HAS — the same reasoning
// slideChoreography.headerBeat applies to the narration clock, so the two paths agree
// about how deep a header is instead of each having its own opinion. A title-only card
// holds its points one step, not three, and a twelve-point slide does not push its
// tail three steps further out for tiers it never draws.
function staggerOrdinal(a: LayoutArgs, key: string, fallback: number): number {
  const has = (s: string | undefined): boolean => !!(s ?? '').trim();
  const titleStep = 0;
  const headlineStep = titleStep + (has(a.slide.title) ? 1 : 0);
  const subheadStep = headlineStep + (has(a.slide.headline) ? 1 : 0);
  const pointStep = subheadStep + (has(a.slide.subhead) ? 1 : 0);

  if (key === CUE_TITLE) return titleStep;
  // The rule belongs to the headline, so it rides the same step rather than adding one.
  if (key === CUE_HEADLINE || key === CUE_RULE) return headlineStep;
  if (key === CUE_SUBHEAD) return subheadStep;
  const point = /^bullet:(\d+)$/.exec(key);
  if (point) return pointStep + Number(point[1]);
  // A connector sits between the two steps it joins, in the stagger exactly as in
  // the narration.
  const link = /^link:(\d+)$/.exec(key);
  if (link) return pointStep + Number(link[1]) + 0.5;
  return fallback;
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
  // `n` is the caller's own ordinal and survives only for the elements that are not
  // one of the named cues (the timeline's rail). See staggerOrdinal for why the rest
  // is derived rather than trusted.
  return stagger(a, staggerOrdinal(a, key, n));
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

// ── The safe frame ───────────────────────────────────────────────────────────
//
// Broadcast decks reserve a margin the composition may never break: type that
// runs to the edge reads as an accident, gets clipped by a player's rounded
// corners or a platform's overlaid chrome, and looks cramped even when nothing
// is actually cut. Every layout composes INSIDE this box.
//
// The margin is ONE number — 8% of the stage width, 102.4px — spent equally on
// all four sides, leaving a 1075.2 × 515.2 safe zone. It is DERIVED rather than
// typed (slideDesignSystem.SAFE), which is the whole point: the ruleset states
// the margin as a ratio, so it holds identically on a 1080p export or a portrait
// crop, and there is exactly one place to change it.
//
// It was 102.4 across and 57.6 down (8% of each AXIS), and that asymmetry was
// visible: a frame is a band of air, and a band twice as wide at the sides as at
// the top and bottom doesn't read as a frame — it reads as a composition that has
// drifted upward. Every layout composes from `frame.y`, so equalising the margin
// moved all fourteen at once and cost the content ~90px of height, which is the
// air they had been borrowing from their own frame. See slideDesignCompliance,
// which measures what each layout actually paints against this frame.
export const SAFE_X = SAFE.x;
export const SAFE_Y = SAFE.y;
/** The composition box: nothing a layout draws may cross these. */
export const SAFE_LEFT = SAFE_X;
export const SAFE_RIGHT = STAGE_WIDTH - SAFE_X;
export const SAFE_TOP = SAFE_Y;
export const SAFE_BOTTOM = STAGE_HEIGHT - SAFE_Y;
/** Usable width inside the frame — what a full-bleed band actually gets. */
export const SAFE_W = SAFE_RIGHT - SAFE_LEFT;

// ── The CONTENT frame: the frame, minus its chrome ───────────────────────────
//
// The frame above is the hard bound. This is the box a LAYOUT gets, and the two
// differ by one thing: the frame-anchored chrome — the logo, the slide-number
// readout — now sits FLUSH in the frame's corners, so the composition has to
// start below it rather than on top of it.
//
// WHY THIS EXISTS. "Content sits tight to the inside edge of the margin" and
// "the logo sits in the frame's corner" are both right and they want the same
// pixels. Every layout used to resolve that by typing a vertical origin that
// cleared a 72px logo by eye — 168 here, 208 there, 384 on the section break —
// which is how the deck ended up composing 74–283px below its own frame with no
// rule connecting any of those numbers to it. The offset was real, it just
// wasn't anyone's decision, and it was paid even on the decks with no logo at
// all.
//
// So the band is MEASURED instead. No chrome on an edge and the composition is
// flush to the frame there; a logo in the top-right and every layout starts one
// element-gap under it, together, by construction. Chrome the user has parked in
// the middle of the stage ('center-*', or a free drag) reserves nothing: it was
// deliberately placed over the composition, and reserving for it would push the
// content off the bottom to avoid something the user put there on purpose.

/**
 * No single piece of chrome may eat more than this share of the frame's height. Half
 * is the floor the composition keeps whatever happens: past that there is no slide
 * left to compose, and the mark simply overlaps — visible, and the user's own doing.
 *
 * ONE cap, not one per placement. It was 0.35 on an edge anchor and 0.5 on a mark the
 * user had dragged, and the difference had no reader: the same 3× mark reserved 180px
 * in the corner and 216px one pixel below it, so the composition's top depended on how
 * the mark had been placed rather than on where it was. Worse, the tighter cap made
 * the AIR non-monotone in the mark's size — a 96px mark cleared 48px and a 144px mark
 * only 36, because the cap ate the gap before it ate the mark. A gap that shrinks as
 * the thing it clears grows is precisely the "awkward" the placement was reported for.
 */
const CHROME_BAND_MAX = 0.5;

/** A piece of frame chrome, and whether the composition has to get out of its way. */
export interface ChromeBox extends Box {
  /**
   * The composition clears this box WHEREVER it is, not only when it is flush to an
   * edge of the frame.
   *
   * ── Why this is a per-box decision and not a rule ──────────────────────────
   *
   * "Content sits tight inside the margin" and "the mark goes where I put it" want
   * the same pixels, and which one wins is a question about INTENT that the geometry
   * cannot answer. A named anchor is a declared relationship: a corner or an edge is
   * chrome, so the composition clears it, and `center-left` is a WATERMARK — the user
   * asked for it over the composition, and pushing the content off the bottom to
   * avoid something deliberately placed in the middle would be absurd.
   *
   * A HAND-DRAGGED mark is the other case, and it was wrong: the band was reserved
   * only for boxes touching an edge, so nudging the logo down by 40px dropped it
   * BEHIND the title instead of pushing the title further down. Nobody drags a mark
   * onto their own words on purpose; they are placing it and expecting the layout to
   * respond. So a hand-placed mark reserves the band down to its own bottom edge,
   * capped at {@link CHROME_BAND_MAX_PUSH} — and if it is dragged past the frame's
   * midline it is a watermark again, since at that point there is no arrangement in
   * which the composition clears it.
   */
  push?: boolean;
  /**
   * The air to keep between this box and the composition. Defaults to §1's
   * `elementPad` — the minimum between two NON-GROUPED elements — which is right for
   * chrome that has nothing to do with the type (the timecode readout).
   *
   * A BRAND MARK is not that: it stands over the composition as the top of one stack,
   * so it passes {@link markAir}, which reads the gap off the mark's own height and
   * floors it at the header's rhythm. Both placements pass the same thing. They used
   * to pass two constants — the element pad on an anchor, the optical floor on a drag
   * — which is how one mark ended up 51px from the title in a corner and 20px from it
   * after being nudged, with neither number responding to the mark being scaled.
   *
   * It must not depend on WHERE the box is, only on what it is: a `push` gap that
   * differed from the flush one would make the composition jump the instant a drag
   * left the edge (see the one-rule-per-box note in contentFrame).
   */
  gap?: number;
}

/**
 * The box a layout composes in, given the chrome drawn around it.
 *
 * An edge-anchored box counts against the edge it TOUCHES. A `push` box counts
 * against the nearer edge from wherever it sits, provided it is on that side of the
 * frame's midline at all.
 */
export function contentFrame(chrome: readonly (ChromeBox | null | undefined)[] = []): Box {
  const cap = SAFE.h * CHROME_BAND_MAX;
  const midline = SAFE_TOP + SAFE.h / 2;
  let top = 0;
  let bottom = 0;
  for (const c of chrome) {
    if (!c || c.h <= 0) continue;
    const gap = c.gap ?? elementPad(STAGE_WIDTH);

    // ── ONE RULE PER BOX, and that is what keeps a DRAG smooth ──────────────
    //
    // A `push` box is governed by the push rule ALONE — it does not also take the
    // edge rule when it happens to be flush. Letting both apply is a trap the drag
    // interaction walks straight into: `max` would pick the larger of the two branches
    // and the composition would JUMP the moment the mark crossed off the edge. A mark
    // being dragged has to move the type continuously or the gesture is unusable —
    // which is also why the gap and the cap are now the same on both branches, and
    // depend only on the mark, never on how it came to be where it is.
    if (c.push) {
      // Nearer edge by the box's own TOP: a mark in the upper half is something the
      // composition starts below, one in the lower half something it ends above.
      if (c.y < midline) top = Math.max(top, Math.min(cap, c.y + c.h - SAFE_TOP + gap));
      else bottom = Math.max(bottom, Math.min(cap, SAFE_BOTTOM - c.y + gap));
      continue;
    }

    if (c.y <= SAFE_TOP + 1) top = Math.max(top, Math.min(cap, c.y + c.h - SAFE_TOP + gap));
    if (c.y + c.h >= SAFE_BOTTOM - 1) bottom = Math.max(bottom, Math.min(cap, SAFE_BOTTOM - c.y + gap));
  }
  return inset(SAFE, { top: Math.max(0, top), bottom: Math.max(0, bottom) });
}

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
  /** The measure the text must actually be drawn in — the cell width narrowed to
   *  §3's readable line length at the chosen size. Never wider than the cell. */
  width: number;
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
 *
 * ── THE MEASURE NARROWS WITH THE TYPE (§3) ──────────────────────────────────
 * Shrinking the font to fit a cell makes each LINE LONGER in characters, which
 * is the opposite of what the shrink was for. A 568px column reads at 64
 * characters when the fit lands on 17px and at 84 when it lands on 13 — past
 * the 60–75 band, in the very cells that were already the hardest to read. The
 * real decks make this visible: split-columns and comparison were setting
 * 79–112 character lines on the folding spec.
 *
 * So every candidate size is measured against `min(cellW, 75 characters at that
 * size)`, and the winner reports the narrowed width back as `width`. The cell
 * keeps its geometry; the TEXT inside it is what stops at the readable measure,
 * and the difference becomes margin.
 */
function fitFont(
  ctx: DrawingSurface,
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
    // THE SAME MEASURE THE DRAW WILL USE. `capLineWidth` works from the font SIZE
    // alone (0.52em is a fair mean) and is what the pure design system uses with no
    // canvas to hand — but `drawWrapped` narrows to `readableWidth`, which measures
    // the REAL mean advance of this style's stack. The two differ by up to ~15%
    // between a condensed display face and a wide serif, and when the estimate is
    // the WIDER of the two the draw wraps to more lines than the fit reserved
    // height for. That is an overflow with no bug at either end: the fit was right
    // about its own numbers and the draw was right about its own. They just weren't
    // the same numbers. One measurer, one line count.
    const width = readableWidth(ctx, cellW);
    const fits = nonEmpty.every(
      (t) => wrapLines(t, width, (s) => ctx.measureText(s).width).length <= maxLines,
    );
    if (fits) return { font: size, lineH, maxLines, width };
  }
  // Nothing fit even the smallest size — the box is genuinely too small. Return
  // the smallest at one line; callers that can (drawFittedList) fall back to
  // cycling, and drawWrapped elides, so this is signalled, never silently dropped.
  const min = sorted[sorted.length - 1];
  ctx.font = kit.font(role, min);
  return { font: min, lineH: Math.round(min * lineK), maxLines: 1, width: readableWidth(ctx, cellW) };
}

// ── Content-sized point containers ───────────────────────────────────────────
//
// arrangeGrid divides a band EVENLY. That is the right policy for a container's
// WIDTH — columns must align or the grid stops reading as a grid — and the wrong
// one for its HEIGHT: three short points in split-columns' 472px band get a 148px
// container each, one sentence adrift in a box four times its size, while the
// same band at twelve points is correctly tight. The waste is invisible in the
// dense case and glaring in the sparse one, which is exactly when a deck looks
// unfinished.
//
// fitFlow keeps arrangeGrid's column maths and replaces its row maths: a row is
// as tall as the tallest text in it plus its padding — never taller than its
// content needs, never shorter than `minH`, so a one-word point still reads as a
// container rather than a label. The reclaimed height then becomes margin AROUND
// the stack rather than dead air inside every container.
//
// ── WHERE THAT MARGIN GOES: the stack HUGS its header ────────────────────────
//
// The stack used to be centred in the band, and that was the wrong half of the fix.
// A content band is not a free-standing composition: it is the block BELOW the
// header, and §3 has already spent the gap that separates the two (`gaps.content`)
// at the band's top edge. Centring adds `(band.h − content)/2` on top of that — air
// that no rule asked for and nothing accounts for. On a one-point slide in a 257px
// band that is 128px of nothing between the accent rule and the only point on the
// slide, which is exactly the "ridiculous gap between sections" a sparse deck shows.
//
// So a stack ANCHORS to the top of its band by default and the leftover height falls
// to the FOOT, where a composition is allowed to end. Adding points then grows the
// stack downward into that space — the spacing between the header and the first
// point is the same at one point and at twelve, which is what makes the deck read as
// one design at every density.
//
// `anchor: 'center'` remains for the callers whose band is NOT under a header — the
// interior of a full-height panel, a strip inside an already-centred lockup — where
// the air genuinely does belong on both sides.
//
// Density still wins when it must: past a certain count the even split is already
// shorter than `minH`, and the minimum yields to it (`minH` is clamped to the
// even split) rather than overflowing the band. If even the smallest ramp size
// cannot make the content fit, the flow degrades to the plain even split — the
// pre-existing behaviour — so the guarantee that every point has a place on the
// slide is never traded away for the nicer spacing.

/** A point container is never shorter than this: below it a panel stops reading
 *  as a container and starts reading as a rule with text on it. */
const MIN_ROW_H = 56;

/** Below this a pictogram reads as a broken graphic rather than a small one, so a
 *  card that cannot give it this much drops it instead (see
 *  FlowArrangement.chromeH). */
const MIN_CARD_ICON = 20;

/** Below this a row is too tight to wear a panel — a stack of them reads as a
 *  table rather than as cards — so the layout drops its chrome instead. This is
 *  a threshold on the ROW, not on the point count: eight short points keep their
 *  cards, four points that each wrap to four lines do not. */
const PANEL_MIN_H = 44;

/** How far the requested air may be tightened before a list gives up static
 *  stacking. Three rungs: as asked, a little over half, and a third — past which the
 *  even split is a better answer than air that has stopped separating anything. */
const GAP_LADDER = [1, 0.55, 0.3] as const;

interface FlowOpts {
  /** Columns; 1 (the default) is a vertical stack. */
  cols?: number;
  /** Space between containers, both axes. */
  gap?: number;
  /** Space between containers as a function of the candidate FONT SIZE — for air
   *  stated as a share of the line height (see pointGap), which is the only way a
   *  rhythm stays recognisable once the fit has shrunk the type. Wins over `gap`. */
  gapOf?: (size: number) => number;
  /** Text inset inside a container, per side — subtracted from the wrap width. */
  padX?: number;
  /** Text inset above and below the text block inside a container. */
  padY?: number;
  /** Fixed chrome that sits ABOVE the text inside a container (icon, badge). */
  chromeH?: number;
  /** Comfortable minimum container height; clamped to the even split. */
  minH?: number;
  /** Where the content-sized stack sits in a band taller than it needs.
   *
   *  'top' (the default) is right for a band under a header — see the note above.
   *  'center' is for a band that is its own composition: the inside of a panel that
   *  runs to the frame's foot, or a strip inside a lockup that is itself centred. */
  anchor?: 'top' | 'center';
  maxLines: number;
  ramp: number[];
}

interface FlowArrangement extends GridArrangement {
  fit: FontFit;
  /** True when the row heights came from the content rather than the even split. */
  contentSized: boolean;
  /**
   * The chrome height the cells can ACTUALLY hold — equal to `opts.chromeH` when
   * it fits, shrunk (possibly to 0) when the density leaves no room for it.
   *
   * THE DRAW MUST USE THIS, not the value it asked for. A card's minimum padding
   * (CARD_PAD) and minimum pictogram are right for a card that has the room and
   * wrong for one that does not: at twelve points in a 280px band they add up to
   * 111px inside a 77px cell, and the caption gets drawn past the bottom edge —
   * off the slide. Chrome yields before the frame does, which is the same
   * judgement PANEL_MIN_H already makes about the panel: a dropped pictogram is a
   * visible, deliberate degradation, a caption printed outside the frame is a bug.
   */
  chromeH: number;
}

function fitFlow(
  ctx: DrawingSurface,
  kit: StyleKit,
  role: 'title' | 'headline' | 'body' | 'label' | 'badge',
  texts: string[],
  band: { x: number; y: number; w: number; h: number },
  opts: FlowOpts,
  lineK = 1.32,
): FlowArrangement {
  const n = Math.max(1, texts.length);
  const cols = Math.max(1, Math.min(opts.cols ?? 1, n));
  const rows = Math.ceil(n / cols);
  const padX = opts.padX ?? 0;
  const padY = opts.padY ?? 12;
  const chromeH = opts.chromeH ?? 0;

  // ── THE GAP CAN DEPEND ON THE SIZE, AND MUST YIELD BEFORE THE LIST DOES ────
  //
  // A list's air is stated as a share of its line height (see pointGap), so it is not
  // one number — it is a number per candidate size. And it is the term that has to
  // give way last-but-one: if the requested air will not fit, tightening it is a
  // change to the RHYTHM, whereas failing to fit at all drops the list to CYCLING,
  // which shows one point at a time. Tight air beats a hidden point every time.
  //
  // So the ladder is: walk the type ramp at the requested air (today's behaviour, and
  // what everything that already fits keeps), then walk it again at progressively
  // tighter air, and only then fall back to the even split. Type shrinks before air
  // because a smaller point is still the same list, while air is the thing the author
  // asked for.
  const gapFor = opts.gapOf ?? ((): number => opts.gap ?? 12);
  const idealGap = gapFor(Math.max(...opts.ramp));
  const cellW = (band.w - idealGap * (cols - 1)) / cols;
  const textW = Math.max(24, cellW - padX * 2);
  // The even split is both the fallback arrangement and the ceiling on the
  // comfortable minimum — a minimum taller than the even split cannot fit.
  const evenH = (band.h - idealGap * (rows - 1)) / rows;
  const minH = Math.min(opts.minH ?? MIN_ROW_H, evenH);

  /** Row heights for one candidate size, or null if the stack overflows the band.
   *  Measured in the SAME narrowed width the draw will use (§3), so the height a
   *  row reserves is the height its text actually takes. */
  const rowsAt = (size: number, reserve: number, gap: number): { rowH: number[]; lineH: number } | null => {
    const lineH = Math.round(size * lineK);
    ctx.font = kit.font(role, size);
    // Real metrics, for the reason spelled out in fitFont: the height a row reserves
    // has to be computed in the measure the draw will actually wrap to.
    const readable = readableWidth(ctx, textW);
    const rowH: number[] = [];
    for (let r = 0; r < rows; r++) {
      let tallest = 0;
      for (let i = r * cols; i < Math.min(n, (r + 1) * cols); i++) {
        const text = texts[i] ?? '';
        const lines = text.trim()
          ? Math.min(opts.maxLines, wrapLines(text, readable, (s) => ctx.measureText(s).width).length)
          : 1;
        tallest = Math.max(tallest, lines * lineH + padY * 2 + reserve);
      }
      rowH.push(Math.max(minH, tallest));
    }
    const total = rowH.reduce((s, h) => s + h, 0) + gap * (rows - 1);
    return total <= band.h ? { rowH, lineH } : null;
  };

  const ramp = [...opts.ramp].sort((a, b) => b - a);

  /** The tallest chrome an even-split cell can hold beside one line of `size`. */
  const afford = (size: number): number =>
    Math.max(0, Math.min(chromeH, evenH - padY * 2 - Math.round(size * lineK)));

  // TYPE SHRINKS FIRST, THEN AIR, THEN CHROME. Each step is a design choice, in
  // order of what it costs: a smaller point is still the same point; tighter air is a
  // change to the rhythm the author asked for; a card that has lost its pictogram is a
  // different card. So the whole ramp is tried at the requested air and full chrome
  // before either gives anything up.
  for (const reserve of [chromeH, afford(ramp[ramp.length - 1])]) {
    for (const gapScale of GAP_LADDER) {
      for (const size of ramp) {
        const gap = Math.max(0, Math.round(gapFor(size) * gapScale));
        const measured = rowsAt(size, reserve, gap);
        if (!measured) continue;
        return {
          ...place(band, measured.rowH, cols, rows, n, cellW, gap, opts.anchor ?? 'top'),
          fit: { font: size, lineH: measured.lineH, maxLines: opts.maxLines, width: readableWidth(ctx, textW) },
          contentSized: true,
          chromeH: reserve,
        };
      }
    }
    // No point retrying an unchanged reserve (the common case: chrome already fits).
    if (reserve === chromeH) continue;
  }

  // Content sizing cannot fit — fall back to the even split, which always can,
  // and let fitFont pick the size for THAT cell as it always has. The chrome is
  // whatever is left after that size takes its line, which is the value the caller
  // must draw with. The air is at its tightest here: this branch exists because
  // nothing roomier fit.
  const grid = arrangeGrid(n, band, cols, Math.round(gapFor(Math.min(...opts.ramp)) * GAP_LADDER[GAP_LADDER.length - 1]));
  const smallest = Math.min(...opts.ramp);
  const reserve = afford(smallest);
  const fit = fitFont(ctx, kit, role, texts, textW, evenH - padY * 2 - reserve, opts.maxLines, opts.ramp, lineK);
  return { ...grid, fit, contentSized: false, chromeH: Math.min(reserve, afford(fit.font)) };
}

/** Stack `rowH`-tall rows in reading order: centred horizontally (a short final row
 *  too, matching arrangeGrid) and anchored vertically per `anchor` — hugging the
 *  band's top edge by default, so the air the content did not need falls to the foot
 *  instead of being split above a stack that belongs to the header above it. */
function place(
  band: { x: number; y: number; w: number; h: number },
  rowH: number[],
  cols: number,
  rows: number,
  n: number,
  cellW: number,
  gap: number,
  anchor: 'top' | 'center' = 'top',
): GridArrangement {
  const total = rowH.reduce((s, h) => s + h, 0) + gap * (rows - 1);
  const cells: Cell[] = [];
  // Never negative: a stack taller than its band starts at the band's top edge and
  // runs over the bottom, which is visible, rather than over the top, which collides
  // with the header that band was measured from.
  let y = band.y + (anchor === 'center' ? Math.max(0, band.h - total) / 2 : 0);
  for (let r = 0; r < rows; r++) {
    const inRow = Math.min(n, (r + 1) * cols) - r * cols;
    const rowW = cellW * inRow + gap * (inRow - 1);
    const x0 = band.x + (band.w - rowW) / 2;
    for (let c = 0; c < inRow; c++) cells.push({ x: x0 + c * (cellW + gap), y, w: cellW, h: rowH[r] });
    y += rowH[r] + gap;
  }
  return { cols, rows, cells };
}

interface ListOptions {
  /** The role the CALLER draws with, so the fit is measured in the same type stack
   *  it is rendered in — a title-stack list fitted as body would overflow. */
  role?: 'title' | 'headline' | 'body' | 'label' | 'badge';
  /**
   * Divide the box EVENLY between the rows instead of sizing each row to its own
   * text, and centre the text in the row it gets.
   *
   * For the callers whose row height is load-bearing: stat-trio scales its figure
   * off `cell.h`, so a content-sized row would shrink the number the layout exists
   * to show. Everywhere else content-sized rows are what keep a sparse slide tight
   * (see the fitFlow note) — hence the default.
   */
  fill?: boolean;
  /** Where a content-sized stack sits in a taller box. See FlowOpts.anchor. */
  anchor?: 'top' | 'center';
  /** Air between rows. Defaults to the deck's POINT rhythm (see pointGap), which is a
   *  share of the fitted line height rather than a fixed number of pixels. */
  gap?: number;
  /**
   * Horizontal space the CALLER's own chrome takes out of every row — a bullet dot's
   * gutter, an ordinal's column — so the fit measures the width the text is actually
   * drawn in.
   *
   * Load-bearing, and it was the bug that content-sized rows exposed: the fit
   * measured at the full cell width and the caller then drew into `cell.w − 22`, so a
   * point the fit called one line wrapped to two at the draw and ran into the row
   * below it. An even split hid this (its cells were far taller than their text); a
   * row sized to one line has nowhere to put a second.
   */
  chromeW?: number;
}


/** A fitted list, measured and arranged but not yet painted. */
interface ListPlan {
  /** The bullet indices that survived the empty filter, in reading order. */
  valid: number[];
  cells: Cell[];
  fit: FontFit;
  /** Total height the rows occupy, gaps included — what a CONTAINER should be sized
   *  to so a sparse list is not a small stack inside a full-height box. */
  height: number;
  box: { x: number; y: number; w: number; h: number };
  role: 'title' | 'headline' | 'body' | 'label' | 'badge';
  /** Carried so the CYCLE fallback can refit to the whole box — it is allowed a
   *  bigger size than the stack was, being one point at a time. */
  ramp: number[];
  hardMaxLines: number;
}

/**
 * Measure and arrange `indices` (into slide.bullets) as a fitted vertical list
 * inside `box` — one row each, as tall as its own text.
 *
 * Split from the paint for the same reason planHeader is: a container has to be
 * sized to the list it holds, and it is drawn UNDER the text, so its height has to
 * be known before a single row is painted. A caller that needs no container calls
 * {@link drawFittedList}, which is the two steps in one.
 */
function planFittedList(
  a: LayoutArgs,
  indices: number[],
  box: { x: number; y: number; w: number; h: number },
  ramp: number[],
  hardMaxLines: number,
  opts: ListOptions = {},
): ListPlan | null {
  const { ctx, slide, kit } = a;
  const valid = indices.filter((i) => (slide.bullets[i] ?? '').trim());
  if (!valid.length) return null;
  const texts = valid.map((i) => slide.bullets[i]);
  const role = opts.role ?? 'body';
  // Air stated against the LINE HEIGHT at whatever size the fit lands on, times the
  // author's multiplier. A fixed number here is what made three points read as one
  // broken paragraph: 11px between them against 5px inside each.
  const gapOf = (size: number) => pointGap(Math.round(size * 1.32), a.pointSpacing);

  const chromeW = Math.max(0, opts.chromeW ?? 0);

  if (opts.fill) {
    // The even split, unchanged — the rows OWN the box because something the caller
    // draws is sized off their height.
    const { cells } = arrangeGrid(valid.length, box, 1, opts.gap ?? 8);
    const fit = fitFont(ctx, kit, role, texts, box.w - chromeW, cells[0].h - 4, hardMaxLines, ramp);
    return { valid, cells, fit, height: box.h, box, role, ramp, hardMaxLines };
  }

  // Content-sized rows: `minH: 0` and no padding, so a row is exactly its own lines
  // and the callers' `cell.y + cell.h / 2` still centres the text on it. fitFlow
  // falls back to the even split when the stack cannot fit, which is the same
  // arrangement (and the same guarantee) this had before.
  const flow = fitFlow(ctx, kit, role, texts, box, {
    cols: 1,
    gap: opts.gap,
    gapOf: opts.gap == null ? gapOf : undefined,
    // fitFlow spends `padX` on both sides and only the TOTAL reaches the measure, so
    // half the caller's chrome column is the whole of it — the same conversion
    // split-columns and the card grids make.
    padX: chromeW / 2,
    padY: 0,
    minH: 0,
    anchor: opts.anchor ?? 'top',
    maxLines: hardMaxLines,
    ramp,
  });
  // The gap the flow actually used is recoverable from the cells it placed — reading
  // it back beats re-deriving it, which is how a container ends up sized to air the
  // rows did not get.
  const placedGap = flow.cells.length > 1 ? flow.cells[1].y - (flow.cells[0].y + flow.cells[0].h) : 0;
  const height = Math.min(
    box.h,
    flow.cells.reduce((h, c) => h + c.h, 0) + Math.max(0, placedGap) * Math.max(0, flow.cells.length - 1),
  );
  return { valid, cells: flow.cells, fit: flow.fit, height, box, role, ramp, hardMaxLines };
}

/**
 * Paint a planned list, each row revealed on its own cue.
 *
 * `drawRow` paints one row given its cell and the shared fit, so a caller keeps its
 * own chrome (a dot, a number, an icon).
 *
 * THE LAST RESORT. When the box is too short to hold every row at even the
 * smallest ramp size (a hero layout handed a dozen long points), stacking them
 * would overlap — so the list falls back to CYCLING: every point takes the WHOLE
 * box in turn, crossfading in place as the narration reaches it. Same `drawRow`,
 * just handed the full box and a crossfade alpha, so the caller is none the wiser.
 * Layouts with room (the grids and lists) never reach this branch.
 */
function paintFittedList(
  a: LayoutArgs,
  plan: ListPlan | null,
  drawRow: (text: string, index: number, cell: Cell, fit: FontFit) => void,
): void {
  if (!plan) return;
  const { ctx, slide, kit } = a;
  const { valid, cells, fit, box, role, ramp, hardMaxLines } = plan;
  const texts = valid.map((i) => slide.bullets[i]);

  // Static stacking is legible only if a row's cell can hold at least one line.
  if (cells[0].h >= fit.lineH) {
    // The rise is PROPORTIONAL to the row, not a flat 12px. A row flush to the foot
    // of the frame rises into place from below, so a fixed travel draws it outside
    // the frame for the length of its entrance — visible as a clip on a player with
    // rounded corners. Scaling it to the row keeps the motion legible on a tall row
    // and keeps a 30px row inside the frame it is entering.
    const rise = Math.min(12, Math.round(cells[0].h * 0.25));
    valid.forEach((idx, k) => {
      entering(a, cueBullet(idx), idx, rise, () => drawRow(slide.bullets[idx], idx, cells[k], fit));
    });
    return;
  }

  // Cycle fallback: one point at a time gets the whole box, refit to that height.
  const whole: Cell = { x: box.x, y: box.y, w: box.w, h: box.h };
  const cycleFit = fitFont(ctx, kit, role, texts, box.w, box.h - 4, hardMaxLines, ramp);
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

/** Plan and paint in one call — for the layouts that draw no container around their
 *  list and so never need its measured height. */
function drawFittedList(
  a: LayoutArgs,
  indices: number[],
  box: { x: number; y: number; w: number; h: number },
  ramp: number[],
  hardMaxLines: number,
  drawRow: (text: string, index: number, cell: Cell, fit: FontFit) => void,
  opts: ListOptions = {},
): void {
  paintFittedList(a, planFittedList(a, indices, box, ramp, hardMaxLines, opts), drawRow);
}

// ── ONE POINT'S ROW, ALIGNED ─────────────────────────────────────────────────
//
// The points tier is the one that could not be aligned by moving an anchor, because a
// point is type PLUS a marker and the two have to move together. Sixteen places draw a
// point — the fitted lists, both card grids, the two spines, the plain list, the split
// column, the custom layout — and every one of them computed its own
// `cell.x + gutter` and set its own `textAlign`. Adding a third case to sixteen private
// idioms is how a feature ships working on four layouts and silently broken on twelve.
//
// So there is one resolver. Give it the cell, how much horizontal room the caller's
// chrome takes, and where that chrome sits when the row reads left-to-right; it returns
// the text's anchor, its measure, the `textAlign` that must accompany the anchor, and
// the marker's position — or `null` for the marker when the alignment leaves it nothing
// to hang from. See TierAlignment for why centre drops it.

interface PointRow {
  /** Anchor for `drawWrapped`. Only correct together with `align`. */
  x: number;
  /** The measure the text wraps in — the cell less the chrome, whichever side it is on. */
  w: number;
  align: TierAlign;
  /**
   * Where the caller's marker goes, keeping the offset it asked for — mirrored to the
   * right edge for a right-aligned row. `null` means "draw no marker".
   */
  marker: number | null;
}

/**
 * Resolve one point's row.
 *
 * `fallback` is the LAYOUT's own alignment for its points — centred captions under
 * pictograms, a centred quote strip — so an untouched deck renders exactly as it did.
 */
function pointRow(
  a: LayoutArgs,
  cell: { x: number; w: number },
  opts: { chromeW?: number; markerAt?: number; fallback?: TierAlign } = {},
): PointRow {
  const align = a.style.tierAlign?.body ?? opts.fallback ?? 'left';
  const chromeW = Math.max(0, opts.chromeW ?? 0);
  const w = Math.max(1, cell.w - chromeW);
  const off = opts.markerAt ?? 0;
  if (align === 'center') {
    // The measure is the WHOLE cell: with no marker there is no gutter to give up, and
    // a centred block inset by a phantom marker's width sits visibly off-centre.
    return { x: cell.x + cell.w / 2, w: cell.w, align, marker: null };
  }
  if (align === 'right') {
    return { x: cell.x + cell.w - chromeW, w, align, marker: cell.x + cell.w - off };
  }
  return { x: cell.x + chromeW, w, align, marker: cell.x + off };
}

// ── Vertical rhythm ─────────────────────────────────────────────────────────
//
// `fillText` takes a BASELINE, but padding is a designer's unit: what you see is
// the gap above the letters, not the gap above their baseline. Every card that
// stacks chrome (a step number, an icon) over text has to convert between the
// two, and each one that did it inline got it slightly wrong in the same
// direction — adding one `fit.font` under the chrome leaves a visual gap of only
// a QUARTER of the type size, so a 14px caption sat ~4px under a 40px badge
// while the badge itself had a 16px gap above it. The eye reads that as the text
// being glued to the number.
//
// So: one constant for the ascent, one helper to convert, and layouts express
// the rhythm they actually mean — "text starts one pad below the chrome".
//
// HOW BIG that gap should be is §3's `chromeToCopyGap`, not each layout's guess:
// half the chrome's own size, because the eye reads a gap relative to the mass it
// separates. A card that pads more generously than the minimum keeps its padding
// (one padding rules the card); a free-standing stack — a pictogram over its
// caption, a figure over its unit — takes the rule exactly.

/** Share of the type size that sits ABOVE the baseline. §3's figure, so the
 *  renderer's baseline maths, the audit's text bands and the overlap test's line
 *  bands all model a line the same way. */
const TEXT_ASCENT = ASCENT_EM;

/** The baseline to pass `fillText` so the line's visual TOP lands on `top`. */
function baselineFor(top: number, px: number): number {
  return top + px * TEXT_ASCENT;
}

/**
 * First baseline for a text block CENTRED on `midY` — counted in the measure
 * `drawWrapped` will actually wrap to.
 *
 * THE WIDTH IS THE WHOLE POINT. Nine call sites did this inline as
 *
 *     const lines = Math.min(fit.maxLines, wrapLines(text, w, measure).length);
 *     const top = midY - ((lines - 1) * fit.lineH) / 2 + fit.font * 0.34;
 *
 * counting at `w` while `drawWrapped(…, w, …)` narrows to `readableWidth(w)` before
 * wrapping (§3's readable measure). The two disagree by up to ~15%, so a point the
 * count called ONE line was rendered as TWO — and because the block had been centred
 * as a one-liner, the second line hung a full line-height below where any container
 * had reserved room for it. On the real corpus that put a caption 2px outside the
 * frame; inside a card it silently overlapped the row beneath.
 *
 * An even split hid this for years: its cells were far taller than their text, so a
 * mis-centred block still landed inside. Content-sized rows have no slack, which is
 * what surfaced it. One helper, one width, and the arithmetic cannot drift again.
 *
 * `ctx.font` must already be set to `fit.font` — every caller sets it to draw.
 */
function centredBaseline(
  ctx: DrawingSurface,
  text: string,
  midY: number,
  maxWidth: number,
  fit: FontFit,
): number {
  return midY - ((wrappedLines(ctx, text, maxWidth, fit) - 1) * fit.lineH) / 2 + fit.font * 0.34;
}

/** How many lines `drawWrapped` will actually render `text` as, in `maxWidth` — i.e.
 *  counted AFTER §3's readable narrowing and capped at the fit's line budget. The one
 *  place that question is answered, for the reason above. */
function wrappedLines(ctx: DrawingSurface, text: string, maxWidth: number, fit: FontFit): number {
  return Math.min(
    fit.maxLines,
    wrapLines(text, readableWidth(ctx, maxWidth), (s) => ctx.measureText(s).width).length,
  );
}

/** The visual TOP of a block of `lines` lines centred on `midY` — the inverse of
 *  the `midY - (lines-1)*lineH/2 + font*0.34` idiom, stated in cap heights so a
 *  stack that mixes chrome and copy can be composed and THEN centred. */
function stackTop(midY: number, height: number): number {
  return midY - height / 2;
}

// ── THE THREE-TIER HEADER — one composition, all fourteen layouts ────────────
//
// Every slide is a title, a headline, a subhead and its points, and until now the
// first three were whatever the layout it happened to land on decided to make of
// them. Three concrete failures, all of them the same failure:
//
//   1. THE SAME FIELD RENDERED AS TWO DIFFERENT TIERS. `headline` came out at 58%
//      of a 54px display title on minimal-hero — large, bold, underlined by an
//      accent rule — and at 58% of a 34px title on feature-grid, set at 62%
//      opacity: small, grey, muted. Both treatments are good. The defect was that
//      the author could not CHOOSE between them, because the choice belonged to
//      the layout rather than to the writing. Hence a third field (`subhead`) and
//      one fixed treatment per tier: whatever you type in Headline is bold with a
//      rule under it, whatever you type in Subhead is quiet, on every layout.
//
//   2. FOURTEEN TITLE SIZES. Each layout declared its own L1 — 34, 36, 38, 40,
//      46, 50, 54, 58 — so changing a slide's arrangement re-typeset it, and a
//      deck had no scale for the eye to learn. The size now comes from
//      `a.tiers`, which is the deck's one locked scale.
//
//   3. FOUR LAYOUTS SILENTLY DROPPED THE HEADLINE. process-flow, timeline,
//      icon-row and stat-trio drew the title and jumped to their content band, so
//      the editor's field did nothing on them. Typing into a box and seeing no
//      change is not a style choice.
//
// So the header is now ONE thing, and the only freedoms a layout keeps are the
// ones that are genuinely about arrangement: where the block sits, whether it is
// left or centre aligned, and how many lines the title may run to (a quotation
// needs four; its SIZE is still the deck's).
//
// TWO STEPS, ON PURPOSE. `planHeader` measures and places without drawing;
// `drawHeader` paints a plan, optionally shifted by `dy`. That split is what lets
// the seven centred compositions — quote, big-stat, spotlight, section-break and
// friends — compose the whole stack, discover its height, centre it in the frame
// and only then paint. Fusing the two would force every one of them back to the
// hand-typed vertical origins this replaced.

/**
 * How much of a layout's box the header may claim, by default.
 *
 * It is a SHARE rather than a line count because the two tiers that can run long
 * — the headline and the subhead — must REFLOW rather than clip. A fixed
 * three-line slot with an ellipsis past it is a character limit wearing a
 * costume: the author is told to say less for a reason the slide cannot justify,
 * and the words they typed are silently thrown away. So the cap is the space, the
 * lines follow from it, and a layout that can spare more says so (see
 * HeaderOptions.share — split-columns' header IS its left column, so it gets the
 * whole height).
 */
const HEADER_BAND_MAX = 0.62;

/** A headline always gets at least this many lines, even in a cramped header —
 *  below two it stops being able to hold a sentence. */
const HEADLINE_MIN_LINES = 2;

/** …and never more than this, whatever the budget. Past a dozen lines the
 *  "headline" is a paragraph, and the honest answer is that it belongs in the
 *  points. */
const HEADLINE_MAX_LINES = 12;

/** One tier's placed text. `lines` is MEASURED, so a caller can reason about the
 *  block's real height rather than assuming one line. */
interface TierBlock {
  text: string;
  /** Baseline of the first line. */
  y: number;
  x: number;
  w: number;
  lines: number;
  px: number;
  lead: number;
  maxLines: number;
  /** This block's own alignment — the author's setting for this tier, else the
   *  layout's. Per-block rather than per-plan because that is the whole feature: a
   *  centred title over a left-aligned headline is a composition, not a mistake. */
  align: TierAlign;
  /** The block needed MORE lines than it was allowed, so the draw will elide it.
   *  Surfaced because eliding is a last resort: a layout that can widen its column
   *  should do that instead (see layoutSplitColumns), and the editor's design check
   *  should say so when nothing can. */
  truncated: boolean;
}

interface HeaderPlan {
  title: TierBlock | null;
  headline: TierBlock | null;
  subhead: TierBlock | null;
  rule: { x: number; y: number; w: number; h: number } | null;
  align: 'left' | 'center';
  /** Optical top of the block — the title's cap height, i.e. what the eye reads
   *  as the top of the slide's content. */
  top: number;
  /** Optical bottom of the lowest element drawn. */
  bottom: number;
  /** `bottom - top`. What a centring layout adds to its content height. */
  height: number;
  /** Where the content band starts: bottom + §3's content gap. */
  contentTop: number;
}

interface HeaderOptions {
  /** The box the header composes in. Its `y` is where the TITLE's CAP HEIGHT
   *  lands — "flush to the frame" is arithmetic here, not taste (see
   *  flushBaseline). */
  box: Box;
  align?: 'left' | 'center';
  /**
   * Lines the title may run to. Defaults to the tier's own cap of two.
   *
   * The one dimension a layout may still vary, and only because it is about
   * ARRANGEMENT rather than typography: a pull-quote is a four-line display block
   * by nature. The size is the deck's either way, which is the part that was
   * actually broken.
   */
  titleMaxLines?: number;
  /** Draw the accent rule under the headline. On by default — it belongs to the
   *  Headline tier. A layout with its own dominant rule (section-break's divider)
   *  turns it off rather than drawing two. */
  rule?: boolean;
  /** Share of `box.h` the header may claim, which is what bounds how far the
   *  headline may reflow. Defaults to {@link HEADER_BAND_MAX}; a layout whose
   *  header IS its content passes 1. */
  share?: number;
  /** Override the title's text. For the layouts whose title slot IS their display
   *  element; the tier, size and treatment are unchanged. */
  titleText?: string;
}

/**
 * `box` narrowed to what is left below `top` — the box a header gets when
 * something (an icon, a divider rule) sits above it inside the frame.
 *
 * Trivial arithmetic with a name, because getting it wrong is silent: writing
 * `{ ...frame, y: headTop }` moves the origin down and keeps the ORIGINAL height,
 * so every budget derived from `box.h` is overstated by exactly the chrome above
 * it. Three layouts did that, and the symptom was a headline reflowing 84px past
 * the frame's foot on a real document — invisible in any synthetic fixture short
 * enough not to reach the ceiling.
 */
function below(box: Box, top: number): Box {
  return { x: box.x, y: top, w: box.w, h: Math.max(0, box.y + box.h - top) };
}

/** A tier's block, measured. Returns null for empty text so "no headline" is one
 *  test everywhere downstream rather than a `.trim()` at each use. */
function planTier(
  a: LayoutArgs,
  tier: 'title' | 'headline' | 'subhead',
  text: string,
  top: number,
  box: Box,
  maxLines: number,
  align: TierAlign,
): TierBlock | null {
  const { ctx, kit, tiers } = a;
  // ── CASE IS THE AUTHOR'S, NOT THE STYLE'S ─────────────────────────────────
  //
  // The subhead used to be pushed through `kit.label()`, which upper-cased it
  // whenever the visual style carried `upperLabels` — nine of the thirteen styles.
  // The intent was art direction: a print style setting its quiet supporting line in
  // small caps is a real and good treatment.
  //
  // It was still wrong, for a reason that outranks the treatment: it made mixed case
  // UNREACHABLE. An author who types "only if we type it here should it be
  // CAPITALIZED" gets it shouted back at them, and there is no setting anywhere that
  // says otherwise — so the field lies about what it does. A transform that cannot be
  // turned off is not a style, it is a constraint on the writing, and the same style
  // can express itself through the type stack, the weight and the colour it already
  // owns without overruling the words.
  //
  // Type in caps and you get caps. That is the whole rule, and it is the one the
  // author can predict. (`upperLabels` is gone from VisualStyle with this — a flag
  // left decorating nothing is worse than no flag.)
  const trimmed = (text ?? '').trim();
  if (!trimmed) return null;
  const t = tiers[tier];
  // §3's readable measure. A subhead set across the full 1075px frame runs past 75
  // characters a line, so the CONTAINER narrows — the type never shrinks to fix a
  // line-length problem, because that breaks the locked scale to solve something
  // the box can solve.
  //
  // The font is set FIRST because the measure is taken from real metrics
  // (`readableWidth`), which is the same narrowing `drawWrapped` applies — see
  // fitFont for what goes wrong when a block is measured in one width and drawn in
  // another.
  ctx.font = kit.font(t.role, t.px);
  const w = readableWidth(ctx, box.w);
  // ── THE MEASURE NARROWS; THE AXIS DOES NOT ────────────────────────────────
  //
  // §3's narrowing is about LINE LENGTH, and line length is a property of the
  // column — not of where the column sits. Leaving the block at `box.x` and
  // handing `alignAnchor` the narrowed `w` made it both at once: the anchor for a
  // centred tier is `x + w/2`, so shrinking the type shrank the measure and walked
  // the axis LEFT with it. Measured on the reference stage, a centred headline
  // anchored at 640 (the true centre) at ×1.3, 628.9 at ×1.0 and 472.9 at ×0.7 —
  // 167px off, which reads exactly as the reported "it goes left-justified when I
  // reduce the size". The accent rule underneath, which is placed off the FULL box,
  // stayed centred and made the drift look like a bug in the headline alone.
  //
  // So the narrowed column is POSITIONED inside the box by the tier's own
  // alignment: left keeps the frame's axis, right ends on the frame's right edge,
  // centre is centred — and `alignAnchor(block)` then lands on the box's true
  // centre/edge at every size. The wrap width is unchanged, so §3 still holds and
  // nothing about the line breaking moves.
  const x =
    align === 'center' ? box.x + (box.w - w) / 2 : align === 'right' ? box.x + box.w - w : box.x;
  const natural = wrapLines(trimmed, w, (str) => ctx.measureText(str).width).length || 1;
  const lines = clamp(natural, 1, maxLines);
  return {
    text: trimmed,
    y: flushBaseline(top, t.px),
    x,
    w,
    lines,
    px: t.px,
    lead: t.lead,
    maxLines,
    align,
    truncated: natural > maxLines,
  };
}

/**
 * Compose the header down from `box.y`. Measures text, so it leaves `ctx.font`
 * set — a caller that draws immediately after must set its own.
 */
function planHeader(a: LayoutArgs, opts: HeaderOptions): HeaderPlan {
  const { slide, gaps } = a;
  const box = opts.box;
  const align = opts.align ?? 'left';
  // ── ALIGNMENT: the author's, else the LAYOUT's ─────────────────────────────
  //
  // Resolved per tier, and the layout's own choice is the fallback rather than the
  // rule. `style.tierAlign` has already merged the slide's pin over the deck's
  // setting (resolveSlideStyle), so this is the last step of one ladder and not a
  // second opinion about it.
  const alignOf = (tier: 'title' | 'headline' | 'subhead'): TierAlign =>
    a.style.tierAlign?.[tier] ?? align;

  const title = planTier(
    a,
    'title',
    opts.titleText ?? slide.title ?? '',
    box.y,
    box,
    Math.max(1, Math.round(opts.titleMaxLines ?? TIER_MAX_LINES.title)),
    alignOf('title'),
  );
  let bottom = title ? blockBottom(title.y, title.px, title.lines, title.lead) : box.y;

  // ── The rule's air, resolved BEFORE anything is placed ────────────────────
  //
  // Both the headline's reflow budget and the rule's own position need it, and it
  // depends only on what the slide HAS (a subhead or not) — so it is settled once,
  // here, rather than recomputed at each use where the two could disagree.
  const hasSubhead = !!(slide.subhead ?? '').trim();
  const wantsRule = opts.rule ?? true;
  // What §3 puts UNDER the header block: a subhead is part of the block (tight), the
  // content band is not (the content gap).
  const trailing = hasSubhead ? gaps.header : gaps.content;
  const air = wantsRule ? ruleAir(gaps, trailing) : 0;

  // The headline REFLOWS into whatever the header's share of the box has left once
  // the title, the rule and a subhead have taken theirs — see HEADER_BAND_MAX.
  const share = Math.min(1, Math.max(0, opts.share ?? HEADER_BAND_MAX));
  const budget = box.h * share;
  const ruleReserve = wantsRule ? air + RULE_H : 0;
  const subheadReserve = hasSubhead ? air + TIER_MAX_LINES.subhead * a.tiers.subhead.lead : 0;
  const headlineRoom = budget - (bottom - box.y) - gaps.header - ruleReserve - subheadReserve;
  const headlineLines = clamp(
    Math.floor(headlineRoom / a.tiers.headline.lead),
    HEADLINE_MIN_LINES,
    HEADLINE_MAX_LINES,
  );

  const headline = planTier(a, 'headline', slide.headline ?? '', bottom + (title ? gaps.header : 0), box, headlineLines, alignOf('headline'));
  if (headline) bottom = blockBottom(headline.y, headline.px, headline.lines, headline.lead);

  // The rule underlines the HEADLINE, so no headline means no rule — a lone accent
  // bar under a title is a different (and unasked-for) piece of art direction. It
  // sits CENTRED in the gap it divides: `air` above it and `air` below, which is the
  // same total the two §3 gaps around it always spent (see ruleAir).
  // The bar follows the HEADLINE's alignment, not the header's: it underlines that
  // one block, so a centred headline over a left-aligned title takes its rule with it.
  const ruleAlign = headline?.align ?? align;
  const rule =
    headline && wantsRule
      ? {
          x:
            ruleAlign === 'center'
              ? box.x + box.w / 2 - RULE_W / 2
              : ruleAlign === 'right'
                ? box.x + box.w - RULE_W
                : box.x,
          y: bottom + air,
          w: RULE_W,
          h: RULE_H,
        }
      : null;
  if (rule) bottom = rule.y + rule.h;

  const subhead = planTier(
    a,
    'subhead',
    slide.subhead ?? '',
    // Under the rule it is the rule's own air; under bare type it is §3's header
    // gap. Either way the subhead is the same distance from the mark above it as
    // that mark is from the headline.
    bottom + (rule ? air : title || headline ? gaps.header : 0),
    box,
    TIER_MAX_LINES.subhead,
    alignOf('subhead'),
  );
  if (subhead) bottom = blockBottom(subhead.y, subhead.px, subhead.lines, subhead.lead);

  const top = title?.y != null ? capTopOf(title) : box.y;
  // The content band keeps a floor even when the header is enormous: a header that
  // has eaten more than HEADER_BAND_MAX of the frame is clamped for the purposes of
  // handing out the REST of it, so the points always have somewhere to go. The
  // header itself still draws where it was composed — clipping type is worse than
  // letting a pathological slide crowd itself.
  //
  // The gap to the content band is the rule's own air when the rule is the LAST
  // thing in the header — that air already IS §3's content gap, redistributed, and
  // adding the gap on top of it would put the bar back off-centre.
  const cap = box.y + budget;
  const contentGap = rule && !subhead ? air : gaps.content;
  const contentTop = Math.min(bottom, cap) + contentGap;

  return { title, headline, subhead, rule, align, top, bottom, height: bottom - top, contentTop };
}

/** A tier block's optical top — where its LETTERS start, which is the edge the eye
 *  measures a margin to. */
function capTopOf(b: TierBlock): number {
  return b.y - b.px * TEXT_ASCENT;
}

/**
 * Paint a plan, shifted down by `dy`.
 *
 * `dy` is how a centred composition works: plan from the frame's top edge, add the
 * content's height, centre the total, then pass the offset here. The internal §3
 * gaps are untouched by it, which is the property that makes centring safe.
 */
function drawHeader(a: LayoutArgs, plan: HeaderPlan, dy = 0): void {
  const { ctx, style, kit } = a;
  // Each block draws on ITS OWN axis. The anchor and the `textAlign` come from one
  // helper (alignAnchor) because they have to agree: set one without the other and the
  // block lands a full measure away from where it was planned.
  const at = (b: TierBlock) => alignAnchor(b, b.align);

  if (plan.title) {
    const b = plan.title;
    entering(a, CUE_TITLE, 0, 14, () => {
      ctx.textAlign = b.align;
      // ONE decision, deck-wide: 13 layouts inked the title in the foreground and
      // minimal-hero inked it in the accent, which nobody chose — it was two
      // layouts written on different days. See DeckTheme.titleInk.
      ctx.fillStyle = style.titleInk === 'accent' ? style.accent : style.foreground;
      ctx.font = kit.font(a.tiers.title.role, b.px);
      drawWrapped(ctx, b.text, at(b), b.y + dy, b.w, b.lead, b.maxLines);
      ctx.textAlign = 'left';
    });
  }

  if (plan.headline) {
    const b = plan.headline;
    entering(a, CUE_HEADLINE, 1, 12, () => {
      ctx.textAlign = b.align;
      // Near-full-strength foreground and the display weight its role carries:
      // the headline is a STATEMENT, which is what distinguishes it from the
      // subhead below at 62%.
      ctx.fillStyle = withAlpha(style.foreground, 0.92);
      ctx.font = kit.font(a.tiers.headline.role, b.px);
      drawWrapped(ctx, b.text, at(b), b.y + dy, b.w, b.lead, b.maxLines);
      ctx.textAlign = 'left';
    });
  }

  if (plan.rule) {
    const r = plan.rule;
    // The rule WIPES rather than fades — its width IS the progress, which reads as
    // an underline being drawn under the headline it belongs to.
    // The wipe grows from the bar's own anchored edge: rightward from a left-aligned
    // bar, outward from a centred one, leftward from a right-aligned one — so the
    // underline is drawn in the direction its headline is read.
    const wipeFrom = plan.headline?.align ?? plan.align;
    entering(a, CUE_RULE, 1, 0, (p) => {
      const w = r.w * p;
      const x = wipeFrom === 'center' ? r.x + (r.w - w) / 2 : wipeFrom === 'right' ? r.x + (r.w - w) : r.x;
      kit.rule(ctx, x, r.y + dy, w, r.h, style.accent);
    });
  }

  if (plan.subhead) {
    const b = plan.subhead;
    entering(a, CUE_SUBHEAD, 2, 10, () => {
      ctx.textAlign = b.align;
      ctx.fillStyle = withAlpha(style.foreground, 0.62);
      ctx.font = kit.font(a.tiers.subhead.role, b.px);
      drawWrapped(ctx, b.text, at(b), b.y + dy, b.w, b.lead, b.maxLines);
      ctx.textAlign = 'left';
    });
  }
}

/** Plan and paint in one call, for the ten layouts that hang their header off the
 *  frame's top edge and need no `dy`. Returns the content band's top. */
function header(a: LayoutArgs, opts: HeaderOptions): number {
  const plan = planHeader(a, opts);
  drawHeader(a, plan);
  return plan.contentTop;
}

// ── The timecode readout ─────────────────────────────────────────────────────

/** The timecode readout's size. Fixed: it is a readout, not content, so it does
 *  not belong to the deck's type scale at all. */
const TIMECODE_PX = 12;

function layoutMinimalHero(a: LayoutArgs): void {
  const { ctx, slide, style, kit, frame, tiers } = a;
  // ── The composition hangs off the FRAME, not off a typed 344 ───────────────
  //
  // The icon LABELS the title, so the icon is the top of the lockup and IT is
  // what sits flush on the frame's top edge; the header follows at §3's chrome gap
  // (pinned at 208/344 the pair left 19px of air under a 76px pictogram — half of
  // what the type below it gets — and read as one collided block). When the icon
  // slot is empty the header takes the frame's edge itself, rather than leaving a
  // pictogram-shaped hole at the top of the slide.
  const ICON = 76;
  const showIcon = hasIcon(a.assets, slide.iconKeywords[0]);
  const iconY = frame.y;
  const headTop = showIcon ? iconY + ICON + chromeToCopyGap(ICON, tiers.title.px) : frame.y;

  // All three tiers through the shared primitive, at the deck's locked sizes. The
  // hero used to declare a 54px display L1 of its own and derive a private
  // hierarchy from it, which is why the same headline was large and underlined here
  // and small and grey on feature-grid.
  //
  // The box is what is LEFT below the icon, not the frame with a lower origin:
  // `{...frame, y: headTop}` would keep `frame.h`, so the header's reflow budget
  // would be measured from a lower top against the full height — 84px of licence
  // the frame never had, which the centring below then split across both edges.
  const plan = planHeader(a, { box: below(frame, headTop) });

  // The supporting points sit beneath the header as a fitted list: each reveals on
  // its own cue and all of them stay on screen, the type shrinking to fit rather
  // than cycling one at a time. A single-point hero is simply a one-row list.
  const bulletIdx = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim());
  const listTop = plan.contentTop;
  const frameBottom = frame.y + frame.h;

  // §5's anchoring, made real. A hero carrying points is a top-left composition
  // and runs to the foot of the frame; a bare title-and-headline hero is the one
  // case the ruleset centres, and centring it is what stops a five-line lockup
  // from sitting in the top third with a void beneath it. Applied as one offset
  // over the whole block so the internal §3 gaps are untouched.
  const blockH = bulletIdx.length ? frame.h : plan.bottom - frame.y;
  const dy = centreTop(frame, blockH) - frame.y;

  entering(a, CUE_TITLE, 0, 14, (p) => {
    drawIcon(ctx, a.assets, slide.iconKeywords[0], frame.x, iconY + dy, ICON, p, a.style.accent);
  });
  drawHeader(a, plan, dy);

  // §3: the points are body copy, so the column is capped at the readable
  // measure rather than run to the full width of the frame.
  const box = { x: frame.x, y: listTop + dy, w: capLineWidth(frame.w, tiers.body.px), h: Math.max(64, frameBottom - listTop - dy) };
  const multi = bulletIdx.length > 1;
  const DOT_COL = 24;
  drawFittedList(a, bulletIdx, box, bodyRamp(tiers.body.px), multi ? 2 : 3, (text, _index, cell, fit) => {
    const midY = cell.y + cell.h / 2;
    const row = pointRow(a, cell, { chromeW: multi ? DOT_COL : 0, markerAt: 5 });
    if (multi && row.marker != null) {
      ctx.fillStyle = style.accent;
      ctx.beginPath();
      ctx.arc(row.marker, midY, Math.max(3, Math.round(fit.font * 0.26)), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = withAlpha(style.foreground, 0.72);
    ctx.font = kit.font('body', fit.font);
    ctx.textAlign = row.align;
    const top = centredBaseline(ctx, text, midY, row.w, fit);
    drawWrapped(ctx, text, row.x, top, row.w, fit.lineH, fit.maxLines);
    ctx.textAlign = 'left';
  }, { chromeW: multi ? DOT_COL : 0 });
}

function layoutSplitColumns(a: LayoutArgs): void {
  const { ctx, slide, style, kit, frame } = a;
  // §4: two columns inside the frame, separated by a gutter of at least 5% of the
  // stage. The left column was 400px wide starting at the rail and the right band
  // started at a hand-placed 560 — a 72px trough that happened to clear, rather
  // than a gutter anyone had decided on. Both now come off the same split, so the
  // two columns cannot drift out of alignment with each other or with the frame.
  const { tiers } = a;
  const GUTTER = columnGutter();
  // Same lockup as the hero's: the icon hangs above the title at §3's chrome gap,
  // and the pair is composed from the FRAME's top edge (it was a typed 292, which
  // put the icon 138px inside the frame with nothing to explain the gap). The
  // whole column is re-centred on the band below, so a short column still sits in
  // the middle — but a tall one now reaches the frame instead of overflowing it.
  const ICON = 56;
  const showIcon = hasIcon(a.assets, slide.iconKeywords[0]);
  const ICON_Y = frame.y;
  const headTop = showIcon ? ICON_Y + ICON + chromeToCopyGap(ICON, tiers.title.px) : frame.y;

  // The right-hand cards live in a fixed band and centre themselves in it. The
  // LEFT column must co-centre with that same band, or a short title floats up
  // top with dead space beneath it while the cards sit centred — the two halves
  // read as unrelated. Measure the left block (icon → rule) and shift it so its
  // centre lands on the band's centre: now both columns share one optical centre
  // and the composition reads as deliberate at any title length or bullet count.
  //
  // THE BAND IS THE FRAME. It was a 472px slab centred on the stage middle, which
  // left 124px of unexplained air above the cards and below them — the frame is
  // already centred, so the slab was a smaller, second margin inside the first.
  // Both columns now co-centre on the frame's own centre and the cards may use its
  // full height.
  const BAND_TOP = frame.y;
  const BAND_H = frame.h;
  const bandCenter = frame.y + frame.h / 2;

  // ── The header REFLOWS; it is not clipped ─────────────────────────────────
  //
  // The headline used to be a fixed three-line slot at a size of this layout's
  // own choosing (L4 of a 38px title — a 13px LABEL, uppercased and accent-inked),
  // and anything longer was elided: a character limit wearing a costume. It is now
  // the deck's Headline tier like everywhere else, reflowing into the height its
  // words need, and because the whole left column is re-centred on the band
  // afterwards, growing it pushes the title UP around a fixed optical centre.
  // Both halves stay co-centred at any length.
  // ── The split WIDENS before the headline is elided ────────────────────────
  //
  // `share: 1` — this header is not a band above some content, it IS the left
  // column, so the headline may reflow into the whole of it. But height alone does
  // not save it: a 27px headline in a 384px column runs about 27 characters a line,
  // and a long paragraph needs more lines than the column has even when it may use
  // all of them.
  //
  // The old code met that by shrinking the type (a 13px ramp), which is exactly the
  // per-layout resizing the locked tiers exist to remove. So the COLUMN gives
  // instead: the split starts at the layout's natural 38/62 and steps wider only
  // when the headline would otherwise be cut, stopping at 54% so the points keep a
  // real column of their own. A text-heavy slide gets a text-heavy composition,
  // which is the honest response — and the type stays the size it is everywhere else
  // in the deck.
  const SPLITS = [0.38, 0.46, 0.54];
  let LEFT_W = Math.round((frame.w - GUTTER) * SPLITS[0]);
  let plan = planHeader(a, { box: { ...below(frame, headTop), x: frame.x, w: LEFT_W }, share: 1 });
  const elides = (h: HeaderPlan) => !!(h.title?.truncated || h.headline?.truncated || h.subhead?.truncated);
  for (const share of SPLITS.slice(1)) {
    if (!elides(plan)) break;
    LEFT_W = Math.round((frame.w - GUTTER) * share);
    plan = planHeader(a, { box: { ...below(frame, headTop), x: frame.x, w: LEFT_W }, share: 1 });
  }
  const RIGHT_W = frame.w - GUTTER - LEFT_W;
  const RIGHT_X = frame.x + LEFT_W + GUTTER;

  // The column's own optical top: the icon when there is one, else the title's cap
  // height — measuring from an icon that never draws would centre the column
  // around a phantom.
  const leftBlockTop = showIcon ? ICON_Y : plan.top;
  const dyLeft = bandCenter - (leftBlockTop + plan.bottom) / 2;

  entering(a, CUE_TITLE, 0, 14, (p) => {
    drawIcon(ctx, a.assets, slide.iconKeywords[0], frame.x, ICON_Y + dyLeft, ICON, p, a.style.accent);
  });
  drawHeader(a, plan, dyLeft);

  // ── Every point gets a container, and the container fits the point ─────────
  //
  // The band used to be divided EVENLY between the points, so three short points
  // meant three 148px slabs with one sentence adrift in each, while the same band
  // at twelve points was correctly tight. Each container is now as tall as the
  // text inside it — a one-line point is a compact pill, a point that wraps to
  // three lines is a taller card — and the stack is centred in the band (fitFlow).
  // The leftover space becomes margin AROUND the stack rather than dead air INSIDE
  // every card, which is where air belongs.
  //
  // Panels stay on while the rows are tall enough to read as containers. Past that
  // (ten, twelve points) a stack of panels reads as a table — a different claim
  // about the content — so the rows drop to a plain dot + text list, the narrower
  // cousin of bullet-list. Either way every point has a static row and reveals on
  // its own cue; nothing overflows and nothing is dropped, 1 through 12.
  const items = slide.bullets.slice(0, MAX_RENDERED_BULLETS).filter((b) => b.trim());
  const rightBand = { x: RIGHT_X, y: BAND_TOP, w: RIGHT_W, h: BAND_H };
  const flow = fitFlow(ctx, kit, 'body', items.length ? items : [''], rightBand, {
    // CENTRED, and this is the one layout where that is right: the band is not
    // under the header, it is the column BESIDE it — and the left column is
    // deliberately co-centred on the same axis (see dyLeft). Hugging the top here
    // would break the co-centring that makes the two halves read as one slide.
    anchor: 'center',
    gap: 14,
    // 44 left (the dot's gutter) + 20 right, spent symmetrically by the fit.
    padX: 32,
    padY: 13,
    maxLines: 4,
    ramp: bodyRamp(tiers.body.px),
  });
  const { cells, fit } = flow;
  // The dot's 44px gutter and the 20px right inset now come out of `pointRow`, which
  // mirrors them with the text instead of pinning them to the left edge.
  const usePanel = Math.min(...cells.map((c) => c.h)) >= PANEL_MIN_H;

  items.forEach((bullet, i) => {
    const cell = cells[i];
    const midY = cell.y + cell.h / 2;
    entering(a, cueBullet(i), i, 22, () => {
      if (usePanel) kit.panel(ctx, cell.x, cell.y, cell.w, cell.h);
      ctx.font = kit.font('body', fit.font);
      // Vertically centre the (possibly wrapped) text on the row and sit the dot
      // on that same optical centre, so dot and line read as one row.
      const row = pointRow(a, { x: cell.x, w: cell.w - 20 }, { chromeW: 44, markerAt: 22 });
      const textTop = centredBaseline(ctx, bullet, midY, row.w, fit);
      if (row.marker != null) {
        ctx.fillStyle = style.accent;
        ctx.beginPath();
        ctx.arc(row.marker, midY, Math.max(4, Math.round(fit.font * 0.32)), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = withAlpha(style.foreground, 0.92);
      ctx.textAlign = row.align;
      drawWrapped(ctx, bullet, row.x, textTop, row.w, fit.lineH, fit.maxLines);
      ctx.textAlign = 'left';
    });
  });
}

function layoutDataFocus(a: LayoutArgs): void {
  const { ctx, slide, style, kit, frame, tiers } = a;

  // Icon → header, stacked DOWN from the frame's top edge instead of from a typed
  // 132/234/300. The icon is the header's label, so the gap between them is §3's
  // for that pair.
  //
  // The headline used to be drawn HERE as a 13px uppercased accent EYEBROW above
  // the title — the same field the hero set 31px and bold. That inversion (a
  // "headline" rendered smaller than the body copy beneath it) is the clearest
  // case of the defect the three fixed tiers replace: it now reads as the Headline
  // tier, under the title, wherever it appears.
  const ICON = 56;
  const showIcon = hasIcon(a.assets, slide.iconKeywords[0]);
  const iconY = frame.y;
  const headTop = showIcon ? iconY + ICON + chromeToCopyGap(ICON, tiers.title.px) : frame.y;

  entering(a, CUE_TITLE, 0, 10, (p) => {
    drawIcon(ctx, a.assets, slide.iconKeywords[0], STAGE_WIDTH / 2 - ICON / 2, iconY, ICON, p, a.style.accent);
  });
  const contentTop = header(a, { box: below(frame, headTop), align: 'center' });

  // Two focus panels. Points are split CONTIGUOUSLY — first half left, second half
  // right — and each panel STACKS its share as a fitted numbered list (all shown at
  // once, type shrinking to fit) rather than cycling through them. The panel is
  // static chrome; it enters with its first owned point.
  const valid = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim()).slice(0, MAX_RENDERED_BULLETS);
  const n = valid.length;
  const slotCount = n <= 1 ? 1 : 2;
  const half = Math.ceil(n / slotCount);
  // §4: two equal columns inside the frame, separated by a gutter of at least 5%
  // of the stage. Hand-placed at 104/664 they were 2px inside the frame on one
  // side and 1px on the other — inside by luck rather than by construction.
  const GUTTER = columnGutter();
  const panelW = (frame.w - GUTTER) / 2;
  const numW = 42;
  // The panels may run from the header to the FOOT of the frame — they were pinned at
  // 372 with a height of 232, which stopped 58px short of the frame's bottom edge
  // for no reason the layout could state.
  const roomH = Math.max(96, frame.y + frame.h - contentTop);

  // ── THE PANEL IS AS TALL AS WHAT IS IN IT ─────────────────────────────────
  //
  // Full height was right for a dense slide and absurd for a sparse one: two points
  // meant two 260px boxes each holding one line near the top, which is the "ridiculous
  // gap" a sparse deck shows. So the lists are PLANNED first, the taller of the two
  // sets the height, and both panels take it — a panel sized to its own content would
  // make the two columns different heights, which is a worse defect than the one it
  // fixes. It still grows to the frame's foot as points are added.
  const slots = Array.from({ length: slotCount }, (_, slot) => {
    const idxs = valid.slice(slot * half, slot * half + half);
    const px = slotCount === 1 ? (STAGE_WIDTH - panelW) / 2 : frame.x + slot * (panelW + GUTTER);
    // §4: uniform internal padding, never below CARD_PAD.
    const box = { x: px + CARD_PAD + numW, y: contentTop + CARD_PAD, w: panelW - CARD_PAD * 2 - numW, h: roomH - CARD_PAD * 2 };
    return { idxs, px, box, plan: planFittedList(a, idxs, box, bodyRamp(tiers.body.px), 3) };
  }).filter((s) => s.idxs.length);
  const contentH = Math.max(0, ...slots.map((s) => s.plan?.height ?? 0));
  const panelH = clamp(contentH + CARD_PAD * 2, 96, roomH);

  for (const { idxs, px, plan } of slots) {
    entering(a, cueBullet(idxs[0]), idxs[0], 22, () => kit.panel(ctx, px, contentTop, panelW, panelH));
    paintFittedList(a, plan, (text, index, cell, fit) => {
      const ord = valid.indexOf(index) + 1;
      const midY = cell.y + cell.h / 2;
      // The ordinal lives in a column OUTSIDE the text box (the box was inset by numW
      // when it was measured), so its slot is the cell grown back by that column — which
      // is what lets it mirror to the right edge with the text.
      const row = pointRow(a, { x: cell.x - numW, w: cell.w + numW }, { chromeW: numW, markerAt: 0 });
      if (row.marker != null) {
        ctx.textAlign = row.align === 'right' ? 'right' : 'left';
        ctx.fillStyle = style.accent;
        ctx.font = kit.font('label', Math.max(11, Math.round(fit.font * 0.75)));
        ctx.textBaseline = 'middle';
        ctx.fillText(ord < 10 ? `0${ord}` : String(ord), row.marker, midY);
        ctx.textBaseline = 'alphabetic';
      }
      ctx.fillStyle = withAlpha(style.foreground, 0.9);
      ctx.font = kit.font('body', fit.font);
      ctx.textAlign = row.align;
      const top = centredBaseline(ctx, text, midY, row.w, fit);
      drawWrapped(ctx, text, row.x, top, row.w, fit.lineH, fit.maxLines);
      ctx.textAlign = 'left';
    });
  }
}

function layoutFeatureGrid(a: LayoutArgs): void {
  const { ctx, slide, style, kit, frame, tiers } = a;
  // All three text tiers, at the deck's locked sizes, owning their own space: the
  // grid starts wherever the header ends, so a two-line headline moves the cards
  // down instead of being elided to protect a hard-coded band top.
  const headBottom = header(a, { box: frame });

  // A card per point, arranged as a balanced grid: one row up to four wide, then
  // two rows, then three (12 = 4×3). The grid grows in DENSITY rather than
  // shrinking every card into a sliver the way the old single-row `cardW/count`
  // did past four points. The card's ICON shares the bullet's cue: a pictogram on
  // its own beat reads as decoration, not as a label — one cue, one idea. Static
  // cells, per-card reveal.
  //
  // A row is as tall as the tallest CARD in it, not a quarter of the band (see
  // fitFlow): three features used to get three 420px slabs holding one line of
  // text each, the same waste as split-columns' slabs. The grid is then centred in
  // the band, so the reclaimed height reads as margin.
  const items = slide.bullets.slice(0, MAX_RENDERED_BULLETS).filter((b) => b.trim());
  const count = Math.max(1, items.length);
  const rows = Math.ceil(count / 4);
  const cols = Math.ceil(count / rows);
  const band = { x: frame.x, y: headBottom, w: frame.w, h: frame.y + frame.h - headBottom };
  // The card's CHROME is sized off the even split — a reference that does not
  // depend on the fit, so the icon never chases the text while the text chases the
  // icon. The padding is capped: at low counts the even-split cell is enormous and
  // a proportional pad would be a 46px gutter, which was a side effect of the old
  // slab rather than anyone's intent. The FLOOR is §4's uniform card padding: 24
  // is the least a container may hold its content in, whatever the density.
  const ref = arrangeGrid(count, band, cols, GRID_GAP).cells[0];
  const pad = clamp(Math.round(Math.min(ref.w, ref.h) * 0.11), CARD_PAD, 28);
  const iconSize = Math.max(24, Math.min(48, Math.round(ref.h * 0.26)));
  const RAMP = bodyRamp(tiers.body.px);
  // ONE padding rules the card — the same rhythm as the process card, its visual
  // twin: a `pad` above the icon, a `pad` between the icon and its caption, a
  // `pad` under the last line. §3's minimum is checked against it rather than
  // replacing it, so the gap can only ever grow (a bigger pictogram in a roomier
  // card), never collapse. The RAMP's top is the copy term because the gap must be
  // fit-INDEPENDENT: the icon may not chase the text while the text chases the
  // icon, or the card has no fixed point to be measured from.
  const gap = Math.max(pad, chromeToCopyGap(iconSize, RAMP[0]));

  // ── STACKED card, or COMPACT card ─────────────────────────────────────────
  //
  // A stacked card is pictogram over caption, and it needs `pad + icon + gap +
  // a line + pad` of height. Twelve features in the band a three-tier header
  // leaves is a 77px cell, which cannot hold that — and neither of the two obvious
  // escapes is acceptable: dropping the pictogram loses the thing that makes this
  // a feature grid, and thinning the padding below CARD_PAD breaks §4 on every
  // card to fix the densest one.
  //
  // So a tight card turns the pair SIDE BY SIDE instead: icon in a left column,
  // caption beside it. Same two elements, same padding, an arrangement a short
  // card can actually hold. Decided BEFORE the fit, because the icon's column
  // narrows the measure — and a measure that disagrees with the draw is how text
  // ends up outside the box it was fitted to.
  const stackedH = pad * 2 + iconSize + gap + Math.round(RAMP[RAMP.length - 1] * 1.32);
  const compact = ref.h < stackedH;
  const iconDraw = compact ? clamp(ref.h - pad * 2, 0, iconSize) : iconSize;
  const showIcon = iconDraw >= MIN_CARD_ICON;
  // The icon's column, spent asymmetrically at the draw and symmetrically in the
  // measure — the TOTAL horizontal inset is `pad * 2 + iconCol` either way, which is
  // the only property fitFlow needs to agree with.
  const iconCol = compact && showIcon ? iconDraw + gap : 0;
  const flow = fitFlow(ctx, kit, 'body', items, band, {
    cols,
    gap: GRID_GAP,
    padX: pad + iconCol / 2,
    padY: pad,
    // `chromeH` is exactly what sits above the text, so the height the fit reserves
    // is the height the draw uses. Reserving `pad + icon` and then drawing at `icon
    // + a bare font size` is what left the caption glued to the pictogram with the
    // reserved air stranded at the foot of the card.
    chromeH: compact ? 0 : iconSize + gap,
    maxLines: 6,
    ramp: RAMP,
  });
  const { cells, fit } = flow;
  const textX = pad + iconCol;
  const textTop = compact ? pad : pad + iconDraw + gap;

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
      if (showIcon) {
        drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], cell.x + pad, cell.y + pad, iconDraw, p, a.style.accent);
      }
      ctx.fillStyle = withAlpha(style.foreground, 0.88);
      ctx.font = kit.font('body', fit.font);
      // The card's chrome column is already spent, so the row is what is LEFT of it —
      // aligning inside that keeps the caption clear of the icon at every setting.
      const row = pointRow(a, { x: cell.x + textX, w: cell.w - textX - pad });
      ctx.textAlign = row.align;
      drawWrapped(ctx, bullet, row.x, baselineFor(cell.y + textTop, fit.font), row.w, fit.lineH, fit.maxLines);
      ctx.textAlign = 'left';
    });
  });
}

function layoutProcessFlow(a: LayoutArgs): void {
  const { ctx, slide, style, kit, frame, tiers } = a;
  const contentTop = header(a, { box: frame });

  // Steps flow left-to-right, wrapping into rows past five so a twelve-step
  // process is a 4×3 grid of numbered cards rather than twelve slivers. The step
  // NUMBER carries the order across a row break; the → connector is drawn only
  // between horizontally-adjacent cards. Card, badge, icon and type scale to the
  // cell. The connector rides `cueLink` so it draws as the narration travels
  // between two steps — the motion the diagram describes.
  //
  // A step card is as tall as the step inside it (fitFlow), so a three-step
  // process is three cards, not three full-height columns with a sentence
  // stranded at the top of each.
  const items = slide.bullets.slice(0, MAX_RENDERED_BULLETS).filter((b) => b.trim());
  const count = Math.max(1, items.length);
  const perRow = count <= 5 ? count : 4;
  const rows = Math.ceil(count / perRow);
  const cols = Math.ceil(count / rows);
  const arrow = 40;
  // The band ends ON the frame and starts under the header, so a headline costs
  // the cards a little height rather than pushing them off the stage. It used to
  // end at a typed 656, six pixels shy of the frame.
  const band = { x: frame.x, y: contentTop, w: frame.w, h: frame.y + frame.h - contentTop };
  // Chrome off the even split (a fit-independent reference), padding capped so a
  // sparse row's huge cell doesn't dictate a gutter nobody designed.
  const ref = arrangeGrid(count, band, cols, arrow).cells[0];
  const pad = clamp(Math.round(Math.min(ref.w, ref.h) * 0.1), CARD_PAD, 26);
  const badgeR = Math.max(13, Math.min(20, Math.round(ref.h * 0.1)));
  const iconSize = Math.max(22, Math.min(40, Math.round(ref.h * 0.19)));
  const RAMP = bodyRamp(tiers.body.px);
  // ONE padding rules the card. The step number and the icon share a header row,
  // and the caption starts a full `pad` below the taller of the two — the same
  // gap the badge has above it. The old rule added a bare `fit.font` under the
  // badge, which is a ~4px visual gap: the number and its sentence read as one
  // squashed block instead of as a label over a paragraph.
  const headRow = Math.max(badgeR * 2, iconSize);
  // §3's minimum, checked against the padding rather than replacing it — same as
  // the feature card. At these chrome sizes the padding is the larger of the two,
  // so this is the pixel the card already used; it is here so a future taller
  // header row widens the gap instead of quietly tightening it.
  const gap = Math.max(pad, chromeToCopyGap(headRow, RAMP[0]));
  // ── The COMPACT step card ─────────────────────────────────────────────────
  //
  // Same escape as the feature card's, and for the stronger version of the same
  // reason: the badge cannot be dropped at all, because the ORDERING is the message
  // in a process layout and an unnumbered step card is just a card. So a cell too
  // short for a header row above the text puts the badge and the pictogram in a left
  // COLUMN beside it — decided before the fit, since that column narrows the measure.
  const stackedH = pad * 2 + headRow + gap + Math.round(RAMP[RAMP.length - 1] * 1.32);
  const compact = ref.h < stackedH;
  const badgeDraw = compact ? clamp(Math.round((ref.h - pad * 2) / 2), 9, badgeR) : badgeR;
  // Side by side, NOT stacked, in the compact column. Stacking them needs
  // `badge + icon` of height inside a cell that only has room for one of the two,
  // which squeezed the pictogram to 15px — a broken graphic rather than a small
  // one. Set beside each other they read as one step chip (① with its mark), and
  // the height they need is the taller of the pair rather than the sum.
  const iconDraw = compact ? clamp(ref.h - pad * 2, 0, iconSize) : iconSize;
  const showIcon = iconDraw >= 16;
  const ICON_GAP = 6;
  const chromeCol = compact ? badgeDraw * 2 + (showIcon ? ICON_GAP + iconDraw : 0) + Math.round(gap / 2) : 0;
  const flow = fitFlow(ctx, kit, 'body', items, band, {
    cols,
    gap: arrow,
    padX: pad + chromeCol / 2,
    padY: pad,
    chromeH: compact ? 0 : headRow + gap,
    maxLines: 5,
    ramp: RAMP,
  });
  const { cells, fit } = flow;
  const textX = pad + chromeCol;
  const textTop = compact ? pad : pad + headRow + gap;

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
      kit.badge(ctx, cell.x + pad + badgeDraw, cell.y + pad + badgeDraw, badgeDraw, style.accent);
      ctx.save();
      ctx.fillStyle = kit.ink(style.accent);
      ctx.font = kit.font('badge', Math.round(badgeDraw * 0.8));
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), cell.x + pad + badgeDraw, cell.y + pad + badgeDraw + 1);
      ctx.restore();

      // Stacked: the pictogram balances the badge across the card's header row, one
      // at each end. Compact: it sits immediately RIGHT of the badge, so the pair
      // reads as one step chip instead of as two things at opposite corners of a
      // 97px card.
      if (showIcon) {
        const ix = compact ? cell.x + pad + badgeDraw * 2 + ICON_GAP : cell.x + cell.w - pad - iconDraw;
        drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], ix, cell.y + pad, iconDraw, p, a.style.accent);
      }
      ctx.fillStyle = withAlpha(style.foreground, 0.9);
      ctx.font = kit.font('body', fit.font);
      // The card's chrome column is already spent, so the row is what is LEFT of it —
      // aligning inside that keeps the caption clear of the icon at every setting.
      const row = pointRow(a, { x: cell.x + textX, w: cell.w - textX - pad });
      ctx.textAlign = row.align;
      drawWrapped(ctx, bullet, row.x, baselineFor(cell.y + textTop, fit.font), row.w, fit.lineH, fit.maxLines);
      ctx.textAlign = 'left';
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
  const { ctx, slide, style, kit, frame, tiers } = a;
  // The header goes through the shared primitive rather than a hand-rolled 17px at
  // a typed 204, and it returns the y the panels start at instead of the panels
  // assuming it fitted one line.
  const contentTop = header(a, { box: frame });

  // Two opposed sides — accent vs neutral. Points split CONTIGUOUSLY (first half
  // one side, second half the other) and each side STACKS its share as a fitted
  // list under its icon, all shown at once, rather than cycling through them. The
  // panel + icon are static chrome (they enter with the side's first point).
  const valid = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim()).slice(0, MAX_RENDERED_BULLETS);
  const n = valid.length;
  const slotCount = n <= 1 ? 1 : 2;
  const half = Math.ceil(n / slotCount);
  // §4: two equal columns and one gutter, off the frame. They were a typed 528
  // wide at x=102/664 — a 34px trough between them and 22px of unclaimed frame on
  // the right — running 250→556, which left 106px of the frame unused at the foot.
  const GUTTER = columnGutter();
  const panelW = slotCount === 1 ? frame.w : (frame.w - GUTTER) / 2;
  const roomH = Math.max(120, frame.y + frame.h - contentTop);
  const ICON = 42;
  const DOT_COL = 22;
  const textTop = contentTop + CARD_PAD + ICON + chromeToCopyGap(ICON, 18, CARD_PAD);

  // Both sides are PLANNED before either is drawn, so the panels can be sized to the
  // deeper of the two lists rather than to the frame — a two-point comparison was two
  // full-height boxes each holding one line under its icon. Equal heights are
  // non-negotiable here: this layout's whole claim is that the two sides are
  // comparable, and two different-sized boxes deny it.
  const sides = Array.from({ length: slotCount }, (_, slot) => {
    const idxs = valid.slice(slot * half, slot * half + half);
    const x = frame.x + slot * (panelW + GUTTER);
    const multi = idxs.length > 1;
    const box = { x: x + CARD_PAD, y: textTop, w: panelW - CARD_PAD * 2, h: Math.max(48, contentTop + roomH - CARD_PAD - textTop) };
    return {
      idxs,
      x,
      slot,
      multi,
      plan: planFittedList(a, idxs, box, bodyRamp(tiers.body.px), multi ? 3 : 5, { chromeW: multi ? DOT_COL : 0 }),
    };
  }).filter((s) => s.idxs.length);
  const listH = Math.max(0, ...sides.map((s) => s.plan?.height ?? 0));
  const panelH = clamp(textTop - contentTop + listH + CARD_PAD, 120, roomH);

  for (const { idxs, x, slot, multi, plan } of sides) {
    const midX = x + panelW / 2;
    const midY = contentTop + panelH / 2;
    entering(a, cueBullet(idxs[0]), idxs[0], 0, (p) => {
      const s = 0.92 + p * 0.08;
      ctx.translate(midX, midY);
      ctx.scale(s, s);
      ctx.translate(-midX, -midY);
      const fill = slot === 0 ? withAlpha(style.accent, 0.1) : withAlpha(style.foreground, 0.04);
      const stroke = slot === 0 ? withAlpha(style.accent, 0.35) : withAlpha(style.foreground, 0.12);
      kit.panel(ctx, x, contentTop, panelW, panelH, { fill, stroke });
      drawIcon(ctx, a.assets, slide.iconKeywords[idxs[0] + 1] ?? slide.iconKeywords[0], x + CARD_PAD, contentTop + CARD_PAD, ICON, p, a.style.accent);
    });
    paintFittedList(a, plan, (text, _index, cell, fit) => {
      const midY = cell.y + cell.h / 2;
      const row = pointRow(a, cell, { chromeW: multi ? DOT_COL : 0, markerAt: 4 });
      if (multi && row.marker != null) {
        ctx.fillStyle = slot === 0 ? style.accent : withAlpha(style.foreground, 0.5);
        ctx.beginPath();
        ctx.arc(row.marker, midY, Math.max(3, Math.round(fit.font * 0.28)), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = withAlpha(style.foreground, 0.92);
      ctx.font = kit.font('body', fit.font);
      ctx.textAlign = row.align;
      const top = centredBaseline(ctx, text, midY, row.w, fit);
      drawWrapped(ctx, text, row.x, top, row.w, fit.lineH, fit.maxLines);
      ctx.textAlign = 'left';
    });
  }
}

/** A principle or quotation, set large and centred with oversized quote marks.
 *  No panel: the words ARE the slide, and boxing them makes them look like a
 *  caption for something missing. */
function layoutQuote(a: LayoutArgs): void {
  const { ctx, slide, style, kit, frame, tiers } = a;

  // ── One centred block, measured then placed ───────────────────────────────
  //
  // §5 centres a single-phrase composition, and this is one — but it was centred
  // on nothing: the mark at 250, the quote at 344, the rule at 470 and the
  // attribution at 522 put the block 256px below the frame's top edge and 44 above
  // its bottom, so the "centred" quote sat visibly low. Composing the stack and
  // THEN centring it in the frame is the same set of gaps with the arbitrary
  // origin removed, and it holds at one line or four.
  //
  // WHAT CHANGED WITH THE FIXED TIERS. The quotation used to be `headline || title`
  // set at this layout's own 40px display size, with the title demoted to a small
  // attribution underneath — so the same two fields swapped ROLES depending on
  // which layout a slide landed on, which is precisely what made the deck
  // unpredictable to author. The quotation is now the TITLE tier (the largest thing
  // on the slide, which a pull-quote is by definition), the headline and subhead sit
  // under it as everywhere else, and the “ mark plus the rule remain this layout's
  // own art direction. Four title lines rather than two, because a quotation is a
  // display block — the LINE COUNT is arrangement, the SIZE is the deck's.
  const MARK_PX = 150;
  const quoteIdx = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim());

  // The mark's optical mass is its cap height; it overlaps the quote deliberately
  // (a quotation mark is punctuation, not a heading), so it contributes only the
  // gap above the copy.
  const markH = Math.round(MARK_PX * ASCENT_EM * 0.5);
  // A pull-quote's measure is narrower than the frame — long display lines are what
  // make a quotation unreadable — so the header composes in an inset box.
  const quoteW = Math.min(frame.w, tiers.title.px * 24);
  const quoteBox = { x: frame.x + (frame.w - quoteW) / 2, y: frame.y + markH, w: quoteW, h: frame.h - markH };
  const plan = planHeader(a, { box: quoteBox, align: 'center', titleMaxLines: 4 });

  // The supporting strip only claims height when there are points to put in it.
  const stripH = quoteIdx.length ? Math.min(frame.h * 0.28, 40 + quoteIdx.length * 26) : 0;
  const stripGap = quoteIdx.length ? elementPad(STAGE_WIDTH) : 0;

  const stackH = markH + plan.height + stripGap + stripH;
  const dy = centreTop(frame, stackH) - frame.y;
  const markBaseline = frame.y + markH + dy;
  const stripTop = plan.bottom + dy + stripGap;

  entering(a, CUE_TITLE, 0, 0, (p) => {
    ctx.save();
    ctx.textAlign = 'center';
    // The mark scales up as it fades in, which reads as the quote "opening".
    ctx.globalAlpha *= 0.35;
    ctx.fillStyle = style.accent;
    ctx.font = kit.font('title', MARK_PX * (0.85 + p * 0.15));
    ctx.fillText('“', STAGE_WIDTH / 2, markBaseline);
    ctx.restore();
  });

  drawHeader(a, plan, dy);

  // The quotation's supporting points sit centred below the header as a fitted
  // list — each revealed as the narration reaches it, all remaining on screen, the
  // type shrinking to fit rather than cycling. The words stay the focus.
  const stripInset = Math.round(frame.w * 0.08);
  drawFittedList(a, quoteIdx, { x: frame.x + stripInset, y: stripTop, w: frame.w - stripInset * 2, h: Math.max(40, stripH) }, bodyRamp(tiers.body.px), 2, (text, _index, cell, fit) => {
    const midY = cell.y + cell.h / 2;
    const row = pointRow(a, cell, { fallback: 'center' });
    ctx.textAlign = row.align;
    ctx.fillStyle = withAlpha(style.foreground, 0.7);
    ctx.font = kit.font('body', fit.font);
    const top = centredBaseline(ctx, text, midY, row.w, fit);
    drawWrapped(ctx, text, row.x, top, row.w, fit.lineH, fit.maxLines);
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
  const { ctx, slide, style, kit, frame, tiers, gaps } = a;
  const stat = extractStat([slide.headline, ...slide.bullets].join(' '));
  // The figure is the chrome and the caption is the copy, so the one gap on this
  // slide is §3's, measured from the numeral's baseline (a figure has no
  // descender, so its baseline IS its bottom edge) to the caption's cap height.
  const STAT_MAX_PX = 132;
  /** Below this the "big number" layout no longer has a big number, so it would be
   *  better served by another arrangement — the figure stops shrinking here and the
   *  strip below it gives way instead. */
  const STAT_MIN_PX = 64;
  // The figure is NOT a tier and is deliberately not derived from one: §2's ratios
  // off a 132px L1 would set the copy around it at 37px, which is a headline, not a
  // caption. It is oversized CHROME that happens to be type, so the tiers around it
  // keep their ordinary reading sizes.
  const CAPTION_PX = tiers.body.px;
  const CAPTION_LH = tiers.body.lead;
  //
  // WHAT CHANGED WITH THE FIXED TIERS. The title used to be drawn HERE as a 15px
  // uppercased accent eyebrow above the figure — the deck's largest tier rendered
  // smaller than its captions. The header is now the standard three tiers above the
  // figure, so a stat slide is titled like every other slide and the number is the
  // content beneath it. `extractStat` still reads the headline and bullets, so the
  // figure itself is unchanged.
  const pointCount = slide.bullets.filter((b) => b.trim()).length;
  const capLines = pointCount > 1 ? 0 : 2;
  /** A points strip below this stops being able to show a row at all. */
  const STRIP_MIN = 48;

  // Header → figure → caption, composed as ONE stack and centred in the frame. The
  // three used to be pinned at 210 / 392 / derived, which sat the block 141px below
  // the frame's top edge; the stack is the same, the origin is now the frame.
  const plan = planHeader(a, { box: frame, align: 'center' });
  const headBlock = plan.title || plan.headline || plan.subhead ? plan.height + gaps.content : 0;

  // ── THE FIGURE IS WHAT GIVES ──────────────────────────────────────────────
  //
  // A 132px numeral, a three-tier header and a four-point strip do not all fit a
  // 515px frame, and one of them has to yield. It is the figure: the header is the
  // slide's title and the strip is its content, whereas the figure's size is pure
  // emphasis — 96px still reads as "a big number", a caption drawn off the bottom
  // of the frame does not read at all. (Centring an oversized stack does not save
  // it: `centreTop` floors at the frame's top edge, so the excess all lands at the
  // bottom, which is exactly the overflow this removes.)
  // WHO YIELDS, IN ORDER. The header is the slide's title and the points are its
  // content, so the figure — pure emphasis — gives first and gives most. But the
  // figure alone is not enough slack: once the header is deep, shrinking a 132px
  // numeral to its 64px floor still leaves the stack taller than the frame, and a
  // centred stack that does not fit puts half its excess below the bottom edge. So
  // the STRIP gives next (it can hold fewer, tighter rows and cycles if it must),
  // and only then is the figure sized to whatever is left — dropping out entirely
  // if there is not enough for a legible one, exactly as when there is no number to
  // draw. Each step is bounded, so the stack cannot exceed the frame by
  // construction rather than by luck.
  const room = Math.max(0, frame.h - headBlock - capLines * CAPTION_LH);
  const statFloor = Math.round(STAT_MIN_PX * ASCENT_EM) + chromeToCopyGap(STAT_MIN_PX, CAPTION_PX);
  // The strip takes the height its rows NEED, capped by what the frame has left.
  // Letting it run to the frame's foot instead (which is what it did) makes the
  // composition bottom-anchored while the figure above it is centred on the stack
  // without it — so a two-point stat sat 178px down with 30px underneath.
  const stripWant = pointCount > 1 ? Math.min(frame.h * 0.34, 48 + pointCount * 26) : 0;
  const stripH = pointCount > 1 ? clamp(room - statFloor, Math.min(STRIP_MIN, room), stripWant) : 0;
  const statRoom = room - stripH;
  const statPx = clamp(
    // Solve `cap + chromeToCopyGap(px, caption) = statRoom` for the cap, then back
    // out the size. The gap term is taken at the maximum size (it only shrinks with
    // the figure, so using the larger value is the conservative direction).
    Math.floor((statRoom - chromeToCopyGap(STAT_MAX_PX, CAPTION_PX)) / ASCENT_EM),
    STAT_MIN_PX,
    STAT_MAX_PX,
  );
  // Not enough room for a legible figure — draw none, the same answer as for a
  // slide with no number in it.
  const showStat = !!stat && statRoom >= statFloor;
  // ── NO NUMBER, NO FIGURE ──────────────────────────────────────────────────
  //
  // This used to fall back to `slide.title.slice(0, 12)` set at the figure's size,
  // which printed "Serving A Di" across the middle of the slide in 102px type — a
  // truncation that reads as a rendering bug rather than as a design. The layout is
  // only meant to be chosen when a single number IS the point, but that is guidance
  // to a model, not a guarantee, so the honest answer for a slide with no figure is
  // to draw no figure: the composition collapses to its centred header over its
  // points, which is a slide, and the author can see at a glance that the number
  // they expected isn't there.
  const statCap = showStat ? Math.round(statPx * ASCENT_EM) : 0;
  const captionGap = showStat ? chromeToCopyGap(statPx, CAPTION_PX) : 0;
  const stackH = headBlock + statCap + captionGap + capLines * CAPTION_LH + stripH;
  const stackTopY = centreTop(frame, stackH);
  const dy = stackTopY - plan.top;
  const STAT_BASELINE = stackTopY + headBlock + statCap;
  const captionTop = STAT_BASELINE + captionGap;

  drawHeader(a, plan, dy);

  if (showStat) entering(a, CUE_TITLE, 1, 0, (p) => {
    ctx.save();
    ctx.textAlign = 'center';
    // Counts up in SCALE rather than in value: animating the digits would mean
    // rendering a different number each frame, and a stat that reads 4.1 before
    // settling on 4.2 is a stat nobody can trust.
    const s = 0.82 + p * 0.18;
    // Scale about the numeral's own optical centre, so the count-up grows in place
    // wherever the stack has been centred (it was pinned to 372).
    const cy = STAT_BASELINE - statCap / 2;
    ctx.translate(STAGE_WIDTH / 2, cy);
    ctx.scale(s, s);
    ctx.translate(-STAGE_WIDTH / 2, -cy);
    ctx.fillStyle = style.foreground;
    ctx.font = kit.font('title', statPx);
    ctx.fillText(stat ?? '', STAGE_WIDTH / 2, STAT_BASELINE);
    ctx.restore();
  });

  // The number leads and holds; the caption line beneath it CYCLES through the
  // slide's points, each crossfading in place as its words are spoken — so a stat
  // slide with several points keeps them all instead of showing only the first.
  const drawCaption = (text: string) => {
    const row = pointRow(a, frame, { fallback: 'center' });
    ctx.textAlign = row.align;
    ctx.fillStyle = withAlpha(style.foreground, 0.8);
    ctx.font = kit.font('body', CAPTION_PX);
    drawWrapped(ctx, text, row.x, baselineFor(captionTop, CAPTION_PX), row.w, CAPTION_LH, 2);
    ctx.textAlign = 'left';
  };
  const captionIndices = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim());
  if (captionIndices.length <= 1) {
    const idx = captionIndices[0];
    // No headline fallback: the headline is drawn by the header now, so captioning
    // the figure with it would print the same sentence twice.
    if (idx != null) entering(a, cueBullet(idx), idx, 14, () => drawCaption(slide.bullets[idx]));
  } else {
    // Several points under one figure: a fitted centred list, all shown at once
    // beneath the number, rather than one caption cycling through them. It sits in
    // the band the stack reserved for it, so the whole composition stays centred.
    const stripInset = Math.round(frame.w * 0.1);
    drawFittedList(a, captionIndices, { x: frame.x + stripInset, y: captionTop, w: frame.w - stripInset * 2, h: stripH }, bodyRamp(tiers.body.px), 2, (text, _index, cell, fit) => {
      const midY = cell.y + cell.h / 2;
      const row = pointRow(a, cell, { fallback: 'center' });
      ctx.textAlign = row.align;
      ctx.fillStyle = withAlpha(style.foreground, 0.8);
      ctx.font = kit.font('body', fit.font);
      const top = centredBaseline(ctx, text, midY, row.w, fit);
      drawWrapped(ctx, text, row.x, top, row.w, fit.lineH, fit.maxLines);
      ctx.textAlign = 'left';
    });
  }
}

/** Ordered events on a horizontal spine. Distinct from process-flow: that one
 *  is about STEPS (each a box you complete), this is about WHEN (position on a
 *  line carries the meaning), so the rail is continuous and the nodes sit on it. */
function layoutTimeline(a: LayoutArgs): void {
  const { ctx, slide, style, kit, frame, tiers } = a;
  const contentTop = header(a, { box: frame });

  const items = slide.bullets.slice(0, MAX_RENDERED_BULLETS).filter((b) => b.trim());
  const count = Math.max(1, items.length);

  // ── Horizontal spine, or vertical? ────────────────────────────────────────
  //
  // Up to five events read best on a HORIZONTAL spine — the spacing carries the
  // meaning. Past that the alternating labels would collide, so the spine turns
  // VERTICAL (nodes down the left, labels to their right), which scales cleanly to
  // twelve. Both branches place every node statically and reveal each on its cue.
  //
  // THE COUNT IS NOT THE WHOLE TEST, and assuming it was is what put a label through
  // the header. An alternating spine needs its label stack ABOVE the rail and another
  // BELOW it — 160-odd pixels — and a deck with a logo (which takes a band off the
  // frame) plus a two-line title and a two-line headline can leave a 141px band. The
  // spine was `clamp(mid, contentTop + aboveStack, bandBottom - aboveStack)`, and when
  // those bounds CROSS, clamp returns its upper bound: the rail rose above its own
  // band and drew the first label straight through the accent rule.
  //
  // So the arrangement is chosen by whether it FITS. When it does not, the vertical
  // spine takes over — it is the branch designed for a cramped band, and a legible
  // vertical timeline is a better answer than a horizontal one drawn over the title.
  const LABEL_GAP = 20;
  const hLabelW = count > 1 ? Math.min(240, (frame.w + LABEL_GAP) / count - LABEL_GAP) : 240;
  /** Clear space each side of the rail before a label starts — the node's own radius
   *  plus its air. Matches the draw below. */
  const NODE_CLEAR_UP = 44;
  const NODE_CLEAR_DOWN = 46;
  const hFit = fitFont(ctx, kit, 'body', items, hLabelW, 66, 3, bodyRamp(tiers.body.px));
  // MEASURED, not the allowance: reserving `fit.maxLines` for a stack of one-line
  // labels asks the band for room nothing occupies, which is what tips a fit that
  // would otherwise hold into the failure above.
  ctx.font = kit.font('body', hFit.font);
  const hLines = Math.min(
    hFit.maxLines,
    Math.max(1, ...items.map((t) => wrapLines(t, hLabelW, (s) => ctx.measureText(s).width).length)),
  );
  const aboveStack = NODE_CLEAR_UP + (hLines - 1) * hFit.lineH + hFit.font * TEXT_ASCENT;
  const belowStack = NODE_CLEAR_DOWN + (hLines - 1) * hFit.lineH + hFit.font * (1 - TEXT_ASCENT);
  const bandBottom = frame.y + frame.h;
  const horizontalFits = contentTop + aboveStack <= bandBottom - belowStack;

  if (count <= 5 && horizontalFits) {
    // A caption is CENTRED on its node, so the END nodes must sit half a label
    // inside the frame. Spacing the nodes edge-to-edge instead — which is what
    // this did — hangs the first and last captions off the stage entirely.
    // Both constraints are solved at once here: every label keeps a gap from its
    // neighbour, and none is wider than a caption should be. (The width term is
    // the step equation rearranged for the label that exactly fills the frame.)
    const left = frame.x + hLabelW / 2;
    const span = frame.w - hLabelW;
    const step = count > 1 ? span / (count - 1) : 0;
    const fit = hFit;

    // The spine sits at the CENTRE of what the header left, because the labels
    // alternate above and below it — that is the only position where both stacks
    // get the same room. It was a typed 372 floored against the header, which on a
    // header-less slide put the rail 66px below the middle of its own band. The
    // bounds cannot cross here: `horizontalFits` is exactly that precondition.
    const spineY = clamp((contentTop + bandBottom) / 2, contentTop + aboveStack, bandBottom - belowStack);

    // The rail WIPES in left-to-right ahead of the nodes, so the eye is already
    // travelling in reading order when the first node lands on it. It runs node
    // to node, not edge to edge: a rail that overshoots its last event reads as
    // a timeline with something missing.
    entering(a, CUE_RULE, 0.5, 0, (p) => {
      kit.rule(ctx, left, spineY - 2, span * p, 4, withAlpha(style.accent, 0.45));
    });
    items.forEach((bullet, i) => {
      const x = count > 1 ? left + i * step : frame.x + frame.w / 2;
      entering(a, cueBullet(i), i + 1, 0, (p) => {
        kit.badge(ctx, x, spineY, 13 + p * 3, style.accent);
        ctx.save();
        ctx.fillStyle = kit.ink(style.accent);
        ctx.font = kit.font('badge', 13);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), x, spineY + 1);
        ctx.restore();

        // Alternate above/below the spine so the labels never collide. Centred ON the
        // node by default — the node is what the label names, so that is arrangement.
        const above = i % 2 === 0;
        ctx.fillStyle = withAlpha(style.foreground, 0.88);
        ctx.font = kit.font('body', fit.font);
        const row = pointRow(a, { x: x - hLabelW / 2, w: hLabelW }, { fallback: 'center' });
        ctx.textAlign = row.align;
        const lines = wrapLines(bullet, hLabelW, (t) => ctx.measureText(t).width).slice(0, hLines);
        const y = above ? spineY - NODE_CLEAR_UP - (lines.length - 1) * fit.lineH : spineY + NODE_CLEAR_DOWN;
        lines.forEach((line, k) => ctx.fillText(line, row.x, y + k * fit.lineH));
        ctx.textAlign = 'left';
      });
    });
    return;
  }

  // Vertical spine: one row per event, node on the rail, label to its right.
  const top = contentTop;
  const bottom = frame.y + frame.h;
  const spineX = frame.x + 26;
  // The pitch is CAPPED, not just divided. Dividing the band by the count spaces two
  // events half a frame apart with the type unchanged — they stop reading as a
  // sequence and start reading as two unrelated lines. Past a comfortable pitch the
  // sequence gains nothing from the extra air, so the rail simply ends earlier and
  // the height falls to the foot of the frame.
  const MAX_ROW_PITCH = Math.round(tiers.body.lead * 3);
  const rowH = Math.min((bottom - top) / count, MAX_ROW_PITCH);
  const railH = rowH * count;
  const nodeR = Math.max(9, Math.min(14, Math.round(rowH * 0.22)));
  const labelX = spineX + 42;
  const labelW = frame.x + frame.w - labelX;
  const fit = fitFont(ctx, kit, 'body', items, labelW, rowH - 6, 2, bodyRamp(tiers.body.px));

  entering(a, CUE_RULE, 0.5, 0, (p) => {
    ctx.fillStyle = withAlpha(style.accent, 0.4);
    ctx.fillRect(spineX - 2, top, 4, railH * p);
  });

  items.forEach((bullet, i) => {
    const cy = top + rowH * (i + 0.5);
    entering(a, cueBullet(i), i + 1, 0, (p) => {
      kit.badge(ctx, spineX, cy, nodeR + p * 2, style.accent);
      ctx.save();
      ctx.fillStyle = kit.ink(style.accent);
      ctx.font = kit.font('badge', Math.round(nodeR * 0.85));
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), spineX, cy + 1);
      ctx.restore();

      ctx.fillStyle = withAlpha(style.foreground, 0.88);
      ctx.font = kit.font('body', fit.font);
      const row = pointRow(a, { x: labelX, w: labelW });
      ctx.textAlign = row.align;
      ctx.textBaseline = 'middle';
      const lines = wrapLines(bullet, labelW, (t) => ctx.measureText(t).width).slice(0, fit.maxLines);
      const y0 = cy - ((lines.length - 1) * fit.lineH) / 2;
      lines.forEach((line, k) => ctx.fillText(line, row.x, y0 + k * fit.lineH));
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'left';
    });
  });
}

/** A divider announcing the next part of the document. Deliberately sparse —
 *  its job is to give the viewer a beat, so anything more would defeat it. */
function layoutSectionBreak(a: LayoutArgs): void {
  const { ctx, style, kit, frame, tiers } = a;

  const RULE_H = 3;
  const RULE_W = 280;
  const dividerIdx = a.slide.bullets.map((_, i) => i).filter((i) => (a.slide.bullets[i] ?? '').trim());

  // ── The whole break, composed then centred ────────────────────────────────
  //
  // A divider's job is to give the viewer a beat, and it does that by sitting in
  // the middle of the frame — which it was not: rule 300, title 384, headline
  // 436 put the block 283px below the frame's top edge and 46 above its bottom.
  // Composing rule → header → points as one stack and centring it is the beat the
  // layout was describing, at any title length.
  //
  // Its own 58px title is gone: this was the largest of the fourteen hand-picked
  // L1s, and a divider whose title is bigger than the title slide's is a hierarchy
  // that only holds while you look at one slide at a time. The DIVIDER RULE above
  // the title is what distinguishes it now, which is the right kind of difference —
  // arrangement, not type size. `rule: false` on the header suppresses the
  // headline's own underline so the slide has one rule, not two.
  const ruleGap = Math.round(tiers.title.px * 0.45);
  const stripGap = dividerIdx.length ? elementPad(STAGE_WIDTH) : 0;
  const stripH = dividerIdx.length ? Math.min(frame.h * 0.3, 40 + dividerIdx.length * 26) : 0;

  const plan = planHeader(a, {
    box: below(frame, frame.y + RULE_H + ruleGap),
    align: 'center',
    rule: false,
  });
  const stackH = RULE_H + ruleGap + plan.height + stripGap + stripH;
  const dy = centreTop(frame, stackH) - frame.y;
  const ruleY = frame.y + dy;
  const stripTop = plan.bottom + dy + stripGap;

  entering(a, CUE_RULE, 0, 0, (p) => {
    // The rule sits a fixed gap ABOVE the title's cap height, so it rises with a
    // one-line title rather than floating far above a two-line one.
    kit.rule(ctx, STAGE_WIDTH / 2 - (RULE_W / 2) * p, ruleY, RULE_W * p, RULE_H, withAlpha(style.accent, 0.7));
  });

  drawHeader(a, plan, dy);

  // A divider is deliberately sparse — but when one carries points (a shuffled
  // `divider` slide can), they sit centred below the header as a fitted list, each
  // revealed as it is spoken. No-ops for the usual point-free break, so its calm
  // holds.
  const stripInset = Math.round(frame.w * 0.12);
  drawFittedList(a, dividerIdx, { x: frame.x + stripInset, y: stripTop, w: frame.w - stripInset * 2, h: Math.max(40, stripH) }, bodyRamp(tiers.body.px), 2, (text, _index, cell, fit) => {
    const midY = cell.y + cell.h / 2;
    const row = pointRow(a, cell, { fallback: 'center' });
    ctx.textAlign = row.align;
    ctx.fillStyle = withAlpha(style.foreground, 0.66);
    ctx.font = kit.font('body', fit.font);
    const top = centredBaseline(ctx, text, midY, row.w, fit);
    drawWrapped(ctx, text, row.x, top, row.w, fit.lineH, fit.maxLines);
    ctx.textAlign = 'left';
  });
}

/** The plain vertical list. Unglamorous and the most reusable thing here — the
 *  set went a long time without one, which is why `items` sections all came out
 *  as the same card grid. */
function layoutBulletList(a: LayoutArgs): void {
  const { ctx, slide, style, kit, frame, tiers } = a;
  // Every tier on the same left axis as the rows. The band starts where the header
  // ENDS — it was a typed 296 that a two-line headline was drawn straight through.
  const bandTop = header(a, { box: frame });

  // Every point gets its own row in one column: the stage is wide (1104px), so a
  // short point stays a single readable line even at twelve rows. The band is
  // divided evenly by the count and the type shrinks a notch per density band
  // (fitFont), so the list never marches off the bottom the way the old fixed
  // `306 + i*74` pitch did past four rows. Positions are static; each row still
  // reveals on its own cue.
  const items = slide.bullets.slice(0, MAX_RENDERED_BULLETS).filter((b) => b.trim());
  const count = Math.max(1, items.length);
  // The band ends ON the safe line, not past it: a row's baseline sits an ascent
  // below its cell top, so a band that ran to 668 put the last descender outside
  // the frame at high row counts.
  const band = { x: frame.x, y: bandTop, w: frame.w, h: frame.y + frame.h - bandTop };
  // The rows ARE points, so they take the deck's point rhythm rather than a typed 6 —
  // which was the same "reads as one paragraph" defect as the fitted lists had.
  const ROW_GAP = pointGap(tiers.body.lead, a.pointSpacing);
  const RAMP = bodyRamp(tiers.body.px);
  // ── A SECOND COLUMN, before the rows stop holding a line ──────────────────
  //
  // Twelve rows in the band a three-tier header leaves is ~16px a row, and a 12px
  // line with its descender needs 15 — so the last row's text was drawn below the
  // band it was allotted, i.e. outside the frame. A single column simply cannot
  // hold that many rows at a legible size, and the stage is wide: 6 rows × 2
  // columns doubles the row height at no cost to legibility, which is the same
  // "grow the grid rather than shrink the cell" move feature-grid and icon-row
  // already make. Reading order stays row-major, so the narration cues stay
  // monotonic down each column pair.
  const rowFits = (cols: number) =>
    (band.h - ROW_GAP * (Math.ceil(count / cols) - 1)) / Math.ceil(count / cols) >=
    Math.round(RAMP[RAMP.length - 1] * 1.32);
  const cols = rowFits(1) ? 1 : 2;
  // ONE gap for both axes is all the arrangement takes, and the row pitch is the one
  // that matters here — passing §4's 64px column gutter as that gap would spend it
  // six times vertically and leave the rows shorter than the single column they
  // replaced. So the cells abut and the GUTTER comes out of the text's own measure,
  // the same trick fitFlow's `padX` plays: the air lands between the columns either
  // way, and the row keeps its height.
  //
  // A ROW IS AS TALL AS ITS POINT, and the list hugs the header. Dividing the band
  // evenly (which is what this did) gives three points a third of the frame each, so
  // the rows sit a third of the frame apart with the type unchanged — the reader sees
  // three unrelated lines rather than a list. Content-sized rows keep the list tight
  // at any count, and the space it does not need falls to the frame's foot.
  const markerGap = 34;
  const gutterCol = cols > 1 ? columnGutter() : 0;
  const flow = fitFlow(ctx, kit, 'body', items, band, {
    cols,
    gapOf: (size) => pointGap(Math.round(size * 1.32), a.pointSpacing),
    // The marker's gutter and the inter-column gutter come off the MEASURE, as
    // above; fitFlow spends `padX` symmetrically, and only the total matters.
    padX: (markerGap + gutterCol) / 2,
    padY: 0,
    minH: 0,
    maxLines: 2,
    ramp: RAMP,
  });
  const { cells, fit } = flow;

  items.forEach((bullet, i) => {
    const cell = cells[i];
    // Baseline sits one ascent below the cell top; the marker rides that line's
    // optical centre. A marker per row rather than a panel per row: rows of
    // panels read as a table, a different claim about the content.
    const baseline = cell.y + fit.font;
    const row = pointRow(a, { x: cell.x, w: cell.w - gutterCol }, { chromeW: markerGap, markerAt: 8 });
    entering(a, cueBullet(i), i + 1, 14, () => {
      if (row.marker != null) {
        kit.badge(ctx, row.marker, baseline - fit.font * 0.32, Math.max(5, Math.round(fit.font * 0.3)), style.accent);
      }
      ctx.fillStyle = withAlpha(style.foreground, 0.9);
      ctx.font = kit.font('body', fit.font);
      ctx.textAlign = row.align;
      drawWrapped(ctx, bullet, row.x, baseline, row.w, fit.lineH, fit.maxLines);
      ctx.textAlign = 'left';
    });
  });
}

/** Pictograms across the stage with short captions under them. For parallel
 *  items whose words are short enough that the icon carries the meaning. */
function layoutIconRow(a: LayoutArgs): void {
  const { ctx, slide, style, kit, frame, tiers } = a;
  const contentTop = header(a, { box: frame, align: 'center' });

  // A single row of pictograms up to six wide; past that it wraps into a balanced
  // grid (two rows of up to six) rather than squeezing twelve cells into one
  // unreadable row. The icon scales with its cell and the caption shrinks to fit
  // (fitFont), so an eight-item icon-row is a smaller version of a four-item one,
  // not a broken one. Static cells, per-icon reveal.
  const items = slide.bullets.slice(0, MAX_RENDERED_BULLETS).filter((b) => b.trim());
  const count = Math.max(1, items.length);
  const rows = Math.ceil(count / 6);
  const cols = Math.ceil(count / rows);
  const band = { x: frame.x, y: contentTop, w: frame.w, h: frame.y + frame.h - contentTop };
  const { cells } = arrangeGrid(count, band, cols, 24);
  const iconSize = Math.max(30, Math.min(72, Math.round(cells[0].h * 0.42)));
  const RAMP = bodyRamp(tiers.body.px);
  const TEXT_W = cells[0].w - 16;
  // Nothing pads a free-standing stack, so this is §3's rule EXACTLY rather than a
  // padding checked against it: half the pictogram, which is what keeps a 72px
  // icon-row and a 30px one the same composition at two sizes instead of two
  // different ones. Derived before the fit and from the ramp's top, so the gap is
  // fixed while the type shrinks into it (see the feature card).
  const gap = chromeToCopyGap(iconSize, RAMP[0]);
  const fit = fitFont(ctx, kit, 'body', items, TEXT_W, cells[0].h - iconSize - gap, 3, RAMP);

  // Every cell composes the SAME measured stack height, so each icon shares a top
  // edge with its neighbours and each caption shares a first baseline. Pinning the
  // icon 4px off the cell top instead (which is what this did) hangs the whole row
  // from the band's ceiling and leaves the reclaimed height as dead air under the
  // captions.
  ctx.font = kit.font('body', fit.font);
  const rowLines = Math.min(
    fit.maxLines,
    Math.max(1, ...items.map((t) => wrapLines(t, fit.width, (s) => ctx.measureText(s).width).length)),
  );
  const stackH = iconSize + gap + rowLines * fit.lineH;

  // ── The rows are CONTENT-SIZED and hug the header ─────────────────────────
  //
  // A row used to be a full share of the band with the stack centred in it, so four
  // icons under a shallow header sat halfway down the slide with the same amount of
  // nothing above and below them. The row is now exactly the stack, the rows are
  // stacked from the band's top edge with §4's grid gap between them, and the height
  // that is left falls to the frame's foot. Density still wins: if the content-sized
  // rows cannot fit (two rows of tall captions), the even split is used instead, which
  // is the arrangement that always fits.
  const rowsWanted = Math.ceil(count / cols);
  const contentPitch = stackH + GRID_GAP;
  const fitsContent = rowsWanted * stackH + (rowsWanted - 1) * GRID_GAP <= band.h;
  const rowTop = (i: number): number =>
    fitsContent ? band.y + Math.floor(i / cols) * contentPitch : Math.max(cells[i].y, stackTop(cells[i].y + cells[i].h / 2, stackH));

  items.forEach((bullet, i) => {
    const cell = cells[i];
    const cx = cell.x + cell.w / 2;
    const top = rowTop(i);
    entering(a, cueBullet(i), i + 1, 16, (p) => {
      drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], cx - iconSize / 2, top, iconSize, p, a.style.accent);
      // Centred UNDER its pictogram by default — that is the arrangement, not a
      // typographic preference, so it is the fallback rather than a constant.
      const row = pointRow(a, { x: cx - TEXT_W / 2, w: TEXT_W }, { fallback: 'center' });
      ctx.textAlign = row.align;
      ctx.fillStyle = withAlpha(style.foreground, 0.88);
      ctx.font = kit.font('body', fit.font);
      drawWrapped(ctx, bullet, row.x, baselineFor(top + iconSize + gap, fit.font), row.w, fit.lineH, fit.maxLines);
      ctx.textAlign = 'left';
    });
  });
}

/** Three figures side by side — a metrics roundup, where `big-stat` would have
 *  to throw two of the three away. */
function layoutStatTrio(a: LayoutArgs): void {
  const { ctx, slide, style, kit, frame, tiers } = a;
  const contentTop = header(a, { box: frame, align: 'center' });

  // Up to three figure columns. Points split CONTIGUOUSLY across the columns and
  // each column STACKS its share (figure over caption) rather than cycling — so a
  // metrics slide with more than three figures shrinks each figure to fit its
  // stacked cell instead of hiding the extras. The panel is static chrome.
  const valid = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim()).slice(0, MAX_RENDERED_BULLETS);
  const n = Math.max(1, valid.length);
  const slotCount = Math.min(3, n);
  const colW = frame.w / slotCount;
  const per = Math.ceil(n / slotCount);
  // The panels run to the FOOT of the frame. They used to stop at a typed 522,
  // which left 140px of the frame — nearly a quarter of its height — empty under
  // every figure, and the figures correspondingly small.
  const panelH = Math.max(120, frame.y + frame.h - contentTop);
  for (let slot = 0; slot < slotCount; slot++) {
    const idxs = valid.slice(slot * per, slot * per + per);
    if (!idxs.length) continue;
    const x = frame.x + colW * slot;
    entering(a, cueBullet(idxs[0]), idxs[0] + 1, 18, () => kit.panel(ctx, x + 10, contentTop, colW - 20, panelH));
    const box = { x: x + 18, y: contentTop + 18, w: colW - 36, h: panelH - 36 };
    const many = idxs.length;
    // `fill` — the ONE list whose row height is load-bearing rather than incidental.
    // The figure below is sized off `cell.h`, because a metrics column's whole point is
    // a number as large as its column allows; content-sized rows (the default, and the
    // right default everywhere else) would hand a one-line row ~25px and print the
    // figure at 12px, which is the layout with its reason for existing removed.
    // The captions sit one notch ABOVE body copy — a metrics caption is not a bullet —
    // but they are still the slide's POINTS, so the Bullets dial has to move them. See
    // promotedBody: same size at the locked scale, live at every other setting.
    drawFittedList(a, idxs, box, bodyRamp(promotedBody('subhead', tiers)), 2, (text, index, cell, fit) => {
      const stat = extractStat(text);
      const cx = cell.x + cell.w / 2;
      const midY = cell.y + cell.h / 2;
      const statFont = Math.min(Math.round(cell.h * 0.46), many === 1 ? 58 : many === 2 ? 40 : 30);
      // The point minus its figure — repeating the number under itself reads as a stutter.
      const caption = stat ? text.replace(stat, '').replace(/^[\s—–-]+/, '').trim() || text : text;
      // FIGURE AND CAPTION ARE ONE BLOCK, composed and then centred on the cell.
      // Placing each by its own offset from the middle — the figure 4px above it,
      // the caption a bare font size below — set the gap between them to ~14px
      // whatever the figure's size, so a 58px numeral wore its caption like a
      // subscript. Now the figure IS the chrome and §3 sizes the gap off it: a
      // bigger number pushes its caption further away, in proportion.
      const figFont = stat ? statFont : Math.round(statFont * 0.62);
      const figCap = Math.round(figFont * TEXT_ASCENT);
      const gap = chromeToCopyGap(figFont, fit.font);
      const textW = Math.min(fit.width, cell.w - 8);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.font = kit.font('body', fit.font);
      const lines = wrappedLines(ctx, caption, textW, fit);
      const top = stackTop(midY, figCap + gap + lines * fit.lineH);
      ctx.fillStyle = style.accent;
      ctx.font = kit.font('title', figFont);
      ctx.fillText(stat ?? String(index + 1), cx, top + figCap);
      ctx.fillStyle = withAlpha(style.foreground, 0.82);
      ctx.font = kit.font('body', fit.font);
      const capRow = pointRow(a, { x: cx - (cell.w - 8) / 2, w: cell.w - 8 }, { fallback: 'center' });
      ctx.textAlign = capRow.align;
      drawWrapped(ctx, caption, capRow.x, baselineFor(top + figCap + gap, fit.font), capRow.w, fit.lineH, fit.maxLines);
      ctx.textAlign = 'left';
    }, { fill: true });
  }
}

/** One sentence given the whole stage. The `idea` shape's alternative to
 *  minimal-hero: same job, opposite composition (centred, no icon, no rule). */
function layoutSpotlight(a: LayoutArgs): void {
  const { ctx, slide, style, kit, frame, tiers, gaps } = a;

  // ── Header → spotlit points, composed then centred ────────────────────────
  //
  // Pinned at 244 / 350 / 522 this block sat 174px below the frame's top edge with
  // 168px spare beneath it: a "whole stage" composition using two thirds of it,
  // and not centred on anything. Same elements, same §3 gaps, origin now the
  // frame's own centre.
  //
  // The title used to be a 14px uppercased accent EYEBROW above a 50px display
  // sentence taken from the headline — the same role inversion big-stat and
  // data-focus had. The header is now the standard three tiers, and the SPOTLIT
  // element is the points: which is what a spotlight is for, and it makes the
  // layout's own idea (one thing at a time, moving with the narration) the thing
  // it actually does. A point-free spotlight is simply the centred header, which
  // is the right composition for a slide whose whole content is its header.
  const heroIndices = slide.bullets.map((_, i) => i).filter((i) => (slide.bullets[i] ?? '').trim());

  // The spotlit points are set at DISPLAY weight: they are the display element here,
  // and the deck's hierarchy says how big display type is. Promoted from the points'
  // own tier rather than read off the title's, so the Bullets dial still moves them —
  // it used to move nothing at all on this layout (see promotedBody). Identical to
  // `tiers.title.px` at the locked scale.
  const HERO_PX = promotedBody('title', tiers);
  const HERO_LH = Math.round(HERO_PX * TIER_LEADING.title);
  const HERO_MAX_LINES = 3;
  // MEASURED, not counted. Reserving `1 × lead` for a single point and then drawing
  // it with `maxLines: 3` is a block three times the height of its own reservation,
  // and because the stack is CENTRED the excess lands squarely below the frame — a
  // long point overhung by 20px on the real corpus. A one-point spotlight is one
  // point, not one line.
  ctx.font = kit.font('title', HERO_PX);
  const heroLines = heroIndices.length > 1
    ? HERO_MAX_LINES
    : heroIndices.length === 1
      ? clamp(wrapLines(slide.bullets[heroIndices[0]], frame.w, (t) => ctx.measureText(t).width).length || 1, 1, HERO_MAX_LINES)
      : 0;
  const heroH = heroLines * HERO_LH;
  const heroGap = heroIndices.length ? gaps.content : 0;

  const plan = planHeader(a, { box: frame, align: 'center' });
  const stackH = plan.height + heroGap + heroH;
  const dy = centreTop(frame, stackH) - plan.top;
  const heroTop = plan.bottom + dy + heroGap;

  drawHeader(a, plan, dy);

  // The whole stage IS the placement. One point takes it alone; several share it as
  // a fitted centred list, the type shrinking with the count.
  if (heroIndices.length === 1) {
    const idx = heroIndices[0];
    entering(a, cueBullet(idx), idx, 20, () => {
      const row = pointRow(a, frame, { fallback: 'center' });
      ctx.textAlign = row.align;
      ctx.fillStyle = style.foreground;
      ctx.font = kit.font('title', HERO_PX);
      drawWrapped(ctx, slide.bullets[idx], row.x, flushBaseline(heroTop, HERO_PX), row.w, HERO_LH, heroLines);
      ctx.textAlign = 'left';
    });
  } else if (heroIndices.length > 1) {
    const listInset = Math.round(frame.w * 0.035);
    drawFittedList(
      a,
      heroIndices,
      { x: frame.x + listInset, y: heroTop, w: frame.w - listInset * 2, h: heroH },
      // A display ramp rather than the body one: these points ARE the display
      // element, so they start at the title tier and step down from there.
      bodyRamp(HERO_PX, tiers.subhead.px),
      2,
      (text, _index, cell, fit) => {
        const midY = cell.y + cell.h / 2;
        const row = pointRow(a, cell, { fallback: 'center' });
        ctx.textAlign = row.align;
        ctx.fillStyle = style.foreground;
        ctx.font = kit.font('title', fit.font);
        const top = centredBaseline(ctx, text, midY, row.w, fit);
        drawWrapped(ctx, text, row.x, top, row.w, fit.lineH, fit.maxLines);
        ctx.textAlign = 'left';
      },
      { role: 'title' },
    );
  }
}

// ── The CUSTOM layout: the fifteenth, and the only one the user composes ─────
//
// Every layout above is a fixed bundle of the same handful of decisions. This one
// takes those decisions as data (see core/slideCustomLayout for the vocabulary and
// why it is the right decomposition) and draws them through the SAME primitives the
// presets use — planHeader/drawHeader for the tiers, fitFlow for content-sized
// containers, `entering` for per-cue reveals, the StyleKit for panels, badges and
// rules. That is deliberate and it is what makes the feature safe: a composed
// arrangement inherits the safe frame, the locked type scale, the readable measure,
// the no-drop guarantee and the narration choreography rather than re-deriving any
// of them. A knob can change what this layout looks like; it cannot make it break
// the ruleset, because it never touches the code that enforces it.

/** How much horizontal room a left-hand marker takes, before the fit. Sized off the
 *  ramp's TOP (a fit-independent reference) for the same reason the feature card's
 *  icon gap is: the marker column may not chase the text while the text chases the
 *  column. */
function markerColumn(spec: CustomLayoutSpec, refFont: number): number {
  if (spec.points.marker === 'none' || spec.points.markerPlace !== 'left') return 0;
  if (spec.points.marker === 'dot') return Math.round(refFont * 1.5);
  if (spec.points.marker === 'number') return Math.round(refFont * 2.4);
  return Math.round(refFont * 2.2); // a small pictogram plus its gutter
}

/** The ramp (and the type role) the points are set in, per `emphasis`. Body and
 *  subhead are copy; `display` promotes the points to the TITLE tier, which is what
 *  spotlight and quote do — the deck's scale still owns every number, and every
 *  emphasis is PROMOTED FROM the points' own tier (see promotedBody) so the Bullets
 *  dial moves the points whichever weight they are set at. */
function pointRamp(a: LayoutArgs, spec: CustomLayoutSpec): { ramp: number[]; role: 'body' | 'title' } {
  const { tiers } = a;
  if (spec.points.emphasis === 'display') {
    return { ramp: bodyRamp(promotedBody('title', tiers), tiers.subhead.px), role: 'title' };
  }
  if (spec.points.emphasis === 'subhead') return { ramp: bodyRamp(promotedBody('subhead', tiers)), role: 'body' };
  return { ramp: bodyRamp(tiers.body.px), role: 'body' };
}

function layoutCustom(a: LayoutArgs): void {
  const { ctx, slide, style, kit, frame, tiers, gaps } = a;
  // Normalised on the render path, every frame: the spec is persisted JSON and may
  // come from an older build, a hand-edited export or a deck saved by a newer one.
  // A layout function is the last place that can afford to trust its input.
  const spec = normalizeCustomSpec(slide.overrides?.customLayout ?? a.theme.customLayout);
  const { header: hSpec, points: pSpec } = spec;

  const indices = slide.bullets
    .map((_, i) => i)
    .filter((i) => (slide.bullets[i] ?? '').trim())
    .slice(0, MAX_RENDERED_BULLETS);
  const frames = customFrames(spec, frame, indices.length > 0);

  // Hiding a tier is ARRANGEMENT, not content: the words stay on the slide (and in
  // the narration) and come back the moment the tier is switched on again. So the
  // header pass gets a slide with the hidden tiers blanked, and the real slide —
  // the one `entering` reads cues from and the one the points are drawn from — is
  // untouched.
  const headerArgs: LayoutArgs =
    hSpec.title && hSpec.headline && hSpec.subhead
      ? a
      : {
          ...a,
          slide: {
            ...slide,
            title: hSpec.title ? slide.title : '',
            headline: hSpec.headline ? slide.headline : '',
            subhead: hSpec.subhead ? slide.subhead : '',
          },
        };

  // ── 1. The header, and what it leaves for the points ──────────────────────
  let plan: HeaderPlan | null = null;
  let lead: { x: number; y: number; size: number } | null = null;
  let band: Box = frames.content ?? { x: frame.x, y: frame.y, w: frame.w, h: 0 };

  if (frames.header) {
    const size = hSpec.iconSize;
    const show = hSpec.icon !== 'none' && hasIcon(a.assets, slide.iconKeywords[0]);
    let box: Box = frames.header;
    if (show && hSpec.icon === 'above') {
      // The pictogram LABELS the header, so it takes the box's top edge and the
      // type follows at §3's chrome-to-copy gap — the hero's lockup, parameterised.
      const gap = chromeToCopyGap(size, tiers.title.px);
      lead = { x: hSpec.align === 'center' ? box.x + box.w / 2 - size / 2 : box.x, size, y: box.y };
      box = { ...box, y: box.y + size + gap, h: Math.max(0, box.h - size - gap) };
    } else if (show) {
      // Inline: the mark sits beside the first line and the header column narrows
      // by exactly what it took, so no tier can ever be drawn under it.
      const gap = Math.max(12, Math.round(size * 0.35));
      lead = { x: box.x, y: box.y, size };
      box = { ...box, x: box.x + size + gap, w: Math.max(120, box.w - size - gap) };
    }
    // A header that shares the frame SIDE-BY-SIDE with the points owns its whole
    // column, and so does one on a slide with no points; a header ABOVE the points
    // keeps the default share, which is what guarantees the points a band.
    const share = frames.content || !indices.length ? 1 : undefined;
    plan = planHeader(headerArgs, { box, align: hSpec.align, rule: hSpec.rule, share });
    if (!frames.content) band = contentBandBelow(frame, plan.contentTop);
  }

  // ── 2. The points: one fit for the whole set ──────────────────────────────
  const items = indices.map((i) => slide.bullets[i]);
  const cols = effectiveColumns(spec, items.length);
  const gap = containerGap(pSpec.container);
  const { ramp, role } = pointRamp(a, spec);
  const refFont = ramp[0];
  const boxed = pSpec.container !== 'none';
  const ref = items.length && band.h > 0 ? arrangeGrid(items.length, band, cols, gap).cells[0] : null;

  // Chrome that sits ABOVE the text inside a cell: the figure, then a marker placed
  // above. Both are sized off the EVEN-SPLIT reference cell rather than off the fit,
  // so the reserved height is a fixed point the text can shrink into (the same
  // discipline as the feature card's icon).
  const figFont = pSpec.figure && ref ? clamp(Math.round(ref.h * 0.34), 20, 58) : 0;
  const figH = figFont ? Math.round(figFont * TEXT_ASCENT) + chromeToCopyGap(figFont, refFont) : 0;
  const aboveMark =
    pSpec.marker !== 'none' && pSpec.markerPlace === 'above' && ref
      ? pSpec.marker === 'icon'
        ? clamp(Math.round(Math.min(ref.w, ref.h) * 0.26), MIN_CARD_ICON, 48)
        : pSpec.marker === 'number'
          ? clamp(Math.round(refFont * 1.8), 22, 40)
          : Math.max(8, Math.round(refFont * 0.7))
      : 0;
  const aboveH = aboveMark ? aboveMark + chromeToCopyGap(aboveMark, refFont) : 0;
  const markCol = markerColumn(spec, refFont);
  // fitFlow spends `padX` symmetrically, so an asymmetric inset (a marker column on
  // the left, plain padding on the right) is passed as its average — the same trick
  // split-columns uses, and it keeps the measure honest either way.
  const padLeft = (boxed ? CARD_PAD : 0) + markCol;
  const padRight = boxed ? CARD_PAD : 8;

  // The spec's own align is this layout's default; the points tier overrides it.
  const bodyAlign: TierAlign = a.style.tierAlign?.body ?? (pSpec.align === 'center' ? 'center' : 'left');
  const centred = bodyAlign === 'center';
  const rightAligned = bodyAlign === 'right';
  const padIn = boxed ? CARD_PAD : 4;

  /**
   * Paint ONE point into one cell: its container, its figure, its marker, its text.
   *
   * Shared by the static path and the last-resort cycle below, which is the reason
   * it takes the cell and the fit rather than closing over them — a degraded stack
   * keeps every part of the composition, just one point at a time.
   *
   * TWO INVARIANTS IT ENFORCES ITSELF, because they are the ones that keep a
   * user-composed arrangement inside the ruleset at any density:
   *   • CHROME YIELDS FIRST. The figure and an above-marker are scaled to what this
   *     cell can hold beside a line of text, and dropped when scaling them would
   *     make a broken graphic — the same judgement fitFlow's `chromeH` makes.
   *   • THE GLYPH BAND NEVER LEAVES THE CELL. Lines are capped to what the cell
   *     holds and the block is clamped inside it, so no combination of knobs can
   *     print a descender past the frame.
   */
  const paintPoint = (text: string, idx: number, k: number, cell: Cell, fit: FontFit, pop: number): void => {
    const inner = { y: cell.y + padIn, h: Math.max(fit.font, cell.h - padIn * 2) };
    const textW = Math.max(24, Math.min(fit.width, cell.w - padLeft - padRight));
    const textX = centred
      ? cell.x + cell.w / 2
      : rightAligned
        ? cell.x + cell.w - padRight
        : cell.x + padLeft;

    // Chrome, scaled to this cell. `need` is what a given pair costs above the text;
    // one line of text is what the cell must keep for itself.
    const blockOf = (f: number, m: number) =>
      (f ? Math.round(f * TEXT_ASCENT) + chromeToCopyGap(f, fit.font) : 0) +
      (m ? m + chromeToCopyGap(m, fit.font) : 0);
    const room = inner.h - fit.font;
    const want = blockOf(figFont, aboveMark);
    const scale = want > 0 ? clamp(room / want, 0, 1) : 1;
    // A figure below the smallest legible display size, or a pictogram below
    // MIN_CARD_ICON, is dropped rather than drawn broken.
    let figDraw = figFont ? Math.round(figFont * scale) : 0;
    let markDraw = aboveMark ? Math.round(aboveMark * scale) : 0;
    if (figDraw && figDraw < 16) figDraw = 0;
    if (markDraw && (pSpec.marker === 'icon' ? markDraw < MIN_CARD_ICON : markDraw < 10)) markDraw = 0;
    const figBlock = figDraw ? Math.round(figDraw * TEXT_ASCENT) + chromeToCopyGap(figDraw, fit.font) : 0;
    const markBlock = markDraw ? markDraw + chromeToCopyGap(markDraw, fit.font) : 0;

    if (boxed && cell.h >= PANEL_MIN_H) {
      kit.panel(ctx, cell.x, cell.y, cell.w, cell.h, { stroke: withAlpha(style.accent, 0.28) });
    }

    let cursor = inner.y;
    // The figure: the point's own number promoted to the display element, with the
    // rest of the point as its caption (stat-trio's move). A point with no number
    // falls back to its ordinal, so the slot is never empty.
    if (figDraw) {
      const stat = extractStat(text) ?? String(k + 1);
      ctx.save();
      ctx.fillStyle = style.accent;
      ctx.font = kit.font('title', figDraw);
      ctx.textAlign = bodyAlign;
      ctx.fillText(stat, textX, baselineFor(cursor, figDraw));
      ctx.restore();
      cursor += figBlock;
    }

    // A marker ABOVE its text: a pictogram, an ordinal badge, or a dot.
    if (markDraw && pSpec.markerPlace === 'above') {
      const mx = centred
        ? cell.x + cell.w / 2 - markDraw / 2
        : rightAligned
          ? cell.x + cell.w - padRight - markDraw
          : cell.x + padLeft;
      if (pSpec.marker === 'icon') {
        drawIcon(ctx, a.assets, slide.iconKeywords[idx + 1] ?? slide.iconKeywords[0], mx, cursor, markDraw, pop, style.accent);
      } else if (pSpec.marker === 'number') {
        const r = markDraw / 2;
        kit.badge(ctx, mx + r, cursor + r, r, style.accent);
        ctx.save();
        ctx.fillStyle = kit.ink(style.accent);
        ctx.font = kit.font('badge', Math.round(markDraw * 0.55));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(k + 1), mx + r, cursor + r + 1);
        ctx.restore();
      } else {
        ctx.fillStyle = style.accent;
        ctx.beginPath();
        ctx.arc(mx + markDraw / 2, cursor + markDraw / 2, markDraw / 2, 0, Math.PI * 2);
        ctx.fill();
      }
      cursor += markBlock;
    }

    // The text. Lines are capped by what the cell can hold as well as by the spec,
    // and the block is CLAMPED into the cell — the two together are why no knob
    // combination can paint outside the frame.
    ctx.font = kit.font(role, fit.font);
    const chromeH = figBlock + markBlock;
    const textRoom = Math.max(fit.font, inner.h - chromeH);
    const lineBudget = Math.max(1, Math.min(fit.maxLines, Math.floor(textRoom / fit.lineH) || 1));
    const lines = Math.min(lineBudget, wrapLines(text, textW, (s) => ctx.measureText(s).width).length);
    const glyphH = (lines - 1) * fit.lineH + fit.font;
    // With chrome above it the text starts where the chrome ended; without any, the
    // block centres on the cell — a bare row reads as one line, not as a line
    // hanging from a ceiling.
    const wanted = chromeH ? cursor : inner.y + Math.max(0, (inner.h - glyphH) / 2);
    const textTop = clamp(wanted, cell.y, Math.max(cell.y, cell.y + cell.h - glyphH));

    // A marker BESIDE its text rides the first line's optical centre, so the pair
    // reads as one row at any wrap depth.
    if (markCol && pSpec.markerPlace === 'left') {
      const midY = textTop + fit.font * TEXT_ASCENT * 0.7;
      const mx = cell.x + (boxed ? CARD_PAD : 0);
      if (pSpec.marker === 'dot') {
        ctx.fillStyle = style.accent;
        ctx.beginPath();
        ctx.arc(mx + Math.max(4, fit.font * 0.32), midY, Math.max(3.5, Math.round(fit.font * 0.3)), 0, Math.PI * 2);
        ctx.fill();
      } else if (pSpec.marker === 'number') {
        ctx.save();
        ctx.fillStyle = style.accent;
        ctx.font = kit.font('label', Math.max(11, Math.round(fit.font * 0.8)));
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(k + 1 < 10 ? `0${k + 1}` : String(k + 1), mx, midY);
        ctx.restore();
      } else {
        const isz = clamp(Math.round(fit.font * 1.5), 14, Math.min(40, Math.floor(cell.h)));
        drawIcon(ctx, a.assets, slide.iconKeywords[idx + 1] ?? slide.iconKeywords[0], mx, midY - isz / 2, isz, pop, style.accent);
      }
    }

    ctx.save();
    ctx.textAlign = bodyAlign;
    ctx.fillStyle = pSpec.emphasis === 'display' ? style.foreground : withAlpha(style.foreground, 0.9);
    drawWrapped(ctx, text, textX, baselineFor(textTop, fit.font), textW, fit.lineH, lines);
    ctx.restore();
  };

  if (items.length && band.h > 0) {
    const flow = fitFlow(ctx, kit, role, items, band, {
      cols,
      gap,
      // A BARE stack is a list of points, so it takes the deck's point rhythm — the
      // same fix the presets got. A container'd one keeps the grid's air: the panel
      // already separates one point from the next, so paragraph spacing on top of it
      // would read as a gap in the grid rather than as a break between points.
      gapOf: pSpec.container === 'none' ? (size) => pointGap(Math.round(size * 1.32), a.pointSpacing) : undefined,
      padX: (padLeft + padRight) / 2,
      padY: padIn,
      chromeH: figH + aboveH,
      maxLines: pSpec.maxLines,
      ramp,
    });
    const { cells, fit } = flow;

    // ── THE LAST RESORT: a stack no arrangement can hold ──────────────────────
    //
    // At the maximum point count under a tall header there is a real limit: cells
    // too short for one line of the smallest legible size. Drawing anyway would mean
    // rows landing on each other, so this degrades exactly as every preset does
    // (drawFittedList) — the points share the whole band, one at a time, crossfading
    // as the narration reaches each. Same paint, same containers and markers; only
    // the arrangement gives way. Connectors are dropped with it: there are no
    // simultaneous neighbours left to connect.
    if (Math.min(...cells.map((c) => c.h)) < fit.lineH) {
      drawFittedList(a, indices, band, ramp, pSpec.maxLines, (text, index, cell, cellFit) => {
        paintPoint(text, index, indices.indexOf(index), cell, cellFit, 1);
      }, { role });
      if (plan) drawHeader(headerArgs, plan, 0);
      if (lead) {
        entering(a, CUE_TITLE, 0, 14, (p) =>
          drawIcon(ctx, a.assets, slide.iconKeywords[0], lead.x, lead.y, lead.size, p, style.accent),
        );
      }
      return;
    }

    // ── Centre the WHOLE composition, when asked ────────────────────────────
    //
    // `place: 'centre'` means the header and the points read as one block in the
    // middle of the frame — which cannot be known until both have been measured, so
    // it is applied here as a TRANSLATION of an already-solved composition (exactly
    // how the centred presets work). Translating rather than re-fitting is what
    // keeps the type identical to the un-centred version, and the clamp is what
    // keeps the translation itself inside the frame.
    let dy = 0;
    if (hSpec.place === 'centre' && plan) {
      const stackTopY = Math.min(...cells.map((c) => c.y));
      const stackBottom = Math.max(...cells.map((c) => c.y + c.h));
      const total = plan.height + gaps.content + (stackBottom - stackTopY);
      dy = clamp(centreTop(frame, total) - plan.top, frame.y - stackTopY, frame.y + frame.h - stackBottom);
    }

    items.forEach((text, k) => {
      const src = cells[k];
      const cell: Cell = { ...src, y: src.y + dy };
      const idx = indices[k];
      entering(a, cueBullet(idx), k, boxed ? 0 : 14, (p) => paintPoint(text, idx, k, cell, fit, p));

      // ── Connectors ──────────────────────────────────────────────────────
      //
      // Both ride `cueLink`, so a connector is drawn as the narration TRAVELS
      // between two points — the motion the diagram is describing — rather than
      // arriving with either end of it.
      if (pSpec.connector === 'arrow' && k + 1 < cells.length && cells[k + 1].y === src.y) {
        const next: Cell = { ...cells[k + 1], y: cells[k + 1].y + dy };
        entering(a, cueLink(k), k + 0.5, 0, () => {
          ctx.save();
          ctx.fillStyle = style.accent;
          ctx.font = kit.font('headline', Math.min(26, Math.max(14, Math.round(gap * 0.7))));
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('→', (cell.x + cell.w + next.x) / 2, cell.y + cell.h / 2);
          ctx.restore();
        });
      }
    });

    // The rail is drawn ONCE for the whole stack rather than per point, because it
    // is one object: it wipes in along the reading axis ahead of the points, so the
    // eye is already travelling before the first one lands. Only meaningful for a
    // single column — a rail through a grid is a grid with a line in it.
    if (pSpec.connector === 'rail' && cells.length > 1 && cols === 1) {
      const railX = cells[0].x + (boxed ? CARD_PAD : 0) + Math.max(4, refFont * 0.32);
      const y0 = cells[0].y + dy + cells[0].h / 2;
      const y1 = cells[cells.length - 1].y + dy + cells[cells.length - 1].h / 2;
      entering(a, CUE_RULE, 0.5, 0, (p) => {
        ctx.fillStyle = withAlpha(style.accent, 0.4);
        ctx.fillRect(railX - 1.5, y0, 3, (y1 - y0) * p);
      });
    }

    if (plan) drawHeader(headerArgs, plan, dy);
    if (lead) {
      entering(a, CUE_TITLE, 0, 14, (p) =>
        drawIcon(ctx, a.assets, slide.iconKeywords[0], lead.x, lead.y + dy, lead.size, p, style.accent),
      );
    }
    return;
  }

  // ── No points: the header IS the slide ────────────────────────────────────
  // Centred when the spec says so — the point-free case is the one where a centred
  // composition is unambiguous, and it is exactly what a divider or a title card
  // wants.
  if (!plan) return;
  const dy = hSpec.place === 'centre' ? centreTop(frame, plan.height) - plan.top : 0;
  drawHeader(headerArgs, plan, dy);
  if (lead) {
    entering(a, CUE_TITLE, 0, 14, (p) =>
      drawIcon(ctx, a.assets, slide.iconKeywords[0], lead.x, lead.y + dy, lead.size, p, style.accent),
    );
  }
}

const LAYOUTS = {
  'minimal-hero': layoutMinimalHero,
  custom: layoutCustom,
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
  ctx: DrawingSurface,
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

  // THE TYPE SCALE, resolved once per frame and threaded to the layout.
  //
  // Here rather than inside each layout for the same reason `motionTheme` is here:
  // it is a resolution (per-slide override → deck → the locked default) and a
  // layout that did its own would be a layout that could disagree with its
  // neighbours. `style.typeSizing` has already merged the two levels.
  const tiers = tierScale(style.typeSizing);
  // The composition's spacing is the DECK's, not one tier's: `spacingBody` holds the
  // content gap to the globally-scaled body size so the Bullets trim cannot resize the
  // band its own points are then fitted into. See spacingBody for the measurements.
  const gaps = tierGaps(tiers, spacingBody(style.typeSizing));
  // Air between points: the author's dial, resolved the same way every other design
  // value is (slide override → deck → the default rhythm). `style.typeSizing` has
  // already merged those two levels.
  const pointSpacing = clampPointGap(style.typeSizing?.pointGap);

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

  // ── Frame chrome, then the composition inside what is left ────────────────
  //
  // Both of these anchor FLUSH to the safe frame (the readout at its top-left
  // corner, the logo at whichever corner it is set to) and both are MEASURED, so
  // `contentFrame` can hand the layout a box that already clears them. That is
  // what lets a layout start at `frame.y` and be right whether or not this deck
  // has a logo — instead of every layout carrying a typed offset for the case
  // where it does.
  // The logo resolves per SLIDE (override → deck), like the colours and the
  // motion. `slideLogos` holds the decoded bitmaps for per-slide picture marks,
  // keyed by their data URI, and falls back to the deck's already-decoded one when
  // this slide has not pinned an image of its own.
  const logo = resolveSlideLogo(slide, theme);
  const pinnedImage = slide.overrides?.logoImage;
  const logoImage =
    pinnedImage !== undefined
      // This slide pinned its own mark: `null` means "no picture here", otherwise
      // the bitmap comes from the by-URI map.
      ? (pinnedImage ? (assets.slideLogos?.get(pinnedImage) ?? null) : null)
      // Following the deck — and `assets.logo` IS the deck's decoded mark, so it is
      // read directly rather than looked up. (Going through theme.logoImage here
      // instead would silently ignore a caller that supplies the bitmap without the
      // data URI, which every test and the vector exporter legitimately do.)
      : assets.logo;
  const placedLogo = logoPlacement(ctx, logo, logoImage, kit);
  const timecode = theme.showTimecode
    ? {
        text: `${String(idx + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}  ·  ${formatTimecode(slide.start)} → ${formatTimecode(slide.end)}`,
        box: { x: SAFE_X, y: SAFE_TOP, w: SAFE_W, h: TIMECODE_PX },
      }
    : null;

  if (timecode) {
    ctx.fillStyle = withAlpha(style.foreground, 0.45);
    ctx.font = kit.font('label', TIMECODE_PX);
    // Flush to the frame's top edge means the LETTERS start there, not the
    // baseline — it used to be a typed 72, which put it 5px inside the frame on a
    // line nothing else shared.
    ctx.fillText(timecode.text, timecode.box.x, flushBaseline(timecode.box.y, TIMECODE_PX));
  }

  // The slide's own foreground, so a per-slide text logo tints with a per-slide
  // colour override rather than the deck's.
  drawLogo(ctx, style.foreground, kit, placedLogo);
  // A HAND-PLACED mark pushes the composition; a named anchor only does so from an
  // edge. See ChromeBox.push — the distinction is the user's intent, which is exactly
  // what "I dragged it here" tells us and "it is at top-center" does not.
  //
  // The AIR is one rule for both, and it is read off the mark rather than typed: see
  // markAir. It used to be two constants — 51px (§1's element pad) on an anchor and
  // 20px (the optical floor) on a drag — so the same mark was held a hole away in one
  // corner and glued to the title in the other, and neither number moved when the
  // mark was scaled to 192%.
  const frame = contentFrame([
    placedLogo
      ? {
          ...placedLogo.box,
          push: logo.position === 'custom',
          gap: markAir(placedLogo.box.h, tiers, gaps),
        }
      : null,
    timecode?.box,
  ]);
  (LAYOUTS[style.layout] ?? layoutMinimalHero)({ ctx, slide, style, theme: motionTheme, kit, assets, frame, tiers, gaps, pointSpacing, localFrame, time });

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

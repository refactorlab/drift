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

/** 720p — the standard the canvas, the preview, and the MP4 all agree on. */
export const STAGE_WIDTH = 1280;
export const STAGE_HEIGHT = 720;
export const FPS = 30;

/** A slide with its place on the audio timeline — what the renderer consumes. */
export type TimedSlide = Slide & Omit<SectionTiming, 'sectionIndex'>;

/** Everything the renderer needs beyond the deck itself. */
export interface RenderAssets {
  theme: DeckTheme;
  /** keyword → rasterised, tinted icon. Missing keys simply draw no icon. */
  icons: Map<string, HTMLImageElement>;
  /** Pre-decoded logo bitmap, or null when the logo is text-only/unset. */
  logo: HTMLImageElement | null;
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

/** Apply a transition's transform to the context. Returns the alpha to use. */
function applyTransition(ctx: CanvasRenderingContext2D, transition: TransitionType, p: number): number {
  const cx = STAGE_WIDTH / 2;
  const cy = STAGE_HEIGHT / 2;
  switch (transition) {
    case 'slide-left':
      ctx.translate((1 - p) * STAGE_WIDTH, 0);
      return 1;
    case 'slide-up':
      ctx.translate(0, (1 - p) * STAGE_HEIGHT);
      return 1;
    case 'zoom-in': {
      const s = 0.6 + p * 0.4;
      ctx.translate(cx, cy);
      ctx.scale(s, s);
      ctx.translate(-cx, -cy);
      return Math.min(1, p * 1.5);
    }
    case 'fade-zoom': {
      const s = 0.96 + p * 0.04;
      ctx.translate(cx, cy);
      ctx.scale(s, s);
      ctx.translate(-cx, -cy);
      return Math.max(0, Math.min(1, p));
    }
    case 'rotate-flip': {
      // A real 3D flip needs a perspective matrix canvas2d lacks; a horizontal
      // scale reads as the same motion and stays cheap.
      ctx.translate(cx, cy);
      ctx.scale(Math.max(0.02, p), 1);
      ctx.translate(-cx, -cy);
      return 1;
    }
    default:
      return 1;
  }
}

// ── Drawing primitives ───────────────────────────────────────────────────────

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
  stroke?: string,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.restore();
}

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

function drawIcon(
  ctx: CanvasRenderingContext2D,
  assets: RenderAssets,
  keyword: string | undefined,
  x: number,
  y: number,
  size: number,
): void {
  if (!keyword) return;
  const img = assets.icons.get(keyword.toLowerCase().trim().split(/\s+/)[0] ?? '');
  if (img) ctx.drawImage(img, x, y, size, size);
}

function drawLogo(ctx: CanvasRenderingContext2D, theme: DeckTheme, assets: RenderAssets): void {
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
  ctx.font = `bold 15px ${theme.fontStack}`;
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
  assets: RenderAssets;
  /** Frames since this slide appeared — drives staggered entrances. */
  localFrame: number;
}

/** Spring progress for the nth staggered element. */
function stagger(a: LayoutArgs, n: number): number {
  return spring({ frame: a.localFrame - n * a.theme.staggerFrames, ...a.theme.spring });
}

const CONTENT_LEFT = 88;

function layoutMinimalHero(a: LayoutArgs): void {
  const { ctx, slide, style, theme } = a;
  drawIcon(ctx, a.assets, slide.iconKeywords[0], CONTENT_LEFT, 208, 76);

  ctx.fillStyle = style.accent;
  ctx.font = `900 54px ${theme.fontStack}`;
  const afterTitle = drawWrapped(ctx, slide.title, CONTENT_LEFT, 344, 1000, 66, 2);

  ctx.fillStyle = withAlpha(style.foreground, 0.92);
  ctx.font = `700 24px ${theme.fontStack}`;
  drawWrapped(ctx, slide.headline, CONTENT_LEFT, afterTitle + 26, 880, 34, 2);

  ctx.fillStyle = style.accent;
  ctx.fillRect(CONTENT_LEFT, afterTitle + 84, 96 * stagger(a, 1), 6);

  if (slide.bullets[0]) {
    ctx.fillStyle = withAlpha(style.foreground, 0.72);
    ctx.font = `500 19px ${theme.fontStack}`;
    drawWrapped(ctx, slide.bullets[0], CONTENT_LEFT, afterTitle + 140, 920, 30, 2);
  }
}

function layoutSplitColumns(a: LayoutArgs): void {
  const { ctx, slide, style, theme } = a;
  drawIcon(ctx, a.assets, slide.iconKeywords[0], CONTENT_LEFT, 180, 56);

  ctx.fillStyle = style.foreground;
  ctx.font = `800 38px ${theme.fontStack}`;
  const afterTitle = drawWrapped(ctx, slide.title, CONTENT_LEFT, 292, 400, 46, 3);

  ctx.fillStyle = style.accent;
  ctx.font = `bold 13px ${theme.fontStack}`;
  drawWrapped(ctx, slide.headline.toUpperCase(), CONTENT_LEFT, afterTitle + 24, 400, 20, 3);
  ctx.fillRect(CONTENT_LEFT, afterTitle + 96, 48, 4);

  const items = slide.bullets.slice(0, 4);
  const gap = 14;
  const cardH = Math.min(126, (472 - gap * (items.length - 1)) / Math.max(1, items.length));
  items.forEach((bullet, i) => {
    const p = stagger(a, i);
    const y = 176 + i * (cardH + gap);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, p));
    ctx.translate(0, (1 - p) * 22);
    roundRect(ctx, 560, y, 632, cardH, 16, withAlpha(style.foreground, 0.05), withAlpha(style.foreground, 0.09));
    ctx.fillStyle = style.accent;
    ctx.beginPath();
    ctx.arc(596, y + cardH / 2, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = withAlpha(style.foreground, 0.92);
    ctx.font = `500 17px ${theme.fontStack}`;
    drawWrapped(ctx, bullet, 626, y + cardH / 2 - 4, 528, 24, 3);
    ctx.restore();
  });
}

function layoutDataFocus(a: LayoutArgs): void {
  const { ctx, slide, style, theme } = a;
  ctx.save();
  ctx.textAlign = 'center';

  drawIcon(ctx, a.assets, slide.iconKeywords[0], STAGE_WIDTH / 2 - 28, 132, 56);

  ctx.fillStyle = style.accent;
  ctx.font = `bold 13px ${theme.fontStack}`;
  ctx.fillText(slide.headline.toUpperCase().slice(0, 64), STAGE_WIDTH / 2, 234);

  ctx.fillStyle = style.foreground;
  ctx.font = `900 46px ${theme.fontStack}`;
  drawWrapped(ctx, slide.title, STAGE_WIDTH / 2, 300, 1000, 56, 2);
  ctx.restore();

  const items = slide.bullets.slice(0, 2);
  items.forEach((bullet, i) => {
    const p = stagger(a, i);
    const x = items.length === 1 ? 340 : i === 0 ? 104 : 664;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, p));
    ctx.translate(0, (1 - p) * 22);
    roundRect(ctx, x, 372, 512, 232, 24, withAlpha(style.foreground, 0.04), withAlpha(style.foreground, 0.09));
    ctx.fillStyle = style.accent;
    ctx.font = `bold 14px ${theme.fontStack}`;
    ctx.fillText(`0${i + 1}`, x + 40, 420);
    ctx.fillStyle = withAlpha(style.foreground, 0.9);
    ctx.font = `500 19px ${theme.fontStack}`;
    drawWrapped(ctx, bullet, x + 40, 464, 432, 28, 4);
    ctx.restore();
  });
}

function layoutFeatureGrid(a: LayoutArgs): void {
  const { ctx, slide, style, theme } = a;
  ctx.fillStyle = style.foreground;
  ctx.font = `800 34px ${theme.fontStack}`;
  drawWrapped(ctx, slide.title, CONTENT_LEFT, 168, 1100, 42, 1);

  ctx.fillStyle = withAlpha(style.foreground, 0.62);
  ctx.font = `500 17px ${theme.fontStack}`;
  drawWrapped(ctx, slide.headline, CONTENT_LEFT, 202, 1000, 24, 1);

  const items = slide.bullets.slice(0, 4);
  const count = Math.max(1, items.length);
  const gap = 20;
  const cardW = (STAGE_WIDTH - CONTENT_LEFT * 2 - gap * (count - 1)) / count;

  items.forEach((bullet, i) => {
    const p = stagger(a, i);
    const x = CONTENT_LEFT + i * (cardW + gap);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, p));
    const s = 0.96 + p * 0.04;
    ctx.translate(x + cardW / 2, 400);
    ctx.scale(s, s);
    ctx.translate(-(x + cardW / 2), -400);
    roundRect(ctx, x, 250, cardW, 300, 20, withAlpha(style.foreground, 0.04), withAlpha(style.accent, 0.18));
    drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], x + 28, 282, 44);
    ctx.fillStyle = withAlpha(style.foreground, 0.88);
    ctx.font = `500 17px ${theme.fontStack}`;
    drawWrapped(ctx, bullet, x + 28, 372, cardW - 56, 25, 6);
    ctx.restore();
  });
}

function layoutProcessFlow(a: LayoutArgs): void {
  const { ctx, slide, style, theme } = a;
  ctx.fillStyle = style.foreground;
  ctx.font = `800 34px ${theme.fontStack}`;
  drawWrapped(ctx, slide.title, CONTENT_LEFT, 160, 1100, 42, 1);

  const items = slide.bullets.slice(0, 4);
  const count = Math.max(1, items.length);
  const arrow = 46;
  const cardW = (STAGE_WIDTH - CONTENT_LEFT * 2 - arrow * (count - 1)) / count;

  items.forEach((bullet, i) => {
    const p = stagger(a, i);
    const x = CONTENT_LEFT + i * (cardW + arrow);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, p));
    const s = 0.9 + p * 0.1;
    ctx.translate(x + cardW / 2, 372);
    ctx.scale(s, s);
    ctx.translate(-(x + cardW / 2), -372);

    roundRect(ctx, x, 252, cardW, 240, 16, withAlpha(style.foreground, 0.04), withAlpha(style.foreground, 0.1));
    // Step number badge — the ordering IS the message in a process layout.
    ctx.fillStyle = withAlpha(style.accent, 0.16);
    ctx.beginPath();
    ctx.arc(x + 44, 296, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.fillStyle = style.accent;
    ctx.font = `bold 16px ${theme.fontStack}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), x + 44, 297);
    ctx.restore();

    drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], x + cardW - 68, 276, 40);
    ctx.fillStyle = withAlpha(style.foreground, 0.9);
    ctx.font = `500 16px ${theme.fontStack}`;
    drawWrapped(ctx, bullet, x + 28, 366, cardW - 56, 23, 5);
    ctx.restore();

    if (i < items.length - 1) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, stagger(a, i + 0.5)));
      ctx.fillStyle = style.accent;
      ctx.font = `bold 26px ${theme.fontStack}`;
      ctx.textAlign = 'center';
      ctx.fillText('→', x + cardW + arrow / 2, 382);
      ctx.restore();
    }
  });
}

function layoutComparison(a: LayoutArgs): void {
  const { ctx, slide, style, theme } = a;
  ctx.fillStyle = style.foreground;
  ctx.font = `800 34px ${theme.fontStack}`;
  drawWrapped(ctx, slide.title, CONTENT_LEFT, 168, 1100, 42, 1);

  ctx.fillStyle = withAlpha(style.foreground, 0.62);
  ctx.font = `500 17px ${theme.fontStack}`;
  drawWrapped(ctx, slide.headline, CONTENT_LEFT, 204, 1000, 24, 1);

  const items = slide.bullets.slice(0, 2);
  items.forEach((bullet, i) => {
    const p = stagger(a, i);
    const x = i === 0 ? CONTENT_LEFT : 664;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, p));
    const s = 0.92 + p * 0.08;
    ctx.translate(x + 264, 400);
    ctx.scale(s, s);
    ctx.translate(-(x + 264), -400);
    // The two sides read as opposed: accent vs neutral, not two identical cards.
    const fill = i === 0 ? withAlpha(style.accent, 0.1) : withAlpha(style.foreground, 0.04);
    const stroke = i === 0 ? withAlpha(style.accent, 0.35) : withAlpha(style.foreground, 0.12);
    roundRect(ctx, x, 250, 528, 306, 24, fill, stroke);
    drawIcon(ctx, a.assets, slide.iconKeywords[i + 1] ?? slide.iconKeywords[0], x + 40, 288, 42);
    ctx.fillStyle = withAlpha(style.foreground, 0.92);
    ctx.font = `500 18px ${theme.fontStack}`;
    drawWrapped(ctx, bullet, x + 40, 374, 448, 27, 6);
    ctx.restore();
  });
}

const LAYOUTS = {
  'minimal-hero': layoutMinimalHero,
  'split-columns': layoutSplitColumns,
  'data-focus': layoutDataFocus,
  'feature-grid': layoutFeatureGrid,
  'process-flow': layoutProcessFlow,
  comparison: layoutComparison,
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

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);

  const idx = activeSlideAt(slides, time);
  if (idx < 0) return;
  const slide = slides[idx];
  const style = resolveSlideStyle(slide, theme);

  // Background wash uses the SLIDE's resolved colours (a per-slide override must
  // repaint the backdrop too, not just the text).
  ctx.fillStyle = style.background;
  ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
  const glow = ctx.createRadialGradient(STAGE_WIDTH / 2, STAGE_HEIGHT / 2, 80, STAGE_WIDTH / 2, STAGE_HEIGHT / 2, 620);
  glow.addColorStop(0, withAlpha(style.accent, 0.14));
  glow.addColorStop(1, withAlpha(style.accent, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);

  const localFrame = Math.max(0, (time - slide.start) * FPS);
  const progress = spring({ frame: localFrame, ...theme.spring });

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.globalAlpha = applyTransition(ctx, style.transition, progress);

  if (theme.showTimecode) {
    ctx.fillStyle = withAlpha(style.foreground, 0.45);
    ctx.font = `bold 12px ${theme.fontStack}`;
    ctx.fillText(
      `${String(idx + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}  ·  ${formatTimecode(slide.start)} → ${formatTimecode(slide.end)}`,
      CONTENT_LEFT,
      72,
    );
  }

  drawLogo(ctx, theme, assets);
  (LAYOUTS[style.layout] ?? layoutMinimalHero)({ ctx, slide, style, theme, assets, localFrame });

  ctx.restore();
}

/** Every icon keyword the deck will draw — what to preload before rendering. */
export function collectIconKeywords(slides: Pick<Slide, 'iconKeywords'>[]): string[] {
  return [...new Set(slides.flatMap((s) => s.iconKeywords).filter(Boolean))];
}

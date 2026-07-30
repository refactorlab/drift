// The machine-readable half of the export.
//
// Illustrator will not read this, and that is fine — it is not for Illustrator.
// It is for the tools that DO have a timeline: an editor rebuilding the deck in
// After Effects or Premiere needs to know which artboard belongs to which stretch
// of the narration, what transition joined them, and what the palette was. That
// is exactly what gets lost when a deck is handed over as "a PDF and an MP3", and
// exactly what this file preserves.
//
// It is versioned because it is a published interface the moment somebody writes
// a script against it.

import type { TimedSlide } from '../slideRender';
import type { DeckTheme } from '../slideTheme';
import type { TranscriptSegment } from '../ttsBatch';
import { narrationFor } from './slideSceneBuilder';

export const MANIFEST_VERSION = 1;

export interface ManifestSlide {
  /** 1-based, matching the artboard and page order. */
  number: number;
  /** The PDF page this slide is on (1-based). */
  page: number;
  title: string;
  headline: string;
  /** The third text tier; '' when the slide has none. */
  subhead: string;
  bullets: string[];
  layout: string;
  /** Seconds into the narration. */
  start: number;
  end: number;
  duration: number;
  /** Milliseconds, for tools that key off integer frames or ms. */
  startMs: number;
  endMs: number;
  transition: string;
  /** What is spoken over this slide. */
  narration: string;
  /** Only the colours this slide overrode; absent keys follow the deck. */
  colorOverrides?: Record<string, string>;
  motion?: {
    revealMode?: string;
    staggerFrames?: number;
    spring?: unknown;
    colorEffectId?: string;
  };
  imageCount: number;
  /** Basename of this slide's narration stem inside the container. */
  audioStem?: string;
}

export interface DeckManifest {
  manifestVersion: number;
  generator: string;
  title: string;
  createdAt: string;
  stage: { width: number; height: number };
  durationSeconds: number;
  slideCount: number;
  theme: {
    background: string;
    accent: string;
    accent2?: string;
    accent3?: string;
    foreground: string;
    fontStack: string;
    styleId?: string;
  };
  /** Where each asset lives inside the PDF's attachment list. */
  attachments: { name: string; kind: string; description: string }[];
  slides: ManifestSlide[];
  notes: string[];
}

export interface BuildManifestOptions {
  slides: TimedSlide[];
  theme: DeckTheme;
  title: string;
  durationSeconds: number;
  transcript?: TranscriptSegment[];
  stage: { width: number; height: number };
  attachments: { name: string; kind: string; description: string }[];
  /** Injected so the manifest is deterministic in tests. */
  createdAt: Date;
  stemNameFor?: (index: number) => string | undefined;
}

export function buildDeckManifest(options: BuildManifestOptions): DeckManifest {
  const { slides, theme, transcript, stemNameFor } = options;

  return {
    manifestVersion: MANIFEST_VERSION,
    generator: 'Drift presentation export',
    title: options.title,
    createdAt: options.createdAt.toISOString(),
    stage: options.stage,
    durationSeconds: round(options.durationSeconds, 3),
    slideCount: slides.length,
    theme: {
      background: theme.background,
      accent: theme.accent,
      accent2: theme.accent2,
      accent3: theme.accent3,
      foreground: theme.foreground,
      fontStack: theme.fontStack,
      styleId: theme.styleId,
    },
    attachments: options.attachments,
    slides: slides.map((slide, index) => toManifestSlide(slide, index, transcript, stemNameFor)),
    notes: [
      'slides.pdf pages are 1:1 with slides; page N is slide N. The final page is the audio timeline.',
      'Illustrator has no timeline or audio: open this file for the artwork, and use the attached MP4/MP3 plus these timings in After Effects, Premiere or Resolve for motion and sound.',
      'Times are seconds from the start of the narration track (narration.mp3), which is the same clock the MP4 uses.',
    ],
  };
}

function toManifestSlide(
  slide: TimedSlide,
  index: number,
  transcript: TranscriptSegment[] | undefined,
  stemNameFor?: (index: number) => string | undefined,
): ManifestSlide {
  const overrides = slide.overrides ?? {};
  const colorOverrides: Record<string, string> = {};
  for (const key of ['background', 'accent', 'accent2', 'accent3', 'foreground'] as const) {
    const value = overrides[key];
    if (typeof value === 'string' && value) colorOverrides[key] = value;
  }

  const motion = {
    revealMode: overrides.revealMode,
    staggerFrames: overrides.staggerFrames,
    spring: overrides.spring,
    colorEffectId: overrides.colorEffectId,
  };
  const hasMotion = Object.values(motion).some((v) => v !== undefined);

  const duration = slide.duration || Math.max(0, slide.end - slide.start);

  return {
    number: index + 1,
    page: index + 1,
    title: slide.title ?? '',
    headline: slide.headline ?? '',
    subhead: slide.subhead ?? '',
    bullets: [...(slide.bullets ?? [])],
    layout: slide.overrides?.layout ?? slide.layout,
    start: round(slide.start, 3),
    end: round(slide.end, 3),
    duration: round(duration, 3),
    startMs: Math.round(slide.start * 1000),
    endMs: Math.round(slide.end * 1000),
    transition: slide.overrides?.transition ?? 'auto',
    narration: narrationFor(slide, transcript),
    ...(Object.keys(colorOverrides).length ? { colorOverrides } : {}),
    ...(hasMotion ? { motion } : {}),
    imageCount: slide.images?.length ?? 0,
    audioStem: stemNameFor?.(index),
  };
}

function round(n: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(n * factor) / factor;
}

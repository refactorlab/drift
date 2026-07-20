// The pipeline. Markdown in, narrated deck out.
//
//   markdown
//     → splitMarkdownSections        lossless, token-budgeted sections
//     → generateSlides               one brain call per section (or deterministic)
//     → IconLibrary.preload          every icon fetched BEFORE any frame is drawn
//     → synthesizeToMp3              ONE gapless MP3 + a timed transcript
//     → alignSectionsToAudio         offset-exact slide ↔ audio merge
//   ⇒ TimedSlide[] + the MP3
//
// TWO THINGS THIS MODULE EXISTS TO GUARANTEE:
//
// 1. THE SYNTHESISER IS FED `speechSourceFor(sections)`, NOT THE RAW MARKDOWN.
//    That is the precondition the whole timing model rests on — it makes the
//    sections and the transcript two partitions of ONE string, so the merge is
//    arithmetic rather than guesswork. Putting the call here, once, means no UI
//    code can get it wrong.
//
// 2. ICONS ARE RESOLVED BEFORE RENDERING, NEVER DURING. A frame that waits on a
//    network round-trip is a frame missing from the video, and unlike a preview
//    glitch it cannot be fixed after the export finishes.
//
// Every collaborator (TTS provider, brain, icon fetcher) is INJECTED, matching
// ttsBatch/scanProvider — so the whole pipeline runs in a test against fakes,
// with no model download and no network.

import { splitMarkdownSections, DEFAULT_SECTION_TOKENS, type MarkdownSection } from './markdownSections';
import { generateSlides, type Slide } from './presentation';
import { synthesizeToMp3, type SplitMode, type TranscriptSegment } from './ttsBatch';
import { alignSectionsToAudio, speechSourceFor, DEFAULT_MIN_SLIDE_SECONDS } from './slideTiming';
import { IconLibrary, type ResolvedIcon } from './slideIcons';
import { collectIconKeywords, type TimedSlide } from './slideRender';
import type { TtsProvider } from './ttsProvider';
import type { BrainRuntime } from './brainRuntime';

/** Coarse pipeline stage, for the progress UI. */
export type BuildPhase = 'sections' | 'slides' | 'icons' | 'audio' | 'timing' | 'done';

export interface BuildProgress {
  phase: BuildPhase;
  message: string;
  /** 0..1 overall, weighted across the stages (see STAGE_WEIGHTS). */
  fraction: number;
}

export interface BuildPresentationOptions {
  markdown: string;
  ttsProvider: TtsProvider;
  /** Omit (or pass null) to build slides deterministically — no model needed. */
  brain?: BrainRuntime | null;
  /** Token budget per section — the deck's granularity knob. Smaller → more,
   *  shorter slides. */
  sectionTokens?: number;
  /** Heading depth that always starts a new section (1 = only top-level). */
  hardBreakLevel?: number;
  voice?: string;
  speed?: number;
  ttsMode?: SplitMode;
  minSlideSeconds?: number;
  /** Injected so tests need no network; defaults to a real IconLibrary. */
  iconLibrary?: IconLibrary;
  /** Skip icon resolution entirely (offline, or the user turned icons off). */
  skipIcons?: boolean;
  onProgress?: (p: BuildProgress) => void;
  signal?: AbortSignal;
}

export interface PresentationBuild {
  slides: TimedSlide[];
  sections: MarkdownSection[];
  /** The single narration MP3. */
  audio: Blob;
  audioBytes: number;
  durationSeconds: number;
  transcript: TranscriptSegment[];
  voice: string;
  /** keyword → artwork, ready to rasterise for the renderer. */
  icons: Map<string, ResolvedIcon | null>;
  /** The exact text that was spoken — `speechSourceFor(sections)`. */
  speechSource: string;
}

// Rough share of wall-clock per stage, so the bar advances believably: the two
// model stages dominate, and TTS dominates them.
const STAGE_WEIGHTS: Record<Exclude<BuildPhase, 'done'>, number> = {
  sections: 0.02,
  slides: 0.28,
  icons: 0.05,
  audio: 0.6,
  timing: 0.05,
};
const STAGE_ORDER: Exclude<BuildPhase, 'done'>[] = ['sections', 'slides', 'icons', 'audio', 'timing'];

/** Overall 0..1 from "we are `local` through stage `phase`". */
export function overallFraction(phase: Exclude<BuildPhase, 'done'>, local: number): number {
  const before = STAGE_ORDER.slice(0, STAGE_ORDER.indexOf(phase)).reduce((n, p) => n + STAGE_WEIGHTS[p], 0);
  return Math.min(1, before + STAGE_WEIGHTS[phase] * Math.max(0, Math.min(1, local)));
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

/**
 * Build a fully timed, narrated deck from markdown.
 *
 * Rejects with an AbortError on cancel, and with a plain Error when the document
 * has no usable content. Individual slide-generation failures degrade to the
 * deterministic slide rather than failing the build (see generateSlides).
 */
export async function buildPresentation(opts: BuildPresentationOptions): Promise<PresentationBuild> {
  const { markdown, ttsProvider, brain, signal, onProgress } = opts;
  const report = (phase: Exclude<BuildPhase, 'done'>, local: number, message: string) =>
    onProgress?.({ phase, message, fraction: overallFraction(phase, local) });

  throwIfAborted(signal);

  // ── 1. Sections ────────────────────────────────────────────────────────
  report('sections', 0, 'Splitting the document into sections…');
  const sections = splitMarkdownSections(markdown, {
    maxTokens: opts.sectionTokens ?? DEFAULT_SECTION_TOKENS,
    hardBreakLevel: opts.hardBreakLevel,
  });
  if (!sections.length) throw new Error('Nothing to present — the document is empty.');
  const speechSource = speechSourceFor(sections);
  if (!speechSource.trim()) throw new Error('Nothing to present — the document has no text.');
  report('sections', 1, `${sections.length} section${sections.length === 1 ? '' : 's'}`);

  // ── 2. Slides ──────────────────────────────────────────────────────────
  const slides: Slide[] = await generateSlides(sections, {
    brain,
    signal,
    onProgress: (done, total, note) => report('slides', total ? done / total : 1, note),
  });
  throwIfAborted(signal);

  // ── 3. Icons (before any frame is drawn) ───────────────────────────────
  let icons = new Map<string, ResolvedIcon | null>();
  if (!opts.skipIcons) {
    const library = opts.iconLibrary ?? new IconLibrary({ signal });
    const keywords = collectIconKeywords(slides);
    report('icons', 0, `Finding ${keywords.length} icons…`);
    icons = await library.preload(keywords, (done, total) =>
      report('icons', total ? done / total : 1, `Finding icons · ${done}/${total}`),
    );
  }
  throwIfAborted(signal);

  // ── 4. Narration ───────────────────────────────────────────────────────
  // NOTE the argument: speechSource, NOT `markdown`. See the header.
  const audio = await synthesizeToMp3(speechSource, ttsProvider, {
    voice: opts.voice,
    speed: opts.speed,
    mode: opts.ttsMode ?? 'sentence',
    signal,
    onProgress: (p) => report('audio', p.fraction ?? 0, p.message),
  });
  throwIfAborted(signal);

  // ── 5. Merge ───────────────────────────────────────────────────────────
  report('timing', 0, 'Syncing slides to the narration…');
  const timings = alignSectionsToAudio(
    sections.map((s) => s.text),
    audio.transcript,
    {
      totalDuration: audio.durationSeconds,
      minDuration: opts.minSlideSeconds ?? DEFAULT_MIN_SLIDE_SECONDS,
    },
  );

  const timed: TimedSlide[] = slides.map((slide, i) => {
    const { sectionIndex: _drop, ...timing } = timings[i];
    return { ...slide, ...timing };
  });

  onProgress?.({ phase: 'done', message: 'Deck ready', fraction: 1 });

  return {
    slides: timed,
    sections,
    audio: audio.mp3,
    audioBytes: audio.bytes,
    durationSeconds: audio.durationSeconds,
    transcript: audio.transcript,
    voice: audio.voice,
    icons,
    speechSource,
  };
}

/**
 * COMPLETE, verbatim dump of everything the build produced — the slides exactly
 * as they are in memory (no field picking), plus the theme, the sections, the
 * timed transcript, the resolved icon names, and the exact narrated text.
 *
 * Distinct from {@link toDeckJson} on purpose: that one is a CURATED timeline
 * for handing to another tool, and it deliberately drops fields. This one is the
 * archive — if you want to diff two builds, re-import a deck later, or debug why
 * a slide came out the way it did, this has everything. The only thing omitted
 * is the audio itself, which is binary and ships as the MP3.
 */
export function toFullJson(
  build: PresentationBuild,
  slides: TimedSlide[],
  theme: unknown,
  source: string,
): unknown {
  return {
    kind: 'drift.presentation.full',
    version: 1,
    source,
    audio: {
      voice: build.voice,
      durationSeconds: build.durationSeconds,
      bytes: build.audioBytes,
      // The narration is a separate .mp3 download; this is what was spoken.
      speechSource: build.speechSource,
    },
    theme,
    // Verbatim — every field on every slide, including overrides and source text.
    slides,
    sections: build.sections.map((s) => ({
      index: s.index,
      title: s.title,
      headings: s.headings,
      headingPath: s.headingPath,
      level: s.level,
      tokens: s.tokens,
      startLine: s.startLine,
      endLine: s.endLine,
      text: s.text,
    })),
    transcript: build.transcript.map((s) => ({
      index: s.index,
      start: s.start,
      end: s.end,
      text: s.text,
      rawText: s.raw,
    })),
    // keyword → the lucide icon it resolved to (null = nothing matched).
    icons: Object.fromEntries([...build.icons.entries()].map(([kw, icon]) => [kw, icon?.name ?? null])),
  };
}

/** Serialisable deck description — the "download the JSON timeline" export, and
 *  the shape a future importer would read back. */
export function toDeckJson(build: PresentationBuild, source: string): unknown {
  return {
    source,
    generatedWith: { voice: build.voice, slideCount: build.slides.length },
    durationSeconds: Math.round(build.durationSeconds * 1000) / 1000,
    slides: build.slides.map((s) => ({
      index: s.index,
      start: s.start,
      end: s.end,
      duration: s.duration,
      layout: s.layout,
      title: s.title,
      headline: s.headline,
      bullets: s.bullets,
      iconKeywords: s.iconKeywords,
      headingPath: s.headingPath,
      narrated: s.narrated,
      fromBrain: s.fromBrain,
      overrides: s.overrides,
      sourceText: s.sourceText,
    })),
  };
}

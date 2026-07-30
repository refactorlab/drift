// The pipeline. Markdown in, narrated deck out.
//
//   markdown
//     → splitMarkdownSections        lossless, token-budgeted sections
//     → generateSlides               one brain call per section (or deterministic)
//     → IconLibrary.preload          every icon fetched BEFORE any frame is drawn
//     → synthesizeSectionsToMp3      PER-SECTION batches → ONE gapless MP3 + a
//                                    section-aligned transcript
//     → verifyAlignment             CHECK the precondition actually held
//     → alignSectionsToAudio         slide ↔ audio merge (now exact by construction)
//     → attachCues                   offset-exact ELEMENT ↔ audio merge
//   ⇒ TimedSlide[] + the MP3
//
// TWO THINGS THIS MODULE EXISTS TO GUARANTEE:
//
// 1. THE SYNTHESISER IS FED THE SECTIONS' TEXT PER-SECTION, NOT THE RAW MARKDOWN
//    AND NOT ONE GLOBAL STRING. Two properties fall out of that:
//      • the sections and the transcript are two partitions of ONE string
//        (`sectionTexts.join('') === transcript.map(s => s.raw).join('')`), so the
//        slide↔audio merge is arithmetic, not guesswork; and
//      • because each section is batched on its OWN, no synthesis batch spans a
//        slide boundary, so a section's start time IS the summed audio duration of
//        the sections before it — the merge is exact by construction, with no
//        majority-overlap arbitration. A base64 asset line is never spoken because
//        we pass `text` (asset-free), never `raw`. Doing this here, once, means no
//        UI code can get it wrong.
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
import { synthesizeSectionsToMp3, type SplitMode, type TranscriptSegment, type SectionAudio } from './ttsBatch';
import type { VisualStyle } from './slideStyles';
import type { GenerationGovernor } from './generationGovernor';
import {
  alignSectionsToAudio,
  speechSourceFor,
  verifyAlignment,
  DEFAULT_MIN_SLIDE_SECONDS,
  type AlignmentReport,
} from './slideTiming';
import { attachCues } from './slideChoreography';
import { buildTimedTranscript } from './timedTranscript';
import { logger } from './debug';
import { IconLibrary, type ResolvedIcon } from './slideIcons';
import { collectIconKeywords, type TimedSlide } from './slideRender';
import type { TtsProvider } from './ttsProvider';
import type { BrainRuntime } from './brainRuntime';

const log = logger('presentation');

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
  /** The deck's visual style. Reaches the SLIDE WRITER, not just the renderer:
   *  its `tone` shapes how the slides are worded and its `preferredLayouts`
   *  break layout ties. See presentation.buildSystemPrompt. */
  style?: VisualStyle;
  /** Token budget per section — the deck's granularity knob. Smaller → more,
   *  shorter slides. */
  sectionTokens?: number;
  /** Heading depth that always starts a new section (1 = only top-level). */
  hardBreakLevel?: number;
  voice?: string;
  speed?: number;
  ttsMode?: SplitMode;
  /** Silence (ms) after each spoken sentence — a pacing beat between sentences.
   *  Passed to the narration synthesiser; see ttsBatch.sentencePauseMs. When > 0
   *  the deck synthesises one sentence per batch so the beat falls after each, so
   *  a larger value trades build speed for pacing. Default
   *  {@link DEFAULT_SENTENCE_PAUSE_MS}. */
  sentencePauseMs?: number;
  minSlideSeconds?: number;
  /** Injected so tests need no network; defaults to a real IconLibrary. */
  iconLibrary?: IconLibrary;
  /** Skip icon resolution entirely (offline, or the user turned icons off). */
  skipIcons?: boolean;
  onProgress?: (p: BuildProgress) => void;
  signal?: AbortSignal;
  /** Thermal brake shared by BOTH heavy loops (slide writing + audio synthesis)
   *  so a long build cools on the combined unit count, and one Pause/Resume
   *  governs the whole build. Omit for no throttle. */
  governor?: GenerationGovernor;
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
  /** Whether the slide↔audio mapping was arithmetic or approximate, and why.
   *  `exact: true` is the normal case; anything else means the timings drifted
   *  and the UI should say so instead of implying a sync it does not have. */
  alignment: AlignmentReport;
  /** Per-section synthesised audio (one entry per section, order-aligned with
   *  `sections`), RETAINED so the narration editor can re-synthesise a single
   *  edited section and re-encode the whole deck from the rest — no re-running
   *  TTS on the sections the user did not touch. ≈48 KB per second of narration;
   *  the studio frees it on unmount. See narrationEdit.applyNarrationEdits. */
  perSection: SectionAudio[];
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
  const sectionTexts = sections.map((s) => s.text);
  const speechSource = speechSourceFor(sections); // === sectionTexts.join('')
  if (!speechSource.trim()) throw new Error('Nothing to present — the document has no text.');
  report('sections', 1, `${sections.length} section${sections.length === 1 ? '' : 's'}`);

  // ── 2. Slides ──────────────────────────────────────────────────────────
  const slides: Slide[] = await generateSlides(sections, {
    brain,
    style: opts.style && {
      name: opts.style.name,
      tone: opts.style.tone,
      preferredLayouts: opts.style.preferredLayouts,
    },
    signal,
    governor: opts.governor,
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
  // PER SECTION, not one global split: each section is batched on its own, so no
  // synthesis batch crosses a slide boundary and the transcript comes back
  // section-aligned. NOTE the argument: the sections' asset-free text, NOT
  // `markdown` and NOT `raw` (a base64 blob must never be spoken). See the header.
  const audio = await synthesizeSectionsToMp3(sectionTexts, ttsProvider, {
    voice: opts.voice,
    speed: opts.speed,
    mode: opts.ttsMode ?? 'sentence',
    sentencePauseMs: opts.sentencePauseMs,
    signal,
    governor: opts.governor,
    onProgress: (p) => report('audio', p.fraction ?? 0, p.message),
  });
  throwIfAborted(signal);

  // ── 5. Merge ───────────────────────────────────────────────────────────
  report('timing', 0, 'Syncing slides to the narration…');

  // Check the precondition BEFORE relying on it. This is the only place in the
  // pipeline that can — it is the one function holding both the sections and the
  // transcript — and a drift here silently mistimes every slide after it, so the
  // build records what it found rather than assuming.
  const alignment = verifyAlignment(sectionTexts, audio.transcript);
  if (!alignment.exact) {
    log.warn(
      'slide↔audio alignment is approximate:',
      alignment.issues.map((i) => i.detail).join(' '),
    );
  }

  const timings = alignSectionsToAudio(sectionTexts, audio.transcript, {
    totalDuration: audio.durationSeconds,
    minDuration: opts.minSlideSeconds ?? DEFAULT_MIN_SLIDE_SECONDS,
  });

  // Slide ↔ audio, then ELEMENT ↔ audio. The second pass needs the first's
  // `segmentIndices`, so it necessarily runs here and not inside generateSlides —
  // there is no narration to sync to until the MP3 exists.
  const timed: TimedSlide[] = attachCues(
    slides.map((slide, i) => {
      const { sectionIndex: _drop, ...timing } = timings[i];
      return { ...slide, ...timing };
    }),
    audio.transcript,
  );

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
    alignment,
    perSection: audio.perSection,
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
    // SLIDE-SYNCED transcript: each segment tagged with the slide (= section)
    // its words belong to, plus the slide chapter timeline. Built from the
    // passed-in `slides` so an edited title is reflected — see buildTimedTranscript.
    transcript: buildTimedTranscript(slides, build.transcript, build.durationSeconds),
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
      // The third text tier. Absent on decks authored before it existed, and a
      // consumer reading this back has to be able to tell "no subhead" from
      // "subhead I forgot to serialise" — so it is written even when undefined.
      subhead: s.subhead,
      bullets: s.bullets,
      iconKeywords: s.iconKeywords,
      headingPath: s.headingPath,
      narrated: s.narrated,
      fromBrain: s.fromBrain,
      overrides: s.overrides,
      sourceText: s.sourceText,
      // When each PIECE of the slide lands, and how that was worked out. A
      // consumer rebuilding this deck in another renderer needs the cues as much
      // as the slide boundaries — without them it can only guess the pacing.
      reveal: s.cues && { mode: s.cues.mode, cues: s.cues.cues },
    })),
  };
}

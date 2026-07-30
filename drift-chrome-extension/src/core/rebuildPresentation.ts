// The INCREMENTAL rebuild — apply an edit to a finished deck without rebuilding it.
//
// buildPresentation is the from-scratch pipeline: sections → write every slide →
// resolve every icon → synthesise every second of narration → merge. This module is
// the same pipeline run over a DIFF, and it exists because the from-scratch path is
// the wrong answer to "I changed one line of the script":
//
//   markdown (edited)
//     → splitMarkdownSections            same sectioner, same granularity
//     → planRebuild                      what actually changed (no model, no audio)
//     → generateSlides(skipSections)     the writer runs ONLY for new sections
//     → IconLibrary.preload(missing)     only keywords the deck doesn't already have
//     → applyNarrationEdits              TTS runs ONLY for changed sections
//   ⇒ a complete PresentationBuild + the plan that produced it
//
// WHAT IS PRESERVED, and why it is the whole point. A matched section keeps its
// slide OBJECT: the layout the deck settled on, the title and points as written or
// as hand-edited, the icon keywords, the per-slide colours and motion, the logo
// pin, the images the user placed. None of that is re-derived, so none of it can
// come back different. The only fields a preserved slide has rewritten are the
// ones that are facts about POSITION rather than design — its index, its section
// index, its heading breadcrumb and its `sourceText` (what it now narrates) — plus
// the timing and cues, which are recomputed for the whole deck because the audio
// changed underneath them.
//
// THREE INVARIANTS IT INHERITS RATHER THAN RE-IMPLEMENTS:
//
//   • Audio assembly. Every section's PCM — reused or freshly synthesised — goes
//     through ONE encoder in applyNarrationEdits → reassembleSections, so the MP3
//     is gapless at the seams a rebuild creates exactly as it is at a build's.
//   • The raw partition. Audio is only ever reused on a BYTE-EXACT text match
//     (see rebuildPlan), so `sections.map(s => s.text).join('')` still equals the
//     transcript's raw concatenation and the slide↔audio merge stays arithmetic.
//   • Atomicity. A failure or a cancel throws and the caller keeps the deck it
//     had. There is no half-rebuilt state: the new build is returned whole or not
//     at all.
//
// Every collaborator is injected (TTS provider, brain, icon library), like the
// build, so the whole path is tested against fakes with no model and no network.

import { splitMarkdownSections, DEFAULT_SECTION_TOKENS, type MarkdownSection } from './markdownSections';
import { generateSlides, type Slide } from './presentation';
import type { SectionAudio, BatchOptions } from './ttsBatch';
import { applyNarrationEdits, type NarrationEdit } from './narrationEdit';
import { planRebuild, spreadNewLayouts, type RebuildPlan, type RebuildPolicy } from './rebuildPlan';
import { speechSourceFor, DEFAULT_MIN_SLIDE_SECONDS } from './slideTiming';
import { overallFraction, type BuildProgress, type PresentationBuild } from './buildPresentation';
import type { VisualStyle } from './slideStyles';
import type { GenerationGovernor } from './generationGovernor';
import { IconLibrary, normalizeKeyword, type ResolvedIcon } from './slideIcons';
import { collectIconKeywords, type TimedSlide } from './slideRender';
import type { TtsProvider } from './ttsProvider';
import type { BrainRuntime } from './brainRuntime';
import { logger } from './debug';

const log = logger('presentation');

/** The finished deck a rebuild starts from — the subset of a PresentationBuild
 *  (or of a deck loaded out of the library) that the diff and the reuse need. */
export interface PriorDeck {
  /** The sections the deck was built from, in order. */
  sections: MarkdownSection[];
  /** The deck's CURRENT slides — the working, possibly hand-edited ones, not the
   *  as-built copies. Preserving the edited deck is the entire feature. */
  slides: TimedSlide[];
  /** Retained per-section audio. Null/empty when it was evicted (see
   *  presentationStore.MAX_PCM_DECKS), in which case the narration is
   *  re-synthesised in full and the plan says so. */
  perSection: SectionAudio[] | null;
  /** keyword → artwork already in hand, so the icon stage only fetches what is new. */
  icons: Map<string, ResolvedIcon | null>;
  /** The voice the deck was recorded with — a re-synthesised section must match it. */
  voice: string;
}

export interface RebuildPresentationOptions {
  /** The edited document. Sectioned with the SAME granularity as the build, or
   *  the diff would compare two different partitions of the text and match
   *  nothing. */
  markdown: string;
  prior: PriorDeck;
  policy?: RebuildPolicy;
  ttsProvider: TtsProvider;
  /** Omit for a deterministic writer (only ever used for NEW sections here). */
  brain?: BrainRuntime | null;
  style?: VisualStyle;
  sectionTokens?: number;
  hardBreakLevel?: number;
  /** The synthesis knobs the deck was voiced with (voice, speed, mode, sentence
   *  pause, kbps) — a re-synthesised section must batch and pace like its
   *  neighbours. See narrationEdit.ApplyNarrationOptions.ttsOptions. */
  ttsOptions?: BatchOptions;
  minSlideSeconds?: number;
  /**
   * Re-record the WHOLE narration even where the text is unchanged, because the
   * voice itself changed (a different voice, speed or sentence pacing). Without
   * this the deck would be half in each voice — see rebuildPlan's `renarrate`.
   */
  renarrate?: boolean;
  iconLibrary?: IconLibrary;
  skipIcons?: boolean;
  /**
   * Slides whose CONTENT the user has edited by hand, as indices into
   * `prior.slides`. Never re-written except by policy 'full'. Defaults to the
   * slides carrying `edited: true`, which the studio sets on every content edit.
   */
  locked?: ReadonlySet<number>;
  onProgress?: (p: BuildProgress) => void;
  signal?: AbortSignal;
  governor?: GenerationGovernor;
}

export interface PresentationRebuild extends PresentationBuild {
  /** What the rebuild decided to do, and what it therefore did — for the UI's
   *  summary and for tests that assert the cheap path was actually taken. */
  plan: RebuildPlan;
}

/** Prior slides the caller has not told us about explicitly: the ones the studio
 *  marked as hand-edited. */
function lockedFrom(slides: readonly TimedSlide[]): Set<number> {
  const out = new Set<number>();
  slides.forEach((s, i) => {
    if (s.edited) out.add(i);
  });
  return out;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

/**
 * Rebuild a deck from an edited document, doing the least work that is correct.
 *
 * Rejects with an AbortError on cancel and with a plain Error when the edited
 * document has nothing left to present. Returns a COMPLETE build — the same shape
 * `buildPresentation` returns, so every consumer (the studio, the exporters, the
 * library save path) takes it unchanged — plus the plan.
 */
export async function rebuildPresentation(opts: RebuildPresentationOptions): Promise<PresentationRebuild> {
  const { markdown, prior, ttsProvider, brain, signal, onProgress } = opts;
  const report = (phase: 'sections' | 'slides' | 'icons' | 'audio' | 'timing', local: number, message: string) =>
    onProgress?.({ phase, message, fraction: overallFraction(phase, local) });

  throwIfAborted(signal);

  // ── 1. Sections + the plan ─────────────────────────────────────────────────
  report('sections', 0, 'Looking at what changed…');
  const sections = splitMarkdownSections(markdown, {
    maxTokens: opts.sectionTokens ?? DEFAULT_SECTION_TOKENS,
    hardBreakLevel: opts.hardBreakLevel,
  });
  if (!sections.length) throw new Error('Nothing to present — the document is empty.');
  if (!speechSourceFor(sections).trim()) throw new Error('Nothing to present — the document has no text.');

  const perSection = prior.perSection ?? [];
  // Audio can only be reused when the retained set actually lines up with the
  // sections it was recorded from. A truncated or mismatched set is treated as
  // absent rather than indexed into hopefully.
  const audioReusable = perSection.length === prior.sections.length && perSection.length > 0;
  const plan = planRebuild(prior.sections, sections, {
    policy: opts.policy ?? 'changes',
    locked: opts.locked ?? lockedFrom(prior.slides),
    audioReusable,
    renarrate: opts.renarrate,
  });
  report(
    'sections',
    1,
    plan.counts.rewritten
      ? `${plan.counts.reused} slide${plan.counts.reused === 1 ? '' : 's'} kept · ${plan.counts.rewritten} to write`
      : `${plan.counts.reused} slide${plan.counts.reused === 1 ? '' : 's'} kept`,
  );

  // ── 2. Slides: write the new ones, KEEP the rest ───────────────────────────
  const rewriteIdx = new Set(plan.entries.filter((e) => e.rewrite).map((e) => e.index));
  const skip = new Set(plan.entries.filter((e) => !e.rewrite).map((e) => e.index));

  // The writer is only ever invoked when there is something to write. Its
  // progress is reported over the REWRITTEN count, not the deck size, so the bar
  // reflects the work being done rather than the work being skipped.
  let written: Slide[] = [];
  if (rewriteIdx.size) {
    const total = rewriteIdx.size;
    written = await generateSlides(sections, {
      brain,
      style: opts.style && {
        name: opts.style.name,
        tone: opts.style.tone,
        preferredLayouts: opts.style.preferredLayouts,
      },
      signal,
      governor: opts.governor,
      skipSections: skip,
      // Variety is applied below, over the merged deck, so it can leave preserved
      // slides alone — see spreadNewLayouts.
      varyLayouts: false,
      onProgress: (done, _all, note) => {
        const doneHere = [...rewriteIdx].filter((i) => i < done).length;
        report('slides', total ? doneHere / total : 1, total === 1 ? 'Writing the new slide…' : note);
      },
    });
  } else {
    // Nothing to write. Still report the stage so the bar doesn't appear to stall
    // between "what changed" and the audio.
    report('slides', 1, 'Every slide kept as it is');
  }
  throwIfAborted(signal);

  // Merge: a preserved entry takes its PRIOR slide, re-anchored to its new
  // position in the document; a rewritten one takes what the writer produced.
  const merged: Slide[] = plan.entries.map((e) => {
    const section = sections[e.index];
    if (e.rewrite || e.from < 0) {
      const slide = written[e.index];
      // Defensive: `written` is one-per-section by construction, so this only
      // fires if generateSlides is changed to return a different shape.
      if (!slide) throw new Error(`The writer produced no slide for section ${e.index}.`);
      return { ...slide, index: e.index, sectionIndex: section.index };
    }
    const kept = prior.slides[e.from];
    // Position facts are refreshed; DESIGN is not touched. `cues` is dropped
    // because attachCues (inside applyNarrationEdits) recomputes them against the
    // new audio — keeping the old ones would leave elements riding stale offsets.
    const { start: _s, end: _e2, duration: _d, segmentIndices: _si, cues: _c, ...content } = kept;
    return {
      ...content,
      index: e.index,
      sectionIndex: section.index,
      headingPath: section.headingPath,
      sourceText: section.text,
    };
  });

  // Layout variety for the slides that were written, without disturbing the kept
  // ones (and never overriding a pinned layout, exactly as the build does not).
  const spread = spreadNewLayouts(
    merged.map((s) => s.layout),
    rewriteIdx,
    { allowed: opts.style?.preferredLayouts },
  );
  const slides: Slide[] = merged.map((s, i) => (s.overrides?.layout ? s : { ...s, layout: spread[i] }));

  // ── 3. Icons: only what the deck does not already have ─────────────────────
  let icons = new Map(prior.icons);
  if (!opts.skipIcons) {
    // The map is keyed by NORMALISED keyword (that is what the renderer looks up
    // with), so the "do we have this already?" test has to normalise too — or
    // every rebuild would re-fetch the whole deck's artwork.
    const wanted = collectIconKeywords(slides).filter((kw) => !icons.has(normalizeKeyword(kw)));
    if (wanted.length) {
      const library = opts.iconLibrary ?? new IconLibrary({ signal });
      report('icons', 0, `Finding ${wanted.length} new icon${wanted.length === 1 ? '' : 's'}…`);
      const resolved = await library.preload(wanted, (done, total) =>
        report('icons', total ? done / total : 1, `Finding icons · ${done}/${total}`),
      );
      icons = new Map([...icons, ...resolved]);
    }
  }
  throwIfAborted(signal);

  // ── 4. Narration: re-synthesise only the changed sections ──────────────────
  //
  // Expressed as a set of narration EDITS over an aligned retained set, so this
  // runs through the one tested, atomic re-apply path (narrationEdit) rather than
  // a second assembly of its own: reused sections hand over their exact cached
  // PCM, changed and new ones arrive as an empty slot with the new text as their
  // edit, and the whole deck is re-encoded through one encoder afterwards.
  const sampleRate = perSection.find((s) => s.pcm?.length)?.sampleRate ?? 24000;
  const EMPTY: SectionAudio = { text: '', pcm: new Int16Array(0), sampleRate, batches: [], silentRaw: '' };
  const aligned: SectionAudio[] = plan.entries.map((e) =>
    e.resynth || e.from < 0 || !audioReusable ? { ...EMPTY } : perSection[e.from],
  );
  const edits = new Map<number, NarrationEdit>();
  plan.entries.forEach((e) => {
    if (e.resynth) edits.set(e.index, { text: sections[e.index].text });
  });

  if (edits.size) {
    report('audio', 0, `Re-voicing ${edits.size} of ${sections.length} slide${sections.length === 1 ? '' : 's'}…`);
  }
  const voiced = await applyNarrationEdits({
    perSection: aligned,
    slides,
    edits,
    provider: ttsProvider,
    // The deck's voice is not negotiable on a rebuild: a section re-recorded in a
    // different voice would be audible as a different speaker mid-deck.
    ttsOptions: { ...opts.ttsOptions, voice: opts.ttsOptions?.voice ?? prior.voice },
    minSlideSeconds: opts.minSlideSeconds ?? DEFAULT_MIN_SLIDE_SECONDS,
    governor: opts.governor,
    signal,
    onProgress: (p) => {
      if (p.phase === 'encoding' || p.phase === 'done') report('timing', 0, 'Syncing slides to the narration…');
      else report('audio', p.fraction ?? 0, p.message);
    },
  });

  if (!voiced.alignment.exact) {
    log.warn(
      'slide↔audio alignment is approximate after a rebuild:',
      voiced.alignment.issues.map((i) => i.detail).join(' '),
    );
  }

  onProgress?.({ phase: 'done', message: 'Deck updated', fraction: 1 });

  const timed: TimedSlide[] = voiced.slides;
  return {
    slides: timed,
    sections,
    audio: voiced.audio,
    audioBytes: voiced.audioBytes,
    durationSeconds: voiced.durationSeconds,
    transcript: voiced.transcript,
    // The voice is a property of the RECORDING, and a rebuild keeps the deck's.
    voice: prior.voice,
    icons,
    // WHAT WAS ACTUALLY SPOKEN, read off the assembled audio — NOT the document.
    //
    // The two are the same for a plain rebuild, and they differ in one real case:
    // the user rewrote a slide's spoken script in the narration editor. That edit
    // lives in the retained PCM (and in the slide's `sourceText`), never in the
    // source markdown, so a rebuild reuses it — which is right, it is their words —
    // and must then report the deck as saying what it says. Deriving this from the
    // sections instead would claim the document's wording was narrated, which is
    // the one thing `speechSource` exists to state truthfully (it is what the
    // "what was spoken" export and the alignment check are read against).
    speechSource: voiced.perSection.map((s) => s.text).join(''),
    alignment: voiced.alignment,
    perSection: voiced.perSection,
    plan,
  };
}

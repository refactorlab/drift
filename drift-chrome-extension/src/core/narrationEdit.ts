// Applying a narration edit — the bulletproof re-apply path for the deck editor.
//
// After a build the user can, per slide: rewrite the spoken script, hold the
// slide longer, or refine it with the brain (see presentation.refineSlide). This
// module turns a set of such edits into a NEW timed deck + MP3, doing the LEAST
// work that is correct:
//
//   • nothing changed for a section        → reuse its cached PCM verbatim
//   • only "hold longer" (no text change)   → append silence, RE-ENCODE only (no TTS)
//   • the spoken text changed               → re-synthesise THAT section only
//
// …then re-encode the whole deck from every section's PCM through ONE fresh
// encoder (reassembleSections) and recompute the ENTIRE downstream chain —
// transcript → per-slide start/end/segmentIndices → element cues — so nothing is
// left stale. The result is a complete new build or it is nothing: on abort or
// error the function throws and the caller keeps the previous build intact
// (atomic commit). This is the same assembly the initial build runs, so gapless
// audio and the raw-partition invariant hold for a re-apply exactly as they do
// for a build (see ttsBatch.reassembleSections).
//
// Pure orchestration over injected collaborators (the TTS provider, an optional
// governor) — no DOM, no network of its own — so it is unit-tested against the
// same fake provider the rest of the pipeline uses.

import {
  reassembleSections,
  resynthesizeSection,
  type SectionAudio,
  type TranscriptSegment,
  type BatchOptions,
  type BatchProgress,
} from './ttsBatch';
import type { TtsProvider } from './ttsProvider';
import { GenerationGovernor, passthroughGovernor } from './generationGovernor';
import {
  alignSectionsToAudio,
  verifyAlignment,
  DEFAULT_MIN_SLIDE_SECONDS,
  type AlignmentReport,
} from './slideTiming';
import { attachCues } from './slideChoreography';
import type { Slide } from './presentation';
import type { TimedSlide } from './slideRender';

/** One slide's pending change. Both fields are optional and independent:
 *  a text-only edit re-synthesises; a hold-only edit just re-encodes; both may be
 *  set at once. An entry that leaves both unset (or repeats the current text) is a
 *  no-op and costs nothing. */
export interface NarrationEdit {
  /** The new spoken script for this section. Omitted — or byte-identical to the
   *  section's current text — means the audio is untouched (cached PCM reused). */
  text?: string;
  /** Seconds of silence to append AFTER this slide's narration — the "hold this
   *  slide longer" edit. Absorbed into the slide's on-screen window by the
   *  existing gapless + never-early timing. Omitted/0 = no hold. */
  holdSeconds?: number;
}

export interface ApplyNarrationOptions {
  /** The retained per-section audio from the current build (`build.perSection`).
   *  This is the single source of truth for what is currently spoken — the new
   *  section texts are read straight off it, so the timing can never disagree
   *  with the audio. */
  perSection: SectionAudio[];
  /** The current slides (content + timing), one per section, SAME ORDER as
   *  `perSection`. Their content is passed through untouched — this path only
   *  re-times and re-cues them; on-screen edits are applied by the UI live. */
  slides: Slide[];
  /** sectionIndex → the change to make. Indices outside the deck are ignored. */
  edits: Map<number, NarrationEdit>;
  provider: TtsProvider;
  /** The synthesis knobs the ORIGINAL build used (voice, speed, mode, batch size,
   *  kbps). They must match so a re-synthesised section batches — and therefore
   *  seams — the same way the rest of the deck did. */
  ttsOptions?: BatchOptions;
  /** Minimum on-screen seconds per slide (see alignSectionsToAudio). Defaults to
   *  the build default. */
  minSlideSeconds?: number;
  /** Thermal brake, shared with the build so a big re-apply cools on the same
   *  count and one Pause/Resume governs it. Omit for no throttle. */
  governor?: GenerationGovernor;
  signal?: AbortSignal;
  onProgress?: (p: BatchProgress) => void;
}

export interface NarrationApplyResult {
  slides: TimedSlide[];
  audio: Blob;
  audioBytes: number;
  durationSeconds: number;
  transcript: TranscriptSegment[];
  /** The NEW retained set — edited sections swapped in — to seed the next edit. */
  perSection: SectionAudio[];
  alignment: AlignmentReport;
  /** Section indices actually re-synthesised (text changed). Empty for a
   *  hold-only or no-op apply — the cheap paths. Surfaced for the UI + tests. */
  resynthesized: number[];
  /** Section indices that had silence appended (hold). */
  held: number[];
}

/** Would this edit change the spoken audio of section `k`? True only when the
 *  text is present AND actually differs from what that section currently says —
 *  re-typing the same script is a no-op, not a re-synthesis. */
function textChanged(edit: NarrationEdit | undefined, current: string): boolean {
  return edit?.text != null && edit.text !== current;
}

/**
 * Apply a set of per-slide narration edits, returning a COMPLETE new build or
 * throwing (on abort/synth failure) with the caller's build left untouched.
 *
 * The steps, in order:
 *   1. Diff each section against its edit → the minimal work list.
 *   2. Re-synthesise only the text-changed sections (governor-gated, abortable),
 *      swapping their PCM into a copy of the retained set. Unchanged sections keep
 *      their exact cached PCM.
 *   3. Re-encode the whole deck from that set through one encoder, appending each
 *      section's hold silence (reassembleSections).
 *   4. Recompute the downstream chain from the new transcript: verifyAlignment →
 *      alignSectionsToAudio → attachCues, and refresh each slide's `sourceText`
 *      to what it now actually says.
 */
export async function applyNarrationEdits(opts: ApplyNarrationOptions): Promise<NarrationApplyResult> {
  const { perSection, slides, edits, provider, signal } = opts;
  const report = opts.onProgress ?? (() => {});
  const governor = opts.governor ?? passthroughGovernor();
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  // ── 1. Diff → work list ────────────────────────────────────────────────
  const toResynth: number[] = [];
  const held: number[] = [];
  const holdSeconds: number[] = perSection.map((_, i) => {
    const h = edits.get(i)?.holdSeconds;
    return h && h > 0 ? h : 0;
  });
  holdSeconds.forEach((h, i) => h > 0 && held.push(i));
  for (let i = 0; i < perSection.length; i++) {
    if (textChanged(edits.get(i), perSection[i].text)) toResynth.push(i);
  }

  // ── 2. Re-synthesise only what changed ─────────────────────────────────
  // A shallow copy: untouched sections are shared by reference, so their PCM is
  // reused, never re-encoded from scratch or re-run through TTS.
  const next = perSection.slice();
  for (let n = 0; n < toResynth.length; n++) {
    const k = toResynth[n];
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    // Progress is honest at the granularity we control: sections done so far plus
    // the current section's own batch fraction, over the count being re-synthed.
    const label = `Re-synthesising slide ${k + 1} (${n + 1} of ${toResynth.length})…`;
    next[k] = await resynthesizeSection(edits.get(k)!.text!, provider, {
      ...opts.ttsOptions,
      governor,
      signal,
      onProgress: (p) =>
        report({
          phase: 'synthesizing',
          message: label,
          fraction: toResynth.length ? (n + (p.fraction ?? 0)) / toResynth.length : 1,
          batchIndex: p.batchIndex,
          batchCount: p.batchCount,
        }),
    });
  }

  // ── 3. Re-encode the whole deck (gapless, partition-exact by construction) ─
  report({ phase: 'encoding', message: 'Re-encoding narration…', fraction: 1 });
  const reassembled = reassembleSections(next, { holdSeconds, kbps: opts.ttsOptions?.kbps });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  // ── 4. Recompute the ENTIRE downstream chain from the new transcript ────
  // The new section texts are read off the reassembled set, so timing can never
  // disagree with the audio that was actually encoded.
  const sectionTexts = next.map((s) => s.text);
  const alignment = verifyAlignment(sectionTexts, reassembled.transcript);
  const timings = alignSectionsToAudio(sectionTexts, reassembled.transcript, {
    totalDuration: reassembled.durationSeconds,
    minDuration: opts.minSlideSeconds ?? DEFAULT_MIN_SLIDE_SECONDS,
  });
  const timed: TimedSlide[] = attachCues(
    slides.map((slide, i) => {
      const { sectionIndex: _drop, ...timing } = timings[i];
      // Keep `sourceText` in lockstep with what is actually spoken now, so
      // re-opening the editor shows the current script and choreography matches
      // the current audio rather than the pre-edit text.
      return { ...slide, ...timing, sourceText: next[i].text };
    }),
    reassembled.transcript,
  );

  report({ phase: 'done', message: `Updated · ${reassembled.durationSeconds.toFixed(1)}s`, fraction: 1 });
  return {
    slides: timed,
    audio: reassembled.mp3,
    audioBytes: reassembled.bytes,
    durationSeconds: reassembled.durationSeconds,
    transcript: reassembled.transcript,
    perSection: next,
    alignment,
    resynthesized: toResynth,
    held,
  };
}

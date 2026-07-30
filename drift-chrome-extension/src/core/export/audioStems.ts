// Per-slide narration, cut out of the deck's audio.
//
// The deck already holds one gapless MP3 of the whole narration, which is what
// the video uses. That is the wrong shape for editing: someone re-cutting slide
// seven in Premiere wants slide seven's audio, not a nine-minute track and a
// stopwatch. So the export also carries a stem per slide.
//
// THE THING TO GET RIGHT IS THE CLOCK. The obvious implementation — concatenate
// every section's PCM and slice it at `slide.start` — is wrong, and wrong in a way
// that looks fine until it does not. `reassembleSections` inserts silence between
// sections for a "hold this slide" edit, so the deck's audio timeline is LONGER
// than the retained PCM, and the retained PCM does not record where the holds
// were. Slicing the bare concatenation puts every stem after the first hold
// progressively early.
//
// The transcript is what reconciles them: its segments are timed in DECK seconds
// (the same clock `slide.start`/`end` use), while `batches[].samples` gives each
// segment's true audio length. Laying each batch's PCM down at its segment's deck
// offset reconstructs the real timeline, holds and all, without needing to know
// what the holds were.
//
// Cut from PCM rather than by re-encoding the MP3 because slicing compressed audio
// at an arbitrary time is lossy and frame-misaligned, while PCM is sample-exact.
// When the PCM has been evicted (the library keeps it only for the most recent few
// decks) there are simply no stems — the full track and the manifest timings still
// cover the case, so this degrades rather than fails.

import { encodePcmChunks, DEFAULT_MP3_KBPS, type SectionAudio, type TranscriptSegment } from '../ttsBatch';
import { blobBytes } from './bytes';
import type { TimedSlide } from '../slideRender';

export interface AudioStem {
  /** Zero-based slide index this stem belongs to. */
  slideIndex: number;
  /** Filename inside the container. */
  name: string;
  bytes: Uint8Array;
  seconds: number;
}

export interface BuildStemsOptions {
  perSection: SectionAudio[];
  slides: TimedSlide[];
  /** Deck-timed segments. Without them the deck clock cannot be reconstructed. */
  transcript?: TranscriptSegment[];
  kbps?: number;
  signal?: AbortSignal;
}

/** `slide-03-narration.mp3` — zero-padded so a file listing sorts correctly. */
export function stemName(index: number, total: number): string {
  const width = Math.max(2, String(total).length);
  return `slide-${String(index + 1).padStart(width, '0')}-narration.mp3`;
}

/**
 * Rebuild the deck's audio on its own timeline.
 *
 * Batches are paired with transcript segments in order — the same order both were
 * produced in — and each is written at its segment's deck offset. Everything not
 * covered by a batch stays zero, which is exactly what a hold sounds like.
 *
 * Exported for its own test: this is the part that is easy to get subtly wrong.
 */
export function buildDeckTimeline(
  perSection: SectionAudio[],
  transcript: TranscriptSegment[],
): { pcm: Int16Array; sampleRate: number } | null {
  const sampleRate = perSection.find((section) => section.pcm.length)?.sampleRate ?? 0;
  if (!sampleRate || !transcript.length) return null;

  const lastEnd = transcript[transcript.length - 1].end;
  const totalSamples = Math.max(0, Math.round(lastEnd * sampleRate));
  if (!totalSamples) return null;

  const timeline = new Int16Array(totalSamples);
  let segmentIndex = 0;

  for (const section of perSection) {
    let cursor = 0; // samples consumed from this section's own buffer
    for (const batch of section.batches) {
      const segment = transcript[segmentIndex];
      segmentIndex += 1;
      // A transcript shorter than the batch list means the two came from
      // different builds; stop rather than smear audio across the wrong times.
      if (!segment) return { pcm: timeline, sampleRate };

      const source = section.pcm.subarray(cursor, cursor + batch.samples);
      cursor += batch.samples;

      const at = Math.round(segment.start * sampleRate);
      if (at >= totalSamples) continue;
      const room = Math.min(source.length, totalSamples - at);
      if (room > 0) timeline.set(source.subarray(0, room), at);
    }
  }

  return { pcm: timeline, sampleRate };
}

/** Cut one MP3 per slide from the reconstructed deck timeline. */
export async function buildAudioStems(options: BuildStemsOptions): Promise<AudioStem[]> {
  const { perSection, slides, transcript, signal } = options;
  if (!perSection.length || !slides.length || !transcript?.length) return [];

  const timeline = buildDeckTimeline(perSection, transcript);
  if (!timeline) return [];

  const { pcm, sampleRate } = timeline;
  const kbps = options.kbps ?? DEFAULT_MP3_KBPS;
  const stems: AudioStem[] = [];

  for (const [index, slide] of slides.entries()) {
    signal?.throwIfAborted();
    const from = clampSample(Math.round(slide.start * sampleRate), pcm.length);
    const to = clampSample(Math.round(slide.end * sampleRate), pcm.length);
    if (to <= from) continue;

    const blob = encodePcmChunks([pcm.subarray(from, to)], sampleRate, kbps);
    stems.push({
      slideIndex: index,
      name: stemName(index, slides.length),
      bytes: await blobBytes(blob),
      seconds: (to - from) / sampleRate,
    });
  }

  return stems;
}

function clampSample(sample: number, total: number): number {
  if (!Number.isFinite(sample) || sample < 0) return 0;
  return sample > total ? total : sample;
}

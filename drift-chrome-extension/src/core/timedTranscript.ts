// Weld the two timelines into ONE synced artifact.
//
// A narrated deck has two clocks over the same audio:
//   • the WORD track   — transcript segments, each with a [start,end] and text
//   • the SLIDE track   — timed slides, each with a [start,end] and a title
//
// They are exported separately today, so a consumer (a captions editor, a
// chapter track, a "jump to where this was said" affordance, an LLM asked
// "what slide was up when X was mentioned") has to re-derive the join — and
// re-derive it WRONGLY, because the obvious guess (match a segment to the slide
// with the same index) is not the mapping.
//
// THE MAPPING, AND WHY IT IS EXACT: one slide IS one markdown section
// (`slide.sectionIndex`, 1:1 — see markdownSections). And `alignSectionsToAudio`
// already computed which transcript segments narrate each section, by pure
// character-offset arithmetic over a lossless partition — that is `segmentIndices`
// on every slide. So the segment→slide tag is not a heuristic and not a
// time-window guess: it is the INVERSE of `slide.segmentIndices`, and grouping
// the tagged segments back by slide reproduces `segmentIndices` exactly. A
// segment's slide is the section its own words came from, which is precisely
// what "which slide do these words belong to" means.
//
// (This is deliberately OWNERSHIP, not "what pixel is on screen at time t".
// They usually coincide, but a title card that borrowed screen time from its
// neighbour can be visible while the tail of the previous section is still being
// spoken. For a transcript keyed on MEANING — these words are section 3's — the
// section wins, and it stays exact regardless of how the timing-repair passes
// moved the visual boundaries.)
//
// Pure + framework-free → unit-tested against plain objects (timedTranscript.test.ts).

import type { TimedSlide } from './slideRender';
import { formatTimecode } from './slideTiming';
import type { TranscriptSegment } from './ttsBatch';

/** One transcript segment, tagged with the slide (= section) its words belong to
 *  and that slide's own time window — so a segment is fully self-describing. */
export interface TranscriptCue {
  /** 1-based segment index, as in the raw transcript. */
  index: number;
  start: number;
  end: number;
  /** "HH:MM:SS.mmm", so the export is readable without post-processing. */
  timeStart: string;
  timeEnd: string;
  /** Cleaned spoken text. */
  text: string;
  /** Verbatim source slice (original casing/punctuation). */
  rawText: string;
  /** 0-based index of the slide/section these words belong to (the inverse of
   *  `slide.segmentIndices`). -1 only if a segment is somehow unowned, which the
   *  lossless partition makes impossible in a real build. */
  slideIndex: number;
  /** That slide's title, denormalised so the segment stands alone. */
  slideTitle: string;
  /** The owning slide's on-screen window — literally "the slide's time" carried
   *  onto the transcription. */
  slideStart: number;
  slideEnd: number;
}

/** One slide as a chapter on the audio timeline. */
export interface SlideChapter {
  /** 0-based slide index. */
  index: number;
  /** The source section this slide came from (equals `index`; explicit for
   *  traceability, since the identity is the whole point). */
  sectionIndex: number;
  start: number;
  end: number;
  duration: number;
  timeStart: string;
  timeEnd: string;
  title: string;
  /** Heading breadcrumb of the section, e.g. ['SECTION 7 …', '7.4 …']. */
  headingPath: string[];
  /** False for a heading/title card no segment narrates. */
  narrated: boolean;
  /** Segment indices that narrate this slide — the alignment's own mapping,
   *  verbatim. Grouping the cues by `slideIndex` yields exactly this. */
  segmentIndices: number[];
}

/** The word track and the slide track, joined and mutually consistent. */
export interface TimedTranscript {
  durationSeconds: number;
  slideCount: number;
  segmentCount: number;
  /** The slide timeline — chapters, in order. */
  slides: SlideChapter[];
  /** The word timeline — every segment, tagged with its owning slide. */
  segments: TranscriptCue[];
}

type SlideInput = Pick<
  TimedSlide,
  'start' | 'end' | 'duration' | 'title' | 'narrated' | 'segmentIndices' | 'headingPath' | 'sectionIndex'
>;
type SegInput = Pick<TranscriptSegment, 'index' | 'start' | 'end' | 'text' | 'raw'>;

/**
 * Merge the slide timeline into the transcript.
 *
 * Runs at EXPORT time over the live slides, not at build time, so an edited
 * slide title flows straight through — segment timings never change on an edit,
 * but the title a segment is tagged with should.
 *
 * `durationSeconds` overrides the last slide's end for the reported total (the
 * decoded MP3 length is authoritative); it moves no boundary.
 */
export function buildTimedTranscript(
  slides: SlideInput[],
  transcript: SegInput[],
  durationSeconds?: number,
): TimedTranscript {
  const total = durationSeconds ?? (slides.length ? slides[slides.length - 1].end : 0);

  // Invert `segmentIndices` into a segment→slide lookup. This is the exact
  // ownership the alignment produced; no re-derivation, no ambiguity. Last
  // writer would win on a (impossible) double-claim, but the partition
  // guarantees each segment appears in exactly one slide's list.
  const owner = new Array<number>(transcript.length).fill(-1);
  slides.forEach((slide, i) => {
    for (const segIdx of slide.segmentIndices) {
      if (segIdx >= 0 && segIdx < owner.length) owner[segIdx] = i;
    }
  });

  const segments: TranscriptCue[] = transcript.map((seg, i) => {
    const slideIndex = owner[i];
    const slide = slideIndex >= 0 ? slides[slideIndex] : undefined;
    return {
      index: seg.index,
      start: seg.start,
      end: seg.end,
      timeStart: formatTimecode(seg.start),
      timeEnd: formatTimecode(seg.end),
      text: seg.text,
      rawText: seg.raw,
      slideIndex,
      slideTitle: slide?.title ?? '',
      slideStart: slide?.start ?? 0,
      slideEnd: slide?.end ?? 0,
    };
  });

  const chapters: SlideChapter[] = slides.map((s, i) => ({
    index: i,
    sectionIndex: s.sectionIndex,
    start: s.start,
    end: s.end,
    duration: s.duration,
    timeStart: formatTimecode(s.start),
    timeEnd: formatTimecode(s.end),
    title: s.title,
    headingPath: s.headingPath,
    narrated: s.narrated,
    segmentIndices: s.segmentIndices,
  }));

  return {
    durationSeconds: total,
    slideCount: slides.length,
    segmentCount: transcript.length,
    slides: chapters,
    segments,
  };
}

/**
 * WebVTT chapter track for the SLIDES — the format YouTube, Vimeo and every
 * major player read to render a chapter/seek bar. Dropping the deck's MP4 and
 * this .vtt into a player gives clickable "jump to slide 4" navigation for free,
 * which is the most common thing a slide-timed transcript is FOR. Plain text
 * cannot do that; this is why the merge is worth shipping rather than left to
 * the consumer.
 *
 * Cues are the slide windows verbatim (`formatTimecode` already emits WebVTT's
 * exact HH:MM:SS.mmm), so the chapter bar lines up with the video frame-for-frame.
 */
export function toChapterVtt(timed: Pick<TimedTranscript, 'slides'>): string {
  const lines = ['WEBVTT', ''];
  timed.slides.forEach((s, i) => {
    lines.push(String(i + 1));
    lines.push(`${formatTimecode(s.start)} --> ${formatTimecode(s.end)}`);
    // Number + title, so the chapter menu reads like an outline of the deck.
    lines.push(`${i + 1}. ${vttCueText(s.title) || `Slide ${i + 1}`}`);
    lines.push('');
  });
  return lines.join('\n');
}

/**
 * Make arbitrary heading text safe as WebVTT cue payload.
 *
 * WebVTT is line-oriented and reserves two things the parser scans for: the
 * literal `-->` (it marks a timing line) and the blank line (it ends a cue).
 * A slide title is a raw markdown heading, so it can carry either — a real deck
 * in the corpus has a `<!-- drift:sticky-comment -->` heading, and mermaid
 * `a --> b` arrows. Left unescaped, one such title silently corrupts the whole
 * track from that cue onward. So collapse all whitespace to single spaces
 * (killing newlines) and neutralise `-->` to a visual arrow that renders the
 * same to a human but cannot be mistaken for a timing marker.
 */
function vttCueText(title: string): string {
  return title
    .replace(/-->/g, '→')
    .replace(/\s+/g, ' ')
    .trim();
}

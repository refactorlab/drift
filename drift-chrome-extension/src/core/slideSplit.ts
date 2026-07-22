// Split ONE slide into several from highlighted spans of its raw source text.
//
// THE INTERACTION: in the editor you see the slide's raw `sourceText`, highlight
// one or more spans, and "generate slides from this". Each highlight becomes a
// new child slide whose CONTENT is written from that span (deterministically
// here, optionally refined by the on-device brain afterwards).
//
// THE INVARIANT THAT MAKES IT SAFE: the AUDIO IS NEVER TOUCHED. The same
// narration plays across the parent and its children — they are VISUAL
// subdivisions of the parent's on-screen window. The window is split into equal
// slices (parent keeps the first; each child takes one), so the children plus the
// re-windowed parent span EXACTLY the parent's original [start, end]. Nothing
// before or after moves, and the audio timeline is unchanged. The user then
// fine-tunes each slice's length with the per-slide timing control.
//
// Equal slices (not proportional-to-text) on purpose: it is predictable — three
// highlights always give four even quarters you can see and then nudge — rather
// than a split whose sizes you have to reverse-engineer from prose length.
//
// PURE + framework-free (the content writer is INJECTED), so the arithmetic and
// the span hygiene are unit-tested without a brain, a canvas, or React.

import type { TimedSlide } from './slideRender';
import type { SlideContent } from './presentation';
import type { TranscriptSegment } from './ttsBatch';

/** A highlighted range, as character offsets into the parent slide's sourceText. */
export interface HighlightSpan {
  start: number;
  /** Exclusive. */
  end: number;
}

/** Turn a fragment of the slide's source text into slide CONTENT. Injected so
 *  this module stays pure and offline-testable — the app passes a deterministic
 *  extractor, optionally upgraded by the on-device brain after the fact. */
export type SlideContentWriter = (text: string, childIndex: number) => SlideContent;

const ms = (n: number): number => Math.round(n * 1000) / 1000;

/**
 * Sort, clamp to [0, textLen], drop empty ranges, and resolve overlaps by keeping
 * the earlier span and trimming the later one. The selection UI shouldn't produce
 * bad spans, but this is the last line of defence: a stray or overlapping range
 * can never corrupt the deck, it just gets cleaned up first.
 */
export function normalizeSpans(spans: HighlightSpan[], textLen: number): HighlightSpan[] {
  const clean = spans
    .map((s) => ({
      start: Math.max(0, Math.min(Math.trunc(s.start), textLen)),
      end: Math.max(0, Math.min(Math.trunc(s.end), textLen)),
    }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const out: HighlightSpan[] = [];
  let cursor = 0;
  for (const s of clean) {
    const start = Math.max(s.start, cursor); // trim any overlap with what we kept
    if (s.end > start) {
      out.push({ start, end: s.end });
      cursor = s.end;
    }
  }
  return out;
}

/**
 * Split `parent` into itself + one child per highlighted span.
 *
 * Returns `[parent', child1, …, childN]` covering exactly the parent's original
 * window, gapless. With no (valid) spans it returns `[parent]` unchanged, so the
 * caller can splice the result in place of the parent unconditionally.
 *
 * `write` produces each child's content from its span text. `opts.transcript`
 * (the whole-deck segments) lets the parent's narration be re-distributed to the
 * slice whose time window each segment falls in, keeping per-slide karaoke
 * correct; without it the parent keeps all its segments and children are silent.
 * Children carry no cues (fresh content) — the caller recomputes them.
 */
export function splitSlideByHighlights(
  parent: TimedSlide,
  spans: HighlightSpan[],
  write: SlideContentWriter,
  opts: { transcript?: Pick<TranscriptSegment, 'start' | 'end'>[]; fromBrain?: boolean } = {},
): TimedSlide[] {
  const src = parent.sourceText ?? '';
  const clean = normalizeSpans(spans, src.length);
  if (clean.length === 0) return [parent];

  const pieces = clean.length + 1; // parent + one per span
  const span = parent.end - parent.start;
  const step = span / pieces;
  const boundAt = (i: number): number => (i >= pieces ? parent.end : ms(parent.start + step * i));

  // Which slice a moment in time falls in (for redistributing narration segments).
  const sliceOf = (t: number): number =>
    step <= 0 ? 0 : Math.min(pieces - 1, Math.max(0, Math.floor((t - parent.start) / step)));
  const seg = opts.transcript;
  const segByPiece: number[][] = Array.from({ length: pieces }, () => []);
  if (seg) {
    for (const gi of parent.segmentIndices) {
      const s = seg[gi];
      if (s) segByPiece[sliceOf(s.start)].push(gi);
    }
  }

  return Array.from({ length: pieces }, (_, piece): TimedSlide => {
    const start = boundAt(piece);
    const end = boundAt(piece + 1);
    const segmentIndices = seg ? segByPiece[piece] : piece === 0 ? parent.segmentIndices : [];
    const timing = { start, end, duration: ms(Math.max(0, end - start)), segmentIndices, narrated: segmentIndices.length > 0 };

    if (piece === 0) {
      // The parent keeps its content and identity; only its window shrinks. Cues
      // dropped so the caller recomputes them against the new (shorter) window.
      return { ...parent, ...timing, cues: undefined };
    }

    const s = clean[piece - 1];
    const text = src.slice(s.start, s.end);
    const content: SlideContent = write(text, piece - 1);
    return {
      ...content,
      index: 0, // reindexed by the caller when it splices into the deck
      sectionIndex: parent.sectionIndex,
      headingPath: parent.headingPath,
      sourceText: text,
      fromBrain: opts.fromBrain ?? false,
      overrides: {},
      ...timing,
      cues: undefined,
    };
  });
}

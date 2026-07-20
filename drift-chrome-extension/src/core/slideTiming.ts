// Slide ↔ audio alignment. Answers the one question a narrated deck must get
// right: WHEN does each slide come on screen, given a single continuous MP3?
//
// WHY THIS IS EXACT (and not a fuzzy text match):
// Two modules in this codebase independently guarantee a LOSSLESS PARTITION of
// the same string —
//   • markdownSections.splitMarkdownSections → sections.map(s => s.text).join('')
//     reproduces the source (minus asset lines).
//   • ttsBatch.alignRawSegments → transcript.map(s => s.raw).join('') reproduces
//     the text that was synthesised.
// So if we synthesise EXACTLY `sections.map(s => s.text).join('')`, the sections
// and the timed transcript segments are two partitions of ONE string. Mapping a
// slide to its narration is then pure character-offset arithmetic — no string
// similarity, no LLM, no heuristic. That is the whole trick, and it is why the
// caller MUST feed the joined section text to the synthesiser (see
// `speechSourceFor`), not the original markdown.
//
// The output is a set of slide BOUNDARIES that is, by construction:
//   • monotonic       — boundary[i] <= boundary[i+1], so slides never overlap
//   • gapless         — slide i ends exactly where slide i+1 begins
//   • total-preserving — boundary[0] === 0 and boundary[n] === audio duration
// which is what a video encoder needs: at any timestamp, exactly one slide.
//
// Pure + framework-free → unit-tested in isolation (slideTiming.test.ts).

import type { MarkdownSection } from './markdownSections';
import type { TranscriptSegment } from './ttsBatch';

/** Below this many seconds a slide would flash by unreadably; the repair pass
 *  borrows time from its neighbours to reach it (when the audio allows). */
export const DEFAULT_MIN_SLIDE_SECONDS = 1.5;

/** Where one section sits on the audio timeline. */
export interface SectionTiming {
  /** Index into the sections array this timing describes. */
  sectionIndex: number;
  /** Start time in the MP3, seconds. */
  start: number;
  /** End time in the MP3, seconds. Always >= start. */
  end: number;
  /** end - start, seconds. */
  duration: number;
  /** Which transcript segments narrate this section (may be empty). */
  segmentIndices: number[];
  /** False when NO audio segment landed in this section — a heading-only or
   *  image-only chunk that sanitised away to nothing. Such a slide still gets a
   *  (short, borrowed) window so it is never silently dropped from the deck. */
  narrated: boolean;
}

/**
 * The exact string that MUST be synthesised for {@link alignSectionsToAudio} to
 * be valid: the sections concatenated back together. Equals the source markdown
 * minus its reference-definition (base64 asset) lines — which is also precisely
 * what you want spoken.
 */
export function speechSourceFor(sections: Pick<MarkdownSection, 'text'>[]): string {
  return sections.map((s) => s.text).join('');
}

/** Cumulative [start, end) char ranges for a contiguous partition. */
function charRanges(parts: string[]): [number, number][] {
  const out: [number, number][] = [];
  let off = 0;
  for (const p of parts) {
    out.push([off, off + p.length]);
    off += p.length;
  }
  return out;
}

/**
 * Assign each transcript segment to the section it overlaps MOST, by character
 * range. Both inputs are contiguous partitions of the same string, so a single
 * forward walk suffices — no nested scan. Ties (a segment split evenly across a
 * boundary) go to the EARLIER section, which keeps the assignment monotonic.
 *
 * Returns, per segment, the section index that owns it.
 */
export function assignSegmentsToSections(sectionTexts: string[], segmentRaws: string[]): number[] {
  const sections = charRanges(sectionTexts);
  const segments = charRanges(segmentRaws);
  const owner: number[] = [];
  if (sections.length === 0) return segmentRaws.map(() => -1);

  // `si` only ever moves forward: segments are in order, so the first section
  // that can overlap segment k is at or after the one that overlapped k-1.
  let si = 0;
  for (const [segStart, segEnd] of segments) {
    while (si < sections.length - 1 && sections[si][1] <= segStart) si++;

    let best = si;
    let bestOverlap = -1;
    for (let j = si; j < sections.length && sections[j][0] < segEnd; j++) {
      const overlap = Math.min(sections[j][1], segEnd) - Math.max(sections[j][0], segStart);
      // Strictly greater → a tie keeps the earlier section (monotonicity).
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = j;
      }
    }
    // A zero-length segment (or one past the last section) still needs an owner.
    owner.push(Math.min(best, sections.length - 1));
  }
  return owner;
}

/**
 * Force `boundaries` to be monotonic, to span exactly [0, total], and — where the
 * audio allows — to give every slide at least `minDuration` seconds on screen.
 *
 * BORROW LEFTWARD, NEVER RIGHTWARD. This is the load-bearing decision. A slide's
 * boundary is the moment its own narration starts speaking, so pushing a boundary
 * RIGHT to lengthen the previous slide would put a slide on screen *after* the
 * audio describing it had already begun — and a run of heading-only slides would
 * accumulate that drift into a multi-second desync. Moving the boundary LEFT
 * instead takes the time from the previous slide's slack (it simply cuts away
 * earlier), so every narrated slide is still on screen when its first word is
 * spoken. A heading-only slide therefore behaves like a title card that appears
 * during the tail of the previous slide — which is what you'd want anyway.
 *
 * The passes:
 *   1. backward — for each too-short slide, pull its START left to reach the
 *                 minimum. Deficits cascade leftward into slides with slack.
 *   2. clamp    — restore monotonicity. Only bites when the audio is too short
 *                 for everyone (n * minDuration > total), degrading to
 *                 zero-length slides rather than negative durations.
 *   3. LEADING RUN — the one case where borrowing left is impossible, because
 *                 b[0] is pinned at 0. A deck that opens with silent slides (a
 *                 title card, a "SECTION 1" banner) has nothing behind them to
 *                 take time from, so they collapse to zero and never appear on
 *                 screen at all. Those, and only those, borrow RIGHTWARD — from
 *                 the first slide that has slack beyond its own minimum. Safe
 *                 here precisely because there is no earlier narration to fall
 *                 out of sync with. The walk stops at the first slide that
 *                 already clears the minimum, so mid-deck slides are untouched
 *                 and keep the leftward behaviour above.
 *
 * `boundaries` has n+1 entries for n slides. Returned array is a fresh copy.
 */
export function enforceMinDurations(boundaries: number[], total: number, minDuration: number): number[] {
  const b = boundaries.slice();
  const n = b.length - 1;
  if (n < 1) return b;

  b[0] = 0;
  b[n] = total;

  for (let i = n - 1; i >= 1; i--) b[i] = Math.min(b[i], b[i + 1] - minDuration);
  for (let i = 1; i <= n; i++) b[i] = Math.max(b[i], b[i - 1]);

  // Leading run: walk forward giving each too-short opening slide its minimum.
  // The push must CASCADE — with two silent leaders, slide 0 cannot take its
  // time from slide 1 (also zero); the slack lives further right, in the first
  // narrated slide. Each boundary is capped at `latest`, the point past which
  // the REST of the deck could no longer fit its own minimums, so a deck too
  // short for everyone degrades instead of starving the tail.
  for (let i = 1; i <= n; i++) {
    if (b[i] - b[i - 1] >= minDuration) break; // leading run is over
    const latest = b[n] - (n - i) * minDuration;
    b[i] = Math.min(b[i - 1] + minDuration, Math.max(b[i], latest));
  }

  for (let i = 1; i <= n; i++) b[i] = Math.max(b[i], b[i - 1]);
  return b;
}

export interface AlignOptions {
  /** Total audio length, seconds. Defaults to the last segment's end. */
  totalDuration?: number;
  /** Minimum on-screen time per slide. Default {@link DEFAULT_MIN_SLIDE_SECONDS}. */
  minDuration?: number;
}

/** Round to milliseconds — timings are only ever meaningful to the ms. */
const ms = (n: number): number => Math.round(n * 1000) / 1000;

/**
 * Place every section on the audio timeline.
 *
 * PRECONDITION: the synthesised text was `speechSourceFor(sections)`, so that
 * `sections.map(s => s.text).join('') === transcript.map(s => s.raw).join('')`.
 * When that holds the mapping is exact. It degrades gracefully if it doesn't
 * (offsets just drift), but the caller should not rely on that.
 *
 * A section's start is the start of its FIRST narrating segment; its end is the
 * next section's start (so the deck is gapless). Sections that no segment landed
 * in collapse to zero length and are then given a readable minimum by the repair
 * pass — never dropped.
 */
export function alignSectionsToAudio(
  sectionTexts: string[],
  transcript: Pick<TranscriptSegment, 'start' | 'end' | 'raw'>[],
  opts: AlignOptions = {},
): SectionTiming[] {
  const n = sectionTexts.length;
  if (n === 0) return [];

  const total = opts.totalDuration ?? (transcript.length ? transcript[transcript.length - 1].end : 0);
  const minDuration = opts.minDuration ?? DEFAULT_MIN_SLIDE_SECONDS;

  const owner = assignSegmentsToSections(sectionTexts, transcript.map((s) => s.raw));
  const segmentIndices: number[][] = Array.from({ length: n }, () => []);
  owner.forEach((sectionIndex, segIndex) => {
    if (sectionIndex >= 0) segmentIndices[sectionIndex].push(segIndex);
  });

  // Raw boundaries: slide i starts when its first segment starts. A section with
  // no segments inherits the NEXT boundary (zero length) — resolved by scanning
  // backwards so an unnarrated run collapses onto the following narrated start.
  const boundaries = new Array<number>(n + 1);
  boundaries[0] = 0;
  boundaries[n] = total;
  for (let i = n - 1; i >= 1; i--) {
    const first = segmentIndices[i][0];
    boundaries[i] = first != null ? transcript[first].start : boundaries[i + 1];
  }
  // The first slide always owns the lead-in, whatever the audio says.
  for (let i = 1; i <= n; i++) boundaries[i] = Math.max(boundaries[i], boundaries[i - 1]);

  const fixed = enforceMinDurations(boundaries, total, minDuration);

  return sectionTexts.map((_, i) => {
    const start = ms(fixed[i]);
    const end = ms(fixed[i + 1]);
    return {
      sectionIndex: i,
      start,
      end,
      duration: ms(end - start),
      segmentIndices: segmentIndices[i],
      narrated: segmentIndices[i].length > 0,
    };
  });
}

/** Seconds → "HH:MM:SS.mmm". Derived from total milliseconds so rounding can
 *  never overflow the ms field to 1000. */
export function formatTimecode(sec: number): string {
  const total = Math.max(0, Math.round(sec * 1000));
  const msPart = total % 1000;
  const s = Math.floor(total / 1000) % 60;
  const m = Math.floor(total / 60000) % 60;
  const h = Math.floor(total / 3600000);
  const p2 = (x: number) => String(x).padStart(2, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)}.${String(msPart).padStart(3, '0')}`;
}

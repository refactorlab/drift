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
//   • NEVER EARLY      — a narrated slide's start IS its narration's start, so
//                        it is never on screen before its own first word
// which is what a video encoder needs: at any timestamp, exactly one slide.
//
// NEVER EARLY is the invariant a viewer actually perceives, because the eye and
// the ear compare notes continuously: a slide that arrives before its narration
// shows the audience the next point while they are still hearing the previous
// one. It is enforced by the `floors` argument to `enforceMinDurations` — see
// the comment there for the bug that motivated it. The one documented exception
// is a deck that OPENS with unnarrated slides: those have no earlier narration
// to fall out of sync with, so they push the first narrated slide later rather
// than vanishing (see the LEADING RUN pass).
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
export function enforceMinDurations(
  boundaries: number[],
  total: number,
  minDuration: number,
  floors?: number[],
): number[] {
  const b = boundaries.slice();
  const n = b.length - 1;
  if (n < 1) return b;

  // THE NEVER-EARLY FLOOR — the fix for a real, visible bug.
  //
  // The backward pass below lengthens a too-short slide by moving its own START
  // to the LEFT. For an UNNARRATED slide that is exactly right: it has no words,
  // so it cannot possibly precede them, and it behaves like a title card that
  // appears during the tail of the previous section.
  //
  // For a NARRATED slide it is a bug, and the most visible one a narrated deck
  // can have. A section with 0.4s of audio was being shown 1.1s before anyone
  // mentioned it, and because the pass walks backwards, a RUN of short sections
  // compounded the error leftward — the viewer reads the next point while still
  // hearing the previous one.
  //
  // `floors[i]` is the moment slide i's own narration begins. Clamping against
  // it makes the borrow a no-op for narrated slides (they stay pinned to their
  // audio) while leaving unnarrated slides free to borrow as before. So both
  // guarantees hold at once: nothing is ever early, and nothing vanishes.
  //
  // The floor is CAPPED AT `total` here rather than trusting callers to do it. A
  // floor is the only value in this function that can push a boundary past the
  // end of the audio: every other pass is bounded above by `b[i+1] - minDuration`.
  // Left uncapped, `enforceMinDurations([0,5,10], 10, 1.5, [-Inf, 20, -Inf])`
  // returned `[0, 20, 20]` — a deck ending ten seconds after its own soundtrack,
  // silently breaking the "spans exactly [0, total]" guarantee in this function's
  // own contract. `alignSectionsToAudio` happens to clamp before calling, so the
  // shipping path was safe, but a guarantee that depends on every caller
  // remembering a precondition is not a guarantee — and this function is
  // exported. `repairCues` in slideChoreography defends the same way (its step 4
  // containment clamp); this is the missing half of that pair.
  const floorAt = (i: number): number => Math.min(floors?.[i] ?? -Infinity, total);

  b[0] = 0;
  b[n] = total;

  for (let i = n - 1; i >= 1; i--) b[i] = Math.max(Math.min(b[i], b[i + 1] - minDuration), floorAt(i));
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
    // The `Math.min` cap can PULL A BOUNDARY LEFT once the leading run reaches a
    // narrated slide — b[i-1] + minDuration may be well before slide i's first
    // word — so the floor is reapplied here too. Without it the never-early
    // invariant leaked out through this pass even though the backward pass
    // respected it, which is precisely the failure the fuzzer caught.
    b[i] = Math.max(Math.min(b[i - 1] + minDuration, Math.max(b[i], latest)), floorAt(i));
  }

  for (let i = 1; i <= n; i++) b[i] = Math.max(b[i], b[i - 1]);
  return b;
}

export interface AlignOptions {
  /** Total audio length, seconds. Defaults to the last segment's end. */
  totalDuration?: number;
  /** Minimum on-screen time per slide. Only consulted when `strictSync` is off —
   *  under strict sync there is no room to honour it without showing a slide
   *  before its narration. Default {@link DEFAULT_MIN_SLIDE_SECONDS}. */
  minDuration?: number;
  /**
   * Never show a slide before its own first spoken word. DEFAULT TRUE.
   *
   * Turning it off restores the older behaviour, which guarantees every slide a
   * readable minimum on screen by starting short slides EARLY. That trade is
   * occasionally what you want for a deck read rather than watched — but it is
   * not what you want for narrated video, so it is opt-in rather than default.
   */
  strictSync?: boolean;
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

  // A NARRATED section may never be shown before its own first word, so its
  // natural start is a hard floor. An unnarrated one has no words to precede and
  // therefore no floor — it stays free to borrow backwards for a readable window.
  // `-Infinity` rather than 0 because a floor of 0 would still be a constraint at
  // the head of the deck, and there it must genuinely be unconstrained.
  //
  // Clamped to `total` for the degenerate case where a caller reports an audio
  // length SHORTER than the transcript's own timestamps. A segment claiming to
  // start at 100s inside a 5s clip is not a constraint worth honouring — it is
  // contradictory input, and taking it literally would stretch the deck past the
  // audio. When the total is truthful (the only case that occurs in a real build,
  // since it comes from the decoded MP3) the clamp is a no-op, so this costs the
  // invariant nothing.
  const floors = boundaries.map((_, i) =>
    i >= 1 && i < n && segmentIndices[i]?.length
      ? Math.min(transcript[segmentIndices[i][0]].start, total)
      : -Infinity,
  );

  const fixed = enforceMinDurations(
    boundaries,
    total,
    minDuration,
    (opts.strictSync ?? true) ? floors : undefined,
  );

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

// ── Verifying the precondition ──────────────────────────────────────────────
//
// Everything above is EXACT — but only while the precondition in this module's
// header holds. That precondition is not enforced by any type: it is a property
// of two independent modules (markdownSections and ttsBatch) that happen to
// produce lossless partitions of the same string today.
//
// Which makes it exactly the kind of invariant that rots. A new sanitiser rule
// that drops a construct, a sectioner change that trims whitespace, an asset
// stripper that removes one more line — any of these breaks the arithmetic, and
// NOTHING FAILS. The offsets simply shift, every slide after the divergence is
// timed a little wrong, and the first anyone knows is a video where the voice
// talks about the next slide. A silent numerical drift is the worst failure mode
// available to us, so it is worth paying a string compare to make it loud.
//
// This does not throw, and that is deliberate: it matches the rest of the
// pipeline (a bad brain reply degrades one slide; a missing icon draws nothing).
// A deck whose timings drifted by a few hundred milliseconds is still worth
// having — the caller just deserves to KNOW, so it can say so rather than
// quietly claiming a sync it no longer has.

export type AlignmentIssueKind =
  /** The two partitions are not the same string — the precondition is broken. */
  | 'partition-drift'
  /** Segment ownership ran backwards; slides would overlap. */
  | 'ownership-inversion'
  /** There is no audio at all to align against. */
  | 'no-transcript';

export interface AlignmentIssue {
  kind: AlignmentIssueKind;
  detail: string;
}

export interface AlignmentReport {
  /** True when the offset-exact mapping is valid, i.e. the deck's timings are
   *  arithmetic rather than approximate. */
  exact: boolean;
  /** Length difference in characters between the sections and the narration. */
  driftChars: number;
  /** Index of the FIRST diverging character, or -1 when the strings match. The
   *  useful number when debugging: it points straight at the construct whose
   *  handling changed. */
  divergesAt: number;
  /** Sections no segment narrates. NOT an error — a heading-only chunk is a
   *  legitimate title card — but a sudden jump in the count is a good smell that
   *  the sectioner started producing empty sections. */
  silentSections: number[];
  issues: AlignmentIssue[];
}

/** First index at which two strings differ, or -1 if neither diverges before the
 *  shorter one ends AND they are the same length. */
function firstDivergence(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : n;
}

/**
 * Check that the deck's timings rest on solid ground.
 *
 * Cheap enough to run on every build: one string join and one compare over text
 * that has already been through a TTS model, which is many orders of magnitude
 * more expensive.
 */
export function verifyAlignment(
  sectionTexts: string[],
  transcript: Pick<TranscriptSegment, 'start' | 'end' | 'raw'>[],
): AlignmentReport {
  const issues: AlignmentIssue[] = [];

  const source = sectionTexts.join('');
  const spoken = transcript.map((s) => s.raw ?? '').join('');
  const divergesAt = firstDivergence(source, spoken);
  const exact = divergesAt === -1;

  if (!transcript.length) {
    issues.push({
      kind: 'no-transcript',
      detail: 'The narration produced no timed segments; every slide falls back to an even split.',
    });
  } else if (!exact) {
    issues.push({
      kind: 'partition-drift',
      detail:
        `Sections and narration are no longer the same string (first difference at char ${divergesAt}, ` +
        `${source.length} vs ${spoken.length} chars). Slide timings past that point are approximate. ` +
        'Check whether the sectioner or the TTS sanitiser started dropping a construct.',
    });
  }

  // Ownership must not run backwards, or two slides would claim one moment.
  const owner = assignSegmentsToSections(sectionTexts, transcript.map((s) => s.raw ?? ''));
  for (let i = 1; i < owner.length; i++) {
    if (owner[i] < owner[i - 1]) {
      issues.push({
        kind: 'ownership-inversion',
        detail: `Segment ${i} was assigned to section ${owner[i]} after segment ${i - 1} took section ${owner[i - 1]}.`,
      });
      break; // one report is enough; they cascade
    }
  }

  const narrated = new Set(owner.filter((o) => o >= 0));
  const silentSections = sectionTexts.map((_, i) => i).filter((i) => !narrated.has(i));

  return { exact, driftChars: Math.abs(source.length - spoken.length), divergesAt, silentSections, issues };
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

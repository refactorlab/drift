// ELEMENT-LEVEL choreography: when does each PIECE of a slide appear?
//
// slideTiming answers "when is slide 3 on screen". This module answers the next
// question down: within that window, when does bullet 2 land, when does its icon
// draw, when does the connector between step 1 and step 2 wipe in. The goal is a
// deck where a point appears AS IT IS SPOKEN, not eight frames after its
// neighbour regardless of the narration.
//
// WHY THIS CAN BE EXACT (and is not a guess):
// slideTiming already proves that the sections and the timed transcript are two
// partitions of ONE string. That proof does not stop at the section boundary —
// the segments a section owns are themselves a contiguous partition of that
// section's text. So a bullet lifted verbatim from the markdown has a CHARACTER
// OFFSET inside that partition, and a character offset maps to a timestamp by
// arithmetic. No string similarity, no model, no heuristic. Tier 1 below is that
// mapping and it is the common case, because `deterministicSlide` builds bullets
// by slicing the section text.
//
// WHY THERE IS A LADDER: a BRAIN-written bullet is a paraphrase, so it has no
// offset to find. Rather than degrade the whole feature to "off" when the model
// is on — the exact case where the deck looks best — cues fall through tiers:
//
//   1. anchored     char offset found in the section's own narration → interpolated
//                   timestamp inside the covering segment. Exact.
//   2. matched      content-word overlap picks the segment that talks about this
//                   bullet. Approximate but on the right sentence.
//   3. distributed  nothing matched (or the slide's narration is one long blob) →
//                   spread the cues evenly across the slide's window. Still
//                   narration-derived: a 12-second slide paces slower than a
//                   3-second one, which a frame stagger cannot do.
//   4. stagger      the slide has NO narration at all (a heading-only title card).
//                   Fall back to the renderer's fixed frame offsets — the old
//                   behaviour, which is correct when there is no clock to follow.
//
// Every tier produces the same shape, so the renderer has ONE code path and never
// branches on provenance. The tier is recorded per cue purely so the UI can say
// "synced to narration" vs "evenly paced" and so tests can assert which fired.
//
// THE REPAIR PASS is the load-bearing safety net, and it borrows LEFTWARD for the
// same reason enforceMinDurations does: a cue is the moment an element's own words
// begin, so pushing a cue RIGHT would draw an element after the audio describing
// it had already moved on. Taking the time from the PREVIOUS element's slack
// instead keeps every element on screen when its first word is spoken.
//
// Pure + framework-free → unit-tested with plain objects (slideChoreography.test.ts).

import type { TranscriptSegment } from './ttsBatch';
import type { Slide } from './presentation';
import type { SectionTiming } from './slideTiming';

/** Which tier produced a cue. Ordered strongest → weakest. */
export type CueSource = 'anchored' | 'matched' | 'distributed' | 'stagger';

/** Cue keys are STABLE STRINGS, not indices into an array, because the layouts
 *  draw different element sets (a comparison has 2 cards, a feature grid has 4)
 *  and a renderer must be able to ask for one by name without knowing the shape. */
export const CUE_TITLE = 'title';
export const CUE_HEADLINE = 'headline';
export const CUE_RULE = 'rule';
/** The third text tier. Its own cue, not the headline's: the two are separate
 *  statements on screen, so landing them together would defeat the hierarchy
 *  they exist to draw. */
export const CUE_SUBHEAD = 'subhead';
/** The nth bullet — and everything drawn with it: its card, icon, and number. */
export const cueBullet = (i: number): string => `bullet:${i}`;
/** The connector BETWEEN bullet i and i+1 (process-flow's arrows). */
export const cueLink = (i: number): string => `link:${i}`;

export interface ElementCue {
  key: string;
  /** Absolute time in the narration MP3, seconds. */
  at: number;
  source: CueSource;
  /** 0..1. 1 for an exact anchor, the overlap ratio for a match, 0 otherwise.
   *  Surfaced for debugging and the "how was this synced" affordance. */
  confidence: number;
}

export interface SlideCues {
  /** key → absolute seconds. The renderer's hot path — a plain lookup. */
  at: Record<string, number>;
  cues: ElementCue[];
  /** The WEAKEST tier any bullet needed, i.e. how much to trust the whole slide.
   *  'anchored' only when every bullet anchored. */
  mode: CueSource;
}

// ── Tunables ────────────────────────────────────────────────────────────────

/** An element must be on screen at least this long or its entrance is a flicker
 *  the viewer reads as a glitch rather than an animation. */
export const MIN_ELEMENT_SECONDS = 0.45;
/** Two elements landing closer than this read as one simultaneous pop, which
 *  defeats the point of choreographing them. */
export const MIN_CUE_GAP = 0.28;
/** The headline trails the title by a beat so the slide doesn't arrive as a wall. */
const HEADLINE_LAG = 0.14;
const RULE_LAG = 0.3;
/** The subhead lands after the rule that separates it from the headline, so the
 *  header assembles in the order the eye reads it. */
const SUBHEAD_LAG = 0.42;

// ── NO POINT LANDS ON THE SLIDE'S ENTRANCE FRAME ─────────────────────────────
//
// A slide is a header and its points, and the header is what the narration is
// SAYING when the slide arrives — its title names the slide and its headline
// frames it. The points come after. Three of the four tiers above did not model
// that, and all three failed the same way, on the FIRST point:
//
//   • distributed  `distributeCues` returns SLOT STARTS, so cue 0 is literally
//                  `lo`. Every unmatched slide drew its first point on the frame
//                  the slide itself appeared on.
//   • matched      snapped to `segment.start`, and a first point matched to the
//                  OPENING sentence therefore also landed on `lo`.
//   • stagger      the renderer's fallback rhythm is keyed off an ordinal each
//                  layout passes by hand, and half of them pass 0 for the first
//                  point — which IS the slide's own entrance spring.
//
// The visible result is the same in all three: title, headline, rule and first
// point arrive together, so the slide "comes in" as a wall and the choreography is
// invisible for exactly the element that establishes it. Points 2..n were fine,
// which is what made it read as "the first bullet is broken".
//
// ── WHY THERE ARE TWO FLOORS AND NOT ONE ────────────────────────────────────
//
// The obvious fix — hold every first point until the header has assembled — is
// wrong in one specific way, and the way matters. `repairCues` borrows time
// LEFTWARD precisely so an element is never drawn AFTER its own words. The header's
// cues, meanwhile, are not evidence at all: CUE_TITLE is `lo` and the others are
// fixed lags. So a single floor moves a measured FACT (the point's offset in the
// narration) to make room for an INVENTED lag. That is the wrong way round.
//
// But honouring the evidence alone does not finish the job either: two events less
// than ~0.2s apart are not read as two events. A point whose words genuinely begin
// 0.15s into the slide, drawn at 0.15s, is the same wall — so "exact" and "visibly
// choreographed" are not in conflict here, they are just at different scales.
//
// Hence a floor sized to the CONFIDENCE of the cue:
//
//   evidence (anchored, matched) → ENTRANCE_BEAT. The smallest separation that
//     reads as a second event. Only bites when the evidence itself put the point on
//     the entrance frame, and distorts it by at most that much; every cue already
//     later than this keeps its own time exactly.
//
//   a guess (distributed) → HEADER_BEAT, the whole header. There is no fact to
//     override, so the points are paced across the window they actually own, and
//     the header gets the beat the reader needs to take it in.
//
// Both are bounded by a share of the slide's own window, so a 1.5-second slide is
// not crushed by a beat sized for a 30-second one. And both are FLOORS, not
// offsets: nothing that was already correct moves.

/** The beat the header itself occupies before its content may begin: the last
 *  tier's lag plus the gap that separates two cues. Applied to cues with no
 *  narration evidence behind them. */
const HEADER_BEAT = SUBHEAD_LAG + MIN_CUE_GAP;
/** The floor for an EVIDENCE-BACKED cue: just enough that the point reads as its
 *  own event rather than as part of the slide's entrance. Deliberately the same
 *  MIN_CUE_GAP that separates two neighbouring cues — the slide's arrival is an
 *  event like any other, so the point clears it by the same margin. */
const ENTRANCE_BEAT = MIN_CUE_GAP;
/** No slide gives up more than this share of its window to either beat. On a long
 *  slide the guess beat is the fixed 0.7s; on a 2-second one it is 0.4s, which
 *  still separates the two events without leaving the points nowhere to go. */
const HEADER_BEAT_MAX_SHARE = 0.2;
/** Below this normalised length a bullet prefix is too generic to anchor on
 *  ("the api" would match anywhere), so we drop to the matcher instead. */
const MIN_PROBE_CHARS = 10;
/** Anchor on the bullet's HEAD: bullets are clipped at the tail (`clip()` adds an
 *  ellipsis), so the head is the part guaranteed to be verbatim. */
const MAX_PROBE_CHARS = 48;
/** Content-word overlap below this is noise, not a match. */
const MATCH_THRESHOLD = 0.34;

const ms = (n: number): number => Math.round(n * 1000) / 1000;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

// ── Normalisation with an offset map ────────────────────────────────────────

/**
 * Fold text to `[a-z0-9]` + single spaces, and record, for every character of the
 * result, which ORIGINAL index it came from.
 *
 * The map is the whole point. Matching has to happen on normalised text (the
 * markdown has `**bold**`, backticks and ragged whitespace the bullet no longer
 * has), but the TIMESTAMP has to come from an offset into the original string,
 * because that is the string the transcript segments partition. Without the map
 * we would find the match and then have no way to say where it lives.
 */
export function normalizeWithMap(text: string): { norm: string; map: number[] } {
  const chars: string[] = [];
  const map: number[] = [];
  let pendingSpace = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i].toLowerCase();
    if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
      // A separator is only emitted once we know real content follows it, so the
      // result never has a leading or trailing space to throw the offsets off.
      if (pendingSpace && chars.length) {
        chars.push(' ');
        map.push(i);
      }
      pendingSpace = false;
      chars.push(ch);
      map.push(i);
    } else {
      pendingSpace = true;
    }
  }
  return { norm: chars.join(''), map };
}

/** The same fold, when no offsets are needed (the query side). */
export function normalizeText(text: string): string {
  return normalizeWithMap(text).norm;
}

/** Content words — long enough to carry meaning, so the overlap score is not
 *  dominated by "the" and "with". Deliberately the same >3-char rule the icon
 *  keyword picker uses, so the two agree on what a meaningful word is. */
function contentWords(text: string): string[] {
  return normalizeText(text).split(' ').filter((w) => w.length > 3);
}

// ── The slide's own narration window ────────────────────────────────────────

/** One transcript segment placed in the slide-local character space. */
interface LocalSegment {
  /** Inclusive start offset within the concatenated `raw` of this slide's segments. */
  from: number;
  /** Exclusive end offset. */
  to: number;
  start: number;
  end: number;
  text: string;
}

type Seg = Pick<TranscriptSegment, 'start' | 'end' | 'text' | 'raw'>;

/**
 * Concatenate the segments this slide owns into ONE local string, keeping each
 * segment's character range.
 *
 * Local rather than global on purpose: the alternative is to track every
 * section's offset within the whole speech source, which couples this module to
 * the deck's assembly order and breaks the moment a slide is reordered or
 * deleted. The slide's own segments are self-describing, and being a strict
 * partition of them is all the anchoring needs.
 */
export function localiseSegments(transcript: Seg[], segmentIndices: number[]): { text: string; segments: LocalSegment[] } {
  const segments: LocalSegment[] = [];
  let offset = 0;
  let text = '';
  for (const i of segmentIndices) {
    const seg = transcript[i];
    if (!seg) continue;
    const raw = seg.raw ?? '';
    segments.push({ from: offset, to: offset + raw.length, start: seg.start, end: seg.end, text: seg.text ?? raw });
    text += raw;
    offset += raw.length;
  }
  return { text, segments };
}

/**
 * Character offset → timestamp, interpolated INSIDE the covering segment.
 *
 * Snapping to `segment.start` would be the obvious move, but a sentence segment
 * routinely runs 3–5 seconds, so three bullets drawn from one sentence would all
 * cue at the same instant and the choreography would collapse. Speech rate is
 * near-constant per character within a segment, so linear interpolation across it
 * is both a good model and strictly bounded by the segment's own span — the
 * error can never exceed the segment length, and never leaks into a neighbour.
 */
export function timeAtOffset(segments: LocalSegment[], offset: number): number | null {
  if (!segments.length) return null;
  for (const seg of segments) {
    if (offset < seg.to || seg === segments[segments.length - 1]) {
      const span = Math.max(1, seg.to - seg.from);
      const frac = clamp((offset - seg.from) / span, 0, 1);
      return seg.start + (seg.end - seg.start) * frac;
    }
  }
  return null;
}

// ── The tiers ───────────────────────────────────────────────────────────────

interface Resolved {
  at: number;
  source: CueSource;
  confidence: number;
}

/**
 * Tier 1 — exact. Find the bullet's head in the slide's narration and read the
 * clock at that offset.
 *
 * The search starts at `cursor`, the offset where the PREVIOUS bullet was found.
 * That is not an optimisation: it is what makes repeated phrasing safe. A section
 * that says "the cache" three times would otherwise anchor bullets 2 and 3 to the
 * first occurrence, and the cues would run backwards. Searching forward only
 * makes the anchors monotonic by construction.
 */
function anchorBullet(
  bullet: string,
  norm: string,
  map: number[],
  segments: LocalSegment[],
  cursor: number,
): { at: number; offset: number } | null {
  const probe = normalizeText(bullet).slice(0, MAX_PROBE_CHARS);
  if (probe.length < MIN_PROBE_CHARS) return null;
  const found = norm.indexOf(probe, cursor);
  if (found < 0) return null;
  const at = timeAtOffset(segments, map[found] ?? 0);
  return at == null ? null : { at, offset: found + probe.length };
}

/**
 * Tier 2 — fuzzy. The segment whose words overlap the bullet's the most, timed at
 * the FIRST of those words rather than at the segment's start.
 *
 * The sub-segment offset is not a refinement, it is what keeps the tier honest at
 * the two ends of a slide. A sentence segment runs 3–5 seconds, so snapping to
 * `seg.start` put a paraphrase of the sentence's TAIL up to five seconds early —
 * and when the winning segment was the slide's OPENING one, `seg.start` IS the
 * slide's start, so the point was drawn on the slide's entrance frame. Reading the
 * clock at the matched word instead uses the same interpolation the anchor tier
 * does, bounded by the same segment, so the cue can only ever land inside the
 * sentence that talks about this point.
 */
function matchBullet(
  bullet: string,
  segments: LocalSegment[],
  minStart: number,
  /** The slide-local normalised narration + its offset map, so a match can be
   *  timed at its own word. Shared with the anchor tier — one fold, one map. */
  norm: string,
  map: number[],
): Resolved | null {
  const words = contentWords(bullet);
  if (!words.length) return null;
  const wanted = new Set(words);

  let best: Resolved | null = null;
  for (const seg of segments) {
    // Only look forward: same monotonicity argument as the anchor tier.
    if (seg.end < minStart) continue;
    const have = contentWords(seg.text);
    const haveSet = new Set(have);
    let hits = 0;
    for (const w of wanted) if (haveSet.has(w)) hits++;
    const score = hits / wanted.size;
    if (score >= MATCH_THRESHOLD && (!best || score > best.confidence)) {
      best = {
        at: Math.max(wordTime(seg, wanted, norm, map) ?? seg.start, minStart),
        source: 'matched',
        confidence: ms(score),
      };
    }
  }
  return best;
}

/**
 * When the first of `wanted`'s words is spoken inside `seg` — or null when none of
 * them can be located, in which case the caller keeps the segment's start.
 *
 * Searches the segment's own slice of the normalised narration, so the offset it
 * finds is a real offset in the string the transcript partitions and
 * {@link timeAtOffset} can price it. Whole-word matching (the padded haystack)
 * matters: without it "care" would be found inside "carefully" ten words earlier
 * and the cue would jump backwards inside its own sentence.
 */
function wordTime(seg: LocalSegment, wanted: Set<string>, norm: string, map: number[]): number | null {
  // The segment's range in the ORIGINAL string maps to a range in the normalised
  // one; walk the map rather than re-folding the segment, so the two views cannot
  // disagree about where a character is.
  let lo = -1;
  let hi = -1;
  for (let i = 0; i < map.length; i++) {
    if (map[i] < seg.from) continue;
    if (map[i] >= seg.to) break;
    if (lo < 0) lo = i;
    hi = i;
  }
  if (lo < 0) return null;
  const slice = ` ${norm.slice(lo, hi + 1)} `;
  let first = Infinity;
  for (const w of wanted) {
    const found = slice.indexOf(` ${w} `);
    if (found >= 0) first = Math.min(first, found);
  }
  if (!Number.isFinite(first)) return null;
  // `first` is the index of the SPACE before the word in the padded slice, so the
  // word's own first character is at `first + 1` there — and the pad shifted
  // everything by one, so it is at `lo + first` in `norm`. The two offsets cancel.
  return timeAtOffset([seg], map[lo + first] ?? seg.from);
}

/** Tier 3 — pace the cues evenly across a window. Used both as the per-bullet
 *  fallback and as the whole-slide degradation when the repair pass can't fit
 *  the resolved cues. */
export function distributeCues(count: number, lo: number, hi: number): number[] {
  if (count <= 0) return [];
  // Leave the last element its minimum on-screen time, and never start before lo.
  const usable = Math.max(0, hi - lo);
  const step = count > 1 ? usable / count : 0;
  return Array.from({ length: count }, (_, i) => lo + step * i);
}

// ── The repair pass ─────────────────────────────────────────────────────────

/**
 * Force the bullet cues to be monotonic, separated by at least {@link MIN_CUE_GAP},
 * and contained in `[lo, hi]`.
 *
 * BORROW LEFTWARD, exactly as `enforceMinDurations` does, and for the same
 * reason: a cue marks when an element's words START. Pushing a cue right to make
 * room would show the element after the narration had passed it. Pulling the
 * EARLIER cue left takes the time out of the gap before it, where nothing is
 * being said about this element yet, so no cue ever falls behind its audio.
 *
 * Returns a fresh array. When the window is too small for everyone, cues pile up
 * at `lo` — every element still draws, they simply arrive together, which is the
 * honest degradation for a slide that is on screen for a blink.
 */
export function repairCues(cues: number[], lo: number, hi: number, floors?: number[]): number[] {
  const n = cues.length;
  if (!n) return [];
  const out = cues.slice();

  // THE NEVER-EARLY FLOOR — the same invariant slideTiming enforces on slides,
  // applied here to the elements INSIDE one.
  //
  // The backward pass below separates clumped cues by pulling the earlier one
  // left. For a DISTRIBUTED cue that is free: it was a guess, so moving it costs
  // nothing. For an ANCHORED or MATCHED cue it is the same bug slideTiming had —
  // that cue is the moment the narrator actually says those words, and moving it
  // left reveals the bullet before it is spoken. Two bullets anchored to the same
  // sentence would drag the first one backwards into the previous sentence.
  //
  // So evidence-backed cues get a floor and stay put; only guesses move. When
  // that leaves a pair closer than MIN_CUE_GAP, they simply land together —
  // which is the honest rendering of two points made in one breath.
  const floorAt = (i: number): number => floors?.[i] ?? -Infinity;

  // 1. Ceiling: the last cue must leave itself time to be seen.
  out[n - 1] = Math.max(Math.min(out[n - 1], hi), floorAt(n - 1));
  // 2. Backward — pull each cue left far enough ahead of its successor, but
  //    never behind its own narration.
  for (let i = n - 2; i >= 0; i--) out[i] = Math.max(Math.min(out[i], out[i + 1] - MIN_CUE_GAP), floorAt(i));
  // 3. Floor + monotonic restore. Only bites when the window could not fit the
  //    gaps, in which case the head of the slide compresses rather than the tail
  //    running past the audio.
  out[0] = Math.max(out[0], lo);
  for (let i = 1; i < n; i++) out[i] = Math.max(out[i], out[i - 1]);

  // 4. Final containment. A cue outside [lo, hi] is not a cue — it is an element
  //    that never draws, because the slide has left the screen by then. This can
  //    happen legitimately: when a transcript segment straddles a slide boundary,
  //    a bullet's interpolated cue can land after its own slide ends.
  //
  //    Here, and ONLY here, visibility outranks never-early. The alternative is a
  //    bullet silently missing from the deck, and "never early" cannot be honoured
  //    for words spoken after the slide is gone — there is no moment that would
  //    satisfy both. Clamping is monotone, so the ordering survives it.
  for (let i = 0; i < n; i++) out[i] = Math.min(Math.max(out[i], lo), hi);
  return out;
}

// ── The entry point ─────────────────────────────────────────────────────────

export interface ChoreographyOptions {
  /** Force a tier, for the theme's "evenly paced" mode and for tests. */
  mode?: 'narration' | 'distributed';
}

/** The slide fields choreography needs — kept structural so tests need no deck.
 *
 *  The three TEXT TIERS are here for {@link headerBeat}: how long the header takes
 *  to assemble depends on which of them the slide actually has, and guessing "all
 *  three" would hold the points back on a title-only slide for a beat that never
 *  happens. They are optional so a caller with only bullets still type-checks. */
export type ChoreographableSlide = Pick<Slide, 'bullets' | 'sourceText'> &
  Partial<Pick<Slide, 'title' | 'headline' | 'subhead'>> &
  Pick<SectionTiming, 'start' | 'end' | 'segmentIndices' | 'narrated'>;

/**
 * The moment the slide's header has finished arriving — the earliest a GUESSED point
 * cue may be drawn without reading as part of the entrance.
 *
 * Derived from the tiers that are actually present, so it is the real depth of
 * this slide's header rather than a constant, and capped at a share of the window
 * so a short slide keeps room for its content.
 */
export function headerBeat(
  slide: Pick<ChoreographableSlide, 'title' | 'headline' | 'subhead'>,
  window: number,
): number {
  const has = (s: string | undefined) => !!(s ?? '').trim();
  // The LAST structural cue this slide will emit. The rule rides the headline, so
  // a headline implies it; a subhead lands after both.
  const lastLag = has(slide.subhead)
    ? SUBHEAD_LAG
    : has(slide.headline)
      ? RULE_LAG
      : has(slide.title)
        ? 0
        : // No header at all — the points ARE the slide, so there is nothing to wait
          // for and the first one may land on the first frame.
          -MIN_CUE_GAP;
  // HEADER_BEAT is the ceiling stated outright rather than left implied by the
  // ternary above, so the invariant survives someone adding a fourth tier.
  return capBeat(Math.min(lastLag + MIN_CUE_GAP, HEADER_BEAT), window);
}

/**
 * The floor for an EVIDENCE-BACKED point cue: the least separation from the slide's
 * own arrival that still reads as a separate event.
 *
 * A slide with no header at all gets none of it — the points ARE the slide, so
 * there is nothing for the first one to clear.
 */
export function entranceBeat(
  slide: Pick<ChoreographableSlide, 'title' | 'headline' | 'subhead'>,
  window: number,
): number {
  const hasHeader = [slide.title, slide.headline, slide.subhead].some((s) => (s ?? '').trim());
  return hasHeader ? capBeat(ENTRANCE_BEAT, window) : 0;
}

/** Neither beat may eat more than its share of a short slide's window. */
function capBeat(beat: number, window: number): number {
  return Math.max(0, Math.min(beat, Math.max(0, window) * HEADER_BEAT_MAX_SHARE));
}

/**
 * Resolve every element of one slide to a timestamp.
 *
 * Never throws and never returns a partial map: every key a layout might ask for
 * is present, so the renderer's lookup either finds a cue or the slide genuinely
 * has none (tier 4) — it can never find *some* and have to invent the rest.
 */
export function buildSlideCues(
  slide: ChoreographableSlide,
  transcript: Seg[],
  opts: ChoreographyOptions = {},
): SlideCues {
  const bullets = slide.bullets ?? [];
  const cues: ElementCue[] = [];
  const at: Record<string, number> = {};

  const lo = slide.start;
  // The ceiling every cue is measured against: past this an element would appear
  // and be gone before it could be read.
  const hi = Math.max(lo, slide.end - MIN_ELEMENT_SECONDS);
  // The two floors for the POINTS, sized to the confidence of the cue they bound —
  // see the ENTRANCE_BEAT / HEADER_BEAT note. Neither may pass `hi`, so a slide too
  // short for a beat still draws everything it has.
  const evidenceFloor = Math.min(lo + entranceBeat(slide, hi - lo), hi);
  const guessFloor = Math.min(lo + headerBeat(slide, hi - lo), hi);

  const { text, segments } = localiseSegments(transcript, slide.segmentIndices ?? []);

  // Tier 4 — no narration to follow. Emit ONLY the structural cues and let the
  // renderer fall back to its frame stagger for the bullets, which is the right
  // behaviour for a silent title card.
  if (!segments.length) {
    const record = (key: string, value: number) => {
      at[key] = ms(clamp(value, lo, hi));
      cues.push({ key, at: at[key], source: 'stagger', confidence: 0 });
    };
    record(CUE_TITLE, lo);
    record(CUE_HEADLINE, lo + HEADLINE_LAG);
    record(CUE_RULE, lo + RULE_LAG);
    record(CUE_SUBHEAD, lo + SUBHEAD_LAG);
    return { at, cues, mode: 'stagger' };
  }

  const { norm, map } = normalizeWithMap(text);

  // Resolve each bullet through the ladder. `cursor` and `floor` carry the
  // previous bullet's position forward so both tiers stay monotonic at source
  // rather than relying on the repair pass to fix an inversion after the fact.
  const resolved: Resolved[] = [];
  let cursor = 0;
  let floor = lo;
  const forced = opts.mode === 'distributed';

  for (const bullet of bullets) {
    let hit: Resolved | null = null;

    if (!forced) {
      const anchored = anchorBullet(bullet, norm, map, segments, cursor);
      if (anchored) {
        cursor = anchored.offset;
        hit = { at: anchored.at, source: 'anchored', confidence: 1 };
      } else {
        hit = matchBullet(bullet, segments, floor, norm, map);
      }
    }

    // Tier 3 placeholder — filled in below once we know how many bullets need it.
    resolved.push(hit ?? { at: NaN, source: 'distributed', confidence: 0 });
    if (hit) floor = Math.max(floor, hit.at);
  }

  // Fill the unresolved cues by pacing them across the window. Doing this AFTER
  // the ladder means an unresolved bullet sitting between two anchored ones is
  // interpolated between its real neighbours instead of being smeared across the
  // whole slide — the resolved cues act as fixed points.
  //
  // The window starts at `guessFloor`, not at `lo`: a guessed cue has no evidence to
  // place it, and "evenly across the whole slide" put the first guess on the slide's
  // own entrance frame. Pacing them across the window the POINTS own is the same even
  // spread, measured from where the content actually begins.
  const even = distributeCues(bullets.length, guessFloor, hi);
  for (let i = 0; i < resolved.length; i++) {
    if (Number.isFinite(resolved[i].at)) continue;
    const prev = lastFinite(resolved, i);
    const next = nextFinite(resolved, i);
    resolved[i].at =
      prev != null && next != null
        ? prev.at + ((next.at - prev.at) * (i - prev.index)) / (next.index - prev.index)
        : (even[i] ?? guessFloor);
  }

  // Only evidence-backed cues get a floor. A 'distributed' cue is a guess with
  // no narration behind it, so it stays free for the repair pass to move.
  const cueFloors = resolved.map((r) => (r.source === 'distributed' ? -Infinity : r.at));
  // The points' window opens at `evidenceFloor` — the WEAKER of the two floors, so a
  // measured cue is nudged by at most ENTRANCE_BEAT and only when it landed on the
  // entrance frame. The guess floor has already been spent above, in the window the
  // distributed cues were paced across. See the two-floors note.
  const repaired = repairCues(resolved.map((r) => r.at), evidenceFloor, hi, cueFloors);
  repaired.forEach((value, i) => {
    const key = cueBullet(i);
    at[key] = ms(value);
    cues.push({ key, at: at[key], source: resolved[i].source, confidence: resolved[i].confidence });
  });

  // Connectors sit between the two things they connect — a process arrow that
  // draws with its own step would read as part of that step, not as the link.
  for (let i = 0; i < repaired.length - 1; i++) {
    const key = cueLink(i);
    at[key] = ms((repaired[i] + repaired[i + 1]) / 2);
    cues.push({ key, at: at[key], source: resolved[i].source, confidence: 0 });
  }

  // The title never waits: it names the slide, so it belongs on screen the
  // instant the slide is. Headline and rule trail it by a beat, but never past
  // the first bullet — the chrome must not upstage the content.
  const firstBullet = repaired.length ? repaired[0] : hi;
  const structural: [string, number][] = [
    [CUE_TITLE, lo],
    [CUE_HEADLINE, Math.min(lo + HEADLINE_LAG, Math.max(lo, firstBullet))],
    [CUE_RULE, Math.min(lo + RULE_LAG, Math.max(lo, firstBullet))],
    [CUE_SUBHEAD, Math.min(lo + SUBHEAD_LAG, Math.max(lo, firstBullet))],
  ];
  for (const [key, value] of structural) {
    at[key] = ms(clamp(value, lo, hi));
    cues.push({ key, at: at[key], source: 'anchored', confidence: 1 });
  }

  return { at, cues, mode: weakest(resolved.map((r) => r.source)) };
}

const TIER_ORDER: CueSource[] = ['anchored', 'matched', 'distributed', 'stagger'];

/** The weakest tier in the set — how much the slide as a whole can be trusted. */
function weakest(sources: CueSource[]): CueSource {
  if (!sources.length) return 'anchored';
  return sources.reduce((a, b) => (TIER_ORDER.indexOf(b) > TIER_ORDER.indexOf(a) ? b : a));
}

function lastFinite(list: Resolved[], before: number): { at: number; index: number } | null {
  for (let i = before - 1; i >= 0; i--) if (Number.isFinite(list[i].at)) return { at: list[i].at, index: i };
  return null;
}

function nextFinite(list: Resolved[], after: number): { at: number; index: number } | null {
  for (let i = after + 1; i < list.length; i++) if (Number.isFinite(list[i].at)) return { at: list[i].at, index: i };
  return null;
}

/**
 * Attach cues to a whole deck. Pure — returns new slide objects, so React state
 * updates and the video exporter see the same immutable values.
 *
 * Cheap enough (a few string scans per slide) to re-run on every slide EDIT
 * rather than trying to patch cues incrementally, which is what keeps a bullet
 * the user just retyped correctly synced instead of holding its old cue.
 */
export function attachCues<T extends ChoreographableSlide>(
  slides: T[],
  transcript: Seg[],
  opts: ChoreographyOptions = {},
): (T & { cues: SlideCues })[] {
  return slides.map((slide) => ({ ...slide, cues: buildSlideCues(slide, transcript, opts) }));
}

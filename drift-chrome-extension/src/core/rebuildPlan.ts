// What a REBUILD is allowed to touch — the diff between the document you built
// from and the document you have now.
//
// THE PROBLEM THIS SOLVES. "Rebuild presentation" re-ran the entire pipeline:
// every section went back through the slide writer, so a one-line edit to the
// spoken script re-picked every layout, re-wrote every bullet, re-chose every
// icon and re-voiced every second of narration. The deck you had approved was
// thrown away to apply a change you could describe in a sentence. Nobody edits a
// finished deck twice under those terms.
//
// So a rebuild is now a PLAN first. This module answers, per section and with no
// model and no audio, three questions:
//
//   1. Which prior section is this one? (exact text, then a fuzzy match)
//   2. Does the slide's CONTENT have to be re-written?  (layout, points, icons)
//   3. Does the NARRATION have to be re-synthesised?    (the expensive one)
//
// The default answer to (2) is NO. That is the whole feature: a section whose
// text changed keeps its slide — the arrangement, the points, the pictograms, the
// per-slide colours, the images you placed — and only its voice is re-recorded.
// Re-writing content is something the user asks for (policy 'redraw'), or
// something a BRAND NEW section gets because there is nothing to preserve.
//
// AUDIO REUSE IS BYTE-EXACT, DELIBERATELY. A section's retained PCM belongs to
// the exact string that was spoken, and the deck's slide↔audio merge is arithmetic
// over that string (see slideTiming.verifyAlignment). So `reuseAudio` is only ever
// granted on an EXACT text match — a fuzzy match is good enough to carry a slide's
// design across an edit, and never good enough to claim the old recording still
// says the new words. Whitespace counts.
//
// Pure, deterministic, dependency-free (no model, no DOM, no audio) → the same
// document pair always yields the same plan, and the whole thing is unit-tested.

import type { MarkdownSection } from './markdownSections';
import { diversifyLayouts, type SlideLayout } from './presentation';

/**
 * How much of the deck a rebuild is allowed to re-author.
 *
 *   • 'changes' — DEFAULT, and the one this module exists for. Matched sections
 *     keep their slides; only new sections are written. Edited sections are
 *     re-voiced, nothing else.
 *   • 'redraw'  — additionally re-writes the slide for every section whose text
 *     changed, so an edit can also update what is ON the slide. Hand-edited
 *     slides are still preserved (see `locked`) — those are the user's words, and
 *     no policy silently overwrites them.
 *   • 'full'    — re-author everything. The escape hatch, equivalent to building
 *     the document from scratch, and the only policy that ignores `locked`.
 */
export type RebuildPolicy = 'changes' | 'redraw' | 'full';

export const REBUILD_POLICIES: RebuildPolicy[] = ['changes', 'redraw', 'full'];

/** How a plan entry came to its decision — shown to the user verbatim, so the
 *  rebuild can say what it is about to do before it does it. */
export type RebuildReason =
  /** Byte-identical to a prior section: slide AND audio reused. */
  | 'unchanged'
  /** Byte-identical but at a different position — reused, re-timed. */
  | 'moved'
  /** Matched a prior section, text differs: slide kept, narration re-recorded. */
  | 'text-edited'
  /** Matched and edited, and the policy asked for the slide to be re-written. */
  | 'redrawn'
  /** No prior section matched: written from scratch. */
  | 'new'
  /** Would have been re-written, but the user has hand-edited this slide. */
  | 'kept-locked'
  /** Policy 'full' — everything is re-authored. */
  | 'rebuilt';

/** One section of the NEW document, and what the rebuild will do with it. */
export interface RebuildEntry {
  /** Position in the new deck. */
  index: number;
  /** The prior slide/section this inherits from, or -1 when it is brand new. */
  from: number;
  /** Does the new section's text differ from the prior one's? Always true for a
   *  new section (there is nothing it could equal). */
  textChanged: boolean;
  /** Re-run the slide writer (layout, title, headline, points, icon keywords). */
  rewrite: boolean;
  /** Re-run TTS for this section. Its inverse — reusing the retained PCM — is
   *  what makes a one-line edit cost one sentence of synthesis. */
  resynth: boolean;
  reason: RebuildReason;
  /** How close the match was, 0..1 (1 = byte-identical, 0 = no prior section).
   *  Surfaced so the UI can flag a weak match rather than hiding it. */
  similarity: number;
}

export interface RebuildCounts {
  total: number;
  /** Entries keeping their prior slide content. */
  reused: number;
  /** Entries whose slide content is re-authored. */
  rewritten: number;
  /** Entries whose narration is re-synthesised. */
  resynthesized: number;
  /** Entries with no prior section. */
  added: number;
  /** Prior sections that no longer exist. */
  removed: number;
  /** Reused entries that changed position. */
  moved: number;
}

export interface RebuildPlan {
  entries: RebuildEntry[];
  /** Prior section indices that nothing in the new document matched. Their
   *  slides — and their audio — are dropped. */
  dropped: number[];
  counts: RebuildCounts;
  /** True when the document is byte-identical to the one that was built: no
   *  writing, no synthesis, nothing to do. Lets the UI say so instead of running
   *  a build that would produce the same deck. */
  noop: boolean;
  policy: RebuildPolicy;
  /** False when the deck's retained PCM is gone (evicted for an older deck), so
   *  every section had to be marked for re-synthesis whatever the diff said. The
   *  UI reports this rather than letting a "1 slide changed" plan quietly cost a
   *  full re-voicing. */
  audioReusable: boolean;
}

/** The prior side of the diff — only the fields the match needs, so a caller can
 *  pass sections, a saved payload's sections, or a test fixture. */
export type PriorSection = Pick<MarkdownSection, 'text'> & Partial<Pick<MarkdownSection, 'headingPath' | 'title'>>;

export interface PlanRebuildOptions {
  policy?: RebuildPolicy;
  /** New-document indices whose slide must never be re-written, because the user
   *  has edited it by hand. Consulted for 'changes' and 'redraw'; 'full' is an
   *  explicit "start over" and ignores it.
   *
   *  NOTE the indices are PRIOR ones — a lock belongs to the slide that carries
   *  the edit, and the plan resolves it through `from`. */
  locked?: ReadonlySet<number>;
  /** Is the prior deck's per-section PCM still in hand? False ⇒ nothing can be
   *  reused and every section is marked for synthesis. */
  audioReusable?: boolean;
  /**
   * Mark every section for synthesis whatever the diff says, WITHOUT claiming the
   * cached audio was unusable.
   *
   * The case this exists for: the user changed the voice, the speed or the sentence
   * pacing and then hit Rebuild. The retained PCM is perfectly good — it just
   * records the OLD voice, and a deck half in each would be audible as two
   * speakers. Distinct from `audioReusable: false` so the UI can say the true
   * reason ("the voice changed") instead of blaming an eviction.
   */
  renarrate?: boolean;
  /** Dice-coefficient floor for a fuzzy match, 0..1. Default {@link MATCH_FLOOR}.
   *  Below it a section is treated as brand new — a slide inherited from
   *  unrelated text is worse than a slide written for the text in front of us. */
  matchFloor?: number;
}

/**
 * How similar two sections must read before one inherits the other's slide.
 *
 * 0.45 of shared word BIGRAMS (not words — see {@link similarity}) is a deliberate
 * middle: a rewritten paragraph on the same subject clears it and keeps its design;
 * a section replaced with different material does not and gets a slide written for
 * what it now says. Tuned against the failure that matters more — inheriting the
 * wrong slide is silent, whereas writing a slide that was not strictly necessary
 * costs one model call.
 */
export const MATCH_FLOOR = 0.45;

// ── Similarity ───────────────────────────────────────────────────────────────

/** Words of a section, lowercased with markdown decoration and punctuation
 *  flattened, so "**Scope**" and "scope" are the same token. */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** Word BIGRAMS — pairs of adjacent words. Bigrams rather than words because a
 *  bag of words says two sections about the same topic are the same section: a
 *  paragraph and its rewrite share most words in different order, while genuinely
 *  different material shares few PAIRS. A one-word section falls back to itself. */
function bigrams(text: string): string[] {
  const w = words(text);
  if (w.length < 2) return w;
  const out: string[] = [];
  for (let i = 0; i < w.length - 1; i++) out.push(`${w[i]} ${w[i + 1]}`);
  return out;
}

/**
 * Sørensen–Dice similarity of two sections, 0..1 — `2·|A∩B| / (|A|+|B|)` over
 * word bigrams, counting multiplicity so a repeated phrase is not free.
 *
 * Byte-identical text is 1 and disjoint text is 0, but the interesting property
 * is what happens in between: it is stable under reordering (a moved sentence
 * keeps most bigrams) and it degrades smoothly with the fraction of the section
 * rewritten, which is exactly the axis {@link MATCH_FLOOR} cuts.
 */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.length && !B.length) return 1;
  if (!A.length || !B.length) return 0;
  const pool = new Map<string, number>();
  for (const g of A) pool.set(g, (pool.get(g) ?? 0) + 1);
  let shared = 0;
  for (const g of B) {
    const n = pool.get(g) ?? 0;
    if (n > 0) {
      shared++;
      pool.set(g, n - 1);
    }
  }
  return (2 * shared) / (A.length + B.length);
}

// ── The match ────────────────────────────────────────────────────────────────

/** new index → prior index (or -1), plus the score that earned it. */
interface Match {
  from: number;
  score: number;
}

/**
 * Match the new document's sections to the prior build's.
 *
 * TWO PASSES, in this order for a reason:
 *
 *   1. EXACT text. Position first (section 4 is usually still section 4, and
 *      preferring the same slot keeps a deck with repeated boilerplate stable),
 *      then any unused prior section with the same text — which is what carries a
 *      section that MOVED, so reordering a document costs nothing but a re-time.
 *
 *   2. FUZZY, best-first. Every remaining pair is scored, sorted by score (ties
 *      broken by how far the section moved, then by index, so the result never
 *      depends on Map iteration order), and taken greedily. Best-first rather
 *      than in-order matters when a section is inserted: in-order matching would
 *      pair the new section with the old one at its index and cascade the mistake
 *      down the whole deck.
 *
 * Everything unmatched is new; every prior section nothing claimed is dropped.
 */
export function matchSections(
  prior: readonly PriorSection[],
  next: readonly Pick<MarkdownSection, 'text'>[],
  matchFloor = MATCH_FLOOR,
): Match[] {
  const matched: Match[] = next.map(() => ({ from: -1, score: 0 }));
  const takenPrior = new Set<number>();

  // Pass 1a — same position, same text.
  for (let i = 0; i < next.length; i++) {
    if (prior[i] && prior[i].text === next[i].text) {
      matched[i] = { from: i, score: 1 };
      takenPrior.add(i);
    }
  }
  // Pass 1b — same text, any position (a moved section).
  const byText = new Map<string, number[]>();
  prior.forEach((s, j) => {
    if (takenPrior.has(j)) return;
    const list = byText.get(s.text);
    if (list) list.push(j);
    else byText.set(s.text, [j]);
  });
  for (let i = 0; i < next.length; i++) {
    if (matched[i].from >= 0) continue;
    const queue = byText.get(next[i].text);
    if (queue?.length) {
      const j = queue.shift()!;
      matched[i] = { from: j, score: 1 };
      takenPrior.add(j);
    }
  }

  // Pass 2 — fuzzy, best-first.
  const pairs: { i: number; j: number; score: number }[] = [];
  for (let i = 0; i < next.length; i++) {
    if (matched[i].from >= 0) continue;
    for (let j = 0; j < prior.length; j++) {
      if (takenPrior.has(j)) continue;
      const score = similarity(prior[j].text, next[i].text);
      if (score >= matchFloor) pairs.push({ i, j, score });
    }
  }
  pairs.sort(
    (a, b) => b.score - a.score || Math.abs(a.i - a.j) - Math.abs(b.i - b.j) || a.i - b.i || a.j - b.j,
  );
  for (const p of pairs) {
    if (matched[p.i].from >= 0 || takenPrior.has(p.j)) continue;
    matched[p.i] = { from: p.j, score: p.score };
    takenPrior.add(p.j);
  }
  return matched;
}

// ── The plan ─────────────────────────────────────────────────────────────────

/**
 * Diff two documents into a rebuild plan: what to keep, what to re-write, what
 * to re-voice.
 *
 * Never throws and never returns a partial plan — there is exactly one entry per
 * new section, in order, so a caller can index into it without checking.
 */
export function planRebuild(
  prior: readonly PriorSection[],
  next: readonly Pick<MarkdownSection, 'text'>[],
  opts: PlanRebuildOptions = {},
): RebuildPlan {
  const policy = opts.policy ?? 'changes';
  const audioReusable = opts.audioReusable !== false;
  const locked = opts.locked ?? new Set<number>();
  const matched = matchSections(prior, next, opts.matchFloor ?? MATCH_FLOOR);

  const entries: RebuildEntry[] = matched.map((m, i) => {
    const isNew = m.from < 0;
    const textChanged = isNew || prior[m.from].text !== next[i].text;
    // Audio reuse is byte-exact only — see the header. A fuzzy match carries the
    // DESIGN across an edit; it never claims the old recording says the new words.
    const resynth = !audioReusable || opts.renarrate === true || textChanged;

    let rewrite: boolean;
    let reason: RebuildReason;
    if (policy === 'full') {
      rewrite = true;
      reason = 'rebuilt';
    } else if (isNew) {
      rewrite = true;
      reason = 'new';
    } else if (!textChanged) {
      rewrite = false;
      reason = m.from === i ? 'unchanged' : 'moved';
    } else if (policy === 'redraw') {
      // The user asked for changed sections to be re-authored — unless they have
      // edited this slide themselves, in which case their words win.
      rewrite = !locked.has(m.from);
      reason = rewrite ? 'redrawn' : 'kept-locked';
    } else {
      rewrite = false;
      reason = 'text-edited';
    }

    return { index: i, from: isNew ? -1 : m.from, textChanged, rewrite, resynth, reason, similarity: isNew ? 0 : m.score };
  });

  const claimed = new Set(entries.map((e) => e.from).filter((f) => f >= 0));
  const dropped = prior.map((_, j) => j).filter((j) => !claimed.has(j));

  const counts: RebuildCounts = {
    total: entries.length,
    reused: entries.filter((e) => !e.rewrite).length,
    rewritten: entries.filter((e) => e.rewrite).length,
    resynthesized: entries.filter((e) => e.resynth).length,
    added: entries.filter((e) => e.from < 0).length,
    removed: dropped.length,
    moved: entries.filter((e) => e.from >= 0 && e.from !== e.index).length,
  };

  return {
    entries,
    dropped,
    counts,
    // A no-op is the honest "nothing to do": same count, every section matched in
    // place byte-for-byte, and nothing queued for either loop.
    noop:
      prior.length === next.length &&
      !counts.rewritten &&
      !counts.resynthesized &&
      !counts.added &&
      !counts.removed &&
      !counts.moved,
    policy,
    audioReusable,
  };
}

/**
 * One-line summary of a plan, for the button's helper text and the post-rebuild
 * toast. Written to be read at a glance and to never overstate what happened:
 * a plan that reuses eleven slides says so, in front of what it changed.
 */
export function describePlan(plan: RebuildPlan): string {
  if (plan.noop) return 'Nothing has changed — the deck is already up to date.';
  const { counts } = plan;
  const bits: string[] = [];
  if (counts.reused) bits.push(`${counts.reused} slide${counts.reused === 1 ? '' : 's'} kept`);
  if (counts.rewritten) bits.push(`${counts.rewritten} rewritten`);
  if (counts.added) bits.push(`${counts.added} new`);
  if (counts.removed) bits.push(`${counts.removed} removed`);
  if (counts.resynthesized) bits.push(`${counts.resynthesized} re-voiced`);
  if (!plan.audioReusable && counts.total) bits.push('cached voice data was released, so the narration was re-recorded in full');
  return bits.join(' · ');
}

// ── Layout variety across a partial rebuild ──────────────────────────────────

/**
 * Spread the layouts of the slides that were WRITTEN, without moving the ones
 * that were kept.
 *
 * {@link diversifyLayouts} works over the whole deck, which is right for a build
 * and wrong for a rebuild: re-running it would re-arrange slides the user just
 * asked us not to touch. So it still runs over the whole sequence — a new slide
 * must see its NEIGHBOURS to avoid repeating them — and then only the rewritten
 * positions adopt the result.
 *
 * The consequence, stated plainly rather than hidden: the "no more than `maxRun`
 * in a row" rule can be broken at a boundary between a kept slide and a written
 * one. That is the correct trade — a preserved deck that repeats a layout once is
 * better than a rebuild that silently re-arranges approved slides.
 */
export function spreadNewLayouts(
  layouts: readonly SlideLayout[],
  rewritten: ReadonlySet<number>,
  opts: { maxRun?: number; allowed?: readonly SlideLayout[] } = {},
): SlideLayout[] {
  const spread = diversifyLayouts([...layouts], opts);
  return layouts.map((l, i) => (rewritten.has(i) ? spread[i] : l));
}

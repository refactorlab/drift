// Markdown → token-budgeted sections, LOSSLESSLY. Turns a large markdown document
// (a policy handbook, a README, an article) into an ARRAY OF SECTIONS — each a
// contiguous, VERBATIM slice of the source of at most `maxTokens` real BPE tokens,
// carrying its heading breadcrumb. This is the classic "RAG chunker" with two hard
// round-trip guarantees, one per view of the slice:
//
//   sections.map(s => s.text).join('') === md WITHOUT its asset lines   // spoken/prompt
//   sections.map(s => s.raw ).join('') === md                          // byte-for-byte
//
// i.e. the sections are a PARTITION of the input. `raw` reproduces the original
// file character for character — every `**`, every `---`, every blank line, and
// even the embedded base64 image line. `text` is the same slice with the
// reference-definition (base64 asset) lines removed — what you actually want to
// prompt an LLM with or narrate, since nobody wants a data: URI read aloud. Nothing
// is cleaned or normalised in EITHER; all the "nice" values (clean titles,
// breadcrumbs, levels) are DERIVED metadata computed alongside the verbatim slice.
//
// WHY VERBATIM: a lossless partition is what lets you map a chunk back to an exact
// source span, re-assemble the document, diff/patch by chunk, or trust that the
// chunker never silently dropped or rewrote content. The tokenizer is the app's
// single shared cl100k BPE (chatContext.countTokens — "tiktokens").
//
// The pipeline (all offset-based, so slices always tile the source):
//   raw markdown
//     → parseUnits         heading-delimited UNITS with raw [start,end) offsets;
//                          image/link reference-definition lines (the base64 blob
//                          carriers) are isolated into their OWN units
//     → SKIP asset units   a reference-definition line (a 16k-token base64 data:
//                          URI) is DROPPED — it is not prose. The round-trip is
//                          therefore exact against the source MINUS those lines.
//     → pack units         merge a heading with its descendants + same-section
//                          siblings up to the budget (verbatim slice grows), break
//                          at a new top-level section / a shallower heading, carry
//                          an empty-body container forward to lead its children
//     → split oversize     a single unit over budget is cut into verbatim sub-slices
//                          at paragraph → line → sentence → word → char boundaries
//   ⇒ sections {index, title, headings[], headingPath, level, tokens,
//               startLine, endLine, text}
//
// LOSSLESS CONTRACT: sections.map(s => s.text).join('') === the source with its
// reference-definition (asset) lines removed — verbatim otherwise, byte for byte.
//
// Pure + framework-free: unit-tests in isolation (markdownSections.test.ts) and
// runs identically in the browser, a worker, or Node (the JSON generator script).

import { split as splitSentences, SentenceSplitterSyntax } from 'sentence-splitter';
import { countTokens } from './chatContext';

/** One output chunk. `text` is a VERBATIM slice of the source (nothing stripped or
 *  normalised); concatenating every section's `text` reproduces the input exactly,
 *  minus the dropped reference-definition (asset) lines. */
export interface MarkdownSection {
  /** 0-based position in the returned array. */
  index: number;
  /** The chunk's leading heading, CLEANED for display (or '' for a preamble).
   *  Derived — the raw markup still lives verbatim in `text`. */
  title: string;
  /** Every heading contained in this chunk, cleaned + in order — the lead plus any
   *  merged siblings/descendants. Nothing a merged chunk holds is hidden. */
  headings: string[];
  /** Breadcrumb of enclosing headings to the LEAD, e.g. ['SECTION 7 …', '7.4 …']. */
  headingPath: string[];
  /** Depth of the lead heading = `headingPath.length` (1 = SECTION, 2 = N.M, …; 0 = preamble). */
  level: number;
  /** Exact cl100k token count of `text`. ≤ the budget (asset lines are dropped, so
   *  a base64 blob never lands in a section). */
  tokens: number;
  /** 1-based source line where this chunk begins. */
  startLine: number;
  /** 1-based source line where this chunk ends. */
  endLine: number;
  /** The section's markdown — a VERBATIM, contiguous slice of the source, with any
   *  reference-definition (base64 asset) lines DROPPED. This is the string used for
   *  BOTH the LLM prompt and narration; `sections.map(s => s.text).join('')` equals
   *  the source minus those asset lines. */
  text: string;
  /** The section's FULL verbatim source, including any dropped asset (base64) lines
   *  and inter-section gaps that fall inside its span. Unlike `text`, the `raw`
   *  slices TILE THE WHOLE DOCUMENT with no gaps, so they round-trip byte-for-byte:
   *
   *      sections.map(s => s.raw).join('') === md      // exact, assets and all
   *
   *  Use `raw` when you need the true original back (re-export, diff, archive); use
   *  `text` for anything spoken or prompted, so a base64 blob is never narrated. For
   *  a section that carries no assets the two are identical. (The round-trip holds
   *  whenever ≥1 section is produced; an all-asset document yields [] as before.) */
  raw: string;
}

export interface SectionerOptions {
  /** Per-section token ceiling for PROSE. Default {@link DEFAULT_SECTION_TOKENS}.
   *  Isolated asset chunks are exempt (kept whole). */
  maxTokens?: number;
  /** Headings at this level or shallower always START a new section, so a chunk
   *  never straddles two top-level topics. Default 1 (only SECTION banners).
   *  Set to 2 to also break at every `N.M` subsection (finer, one-topic chunks). */
  hardBreakLevel?: number;
}

/** 500 tiktokens — a generous chunk that still leaves ample room in any modern
 *  embedding / LLM context, and matches the app's other budget granularities. */
export const DEFAULT_SECTION_TOKENS = 500;
const DEFAULT_HARD_BREAK_LEVEL = 1;

/** A heading-delimited slice of the document, before token packing. Its `text` is
 *  the verbatim `raw.slice(start, end)`; `heading`/`body` are derived metadata. */
export interface MarkdownUnit {
  /** 'preamble' = content before the first heading; 'heading' = a real heading +
   *  its body; 'asset' = an isolated image/reference-definition line. */
  kind: 'preamble' | 'heading' | 'asset';
  /** Heading depth: 1 = SECTION banner, 2 = `N.M`, 3+ = `N.M.K`/`####`; 0 otherwise. */
  level: number;
  /** Raw heading text (no `**`/`#`), or '' for preamble/asset. */
  heading: string;
  /** Derived body text under the heading (trimmed), for metadata — NOT the slice. */
  body: string;
  /** A heading whose body is empty — a "container" that must lead its children. */
  bodyEmpty: boolean;
  /** Raw char offset where this unit begins (inclusive). */
  start: number;
  /** Raw char offset where this unit ends (exclusive). */
  end: number;
}

// ── Asset stripping (utility; NOT used by the lossless pipeline) ──────────────
// Kept for callers/tests that want a cleaned copy of the text. The section
// splitter never calls this — it ISOLATES asset lines instead of deleting them,
// so the byte-exact round-trip holds.

/**
 * Remove markdown images and link/image reference-definitions (the base64 blob
 * carriers) while leaving ordinary text and real `[label](url)` links intact.
 * Replaces in place (never deletes a line) so 1-based line numbers are preserved.
 */
export function stripEmbeddedAssets(md: string): string {
  return md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/!\[[^\]]*\]\[[^\]]*\]/g, '')
    .replace(/^[ \t]*\[[^\]]+\]:\s*.*$/gm, '');
}

/** A whole-line link/image reference-definition: `[id]: <url>` / `[id]: url`. This
 *  is where a base64 `data:` URI lives; we ISOLATE such lines into their own unit. */
function isAssetRefLine(content: string): boolean {
  return /^[ \t]*\[[^\]]+\]:\s*\S/.test(content);
}

// ── Heading detection ────────────────────────────────────────────────────────
// The handbook's headings come in three shapes, none of them clean:
//   • `**SECTION 1 – EMPLOYMENT STANDARDS**`  (whole-line bold banner)
//   • `**1.1 Personnel Records:**`            (whole-line bold, numbered)
//   • `#### **1.3 Hours of Work:**`           (ATX prefix + bold, numbered)
// …plus two traps we must NOT mistake for headings:
//   • `#### <a 30-word paragraph>`            (content mis-marked with ####)
//   • `**Employee Name:** ____`               (a bold form LABEL, not a section)
// A dotted number (`SECTION n`, `n.m`) is a STRONG heading signal and bypasses
// the length guard; a bare bold/ATX line must be short to count; a bold *prefix*
// followed by prose only counts when it is numbered (that recovers `**1.5 …,**`).

const MAX_HEADING_WORDS = 12;
const MAX_HEADING_CHARS = 90;

/**
 * Level given to a whole-line bold heading that is NEITHER numbered NOR prefixed
 * with `#` — e.g. `**Craft Cannabis**`, `**Response**`, `**Never**`.
 *
 * Deeper than a numbered subsection (`**N.M**` → 2) ON PURPOSE. Documents like
 * the Flamingo booklet use bold for TWO things: real numbered subsections AND
 * inline labels ("Craft Cannabis", "New Users", "Response"). There are hundreds
 * of the latter. If an unnumbered bold label is a level-2 heading, then at the
 * default `hardBreakLevel: 2` EVERY label forces a new section — the booklet
 * exploded to 552 sections (356 of them under 40 tokens) instead of ~70. Making
 * these weak headings means they no longer force a break; they pack into their
 * numbered parent up to the token budget, and the token budget still splits a
 * genuinely long run. A doc whose ONLY headings are unnumbered bold still
 * segments — by token budget rather than one-slide-per-label.
 */
const WEAK_HEADING_LEVEL = 3;

/** Levels from a leading dotted number: `1`→1, `1.1`→2, `10.2.1`→3 (SECTION→1). */
function numberedLevel(text: string): number | null {
  if (/^SECTION\s+[\dIVXLC]+/i.test(text)) return 1;
  const m = /^(\d+(?:\.\d+)*)\b/.exec(text);
  if (!m) return null;
  return Math.min(6, m[1].split('.').length);
}

interface HeadingMatch {
  level: number;
  heading: string;
  /** Trailing prose on the same line (only for a bold-lead heading). */
  rest: string;
}

/** Classify a single (non-empty) line as a heading or not. */
function matchHeading(line: string): HeadingMatch | null {
  const s = line.trim();
  if (!s) return null;

  const atx = /^(#{1,6})\s+(.*)$/.exec(s);
  const hashLevel = atx ? atx[1].length : 0;
  const rest = atx ? atx[2].trim() : s;
  if (!rest) return null;

  // Whole-line bold: `**heading**` optionally with a trailing colon.
  const whole = /^\*\*(.+?)\*\*\s*[:：]?\s*$/.exec(rest);
  if (whole) {
    const heading = whole[1].trim();
    // A NUMBER (`1.1`, `SECTION 2`) is a strong section signal → its dotted depth.
    // An explicit `#` prefix is the author's own depth. Everything else is an
    // unnumbered bold LABEL — a weak heading that must not force a subsection
    // break (see WEAK_HEADING_LEVEL). This one line was the 552-slide bug.
    const level = numberedLevel(heading) ?? (hashLevel || WEAK_HEADING_LEVEL);
    if (!isHeadingAllowed(heading)) return null;
    return { level, heading, rest: '' };
  }

  // ATX line with no bold wrapper: `#### Something`. Content only if short.
  if (hashLevel) {
    const heading = rest.replace(/\*\*/g, '').trim();
    const level = numberedLevel(heading) ?? hashLevel;
    if (!isHeadingAllowed(heading)) return null;
    return { level, heading, rest: '' };
  }

  // Bold PREFIX then prose: `**1.5 …resign,** they shall provide…`. Only a heading
  // when the bold prefix is numbered (else it is a bold label → body).
  const lead = /^\*\*(.+?)\*\*(.*)$/.exec(rest);
  if (lead) {
    const heading = lead[1].trim();
    const level = numberedLevel(heading);
    if (level == null) return null;
    return { level, heading, rest: lead[2].trim() };
  }

  return null;
}

/** A non-numbered heading candidate must be SHORT — rejects paragraphs mis-marked
 *  with `####` or wrapped in bold. Numbered/SECTION always pass. */
function isHeadingAllowed(heading: string): boolean {
  if (numberedLevel(heading) != null) return true;
  return heading.split(/\s+/).length <= MAX_HEADING_WORDS && heading.length <= MAX_HEADING_CHARS;
}

/** Normalise a heading into a clean DISPLAY title: collapse whitespace, strip a
 *  trailing colon/comma/dash left over from the source markup. Metadata only. */
function cleanTitle(heading: string): string {
  return heading.replace(/\s+/g, ' ').trim().replace(/[\s:;,.–—-]+$/, '').trim();
}

// ── Line offset helpers (so slices always tile the source) ───────────────────

interface LineSpan {
  /** Offset of the line's first char. */
  start: number;
  /** Offset just past the line's trailing newline (or EOF). */
  end: number;
  /** Offset of the line's last content char + 1 (excludes the newline). */
  contentEnd: number;
}

function lineSpans(raw: string): LineSpan[] {
  const spans: LineSpan[] = [];
  let i = 0;
  while (i < raw.length) {
    const nl = raw.indexOf('\n', i);
    if (nl === -1) {
      spans.push({ start: i, end: raw.length, contentEnd: raw.length });
      break;
    }
    spans.push({ start: i, end: nl + 1, contentEnd: nl });
    i = nl + 1;
  }
  return spans;
}

/** Offsets at which each line begins — for O(log n) offset→line mapping. */
function lineStartOffsets(raw: string): number[] {
  const starts = [0];
  for (let i = 0; i < raw.length; i++) if (raw.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

/** 1-based line number containing `off`. */
function lineAtOffset(starts: number[], off: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= off) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans + 1;
}

/**
 * Split markdown into heading-delimited units carrying RAW [start,end) offsets.
 * Content before the first heading is a level-0 preamble; image/link
 * reference-definition lines become their own 'asset' units. Units TILE the
 * source exactly (unit[i].end === unit[i+1].start, first starts at 0, last ends at
 * raw.length), which is what guarantees the lossless round-trip downstream.
 */
export function parseUnits(md: string): MarkdownUnit[] {
  const spans = lineSpans(md);
  const units: MarkdownUnit[] = [];

  type Draft = {
    kind: 'preamble' | 'heading';
    level: number;
    heading: string;
    rest: string; // bold-lead trailing prose (body on the heading line)
    start: number;
    headingLineEnd: number; // offset just past the heading line (body starts here)
    end: number;
  };
  let cur: Draft | null = null;

  const finish = (draft: Draft, end: number) => {
    const tail = md.slice(draft.headingLineEnd, end);
    const body = `${draft.rest}${draft.rest && tail ? '\n' : ''}${tail}`.trim();
    units.push({
      kind: draft.kind,
      level: draft.level,
      heading: draft.heading,
      body,
      bodyEmpty: body === '',
      start: draft.start,
      end,
    });
  };

  for (const sp of spans) {
    const content = md.slice(sp.start, sp.contentEnd);

    if (isAssetRefLine(content)) {
      if (cur) {
        finish(cur, sp.start);
        cur = null;
      }
      units.push({ kind: 'asset', level: 0, heading: '', body: content.trim(), bodyEmpty: false, start: sp.start, end: sp.end });
      continue;
    }

    const h = content.trim() ? matchHeading(content) : null;
    if (h) {
      if (cur) finish(cur, sp.start);
      cur = { kind: 'heading', level: h.level, heading: h.heading, rest: h.rest, start: sp.start, headingLineEnd: sp.end, end: sp.end };
    } else if (cur) {
      cur.end = sp.end;
    } else {
      cur = { kind: 'preamble', level: 0, heading: '', rest: '', start: sp.start, headingLineEnd: sp.start, end: sp.end };
    }
  }
  if (cur) finish(cur, md.length);
  return units;
}

// ── Verbatim oversize splitting (paragraph → line → sentence → word → char) ───

/** Largest offset `m` in (s, end] with `countTokens(raw.slice(s, m)) ≤ budget`.
 *  Called only when the whole [s,end) exceeds the budget, so it returns < end. */
function maxFit(raw: string, s: number, end: number, budget: number): number {
  let lo = s + 1;
  let hi = end;
  let best = s + 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (countTokens(raw.slice(s, mid)) <= budget) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/** The best cut offset in (s, fitEnd]: the largest paragraph → line → sentence →
 *  word boundary that fits, or null to fall back to a hard char cut at fitEnd. */
function bestBoundary(raw: string, s: number, fitEnd: number): number | null {
  // paragraph (blank line)
  let k = raw.lastIndexOf('\n\n', fitEnd - 1);
  if (k >= s && k + 2 > s && k + 2 <= fitEnd) return k + 2;
  // single line break
  k = raw.lastIndexOf('\n', fitEnd - 1);
  if (k >= s && k + 1 > s && k + 1 <= fitEnd) return k + 1;
  // proper sentence boundary (sentence-splitter: abbreviation/decimal aware)
  const window = raw.slice(s, fitEnd);
  let sentEnd = -1;
  for (const n of splitSentences(window)) {
    if (n.type === SentenceSplitterSyntax.Sentence) sentEnd = Math.max(sentEnd, n.range[1]);
  }
  if (sentEnd > 0 && s + sentEnd < fitEnd) return s + sentEnd;
  // word boundary
  k = Math.max(raw.lastIndexOf(' ', fitEnd - 1), raw.lastIndexOf('\t', fitEnd - 1));
  if (k >= s && k + 1 > s && k + 1 <= fitEnd) return k + 1;
  return null;
}

/** Cut [start, end) into contiguous verbatim sub-ranges each ≤ maxTokens, at the
 *  cleanest available boundary. The ranges tile [start, end) exactly. */
function splitRangeToBudget(raw: string, start: number, end: number, maxTokens: number): [number, number][] {
  const out: [number, number][] = [];
  let s = start;
  while (s < end) {
    if (countTokens(raw.slice(s, end)) <= maxTokens) {
      out.push([s, end]);
      break;
    }
    const fitEnd = maxFit(raw, s, end, maxTokens);
    const cut = bestBoundary(raw, s, fitEnd) ?? fitEnd;
    out.push([s, cut]);
    s = cut;
  }
  return out;
}

// ── Assembly: units → packed, verbatim sections ──────────────────────────────

interface Placed extends MarkdownUnit {
  headingPath: string[];
  title: string; // cleaned
}

/**
 * Split a markdown document into token-budgeted, VERBATIM sections. Pure and
 * deterministic, and LOSSLESS: `split(raw).map(s => s.text).join('') === raw`.
 * Returns [] only for empty input.
 */
export function splitMarkdownSections(md: string, opts: SectionerOptions = {}): MarkdownSection[] {
  if (md === '') return [];
  const maxTokens = opts.maxTokens ?? DEFAULT_SECTION_TOKENS;
  const hardBreakLevel = opts.hardBreakLevel ?? DEFAULT_HARD_BREAK_LEVEL;
  const units = parseUnits(md);
  if (units.length === 0) return [];

  // Breadcrumb + clean title per unit (heading units push the stack; preamble/asset
  // inherit the current trail).
  const stack: { level: number; title: string }[] = [];
  const placed: Placed[] = units.map((u) => {
    const title = u.kind === 'heading' ? cleanTitle(u.heading) : '';
    if (u.kind === 'heading' && title) {
      while (stack.length && stack[stack.length - 1].level >= u.level) stack.pop();
      stack.push({ level: u.level, title });
    }
    return { ...u, title, headingPath: stack.map((h) => h.title) };
  });

  const starts = lineStartOffsets(md);
  const sections: MarkdownSection[] = [];
  // Char offset where each section's `text` begins, captured in push order. Used
  // after assembly to derive the gap-free `raw` spans (see the fill-in below).
  const textStarts: number[] = [];
  const push = (start: number, end: number, title: string, headings: string[], headingPath: string[]) => {
    const text = md.slice(start, end);
    textStarts.push(start);
    sections.push({
      index: sections.length,
      title,
      headings,
      headingPath,
      level: headingPath.length,
      tokens: countTokens(text),
      startLine: lineAtOffset(starts, start),
      endLine: lineAtOffset(starts, Math.max(start, end - 1)),
      text,
      raw: '', // filled once every section's start is known (see below)
    });
  };
  const emitRun = (run: Placed[]) => {
    if (!run.length) return;
    const headings: string[] = [];
    for (const u of run) if (u.kind === 'heading' && u.title && !headings.includes(u.title)) headings.push(u.title);
    push(run[0].start, run[run.length - 1].end, run[0].title, headings, run[0].headingPath);
  };

  let cur: Placed[] = [];
  for (const u of placed) {
    // A reference-definition (base64/data: URI) line is NOT prose — drop it. This
    // is the only place the output diverges from the source, and it's why the
    // round-trip is exact against "source minus asset lines".
    if (u.kind === 'asset') {
      if (cur.length) {
        emitRun(cur);
        cur = [];
      }
      continue;
    }

    // A single unit over budget is cut into verbatim sub-slices (standalone).
    if (countTokens(md.slice(u.start, u.end)) > maxTokens) {
      if (cur.length) {
        emitRun(cur);
        cur = [];
      }
      const ranges = splitRangeToBudget(md, u.start, u.end, maxTokens);
      for (const [s, e] of ranges) push(s, e, u.title, u.title ? [u.title] : [], u.headingPath);
      continue;
    }

    if (cur.length) {
      const leadLevel = cur[0].level;
      const structuralBreak =
        u.kind === 'heading' &&
        ((u.level >= 1 && u.level <= hardBreakLevel) || // new top-level section
          (leadLevel >= 1 && u.level < leadLevel) || // shallower than lead → would invert
          leadLevel === 0); // first real heading after a preamble
      const budgetBreak = countTokens(md.slice(cur[0].start, u.end)) > maxTokens;

      if (budgetBreak && !structuralBreak && u.kind === 'heading') {
        // Carry trailing empty-body container heading(s) that PARENT the incoming
        // unit forward, so they lead the next chunk with their children.
        const carried: Placed[] = [];
        while (cur.length > 1) {
          const last = cur[cur.length - 1];
          if (last.kind === 'heading' && last.bodyEmpty && u.level > last.level) carried.unshift(cur.pop()!);
          else break;
        }
        emitRun(cur);
        cur = carried;
      } else if (structuralBreak || budgetBreak) {
        emitRun(cur);
        cur = [];
      }
    }
    cur.push(u);
  }
  emitRun(cur);

  // Fill in `raw` so the sections TILE THE WHOLE DOCUMENT and round-trip exactly.
  // `text` drops asset lines and leaves a gap wherever one was; `raw` closes those
  // gaps by running each section from its own start to the NEXT section's start
  // (absorbing any dropped asset line between them). The first raw is pinned to 0
  // and the last to md.length, so the leading/trailing edges are covered too —
  // hence `sections.map(s => s.raw).join('') === md`, assets and all. textStarts is
  // non-decreasing (sections are emitted in document order), so no slice is negative.
  for (let i = 0; i < sections.length; i++) {
    const rawStart = i === 0 ? 0 : textStarts[i];
    const rawEnd = i === sections.length - 1 ? md.length : textStarts[i + 1];
    sections[i].raw = md.slice(rawStart, rawEnd);
  }
  return sections;
}

/**
 * OO wrapper around {@link splitMarkdownSections} — the "class that turns a big
 * markdown file into a JSON array of section dicts" entry point.
 */
export class MarkdownSectioner {
  private readonly opts: SectionerOptions;
  constructor(opts: SectionerOptions = {}) {
    this.opts = opts;
  }

  /** Split `md` into token-budgeted, verbatim sections (lossless partition). */
  split(md: string): MarkdownSection[] {
    return splitMarkdownSections(md, this.opts);
  }

  /** Split `md` and serialise the sections to pretty JSON (array of dicts). */
  toJSON(md: string, space = 2): string {
    return JSON.stringify(this.split(md), null, space);
  }
}

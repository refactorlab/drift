// THE DESIGN CHECK — the ruleset in slideDesignSystem, applied to a real deck.
//
// WHY THIS EXISTS SEPARATELY FROM THE RENDERER: a renderer that composes through
// the design system cannot break §1–§4 — the geometry is derived, so there is no
// number to get wrong. What it CANNOT guarantee is the half of the ruleset that
// depends on what the author wrote: a fourteen-word title is not a layout bug the
// renderer can fix, it is a sentence that has to get shorter, and the only useful
// place to say so is in the editor, next to the words, while they are being
// written.
//
// So this module answers two different questions with one vocabulary:
//
//   auditSlide  — "is this TEXT within the limits the design can hold?" Pure,
//                 instant, no canvas: what the editor's Design panel lists as you
//                 type, and what the writing prompt's caps are checked against.
//
//   auditRender — "does what was actually PAINTED stay inside the frame and clear
//                 of itself?" Runs a frame into a recording surface and measures
//                 the boxes. This is the backstop for §5's two absolutes (no
//                 margin breach, no collision), and the only check that can catch
//                 a layout regression, because it reads pixels rather than intent.
//
// The renderer is deliberately NOT imported. auditRender takes a draw callback,
// so this module has no opinion about which renderer it is auditing, cannot break
// when that renderer's signature changes, and is testable with a two-line fake.

import {
  AVG_CHAR_EM,
  BODY_MAX_LINES,
  CANVAS,
  CPL,
  SAFE,
  TITLE_MAX_LINES,
  TITLE_MAX_WORDS,
  type Box,
  type ContentCaps,
  balancedWrap,
  composeFrame,
  contains,
  contentCaps,
  fontSizeOf,
  hasWidow,
  intersects,
  overflow,
  wordCount,
  wrap,
} from './slideDesignSystem';

// ── Findings ─────────────────────────────────────────────────────────────────

export type DesignRule =
  /** §2 — L1 is 8–10 words. */
  | 'title-words'
  /** §2 — the title will not fit its two lines. */
  | 'title-length'
  /** §2 — the subtitle overruns its block. */
  | 'subtitle-length'
  /** §2 — the subhead overruns the two lines its tier is allowed. */
  | 'subhead-length'
  /** §3 — a point runs past the lines a point is allowed. */
  | 'body-length'
  /** §3 — a line would exceed the 60–75 character band. */
  | 'line-length'
  /** §5 — a lone word would hang on the last line. */
  | 'widow'
  /** §1 — something painted outside the safe zone. */
  | 'safe-margin'
  /** §5 — two blocks of text share pixels. */
  | 'collision';

export type Severity = 'error' | 'warning';

export interface DesignFinding {
  rule: DesignRule;
  severity: Severity;
  /** Index in the deck, or -1 when the caller audited a slide in isolation. */
  slideIndex: number;
  field: 'title' | 'headline' | 'subhead' | 'bullet' | 'slide';
  /** Which point, when `field` is 'bullet'. */
  bulletIndex?: number;
  /** One line, written to be read in a panel beside the slide. */
  message: string;
  /** What to do about it. Present whenever there is a specific remedy. */
  fix?: string;
  /** The offending text, for a jump-to affordance. */
  text?: string;
  /** Pixels past the frame, for a margin breach. */
  overflowPx?: number;
}

/** What the editor's header needs: one number, and which rules bit. */
export interface DesignSummary {
  errors: number;
  warnings: number;
  /** Slide indexes with at least one finding, in deck order. */
  slides: number[];
  byRule: Partial<Record<DesignRule, number>>;
}

export function summarize(findings: DesignFinding[]): DesignSummary {
  const byRule: Partial<Record<DesignRule, number>> = {};
  const slides = new Set<number>();
  let errors = 0;
  let warnings = 0;
  for (const f of findings) {
    byRule[f.rule] = (byRule[f.rule] ?? 0) + 1;
    if (f.slideIndex >= 0) slides.add(f.slideIndex);
    if (f.severity === 'error') errors++;
    else warnings++;
  }
  return { errors, warnings, slides: [...slides].sort((a, b) => a - b), byRule };
}

// ── Text audit ───────────────────────────────────────────────────────────────

/** The slide fields this module reads. Structurally satisfied by presentation's
 *  `Slide`, so callers pass one straight through — but declared narrowly, so the
 *  audit stays usable on a half-written slide in an editor field. */
export interface AuditableSlide {
  title?: string;
  headline?: string;
  subhead?: string;
  bullets?: string[];
}

export interface AuditOptions {
  /** Caps to check against. Defaults to those derived from the composed frame. */
  caps?: ContentCaps;
  /** The body container's width, for widow/line-length checks. Defaults to the
   *  composed frame's body column. */
  bodyWidth?: number;
  /** Body font size, for the same. */
  bodyFont?: number;
  /** Real text metrics. Without it the 0.52em mean is used, which is close
   *  enough to flag the cases worth flagging and never off by a whole line. */
  measure?: (s: string) => number;
}

function resolve(opts: AuditOptions = {}) {
  const frame = composeFrame({ measure: opts.measure });
  return {
    caps: opts.caps ?? contentCaps(frame, opts.measure),
    bodyWidth: opts.bodyWidth ?? frame.body.w,
    bodyFont: opts.bodyFont ?? frame.scale.l3,
    measure: opts.measure ?? ((s: string) => s.length * AVG_CHAR_EM * (opts.bodyFont ?? frame.scale.l3)),
  };
}

/**
 * Check one slide's TEXT against the ruleset.
 *
 * Severity is not decoration. An `error` is content the design provably cannot
 * hold — it will elide, overflow its lines, or force the type down a size. A
 * `warning` is content that fits but reads badly (the widow, the point that runs
 * to the full three lines). Sorting on severity is what keeps the Design panel
 * from crying wolf on a deck that is basically fine.
 */
export function auditSlide(slide: AuditableSlide, slideIndex = -1, opts: AuditOptions = {}): DesignFinding[] {
  const { caps, bodyWidth, measure } = resolve(opts);
  const out: DesignFinding[] = [];
  const title = (slide.title ?? '').trim();
  const headline = (slide.headline ?? '').trim();
  const subhead = (slide.subhead ?? '').trim();
  const bullets = (slide.bullets ?? []).map((b) => b.trim());

  if (title) {
    const words = wordCount(title);
    if (words > caps.titleWords) {
      out.push({
        rule: 'title-words',
        severity: 'error',
        slideIndex,
        field: 'title',
        text: title,
        message: `Title runs ${words} words — the limit is ${caps.titleWords}.`,
        fix: `Cut to ${caps.titleWords} words; it must hold in ${TITLE_MAX_LINES} lines.`,
      });
    }
    if (title.length > caps.titleChars) {
      out.push({
        rule: 'title-length',
        severity: 'error',
        slideIndex,
        field: 'title',
        text: title,
        message: `Title is ${title.length} characters — ${caps.titleChars} is all two lines hold.`,
        fix: 'Shorten it, or the renderer will elide the end.',
      });
    }
  }

  if (headline && headline.length > caps.subtitleChars) {
    out.push({
      rule: 'subtitle-length',
      severity: 'error',
      slideIndex,
      field: 'headline',
      text: headline,
      message: `Headline is ${headline.length} characters — the subtitle block holds ${caps.subtitleChars}.`,
      fix: 'One sentence. Move the rest into a point.',
    });
  }

  // The subhead is checked separately from the headline and against a tighter cap,
  // because the two tiers are bounded by different things. The headline REFLOWS into
  // the header's share of the frame (the layout can widen for it — see
  // slideRender.planHeader), whereas every pixel the subhead takes is a pixel the
  // points lose, so its length is genuinely the author's to keep short.
  if (subhead && subhead.length > caps.subheadChars) {
    out.push({
      rule: 'subhead-length',
      severity: 'warning',
      slideIndex,
      field: 'subhead',
      text: subhead,
      message: `Subhead is ${subhead.length} characters — its two lines hold ${caps.subheadChars}.`,
      fix: 'One short line of context, or leave it empty and let the headline carry it.',
    });
  }

  bullets.forEach((bullet, i) => {
    if (!bullet) return;
    const lines = wrap(bullet, bodyWidth, measure);

    if (bullet.length > caps.bodyChars) {
      out.push({
        rule: 'body-length',
        severity: lines.length > caps.bodyLines ? 'error' : 'warning',
        slideIndex,
        field: 'bullet',
        bulletIndex: i,
        text: bullet,
        message: `Point ${i + 1} is ${bullet.length} characters — a point holds ${caps.bodyChars} in ${caps.bodyLines} lines.`,
        fix: 'Split it into two points, or cut the qualifier.',
      });
    }

    // The line-length rule is about the CONTAINER, not the sentence: it fires on
    // the lines as they will actually be SET. A long point in a properly capped
    // column wraps to compliant lines and is silent here (body-length already
    // covers it); the same point in a column laid out to the full stage width
    // sets one 90-character line, and that is the violation.
    const longest = Math.max(...lines.map((l) => l.length), 0);
    if (longest > CPL.max) {
      out.push({
        rule: 'line-length',
        severity: 'warning',
        slideIndex,
        field: 'bullet',
        bulletIndex: i,
        text: bullet,
        message: `Point ${i + 1} sets ${longest} characters on a line — past the ${CPL.min}–${CPL.max} readable band.`,
        fix: 'Narrow the column or shorten the sentence.',
      });
    }

    if (lines.length > 1 && lines.length <= BODY_MAX_LINES && hasWidow(lines)) {
      // Only report what the renderer cannot fix on its own: balancedWrap pulls
      // a word down first, so a widow is a finding ONLY when even that fails.
      const balanced = balancedWrap(bullet, bodyWidth, measure, caps.bodyLines);
      if (hasWidow(balanced.lines)) {
        out.push({
          rule: 'widow',
          severity: 'warning',
          slideIndex,
          field: 'bullet',
          bulletIndex: i,
          text: bullet,
          message: `Point ${i + 1} strands "${balanced.lines[balanced.lines.length - 1]}" alone on its last line.`,
          fix: 'Rephrase — no reflow can fix this one.',
        });
      }
    }
  });

  return out;
}

export function auditDeck(slides: AuditableSlide[], opts: AuditOptions = {}): DesignFinding[] {
  return slides.flatMap((s, i) => auditSlide(s, i, opts));
}

// ── Suggested fixes ──────────────────────────────────────────────────────────

/** Words a title can lose without losing its meaning. Deliberately short: this
 *  runs on the user's words, and a "fix" that rewrites their sentence is worse
 *  than the violation it cures. */
const TITLE_FILLER = new Set(['a', 'an', 'the', 'that', 'which', 'just', 'really', 'very', 'some', 'our', 'your']);

/**
 * A shorter title that still says the same thing — the editor's one-click fix.
 *
 * Two passes, both conservative and both reversible by undo: drop leading filler
 * words, then trim whole words off the end until the caps are met. It never
 * paraphrases and never adds an ellipsis: a title is a label, and "Migrating The
 * Renderer To A Der…" is not a shorter label, it is a broken one.
 *
 * Returns the input unchanged when it is already compliant, so a caller can use
 * identity to decide whether to offer the fix at all.
 */
export function suggestTitle(title: string, caps: ContentCaps = contentCaps()): string {
  const collapsed = title.trim().replace(/\s+/g, ' ');
  const ok = (t: string) => wordCount(t) <= caps.titleWords && t.length <= caps.titleChars;
  if (ok(collapsed)) return collapsed;

  let words = collapsed.split(' ');
  // Filler first, and only where it is not the first word of the sentence doing
  // real work ("The Renderer" → "Renderer" is fine; a one-word title is not).
  const stripped = words.filter((w, i) => !(i > 0 && TITLE_FILLER.has(w.toLowerCase().replace(/[^a-z]/g, ''))));
  if (stripped.length >= 2) words = stripped;
  if (ok(words.join(' '))) return words.join(' ');

  while (words.length > 2 && !ok(words.join(' '))) words.pop();
  return words.join(' ');
}

/** Every fix the audit can apply on its own, as a patch the editor can preview.
 *  Only the title is auto-fixable — a long point has to be SPLIT, and where to
 *  split it is a judgement about meaning, not about pixels. */
export interface DesignPatch {
  title?: string;
}

export function suggestFixes(slide: AuditableSlide, opts: AuditOptions = {}): DesignPatch {
  const { caps } = resolve(opts);
  const patch: DesignPatch = {};
  const title = (slide.title ?? '').trim();
  if (title) {
    const next = suggestTitle(title, caps);
    if (next !== title) patch.title = next;
  }
  return patch;
}

// ── Geometry audit ───────────────────────────────────────────────────────────

/** One run of text as it was actually painted. */
export interface DrawnText extends Box {
  text: string;
  fontPx: number;
}

/** The subset of a 2D context a slide renderer touches. Structural on purpose:
 *  a real `CanvasRenderingContext2D` satisfies it, so the recorder can stand in
 *  for one without either side importing the other. */
type RecordingSurface = Record<string, unknown>;

const noop = () => {};

/** Pixel size out of a CSS font shorthand ("700 58px Inter, sans-serif"). The
 *  implementation lives with the line-length rule that needs it; this is the
 *  name the audit and its tests have always used. */
export const fontPx = fontSizeOf;

/** A 2D affine transform, in canvas's own [a b c d e f] order. */
type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** m ∘ n — apply `n` in `m`'s coordinate space, the same order canvas composes
 *  `translate`/`scale`/`rotate` onto the current transform. */
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** The axis-aligned box a transformed rectangle occupies. Corners rather than
 *  scale factors, so a rotated run is bounded correctly rather than by its
 *  unrotated width — the only form §1 can be checked in. */
function transformBox(m: Matrix, b: Box): Box {
  const corners: [number, number][] = [
    apply(m, b.x, b.y),
    apply(m, b.x + b.w, b.y),
    apply(m, b.x, b.y + b.h),
    apply(m, b.x + b.w, b.y + b.h),
  ];
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/**
 * A drawing surface that paints nothing and remembers every run of text.
 *
 * Text is recorded as a BOX, not a point, because that is the only form §1 and
 * §5 can be checked in: the box honours the run's alignment (a centred run
 * extends both ways from its x) and its baseline (alphabetic text rises ~0.75em
 * above y and descends ~0.25em below).
 *
 * IT ALSO KEEPS STATE, and that part is not optional. The first version left
 * `save`/`restore`/`translate`/`scale` as no-ops, on the theory that a settled
 * frame has an identity transform anyway. It does — but the state STACK is what
 * makes `ctx.save(); ctx.textAlign = 'center'; …; ctx.restore()` end where it
 * started, and without it every draw after a centred badge was measured as
 * centred. That reported process-flow's cards as 126px outside the frame when
 * they were never outside it at all: an audit that invents breaches is worse
 * than no audit, because it sends someone to "fix" working layout code.
 *
 * So the surface tracks what actually moves a glyph: the font, the two text
 * alignments, and the full transform matrix — pushed and popped like the real
 * thing. Entrance transforms are then honoured too, which means a frame can be
 * audited MID-animation rather than only at rest.
 *
 * `measure` defaults to the 0.52em mean; pass a real measurer (an offscreen
 * canvas's `measureText`, keyed by the font string) for exact metrics.
 */
export function recordingSurface(opts: { measure?: (text: string, font: string) => number } = {}): {
  surface: RecordingSurface;
  draws: DrawnText[];
} {
  const draws: DrawnText[] = [];
  const measure = opts.measure ?? ((text: string, font: string) => text.length * fontPx(font) * AVG_CHAR_EM);
  let font = '16px sans-serif';
  let textAlign = 'left';
  let textBaseline = 'alphabetic';
  let matrix: Matrix = [...IDENTITY] as Matrix;
  const stack: { font: string; textAlign: string; textBaseline: string; matrix: Matrix }[] = [];

  const surface: RecordingSurface = {
    canvas: { width: CANVAS.width, height: CANVAS.height },
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get textAlign() {
      return textAlign;
    },
    set textAlign(v: string) {
      textAlign = v;
    },
    get textBaseline() {
      return textBaseline;
    },
    set textBaseline(v: string) {
      textBaseline = v;
    },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: 'none',
    measureText: (s: string) => ({ width: measure(String(s), font) }),
    fillText: (text: string, x: number, y: number) => {
      const s = String(text);
      if (!s.trim()) return;
      const px = fontPx(font);
      const w = measure(s, font);
      const left = textAlign === 'center' ? x - w / 2 : textAlign === 'right' || textAlign === 'end' ? x - w : x;
      const top =
        textBaseline === 'middle'
          ? y - px * 0.5
          : textBaseline === 'top' || textBaseline === 'hanging'
            ? y
            : y - px * 0.75;
      const box = transformBox(matrix, { x: left, y: top, w, h: px });
      // The recorded size is the PAINTED size: a run inside a 0.9 scale is 0.9
      // as tall, and reporting its unscaled font size would misjudge every
      // collision it is part of.
      draws.push({ text: s, ...box, fontPx: px * Math.hypot(matrix[1], matrix[3]) });
    },
    strokeText: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createConicGradient: () => ({ addColorStop: noop }),
    createPattern: () => null,
    drawImage: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    fill: noop,
    stroke: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    save: () => {
      stack.push({ font, textAlign, textBaseline, matrix: [...matrix] as Matrix });
    },
    restore: () => {
      const prev = stack.pop();
      if (!prev) return; // an unbalanced restore is a no-op on a real context too
      font = prev.font;
      textAlign = prev.textAlign;
      textBaseline = prev.textBaseline;
      matrix = prev.matrix;
    },
    translate: (x: number, y: number) => {
      matrix = multiply(matrix, [1, 0, 0, 1, x, y]);
    },
    scale: (x: number, y: number) => {
      matrix = multiply(matrix, [x, 0, 0, y, 0, 0]);
    },
    rotate: (angle: number) => {
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      matrix = multiply(matrix, [c, s, -s, c, 0, 0]);
    },
    transform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      matrix = multiply(matrix, [a, b, c, d, e, f]);
    },
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      matrix = [a, b, c, d, e, f];
    },
    resetTransform: () => {
      matrix = [...IDENTITY] as Matrix;
    },
    setLineDash: noop,
    getLineDash: () => [],
  };

  return { surface, draws };
}

/** Runs of at least this many non-space characters are TEXT. Below it a draw is
 *  a decorative glyph — a bullet dot, a step number, a quote mark, an arrow —
 *  which sits beside text deliberately and would make every layout look guilty. */
const TEXT_MIN_CHARS = 3;

export function isBodyText(d: DrawnText): boolean {
  return d.text.replace(/\s/g, '').length >= TEXT_MIN_CHARS;
}

/**
 * Check painted text against §1 (safe margins) and §5 (no collisions).
 *
 * Both checks carry a tolerance, and both tolerances are load-bearing. Glyph
 * metrics are approximate — a real breach is tens of pixels, not one — so a
 * tight bound would report the ascender of every capital letter. And two runs
 * that merely touch are adjacent, not overlapping; a line of body copy sits one
 * line-height below its neighbour and shares an edge by design.
 */
export function auditGeometry(
  draws: DrawnText[],
  opts: { safe?: Box; slideIndex?: number; tolerance?: number } = {},
): DesignFinding[] {
  const safe = opts.safe ?? SAFE;
  const slideIndex = opts.slideIndex ?? -1;
  const tol = opts.tolerance ?? 2;
  const out: DesignFinding[] = [];
  const text = draws.filter(isBodyText);

  for (const d of text) {
    if (contains(safe, d, tol)) continue;
    const o = overflow(safe, d);
    const worst = Math.max(o.left, o.right, o.top, o.bottom);
    const side = o.left === worst ? 'left' : o.right === worst ? 'right' : o.top === worst ? 'top' : 'bottom';
    out.push({
      rule: 'safe-margin',
      severity: 'error',
      slideIndex,
      field: 'slide',
      text: d.text,
      overflowPx: Math.round(worst),
      message: `"${clip(d.text)}" breaks the ${side} safe margin by ${Math.round(worst)}px.`,
      fix: 'Compose inside the 8% frame — nothing may cross it.',
    });
  }

  for (let i = 0; i < text.length; i++) {
    for (let j = i + 1; j < text.length; j++) {
      if (!intersects(text[i], text[j], tol)) continue;
      out.push({
        rule: 'collision',
        severity: 'error',
        slideIndex,
        field: 'slide',
        text: text[i].text,
        message: `"${clip(text[i].text)}" overlaps "${clip(text[j].text)}".`,
        fix: 'Text boxes must never share pixels — measure before placing.',
      });
    }
  }

  return out;
}

function clip(s: string, n = 32): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/**
 * Render one frame into a recording surface and audit what it painted.
 *
 * `draw` is a callback rather than a renderer import so this module never
 * depends on slideRender — the editor passes
 * `(surface) => renderFrame(surface as CanvasRenderingContext2D, [slide], t, assets)`
 * and a test passes a two-line fake.
 */
export function auditRender(
  draw: (surface: RecordingSurface) => void,
  opts: { safe?: Box; slideIndex?: number; tolerance?: number; measure?: (text: string, font: string) => number } = {},
): { findings: DesignFinding[]; draws: DrawnText[] } {
  const { surface, draws } = recordingSurface({ measure: opts.measure });
  draw(surface);
  return { findings: auditGeometry(draws, opts), draws };
}

/** Both halves at once — what the editor's Design panel shows for one slide. */
export function auditSlideFull(
  slide: AuditableSlide,
  draw: ((surface: RecordingSurface) => void) | null,
  slideIndex = -1,
  opts: AuditOptions & { safe?: Box; tolerance?: number } = {},
): DesignFinding[] {
  const text = auditSlide(slide, slideIndex, opts);
  if (!draw) return text;
  const { findings } = auditRender(draw, { safe: opts.safe, slideIndex, tolerance: opts.tolerance });
  // Geometry first: a breach of the frame is the loudest thing on the slide.
  return [...findings, ...text];
}

/** Rule → the ruleset section it enforces, for the panel's grouping. */
export const RULE_SECTION: Record<DesignRule, string> = {
  'safe-margin': '§1 Canvas & safety margins',
  'title-words': '§2 Typographic hierarchy',
  'title-length': '§2 Typographic hierarchy',
  'subtitle-length': '§2 Typographic hierarchy',
  'subhead-length': '§2 Typographic hierarchy',
  'body-length': '§3 Spatial rules',
  'line-length': '§3 Spatial rules',
  widow: '§5 Layout execution',
  collision: '§5 Layout execution',
};

/** The limits, phrased for a human — the panel's "what are the rules?" text. */
export function ruleBook(caps: ContentCaps = contentCaps()): string[] {
  return [
    `8% safe margin on all four sides — the inner 84% is all a slide may use.`,
    `Title: ${TITLE_MAX_WORDS} words max, ${caps.titleChars} characters, ${TITLE_MAX_LINES} lines.`,
    `Headline: one sentence, ${caps.subtitleChars} characters.`,
    `Subhead: one short line of context, ${caps.subheadChars} characters — or empty.`,
    `Points: ${caps.bodyChars} characters, ${caps.bodyLines} lines, ${CPL.min}–${CPL.max} characters per line.`,
    `No text may overlap other text, and no point may end on a lone word.`,
  ];
}

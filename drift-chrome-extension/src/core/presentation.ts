// Markdown section → SLIDE. The content half of the presentation pipeline.
//
// SEPARATION OF CONCERNS (the one rule this module enforces): the brain writes
// CONTENT — a title, a headline, bullets, and icon KEYWORDS — and nothing else.
// It never picks colours, fonts, logos, or effects. Those live in the DeckTheme
// and are the user's to choose, per-deck and per-slide. If the model emitted hex
// values (as naive "generate a slide JSON" prompts do) it would silently fight
// the theme pickers and every deck would look like the prompt's example. Layout
// is the one visual the model may SUGGEST, because it is a function of content
// shape (a 3-step process vs a 2-way comparison) — and the user can still pin it.
//
// EVERY slide has a deterministic fallback (`deterministicSlide`) derived from
// the section alone. That path is not a sad degraded mode — it is:
//   • what runs when the user turns the brain off (fast, offline, free),
//   • what runs when the model is unavailable or the JSON won't parse,
//   • what makes this module unit-testable without a WebGPU model.
// So the deck ALWAYS builds. The brain upgrades it; it is never load-bearing.
//
// Pure + framework-free (the brain is injected as a BrainRuntime) → tested in
// isolation against a fake brain (presentation.test.ts).

import type { BrainRuntime } from './brainRuntime';
import type { ChatTurn } from './chatContext';
import { estimateTokens, truncateToTokens } from './chatContext';
import type { MarkdownSection } from './markdownSections';
// Type-only (erased at compile) so the presentation ↔ slideTheme dependency stays
// a pure type cycle with no runtime edge — SlideOverrides borrows the deck's
// motion vocabulary so a per-slide value and its deck fallback share one type.
import type { LogoPosition, RevealMode, SpringConfig } from './slideTheme';
// Type-only for the same reason as slideTheme above: slideCustomLayout imports
// MAX_BULLETS and SlideLayout from here, so borrowing its spec type keeps that a
// pure compile-time cycle with no runtime edge.
import type { CustomLayoutSpec } from './slideCustomLayout';
import { GenerationGovernor, passthroughGovernor } from './generationGovernor';
// What the design can hold, derived from the composed frame rather than guessed
// — see the clipping ceilings below.
import { contentCaps, type TierAlignment, type TypeSizing } from './slideDesignSystem';

/** The visual arrangements the renderer knows how to draw. */
export const SLIDE_LAYOUTS = [
  'minimal-hero',
  'split-columns',
  'data-focus',
  'feature-grid',
  'process-flow',
  'comparison',
  // Added later. Each earns its place by covering a content SHAPE the six above
  // handled badly, not by being a variation on one of them — a layout that is
  // just "feature-grid but centred" gives the picker more to scroll and the
  // brain more ways to be wrong.
  'quote',        // a pull-quote or principle that should be read, not skimmed
  'big-stat',     // one number that IS the point
  'timeline',     // dated/ordered events, where the SPACING carries meaning
  'section-break',// a divider announcing the next part of the document
  // A second wave, added so each SHAPE has more than one way to be drawn —
  // without alternatives, "vary the layout" has nowhere to go (see
  // SHAPE_LAYOUTS and diversifyLayouts).
  'bullet-list',  // the plain vertical list — the workhorse the set was missing
  'icon-row',     // pictograms across, captions under: parallel items, less text
  'stat-trio',    // three figures side by side, for a metrics roundup
  'spotlight',    // one sentence given the whole stage
] as const;
export type SlideLayout = (typeof SLIDE_LAYOUTS)[number];

/**
 * The user-composed arrangement — a fifteenth layout that is not a preset.
 *
 * DELIBERATELY OUTSIDE {@link SLIDE_LAYOUTS}, and that is the whole design of it.
 * `SLIDE_LAYOUTS` is the writer's and the deck's vocabulary: every entry has a
 * content SHAPE it expresses ({@link LAYOUT_SHAPE}), sits in a pool the variety
 * pass draws from ({@link SHAPE_LAYOUTS}), and can be chosen for a slide the user
 * has never looked at. A custom arrangement fits none of that — it belongs to ONE
 * slide (or one deck) because a person built it there, it expresses whatever shape
 * they had in mind, and nothing should ever assign it automatically. Putting it in
 * the list would mean the diversifier could move a slide onto somebody's bespoke
 * arrangement to break up a run, which is the opposite of what it is for.
 *
 * So it is a RENDER target only: reachable through a pinned layout (a slide
 * override, or the deck's `layoutMode`), never through the writer.
 */
export const CUSTOM_LAYOUT = 'custom';

/** A layout the renderer can draw: any preset, or the user-composed one. This is
 *  the type of every PINNED layout (slide override, deck `layoutMode`) — as
 *  opposed to `SlideLayout`, which is what the writer chooses from. */
export type RenderLayout = SlideLayout | typeof CUSTOM_LAYOUT;

/**
 * The SHAPE of a section's content — what the model is asked for instead of a
 * layout name.
 *
 * THIS IS THE LOAD-BEARING IDEA OF THE LAYOUT SYSTEM, for three reasons:
 *
 *  1. PROMPT SIZE IS NOW CONSTANT. Listing 14 layout names with a hint each cost
 *     ~120 tokens and grew every time a layout was added — in a ~4k window
 *     shared with the user's document, that is the document losing space to our
 *     feature list. Nine one-word shapes cost ~25 and never grow: adding ten
 *     more layouts changes NOTHING the model reads.
 *
 *  2. IT IS A JUDGEMENT THE MODEL CAN ACTUALLY MAKE. "Is this steps or a
 *     contrast?" is a question about the text in front of it. "Which of
 *     feature-grid, bullet-list and icon-row?" is a question about our renderer,
 *     which it knows nothing about and answers by guessing.
 *
 *  3. IT CREATES THE ROOM FOR VARIETY. One shape maps to SEVERAL interchangeable
 *     layouts, so the deck can look different slide to slide without any slide
 *     being wrong — see diversifyLayouts.
 */
export const SLIDE_SHAPES = [
  'idea', // one point, stated plainly
  'contrast', // two things set against each other
  'steps', // an ordered procedure
  'items', // several parallel, unordered things
  'detail', // a claim plus its supporting explanation
  'stat', // figures, measurements, metrics
  'quote', // words worth reading verbatim
  'timeline', // events located in time
  'divider', // the start of a new part of the document
] as const;
export type SlideShape = (typeof SLIDE_SHAPES)[number];

/**
 * Shape → the layouts that can honestly express it.
 *
 * Order matters: the first entry is the safest reading of that shape, and
 * diversifyLayouts walks later entries only to break up repetition. Every list
 * must be non-empty (asserted in tests) — a shape with no layouts would render
 * as whatever the fallback happens to be, silently.
 */
export const SHAPE_LAYOUTS: Record<SlideShape, SlideLayout[]> = {
  idea: ['minimal-hero', 'spotlight'],
  contrast: ['comparison', 'split-columns'],
  steps: ['process-flow', 'timeline', 'bullet-list'],
  items: ['feature-grid', 'bullet-list', 'icon-row'],
  detail: ['split-columns', 'bullet-list', 'minimal-hero'],
  stat: ['data-focus', 'big-stat', 'stat-trio'],
  quote: ['quote', 'spotlight'],
  timeline: ['timeline', 'process-flow'],
  divider: ['section-break', 'minimal-hero'],
};

/** Layout → the shape it expresses. Lets a model that names a LAYOUT (the older
 *  prompt, a hand-authored deck, a pasted JSON) still be understood. */
export const LAYOUT_SHAPE: Record<SlideLayout, SlideShape> = {
  'minimal-hero': 'idea',
  spotlight: 'idea',
  comparison: 'contrast',
  'split-columns': 'detail',
  'process-flow': 'steps',
  'feature-grid': 'items',
  'bullet-list': 'items',
  'icon-row': 'items',
  'data-focus': 'stat',
  'big-stat': 'stat',
  'stat-trio': 'stat',
  quote: 'quote',
  timeline: 'timeline',
  'section-break': 'divider',
};

/** Entry animations. 'none' is a legitimate choice for a calm, corporate deck.
 *
 *  Grouped by family, because that is how they get picked: you decide you want a
 *  PAGE feel or a CAMERA feel first, and the specific one second. Keeping the
 *  order stable also keeps the picker's muscle memory intact when new ones land.
 */
export const TRANSITIONS = [
  // Camera — the frame itself moves.
  'fade-zoom',
  'zoom-in',
  'slide-left',
  'slide-up',
  'push-left',
  // Paper — something turns, folds or flips.
  'page-turn',
  'card-flip',
  'rotate-flip',
  'fold-down',
  // Reveal — the slide is uncovered rather than moved.
  'wipe-right',
  'iris',
  'blinds',
  'none',
] as const;
export type TransitionType = (typeof TRANSITIONS)[number];

/** Which family a transition belongs to — drives the grouped picker. */
export const TRANSITION_FAMILY: Record<TransitionType, 'camera' | 'paper' | 'reveal' | 'none'> = {
  'fade-zoom': 'camera',
  'zoom-in': 'camera',
  'slide-left': 'camera',
  'slide-up': 'camera',
  'push-left': 'camera',
  'page-turn': 'paper',
  'card-flip': 'paper',
  'rotate-flip': 'paper',
  'fold-down': 'paper',
  'wipe-right': 'reveal',
  iris: 'reveal',
  blinds: 'reveal',
  none: 'none',
};

// Human names for the two enums above. They live HERE, beside the ids, so the
// `Record<…, string>` is exhaustiveness-checked against the union — adding a
// layout without naming it is a compile error rather than a blank button.
export const LAYOUT_LABELS: Record<SlideLayout, string> = {
  'minimal-hero': 'Minimal hero',
  'split-columns': 'Split columns',
  'data-focus': 'Data focus',
  'feature-grid': 'Feature grid',
  'process-flow': 'Process flow',
  comparison: 'Comparison',
  quote: 'Pull quote',
  'big-stat': 'Big number',
  timeline: 'Timeline',
  'section-break': 'Section break',
  'bullet-list': 'Bullet list',
  'icon-row': 'Icon row',
  'stat-trio': 'Three stats',
  spotlight: 'Spotlight',
};

export const TRANSITION_LABELS: Record<TransitionType, string> = {
  'fade-zoom': 'Fade',
  'zoom-in': 'Zoom in',
  'slide-left': 'Slide in',
  'slide-up': 'Rise up',
  'push-left': 'Push',
  'page-turn': 'Page turn',
  'card-flip': 'Card flip',
  'rotate-flip': 'Flip',
  'fold-down': 'Fold down',
  'wipe-right': 'Wipe',
  iris: 'Iris',
  blinds: 'Blinds',
  none: 'None',
};

/** What the brain (or the deterministic fallback) produces for one section. */
export interface SlideContent {
  title: string;
  /** One-line framing under the title. */
  headline: string;
  /**
   * The THIRD text tier — a quieter line of context under the headline.
   *
   * WHY A THIRD SLOT. Two fields cannot express three levels, and the deck was
   * papering over that by rendering the SAME field at two different weights: a
   * headline came out large, bold and underlined on minimal-hero and small, grey
   * and muted on feature-grid. Both treatments are good; the problem was that the
   * author could not choose between them, because the choice was a property of the
   * layout rather than of the writing. Three named tiers — title, headline,
   * subhead — plus the points give the author the hierarchy directly, and every
   * layout renders all four identically (see slideRender.planHeader).
   *
   * Optional, and that is deliberate rather than incidental: every deck authored
   * before this existed has no subhead, and an absent one must render exactly as
   * it did — the header simply closes up. The writer only fills it when the
   * section genuinely has a second thing to say.
   */
  subhead?: string;
  /** 1–4 short points. */
  bullets: string[];
  /** Icon search keywords — a lead keyword plus one per bullet. Resolved to real
   *  artwork later by slideIcons; kept as plain words here so this module stays
   *  pure and offline. */
  iconKeywords: string[];
  layout: SlideLayout;
}

/** A user-placed image on a slide (pasted, dropped, or picked). Stored as a data
 *  URI so it travels with the deck through the same structured-clone save/load
 *  path the logo and background already use — no new persistence to write.
 *
 *  Geometry is a rectangle NORMALISED to the 1280×720 stage (0..1, top-left plus
 *  size), so it survives any preview scale and lands identically in the export.
 *  The pure maths (default placement, clamping, contain-fit) live in
 *  {@link ./slideImages}; the decode + drawImage live on the render path exactly
 *  like the logo. */
export interface SlideImage {
  /** Stable id — React key, selection target, and the key the decoded-bitmap
   *  map is keyed on (never the huge data URI). */
  id: string;
  /** Data URI (png/jpeg/webp/gif). A GIF animates while the deck PLAYS — the
   *  browser ticks the <img> the canvas samples — and shows a single frame in a
   *  paused preview or a still export. */
  src: string;
  /** Top-left corner, normalised 0..1 of the stage. */
  x: number;
  y: number;
  /** Box size, normalised 0..1 of the stage width/height. */
  w: number;
  h: number;
  /** Natural pixel aspect (width / height), captured at add time so resizing can
   *  stay distortion-free without re-decoding the bitmap. */
  aspect: number;
  /** Optional accessible description, surfaced in the editor's list. */
  alt?: string;
}

/** Per-slide style overrides. Undefined means "inherit the deck theme" — that
 *  distinction matters, because changing the theme must still move every slide
 *  the user hasn't explicitly pinned. */
export interface SlideOverrides {
  /** A PINNED arrangement: any preset, or {@link CUSTOM_LAYOUT} for the one this
   *  slide composes itself (see {@link customLayout}). */
  layout?: RenderLayout;
  /**
   * This slide's own composed arrangement, used when `layout` is
   * {@link CUSTOM_LAYOUT}.
   *
   * Unset means "follow the deck's" (`DeckTheme.customLayout`), which is the same
   * inherit-when-absent rule the colours and the motion follow — so a deck can
   * define one bespoke arrangement and every slide pinned to Custom uses it, until
   * a slide is given one of its own.
   *
   * Plain JSON, so it round-trips through the library's save path untouched; it is
   * re-normalised on the render path, so a stale or hand-edited spec can never
   * reach a layout function. See slideCustomLayout.
   */
  customLayout?: CustomLayoutSpec;
  transition?: TransitionType;
  background?: string;
  accent?: string;
  /** Per-slide secondary/tertiary accents that blend into the colour wash. Unset
   *  = follow the deck's palette; set = recolour this slide's wash. */
  accent2?: string;
  accent3?: string;
  /** Per-slide text colour. Falls back to the deck's foreground when unset. */
  foreground?: string;
  /** Per-slide colour effect id. Unset = follow the deck; 'none' pins "no wash". */
  colorEffectId?: string;
  /**
   * Per-slide departure from the deck's type scale.
   *
   * Replaced WHOLE rather than merged field-by-field, like `spring`: "this slide's
   * sizing" is one decision, and a half-inherited multiplier set would mean the
   * deck's global scale silently reappearing inside a slide the user had tuned.
   */
  typeSizing?: TypeSizing;
  /** Text alignment per tier for THIS slide. Absent tiers follow the deck, and
   *  absent-at-deck follows the layout — the same ladder the type scale uses. */
  tierAlign?: TierAlignment;
  /** Per-slide title ink. Unset = follow the deck. */
  titleInk?: 'foreground' | 'accent';
  /** Per-slide motion "feel" — how element entrances are timed and how the spring
   *  moves. Each falls back to the deck value when unset, so a slide follows the
   *  deck until the user pins one of these individually. */
  revealMode?: RevealMode;
  staggerFrames?: number;
  spring?: SpringConfig;

  // ── Per-slide LOGO ────────────────────────────────────────────────────────
  //
  // The logo was deck-only, and the Design modal said so ("Logo & background are
  // deck-wide"). That is right for a house mark on every slide and wrong for every
  // real deck: a title slide wants the lockup big and centred, a partner slide
  // wants the partner's mark, and a full-bleed photo slide wants none at all. One
  // deck-wide setting cannot express any of those.
  //
  // Each field falls back to the deck's, exactly like the colour and motion
  // overrides above, so a slide follows the deck until the user pins one — and
  // {@link logoHidden} is the separate "pin OFF" case, because `undefined` already
  // means "follow the deck" and so cannot also mean "no logo here".
  /** Per-slide text logo. Empty string is a real value: it pins "no text mark". */
  logoText?: string;
  /** Per-slide image logo (data URI). `null` pins "no image mark" — which, with
   *  `logoText` unset, falls back to the deck's TEXT logo, not its image. */
  logoImage?: string | null;
  logoPosition?: LogoPosition;
  logoScale?: number;
  logoCustom?: { x: number; y: number };
  /** Draw NO logo on this slide, whatever the deck says. The one thing a
   *  fall-back-when-unset override cannot otherwise express. */
  logoHidden?: boolean;
}

/** A slide before timing is known. */
export interface Slide extends SlideContent {
  /** 0-based position in the deck. */
  index: number;
  /** The section this came from (same index — kept explicit for traceability). */
  sectionIndex: number;
  /** Heading breadcrumb from the sectioner, e.g. ['SECTION 2', '2.1 Scope']. */
  headingPath: string[];
  /** The VERBATIM markdown this slide was built from — what gets narrated, and
   *  what a "show me the source" affordance displays. */
  sourceText: string;
  /** True when the brain wrote this slide; false when it came from the
   *  deterministic fallback. Surfaced in the UI so the user knows what to trust. */
  fromBrain: boolean;
  overrides: SlideOverrides;
  /** User-placed images on this slide (paste / drop / browse). Optional — like
   *  {@link SlideContent} it is absent on every deck authored before the feature
   *  and on any slide the user never added one to, so the whole render/serialise
   *  path treats "no images" as the empty case. */
  images?: SlideImage[];
  /**
   * The user has edited this slide's CONTENT by hand (its title, headline,
   * subhead, points, or icon keywords).
   *
   * WHAT IT IS FOR: an incremental rebuild has to know the difference between text
   * a model wrote and text a person wrote, because it may cheerfully re-write the
   * first and must never silently discard the second. `fromBrain` cannot answer
   * that — it records who wrote the slide ORIGINALLY, and stays true after the
   * user rewrites every word of it. So the studio sets this flag on every content
   * edit and {@link ../core/rebuildPlan.planRebuild} treats such a slide as locked
   * (see its `locked` option); only an explicit "rebuild everything" overrides it.
   *
   * Optional and never written as `false`: absent means "as authored", which is
   * what every deck saved before this existed correctly claims.
   */
  edited?: boolean;
}

// ── Deterministic fallback ───────────────────────────────────────────────────

/** Words too generic to make a useful icon query. */
const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'is', 'are', 'was', 'were', 'be', 'been', 'to', 'for', 'in', 'on',
  'at', 'by', 'with', 'from', 'of', 'about', 'how', 'why', 'what', 'when', 'we', 'our', 'you', 'your', 'it',
  'its', 'their', 'they', 'this', 'that', 'these', 'those', 'under', 'over', 'into', 'onto', 'through',
  'above', 'below', 'after', 'before', 'must', 'may', 'can', 'will', 'shall', 'should', 'any', 'all', 'each',
  'not', 'no', 'if', 'as', 'so', 'than', 'then', 'there', 'here', 'have', 'has', 'had', 'do', 'does',
]);

/** Strip markdown decoration for DISPLAY. The verbatim text is kept separately in
 *  `sourceText`, so this is free to be lossy. */
export function stripMarkdown(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')       // images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')    // links → label
    .replace(/`{1,3}([^`]*)`{1,3}/g, '$1')      // code spans
    .replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, '$1') // bold / italic
    .replace(/^\s*#{1,6}\s+/, '')               // ATX heading marker
    .replace(/^\s*>\s?/, '')                    // blockquote
    .replace(/^\s*[-*+]\s+/, '')                // bullet marker
    .replace(/^\s*\d+[.)]\s+/, '')              // ordered marker
    .replace(/^\s*\|/, '')                      // table pipe
    .replace(/\s+/g, ' ')
    .trim();
}

/** Content lines of a section, decoration stripped, headings and rules removed. */
function contentLines(section: Pick<MarkdownSection, 'text'>): string[] {
  return section.text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^([-*_]\s*){3,}$/.test(l)) // horizontal rules
    .filter((l) => !/^\s*\[[^\]]+\]:\s*\S/.test(l))  // reference definitions
    .map(stripMarkdown)
    .filter(Boolean);
}

/** Trim to a whole word near `max` chars — bullets must not end mid-word. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

/** Pick the most distinctive word as an icon query: longest non-stop-word. */
function iconWordFrom(text: string, fallback = 'circle'): string {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3 && !STOP_WORDS.has(w));
  if (!words.length) return fallback;
  return words.sort((a, b) => b.length - a.length)[0];
}

/**
 * The section's body as candidate bullet strings: real list items when there are
 * ≥2, otherwise the body prose split into sentences — decoration stripped, each
 * clipped to length, and the tiny fragments dropped. The section's own heading
 * line is excluded, so a heading with no body yields NOTHING.
 *
 * An empty result is therefore meaningful, not a failure: it is the signal that
 * the section is a pure DIVIDER (see {@link isDividerSection}). Kept as one helper
 * so the deterministic slide and the divider test read the section identically.
 */
function bodyBullets(section: Pick<MarkdownSection, 'text' | 'title'>): string[] {
  const body = contentLines(section).filter((l) => l !== stripMarkdown(section.title));
  const listItems = section.text
    .split('\n')
    .filter((l) => /^\s*([-*+]|\d+[.)])\s+/.test(l))
    .map(stripMarkdown)
    .filter(Boolean);
  const source = listItems.length >= 2 ? listItems : body.flatMap((l) => l.split(/(?<=[.!?])\s+/)).filter(Boolean);
  return source
    .map((b) => clip(b, MAX_BULLET_CHARS))
    .filter((b) => b.length > 2)
    .slice(0, MAX_BULLETS);
}

/**
 * A section that is only a heading (or headings) with no body prose or list items
 * — a pure DIVIDER, e.g. a bare `**SECTION 1 …**` banner whose actual content
 * starts in the next subsection and gets split off by the token budget. It carries
 * NO facts to write a slide from, which is why both slide paths special-case it:
 *
 *   • {@link deterministicSlide} renders it as a point-free `section-break`, and
 *   • {@link generateSlides} does NOT hand it to the brain.
 *
 * The second point is the load-bearing one. {@link slideSchema} requires a
 * non-empty `bullets` array and WebLLM enforces that with a grammar, so a divider
 * handed to the model CANNOT come back point-free — the model is forced to fill
 * the array, and with only a title to ground on a small model invents generic
 * filler that belongs to no document (the "robust security measures / faster load
 * times" bullets that appeared on a cannabis-retail handbook's title divider). No
 * prompt wording fixes a grammar-forced field; the one reliable fix is to not ask.
 */
export function isDividerSection(section: Pick<MarkdownSection, 'text' | 'title'>): boolean {
  return bodyBullets(section).length === 0;
}

/** Layout guess from the SHAPE of the content — the same signal we ask the brain
 *  to use, so the fallback and the model agree on structure. */
function layoutFor(bullets: string[], index: number): SlideLayout {
  if (bullets.length <= 1) return 'minimal-hero';
  if (bullets.length === 2) return 'comparison';
  if (bullets.length >= 3 && bullets.every((b) => /^step\b|^\d+[.)]|→/i.test(b))) return 'process-flow';
  if (bullets.length >= 3) return index % 2 === 0 ? 'feature-grid' : 'split-columns';
  return 'data-focus';
}

// ── Layout variety ───────────────────────────────────────────────────────────

/**
 * Spread the deck's layouts out so consecutive slides don't look identical.
 *
 * WHY THIS CANNOT BE THE MODEL'S JOB: the model sees ONE section at a time. It
 * has no idea what the previous slide looked like, so "vary the layout" is an
 * instruction it is structurally unable to follow — and a small local model
 * asked the same question twelve times will answer the same way twelve times.
 * Variety is a property of the DECK, so it is enforced here, over the finished
 * deck, where the whole sequence is visible.
 *
 * The rule it enforces: never more than `maxRun` slides in a row on the same
 * layout. When a run is too long, the offending slide is moved to another layout
 * FROM ITS OWN SHAPE's pool — so a comparison stays a way of showing a contrast
 * and a stat stays a way of showing a number. Variety never costs correctness;
 * if a shape has only one layout, the run simply stands.
 *
 * DETERMINISTIC. Rotation is by position, not by random choice, for the same
 * reason auto-select hashes: the same document must rebuild to the same deck, or
 * every other setting starts to feel unreliable. `allowed` lets a visual style
 * narrow the pool ("picked from the template") — an empty intersection is
 * ignored rather than obeyed, because a style preference must never be able to
 * leave a slide with no layout at all.
 */
export function diversifyLayouts(
  layouts: SlideLayout[],
  opts: { maxRun?: number; allowed?: readonly SlideLayout[] } = {},
): SlideLayout[] {
  const maxRun = Math.max(1, opts.maxRun ?? 2);
  const out: SlideLayout[] = [];
  let run = 0;

  for (let i = 0; i < layouts.length; i++) {
    const wanted = layouts[i];
    const prev = out[i - 1];
    run = prev === wanted ? run + 1 : 0;

    if (run < maxRun) {
      out.push(wanted);
      continue;
    }

    // The run is too long — reach for a sibling that says the same thing.
    const shape = LAYOUT_SHAPE[wanted];
    const pool = SHAPE_LAYOUTS[shape] ?? [wanted];
    const narrowed = opts.allowed?.length ? pool.filter((l) => opts.allowed!.includes(l)) : pool;
    // A style that excludes everything is a style preference, not a constraint.
    const usable = (narrowed.length ? narrowed : pool).filter((l) => l !== prev);

    if (!usable.length) {
      out.push(wanted); // nothing else expresses this shape; the run stands
      continue;
    }
    // Rotate by position so a long run cycles through the pool rather than
    // flip-flopping between two layouts.
    out.push(usable[i % usable.length]);
    run = 0;
  }
  return out;
}

/**
 * Resolve what the model said into a real layout.
 *
 * Accepts a `shape` (what the prompt now asks for), a `layout` (what the older
 * prompt asked for, and what a hand-authored deck carries), or neither. The
 * fallback is the caller's content-derived guess, so a model that returns
 * nothing useful still produces a sensible slide rather than a default one.
 */
export function resolveLayout(
  raw: { shape?: unknown; layout?: unknown },
  fallback: SlideLayout,
): SlideLayout {
  const shape = typeof raw.shape === 'string' ? raw.shape.trim().toLowerCase() : '';
  if ((SLIDE_SHAPES as readonly string[]).includes(shape)) {
    return SHAPE_LAYOUTS[shape as SlideShape][0];
  }
  const layout = typeof raw.layout === 'string' ? raw.layout.trim().toLowerCase() : '';
  if ((SLIDE_LAYOUTS as readonly string[]).includes(layout)) return layout as SlideLayout;
  return fallback;
}

// Up to twelve points on a slide. Every layout places all of them at once,
// shrinking type and growing its grid to fit (see slideRender's fitFont /
// arrangeGrid) — so the cap is a UX ceiling on density, not a rendering limit.
// The prompt-size, schema, per-chunk slice, downsample and render caps all read
// this one constant, so this is the only number to move.
export const MAX_BULLETS = 12;

// ── The clipping ceilings, tied to what the design can actually hold ─────────
//
// These were hand-typed (120 / 70) and were close to right — which is the
// problem with a hand-typed limit: nothing connects it to the geometry it is
// protecting, so a change to the margin or the type scale silently invalidates
// it. slideDesignSystem.contentCaps() derives both from the composed frame: how
// many characters two lines of L1 hold, and how many two lines of body copy hold
// at the readable measure.
//
// The MIN is deliberate. The derived value is what the SLIDE can hold; the
// smaller number is an EDITORIAL choice on top of it (a 70-character title is a
// title, a 76-character one is a sentence). Taking the tighter of the two keeps
// today's editorial voice while making the ceiling respond automatically if the
// design ever shrinks — a cap can tighten by itself, never loosen by itself.
const DESIGN_CAPS = contentCaps();
const MAX_BULLET_CHARS = Math.min(120, DESIGN_CAPS.bodyChars);
const MAX_TITLE_CHARS = Math.min(70, DESIGN_CAPS.titleChars);

// The headline is a PARAGRAPH slot, not a one-liner. It used to be clipped to 130
// characters, which the writer experienced as an arbitrary limit — because it was
// one: the column beneath it was empty, so the slide could not justify the cut,
// and the elided text was simply lost. The renderer now reflows the headline
// instead (see slideRender's layoutSplitColumns: the block takes the height its
// words need, the type steps down, and the title and rule move around it), so the
// real limit is physical — how much room the column has — and it is enforced
// where it can be measured rather than guessed at here.
//
// What remains is a SAFETY ceiling, not a design one: it exists so a stray paste
// of an entire document into one headline cannot bloat the deck payload or the
// model prompt. It is deliberately far above any headline a person would write.
const MAX_HEADLINE_CHARS = 600;

// The SUBHEAD is a genuine one-liner, and unlike the headline it can say so.
//
// The headline reflows because a layout gives it a column to reflow INTO. The
// subhead sits in the header block between the headline and the content band, so
// every pixel it takes is a pixel the points lose — its size is the design's, but
// its LENGTH is the writer's, and two lines of the subhead tier is the honest
// ceiling. Derived from what those two lines actually hold at the locked size,
// with an editorial cap on top for the same reason the title has one.
const MAX_SUBHEAD_CHARS = Math.min(180, DESIGN_CAPS.subheadChars);

/**
 * Build a slide from a section using NO model — headings become the title, the
 * body's lines/sentences become bullets. Always succeeds, always fast.
 */
export function deterministicSlide(section: MarkdownSection, index: number): Slide {
  const lines = contentLines(section);
  const body = lines.filter((l) => l !== stripMarkdown(section.title));
  const title = clip(
    stripMarkdown(section.title) || section.headingPath[section.headingPath.length - 1] || lines[0] || `Section ${index + 1}`,
    MAX_TITLE_CHARS,
  );

  // Bullets: prefer real list items; otherwise fall back to sentences so a wall
  // of prose still yields readable points instead of one giant paragraph. Empty
  // ⇒ the section is a heading with no body (a divider) — handled next.
  const bullets = bodyBullets(section);

  // A heading with no body of its own is a DIVIDER: the title IS the whole slide.
  // Render it as a point-free `section-break` (layoutSectionBreak no-ops empty
  // bullets, so its calm holds) rather than echoing the title into the headline
  // AND a lone title-bullet. generateSlides also skips the brain for it — with no
  // facts to ground on the grammar-forced bullets array becomes invention (see
  // isDividerSection). This is the fix for fabricated bullets on a title divider.
  if (!bullets.length) {
    return {
      index,
      sectionIndex: section.index,
      title,
      headline: '',
      bullets: [],
      iconKeywords: [iconWordFrom(title, 'presentation')],
      layout: 'section-break',
      headingPath: section.headingPath,
      sourceText: section.text,
      fromBrain: false,
      overrides: {},
    };
  }

  const headline = clip(body[0] ?? title, MAX_HEADLINE_CHARS);

  return {
    index,
    sectionIndex: section.index,
    title,
    headline,
    bullets,
    iconKeywords: [iconWordFrom(title, 'presentation'), ...bullets.map((b) => iconWordFrom(b))],
    layout: layoutFor(bullets, index),
    headingPath: section.headingPath,
    sourceText: section.text,
    fromBrain: false,
    overrides: {},
  };
}

// ── Brain-written slides ─────────────────────────────────────────────────────

/** JSON Schema handed to the brain. All three brains honour `json_object` +
 *  schema (WebLLM via XGrammar, Gemini via responseSchema, Ollama via format),
 *  so a well-formed object is the norm — `coerceSlideContent` handles the rest. */
export function slideSchema(): string {
  return JSON.stringify({
    type: 'object',
    properties: {
      title: { type: 'string' },
      headline: { type: 'string' },
      // The third tier. In `required` with the rest rather than optional: a
      // grammar-constrained model handles "emit this key, empty when it adds
      // nothing" far more reliably than it handles an optional key, which it
      // simply never emits. `coerceSlideContent` treats "" as absent.
      subhead: { type: 'string' },
      bullets: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_BULLETS },
      iconKeywords: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_BULLETS + 1 },
      shape: { type: 'string', enum: [...SLIDE_SHAPES] },
    },
    required: ['title', 'headline', 'subhead', 'bullets', 'iconKeywords', 'shape'],
    additionalProperties: false,
  });
}

/** Grounding budget per section — keeps each call small, accurate, and inside
 *  the local model's ~4k window alongside the system prompt. */
export const GROUND_TOKENS = 420;
/** Output budget — a slide object is ~150 tokens; 320 leaves headroom so the
 *  JSON is never truncated mid-string (which is unparseable). */
export const OUT_TOKENS = 320;

// The prompt is deliberately TERSE. It shares a ~4k window with the section
// text (GROUND_TOKENS), so every line here is a line of the user's document the
// model doesn't get to read — the old version cost ~414 tokens against a 420
// token content budget, i.e. half the window was us talking to ourselves.
//
// Two things bought most of the reduction:
//   • `shape` instead of `layout`. Nine one-word values replace fourteen
//     hyphenated names with a parenthetical each, AND the cost stops growing
//     when layouts are added — the catalogue is no longer in the prompt.
//   • A compact schema line instead of an indented field table. The models we
//     target follow `{"a": …, "b": …}` at least as reliably as prose, and
//     WebLLM's grammar constrains the shape anyway.
const SYSTEM_BASE = [
  'Turn ONE document section into ONE slide. Reply with JSON only, no prose or fences.',
  '{"title":str,"headline":str,"subhead":str,"bullets":[str],"iconKeywords":[str],"shape":str}',
  'title: <=6 words, Title Case. headline: one sentence on why it matters.',
  'subhead: one more sentence of context, or "" when the headline already says it all.',
  `bullets: 1-${MAX_BULLETS}, <=14 words, no dashes.`,
  'iconKeywords: one concrete noun per bullet plus one for the slide (shield, clock, users).',
  `shape: ${SLIDE_SHAPES.join('|')}`,
  'Use ONLY facts in the section. Never invent numbers, names or claims.',
].join('\n');

/**
 * The system prompt, optionally carrying the deck's VISUAL STYLE.
 *
 * WHY THE WRITER NEEDS TO KNOW THE STYLE: a template is not only a skin. A
 * whiteboard deck and an archival one differ in how their sentences are
 * written, not just in how those sentences are painted — and informal words set
 * in an engraved serif read as a mistake rather than as a design. Handing the
 * style's `tone` to the author is what makes picking a template change the
 * DECK rather than only its surface.
 *
 * Two things it deliberately does NOT do:
 *   • It never relaxes the grounding rule. Tone changes how the section is
 *     phrased, never what it is allowed to claim, so the style line sits ABOVE
 *     the "use only facts present" instruction and cannot be read as an excuse
 *     to embellish for effect.
 *   • Layout preference is a nudge, not a filter. A comparison section wants
 *     the comparison layout whatever the art direction; the style only breaks
 *     ties, so this reads "prefer" rather than "use".
 */
export function buildSlideSystemPrompt(style?: { tone: string; name: string; preferredLayouts?: SlideLayout[] }): string {
  if (!style) return SYSTEM_BASE;
  // ONE added line. The style's layout preference is deliberately NOT here any
  // more: the model is asked for a shape and has never heard of our layouts, so
  // naming them would be instructions it cannot act on. That preference is
  // applied in code instead, as the pool diversifyLayouts draws from — which is
  // also the only place it can be enforced rather than merely requested.
  return `${SYSTEM_BASE}\nVoice: ${style.tone}. Wording only — never a claim the section does not make.`;
}

function userPrompt(
  section: Pick<MarkdownSection, 'headingPath'>,
  chunkText: string,
  part?: { index: number; total: number },
): string {
  const crumb = section.headingPath.length ? `Heading path: ${section.headingPath.join(' › ')}\n` : '';
  // When a section is read in several chunks, tell the model so — it writes a
  // slide for THIS part, and the parts are merged into one slide afterwards. This
  // keeps each call honest about the material it can actually see.
  const partNote =
    part && part.total > 1
      ? `This is part ${part.index} of ${part.total} of one section; write a slide for THIS part — the parts are merged into a single slide afterwards.\n`
      : '';
  return `${crumb}${partNote}Section markdown:\n"""\n${chunkText}\n"""\n\nReturn the slide JSON.`;
}

// ── Reading a big section in full: chunk → write each → merge ─────────────────
//
// The writer grounds on GROUND_TOKENS of text per call, which is a fraction of a
// coarse-granularity section (or any long one). Truncating to the head threw away
// everything past it, so a slide silently represented only a section's opening.
// Instead the section is READ IN FULL across several grounded calls — one slide
// JSON per chunk — which `mergeSlideContents` recombines into the ONE slide the
// section owns. 1 slide = 1 section; the chunks are only how we fit the model.

/** The most chunks one section is split into, to bound calls (and heat) for a
 *  pathologically large section. Beyond this the tail is folded into the last
 *  chunk rather than spawning unbounded calls. */
const MAX_WRITER_CHUNKS = 6;

/** Pack whole words into runs each ≤ maxTokens — the last-resort splitter for a
 *  "sentence" with no internal punctuation to break on. Lossless over words. */
function sliceByWords(text: string, maxTokens: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    const cand = cur ? `${cur} ${w}` : w;
    if (cur && estimateTokens(cand) > maxTokens) {
      out.push(cur);
      cur = w;
    } else {
      cur = cand;
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [text];
}

/**
 * Split a section into chunks each within the writer's grounding budget, so a
 * section too large for the model's context is read IN FULL across several calls
 * rather than truncated to its head.
 *
 * Boundaries are chosen to land somewhere natural: paragraphs first, then
 * sentences for an oversized paragraph, then whole-word runs for an oversized
 * sentence — never mid-word. Atoms are then packed greedily in READING ORDER, so
 * the merged bullets stay in document order and their narration cues stay
 * monotonic (which is what lets a one-slot layout cycle them in order).
 *
 * A section that already fits returns as a SINGLE chunk — the overwhelmingly
 * common case, for which the writer then makes exactly one call, unchanged.
 */
export function chunkForWriter(text: string, maxTokens: number): string[] {
  const src = text ?? '';
  if (!src.trim() || estimateTokens(src) <= maxTokens) return [src];
  const budget = Math.max(1, maxTokens);

  // Atoms each ≤ budget: paragraph → sentence → word-run.
  const atoms: string[] = [];
  for (const para of src.split(/\n{2,}/)) {
    const p = para.trim();
    if (!p) continue;
    if (estimateTokens(p) <= budget) {
      atoms.push(p);
      continue;
    }
    for (const sent of p.split(/(?<=[.!?])\s+/)) {
      const s = sent.trim();
      if (!s) continue;
      if (estimateTokens(s) <= budget) atoms.push(s);
      else atoms.push(...sliceByWords(s, budget));
    }
  }

  // Pack atoms greedily into chunks ≤ budget, preserving order.
  const chunks: string[] = [];
  let cur = '';
  for (const atom of atoms) {
    const cand = cur ? `${cur}\n\n${atom}` : atom;
    if (cur && estimateTokens(cand) > budget) {
      chunks.push(cur);
      cur = atom;
    } else {
      cur = cand;
    }
  }
  if (cur) chunks.push(cur);
  if (!chunks.length) return [src];

  // Bound the call count: fold any tail beyond the cap into the last chunk. Only
  // reachable for a single section of thousands of tokens, which the sectioner
  // does not produce today; the guard keeps a future one from fanning out.
  if (chunks.length > MAX_WRITER_CHUNKS) {
    return [...chunks.slice(0, MAX_WRITER_CHUNKS - 1), chunks.slice(MAX_WRITER_CHUNKS - 1).join('\n\n')];
  }
  return chunks;
}

/** Pull the first balanced-looking JSON object out of a reply that may carry
 *  prose or code fences around it (the salvage move `parseRouterDecision` makes). */
export function salvageJson(text: string): unknown | null {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const candidates = [trimmed];
  const match = trimmed.match(/\{[\s\S]*\}/);
  if (match) candidates.push(match[0]);
  for (const c of candidates) {
    try {
      const parsed: unknown = JSON.parse(c);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

const asString = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Accept a loosely-shaped object as SlideContent, or null if it carries no
 *  usable text. Coercion (rather than strict validation) is deliberate: a model
 *  that returns a string instead of a one-item array has still done the work. */
export function coerceSlideContent(raw: unknown, fallback: Slide): SlideContent | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;

  const toList = (v: unknown): string[] => {
    if (Array.isArray(v)) return v.map(asString).filter(Boolean);
    const s = asString(v);
    return s ? [s] : [];
  };

  const title = clip(stripMarkdown(asString(o.title)), MAX_TITLE_CHARS);
  const bullets = toList(o.bullets).map((b) => clip(stripMarkdown(b), MAX_BULLET_CHARS)).filter(Boolean).slice(0, MAX_BULLETS);
  const headline = clip(stripMarkdown(asString(o.headline)), MAX_HEADLINE_CHARS);
  // "" is the model saying "the headline says it all" — kept as undefined rather
  // than an empty string so the renderer's "no subhead" case is one test.
  const subhead = clip(stripMarkdown(asString(o.subhead)), MAX_SUBHEAD_CHARS) || undefined;

  // A slide with neither a title nor a bullet is not a slide.
  if (!title && !bullets.length) return null;

  // Accepts `shape` (what the prompt asks for), `layout` (older prompts, pasted
  // decks), or neither — falling back to the content-derived guess.
  const layout = resolveLayout(o, layoutFor(bullets, fallback.index));

  // Icon keywords must be SINGLE words to be useful as a search query; models
  // sometimes emit "data encryption". Take the leading word and drop blanks.
  const keywords = toList(o.iconKeywords)
    .map((k) => k.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').trim().split(/\s+/)[0] ?? '')
    .filter(Boolean);

  const finalBullets = bullets.length ? bullets : fallback.bullets;
  return {
    title: title || fallback.title,
    headline: headline || finalBullets[0] || fallback.headline,
    // NOT defaulted from a bullet the way the headline is. An empty headline has
    // to be filled — every layout draws that tier — but an empty subhead is a
    // legitimate answer, and promoting a point into it would both duplicate the
    // point on screen and spend header height the grid needs.
    subhead,
    bullets: finalBullets,
    // Pad from the deterministic guess so every bullet has an icon to draw.
    iconKeywords: keywords.length ? keywords : fallback.iconKeywords,
    layout,
  };
}

/** Majority layout across the chunk JSONs; ties break to the FIRST chunk's, so a
 *  section's arrangement is decided by how most of it reads. */
function majorityLayout(layouts: SlideLayout[]): SlideLayout {
  const counts = new Map<SlideLayout, number>();
  for (const l of layouts) counts.set(l, (counts.get(l) ?? 0) + 1);
  let best = layouts[0];
  let bestN = -1;
  for (const l of layouts) {
    const n = counts.get(l) ?? 0;
    if (n > bestN) {
      best = l;
      bestN = n; // strict > and in-order scan ⇒ earliest chunk wins a tie
    }
  }
  return best;
}

/** Downsample `list` to at most `n`, spread EVENLY so the whole span is kept (not
 *  just the head), preserving order and never repeating an element. */
function downsampleEven<T>(list: T[], n: number): T[] {
  if (list.length <= n) return list;
  if (n <= 1) return list.slice(0, 1);
  const out: T[] = [];
  let last = -1;
  for (let k = 0; k < n; k++) {
    const idx = Math.round((k * (list.length - 1)) / (n - 1));
    if (idx !== last) {
      out.push(list[idx]);
      last = idx;
    }
  }
  return out;
}

/** Normalised bullet key for dedup — adjacent chunks overlap, so the same point
 *  can be written twice; collapse to `[a-z0-9 ]` so near-identical wins are one. */
function bulletKey(bullet: string): string {
  return stripMarkdown(bullet).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Merge the per-chunk slide JSONs of ONE section back into a single SlideContent.
 * The chunks were only a way to read a big section within the model's context, so
 * their outputs recombine here — 1 slide = 1 section.
 *
 * PRIORITY (deterministic, documented):
 *   • title    — the first chunk's (it carries the section heading); first non-empty.
 *   • headline — the first chunk's (it frames the section); first non-empty.
 *   • layout   — MAJORITY vote across chunks; ties break to the first chunk.
 *   • bullets  — every chunk's points in READING ORDER, deduped, then downsampled
 *                EVENLY to MAX_BULLETS so the whole section is represented start to
 *                end. Reading order keeps the narration cues monotonic, so a
 *                one-slot layout cycles the points in document order.
 *   • iconKeywords — the lead keyword from the first chunk, then the keyword paired
 *                with each KEPT bullet, so icons stay aligned to their points.
 *
 * Never throws; a single valid chunk returns unchanged (the common merge is a
 * no-op), and no valid chunk falls back to the whole-section deterministic slide.
 */
export function mergeSlideContents(parts: (SlideContent | null)[], fallback: Slide): SlideContent {
  const valid = parts.filter((p): p is SlideContent => !!p);
  if (!valid.length) {
    return {
      title: fallback.title,
      headline: fallback.headline,
      subhead: fallback.subhead,
      bullets: fallback.bullets,
      iconKeywords: fallback.iconKeywords,
      layout: fallback.layout,
    };
  }
  if (valid.length === 1) return valid[0];

  const title = valid.map((p) => p.title).find((t) => t && t.trim()) || fallback.title;

  // (bullet, keyword) pairs in reading order, deduped so an overlap between two
  // adjacent chunks does not print a point twice.
  const seen = new Set<string>();
  const pairs: { bullet: string; keyword?: string }[] = [];
  for (const p of valid) {
    p.bullets.forEach((b, j) => {
      const key = bulletKey(b);
      if (!b.trim() || !key || seen.has(key)) return;
      seen.add(key);
      pairs.push({ bullet: b, keyword: p.iconKeywords[j + 1] });
    });
  }
  const kept = downsampleEven(pairs, MAX_BULLETS);
  const bullets = kept.map((k) => k.bullet);

  const headline =
    valid.map((p) => p.headline).find((h) => h && h.trim()) || bullets[0] || fallback.headline;
  // First chunk that wrote one wins, and NO bullet fallback — see coerceSlideContent
  // for why an empty subhead is an answer rather than a gap to fill.
  const subhead = valid.map((p) => p.subhead).find((h) => h && h.trim()) || fallback.subhead;
  const lead = valid.map((p) => p.iconKeywords[0]).find(Boolean) ?? fallback.iconKeywords[0];
  const iconKeywords = [lead, ...kept.map((k) => k.keyword || iconWordFrom(k.bullet))].filter(Boolean) as string[];

  return {
    title,
    headline,
    subhead,
    bullets: bullets.length ? bullets : fallback.bullets,
    iconKeywords: iconKeywords.length ? iconKeywords : fallback.iconKeywords,
    layout: majorityLayout(valid.map((p) => p.layout)),
  };
}

export interface GenerateSlidesOptions {
  /** Omit to build the deck deterministically (no model, instant, offline). */
  brain?: BrainRuntime | null;
  /** The deck's visual style. Its `tone` steers HOW the slides are written and
   *  its `preferredLayouts` break layout ties — see buildSystemPrompt. Omitted
   *  (or on the deterministic path) the wording is style-neutral, exactly as
   *  before styles existed. */
  style?: { tone: string; name: string; preferredLayouts?: SlideLayout[] };
  signal?: AbortSignal;
  /** Called per section so the UI can show "writing slide 3 of 12". */
  onProgress?: (done: number, total: number, note: string) => void;
  /** Extra attempts when the reply won't coerce. Default 1 (so 2 calls max). */
  retries?: number;
  /** Cap on consecutive slides sharing a layout. Default 2 — see diversifyLayouts. */
  maxLayoutRun?: number;
  /** Escape hatch for a caller that wants exactly what the model said (tests,
   *  and a future "no, stop rearranging my deck" setting). */
  varyLayouts?: boolean;
  /** Thermal brake: pause + periodic cooldown, shared with the audio loop so the
   *  build cools on the combined unit count. Omit for no throttle. */
  governor?: GenerationGovernor;
  /**
   * Section indices the WRITER must skip — the incremental rebuild's lever.
   *
   * A skipped section still gets its deterministic slide (that is free, and it
   * keeps the returned array one-slide-per-section), but no model call is made for
   * it. The caller is expected to substitute the slide it is preserving; see
   * rebuildPresentation, where this is what makes a one-section edit cost one
   * writer call instead of one per slide in the deck.
   */
  skipSections?: ReadonlySet<number>;
}

/**
 * Ask the brain for one slide per section, in sequence, each call independently
 * grounded and token-bounded.
 *
 * FAILURE IS SOFT AND PER-SLIDE: a malformed reply is retried once, then that
 * ONE slide falls back to its deterministic version while every other slide
 * keeps its brain-written text. A thrown error (model gone, WebGPU lost) does
 * the same. Only an abort stops the run — and it stops it cleanly, returning the
 * deterministic slides for whatever was left, so the deck is always complete.
 */
export async function generateSlides(sections: MarkdownSection[], opts: GenerateSlidesOptions = {}): Promise<Slide[]> {
  const { brain, signal, onProgress } = opts;
  const system = buildSlideSystemPrompt(opts.style);
  const retries = opts.retries ?? 1;
  const governor = opts.governor ?? passthroughGovernor();
  const slides = sections.map((s, i) => deterministicSlide(s, i));
  if (!brain) {
    onProgress?.(slides.length, slides.length, 'Built slides from the document structure');
    return applyVariety(slides, opts);
  }

  const schema = slideSchema();
  const contentOf = (s: Slide): SlideContent => ({
    title: s.title,
    headline: s.headline,
    subhead: s.subhead,
    bullets: s.bullets,
    iconKeywords: s.iconKeywords,
    layout: s.layout,
  });

  let stop = false;
  for (let i = 0; i < sections.length && !stop; i++) {
    if (signal?.aborted) break;

    // A DIVIDER (a heading with no body) has nothing to write a slide FROM. Keep
    // its deterministic point-free section-break — already in slides[i] from the
    // pass above — and DON'T call the brain: the schema forces a non-empty bullets
    // array (WebLLM enforces it with a grammar), so asking would only make the
    // model fabricate points from a bare title. See isDividerSection.
    if (isDividerSection(sections[i])) {
      onProgress?.(i, sections.length, `Writing slide ${i + 1} of ${sections.length}…`);
      continue;
    }

    // A section the caller is PRESERVING (an incremental rebuild): its
    // deterministic slide is already in `slides[i]` and will be replaced by the
    // slide being kept, so a model call here would be work whose result is thrown
    // away. This is the one place the rebuild's saving is actually made.
    if (opts.skipSections?.has(i)) continue;

    // Read the whole section, chunked to the grounding budget: one slide JSON per
    // chunk, merged into the single slide this section owns. A section that fits
    // is one chunk and one call — identical to before.
    const chunks = chunkForWriter(sections[i].text, GROUND_TOKENS);
    onProgress?.(
      i,
      sections.length,
      `Writing slide ${i + 1} of ${sections.length}${chunks.length > 1 ? ` · part 1 of ${chunks.length}` : ''}…`,
    );

    const parts: SlideContent[] = [];
    let anyBrain = false;

    for (let c = 0; c < chunks.length; c++) {
      // Thermal gate BEFORE each (heavy) chunk call. A cancel while paused/cooling
      // throws here — stop the whole run cleanly, keeping what was written.
      try {
        await governor.gate(signal);
      } catch {
        stop = true;
        break;
      }
      if (signal?.aborted) {
        stop = true;
        break;
      }
      if (c > 0) {
        onProgress?.(i, sections.length, `Writing slide ${i + 1} of ${sections.length} · part ${c + 1} of ${chunks.length}…`);
      }

      // Each chunk falls back to ITS OWN deterministic content, so a garbled reply
      // loses that chunk's paraphrase, never the section's material.
      const chunkFallback = deterministicSlide({ ...sections[i], text: chunks[c] }, i);
      let written: SlideContent | null = null;

      for (let attempt = 0; attempt <= retries; attempt++) {
        if (signal?.aborted) {
          stop = true;
          break;
        }
        const messages: ChatTurn[] = [
          { role: 'system', content: system },
          { role: 'user', content: userPrompt(sections[i], chunks[c], { index: c + 1, total: chunks.length }) },
          // The retry adds an explicit nudge; the schema alone is usually enough,
          // but Gemini/Ollama enforce it more loosely than WebLLM's grammar.
          ...(attempt > 0
            ? [{ role: 'user' as const, content: 'Your last reply was not valid slide JSON. Reply with the JSON object ONLY.' }]
            : []),
        ];
        try {
          const reply = await brain.complete(messages, {
            signal,
            maxTokens: OUT_TOKENS,
            temperature: 0,
            responseFormat: { type: 'json_object', schema },
          });
          const content = coerceSlideContent(salvageJson(reply), chunkFallback);
          if (content) {
            written = content;
            break;
          }
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') return slides;
          // Otherwise fall through to the next attempt / this chunk's fallback.
        }
      }

      if (written) {
        parts.push(written);
        anyBrain = true;
      } else {
        parts.push(contentOf(chunkFallback));
      }
      // Each chunk is a heavy model call = one unit toward the shared cooldown.
      governor.unitDone();
    }

    // Merge the chunk JSONs into the one slide. If NO chunk produced brain text,
    // keep the whole-section deterministic slide already built above — it read the
    // ENTIRE section, so it beats a merge of chunk-level deterministic guesses.
    if (anyBrain) {
      slides[i] = { ...slides[i], ...mergeSlideContents(parts, slides[i]), fromBrain: true };
    }
  }

  onProgress?.(sections.length, sections.length, 'Slides ready');
  return applyVariety(slides, opts);
}

/**
 * Run the deck-level layout spread. Applied to BOTH paths on purpose: the
 * deterministic builder is even more repetitive than the model (it picks by
 * bullet count, so a document of uniform sections produced one layout over and
 * over), and it is the path that runs whenever the brain is off.
 *
 * A slide the user has PINNED is left alone — an override is the one place the
 * deck's variety is not ours to decide.
 */
function applyVariety(slides: Slide[], opts: GenerateSlidesOptions): Slide[] {
  if (opts.varyLayouts === false) return slides;
  const spread = diversifyLayouts(
    slides.map((s) => s.layout),
    { maxRun: opts.maxLayoutRun, allowed: opts.style?.preferredLayouts },
  );
  return slides.map((s, i) => (s.overrides?.layout ? s : { ...s, layout: spread[i] }));
}

// ── Refine one slide (the narration editor's "Refine with AI" button) ─────────

/** What {@link refineSlide} produces: the rewritten on-screen slide AND the
 *  rewritten spoken narration. Kept as two fields on purpose — the UI applies the
 *  content to the live preview immediately, and QUEUES the narration for Apply
 *  (which is the only thing that costs a re-synthesis). */
export interface RefineResult {
  content: SlideContent;
  /** The sentences the presenter says — this replaces the section's spoken text
   *  on Apply and is what gets re-synthesised. */
  narration: string;
}

// A SEPARATE prompt from the writer's: this one is given an existing slide and an
// instruction, and must rewrite BOTH the visible content and the spoken line. It
// adds one field — `narration` — to the writer's schema so a single call returns
// everything an edit needs, and keeps the same anti-fabrication rule (an
// instruction changes wording/emphasis, never invents facts the slide lacked).
const REFINE_SYSTEM = [
  'Rewrite ONE slide and its spoken narration to follow the user instruction. Reply with JSON only, no prose or fences.',
  '{"title":str,"headline":str,"subhead":str,"bullets":[str],"iconKeywords":[str],"shape":str,"narration":str}',
  'title: <=6 words, Title Case. headline: one sentence on why it matters.',
  'subhead: one more sentence of context, or "" when the headline already says it all.',
  `bullets: 1-${MAX_BULLETS}, <=14 words, no dashes.`,
  'iconKeywords: one concrete noun per bullet plus one for the slide.',
  `shape: ${SLIDE_SHAPES.join('|')}`,
  'narration: the sentences the presenter SAYS aloud for this slide — natural speech, not bullet fragments.',
  'Apply the instruction. Keep every fact from the current slide unless the instruction changes it. Invent no numbers, names, or claims.',
].join('\n');

/** Writer schema + the one extra field a refine returns. */
function refineSchema(): string {
  return JSON.stringify({
    type: 'object',
    properties: {
      title: { type: 'string' },
      headline: { type: 'string' },
      // The third tier. In `required` with the rest rather than optional: a
      // grammar-constrained model handles "emit this key, empty when it adds
      // nothing" far more reliably than it handles an optional key, which it
      // simply never emits. `coerceSlideContent` treats "" as absent.
      subhead: { type: 'string' },
      bullets: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_BULLETS },
      iconKeywords: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_BULLETS + 1 },
      shape: { type: 'string', enum: [...SLIDE_SHAPES] },
      narration: { type: 'string' },
    },
    required: ['title', 'headline', 'subhead', 'bullets', 'iconKeywords', 'shape', 'narration'],
    additionalProperties: false,
  });
}

function refineUserPrompt(slide: Slide, instruction: string): string {
  const current = [
    `Title: ${slide.title}`,
    `Headline: ${slide.headline}`,
    `Subhead: ${slide.subhead ?? ''}`,
    `Bullets:\n${slide.bullets.map((b) => `- ${b}`).join('\n')}`,
    `Narration: ${truncateToTokens(slide.sourceText, GROUND_TOKENS)}`,
  ].join('\n');
  return `Current slide:\n"""\n${current}\n"""\n\nInstruction: ${instruction.trim()}\n\nReturn the rewritten slide JSON.`;
}

/**
 * Rewrite one slide's content AND narration per a natural-language instruction.
 *
 * NEVER THROWS: like the slide writer, a garbled or unparseable reply — or a lost
 * model, or a cancel — degrades to the slide as it stands (content unchanged,
 * narration = the current `sourceText`), so the caller can apply the result
 * unconditionally and a failed refine is simply a no-op rather than a broken
 * deck. Temperature is > 0 because a rewrite wants some room to rephrase; the
 * grounding rule in the prompt is what keeps that from becoming invention.
 */
export async function refineSlide(
  slide: Slide,
  instruction: string,
  brain: BrainRuntime,
  opts: { signal?: AbortSignal; temperature?: number } = {},
): Promise<RefineResult> {
  const fallback: RefineResult = {
    content: {
      title: slide.title,
      headline: slide.headline,
      subhead: slide.subhead,
      bullets: slide.bullets,
      iconKeywords: slide.iconKeywords,
      layout: slide.layout,
    },
    narration: slide.sourceText,
  };
  if (!instruction.trim()) return fallback;

  const messages: ChatTurn[] = [
    { role: 'system', content: REFINE_SYSTEM },
    { role: 'user', content: refineUserPrompt(slide, instruction) },
  ];
  try {
    const reply = await brain.complete(messages, {
      signal: opts.signal,
      // The writer's budget plus headroom for the narration prose, which is
      // longer than any single slide field.
      maxTokens: OUT_TOKENS + 240,
      temperature: opts.temperature ?? 0.4,
      responseFormat: { type: 'json_object', schema: refineSchema() },
    });
    const raw = salvageJson(reply);
    const content = coerceSlideContent(raw, slide);
    if (!content) return fallback;
    const narration = asString((raw as Record<string, unknown> | null)?.narration);
    return { content, narration: narration || slide.sourceText };
  } catch {
    // Abort included: a cancelled refine is a no-op, not an error to surface.
    return fallback;
  }
}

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
import { truncateToTokens } from './chatContext';
import type { MarkdownSection } from './markdownSections';
import { GenerationGovernor, passthroughGovernor } from './generationGovernor';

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
  /** 1–4 short points. */
  bullets: string[];
  /** Icon search keywords — a lead keyword plus one per bullet. Resolved to real
   *  artwork later by slideIcons; kept as plain words here so this module stays
   *  pure and offline. */
  iconKeywords: string[];
  layout: SlideLayout;
}

/** Per-slide style overrides. Undefined means "inherit the deck theme" — that
 *  distinction matters, because changing the theme must still move every slide
 *  the user hasn't explicitly pinned. */
export interface SlideOverrides {
  layout?: SlideLayout;
  transition?: TransitionType;
  background?: string;
  accent?: string;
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

export const MAX_BULLETS = 4;
const MAX_BULLET_CHARS = 120;
const MAX_TITLE_CHARS = 70;
const MAX_HEADLINE_CHARS = 130;

/**
 * Build a slide from a section using NO model — headings become the title, the
 * body's lines/sentences become bullets. Always succeeds, always fast.
 */
export function deterministicSlide(section: MarkdownSection, index: number): Slide {
  const lines = contentLines(section);
  const title = clip(
    stripMarkdown(section.title) || section.headingPath[section.headingPath.length - 1] || lines[0] || `Section ${index + 1}`,
    MAX_TITLE_CHARS,
  );

  // Bullets: prefer real list items; otherwise fall back to sentences so a wall
  // of prose still yields readable points instead of one giant paragraph.
  const body = lines.filter((l) => l !== stripMarkdown(section.title));
  const listItems = section.text
    .split('\n')
    .filter((l) => /^\s*([-*+]|\d+[.)])\s+/.test(l))
    .map(stripMarkdown)
    .filter(Boolean);
  const source = listItems.length >= 2 ? listItems : body.flatMap((l) => l.split(/(?<=[.!?])\s+/)).filter(Boolean);

  const bullets = source
    .map((b) => clip(b, MAX_BULLET_CHARS))
    .filter((b) => b.length > 2)
    .slice(0, MAX_BULLETS);

  const headline = clip(body[0] ?? title, MAX_HEADLINE_CHARS);

  return {
    index,
    sectionIndex: section.index,
    title,
    headline,
    bullets: bullets.length ? bullets : [clip(headline, MAX_BULLET_CHARS)],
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
      bullets: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_BULLETS },
      iconKeywords: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_BULLETS + 1 },
      shape: { type: 'string', enum: [...SLIDE_SHAPES] },
    },
    required: ['title', 'headline', 'bullets', 'iconKeywords', 'shape'],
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
  '{"title":str,"headline":str,"bullets":[str],"iconKeywords":[str],"shape":str}',
  'title: <=6 words, Title Case. headline: one sentence on why it matters.',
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

function userPrompt(section: MarkdownSection): string {
  const crumb = section.headingPath.length ? `Heading path: ${section.headingPath.join(' › ')}\n` : '';
  return `${crumb}Section markdown:\n"""\n${truncateToTokens(section.text, GROUND_TOKENS)}\n"""\n\nReturn the slide JSON.`;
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
    bullets: finalBullets,
    // Pad from the deterministic guess so every bullet has an icon to draw.
    iconKeywords: keywords.length ? keywords : fallback.iconKeywords,
    layout,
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
  for (let i = 0; i < sections.length; i++) {
    if (signal?.aborted) break;
    // Thermal gate BEFORE the (heavy) brain call: blocks while paused, inserts a
    // cooldown when the shared count crosses the interval. A cancel while paused
    // or cooling throws AbortError here — treat it exactly like the abort check
    // above and stop with whatever was written so far.
    try {
      await governor.gate(signal);
    } catch {
      break;
    }
    onProgress?.(i, sections.length, `Writing slide ${i + 1} of ${sections.length}…`);

    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal?.aborted) break;
      const messages: ChatTurn[] = [
        { role: 'system', content: system },
        { role: 'user', content: userPrompt(sections[i]) },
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
        const content = coerceSlideContent(salvageJson(reply), slides[i]);
        if (content) {
          slides[i] = { ...slides[i], ...content, fromBrain: true };
          break;
        }
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return slides;
        // Otherwise fall through to the next attempt / the deterministic slide.
      }
    }
    // One slide written (however many retries it took) = one heavy unit toward
    // the cooldown. Counted regardless of whether the brain or the fallback won.
    governor.unitDone();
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

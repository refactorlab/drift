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

/** The visual arrangements the renderer knows how to draw. */
export const SLIDE_LAYOUTS = [
  'minimal-hero',
  'split-columns',
  'data-focus',
  'feature-grid',
  'process-flow',
  'comparison',
] as const;
export type SlideLayout = (typeof SLIDE_LAYOUTS)[number];

/** Entry animations. 'none' is a legitimate choice for a calm, corporate deck. */
export const TRANSITIONS = ['slide-left', 'slide-up', 'zoom-in', 'fade-zoom', 'rotate-flip', 'none'] as const;
export type TransitionType = (typeof TRANSITIONS)[number];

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
      layout: { type: 'string', enum: [...SLIDE_LAYOUTS] },
    },
    required: ['title', 'headline', 'bullets', 'iconKeywords', 'layout'],
    additionalProperties: false,
  });
}

/** Grounding budget per section — keeps each call small, accurate, and inside
 *  the local model's ~4k window alongside the system prompt. */
export const GROUND_TOKENS = 420;
/** Output budget — a slide object is ~150 tokens; 320 leaves headroom so the
 *  JSON is never truncated mid-string (which is unparseable). */
export const OUT_TOKENS = 320;

const SYSTEM = [
  'You turn one section of a document into ONE presentation slide.',
  'Reply with JSON only — no prose, no markdown, no code fences.',
  'Fields:',
  '  title        — max 6 words, the section\'s subject. Title Case.',
  '  headline     — ONE short sentence framing why this section matters.',
  `  bullets      — 1 to ${MAX_BULLETS} points, max 14 words each, no leading dashes.`,
  '  iconKeywords — one SINGLE common English noun per bullet, plus one leading',
  '                 keyword for the slide. Use concrete objects a pictogram could',
  '                 show (shield, database, clock, users). Never phrases.',
  '  layout       — pick from the shape of the content:',
  '                 minimal-hero (one key idea) · comparison (two opposed things)',
  '                 process-flow (ordered steps) · feature-grid (3+ parallel items)',
  '                 split-columns (a claim plus support) · data-focus (numbers/metrics).',
  'Use ONLY facts present in the section. Never invent numbers, names, or claims.',
  'Do not choose colours, fonts, or effects — those are set elsewhere.',
].join('\n');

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

  const layoutRaw = asString(o.layout) as SlideLayout;
  const layout = SLIDE_LAYOUTS.includes(layoutRaw) ? layoutRaw : layoutFor(bullets, fallback.index);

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
  signal?: AbortSignal;
  /** Called per section so the UI can show "writing slide 3 of 12". */
  onProgress?: (done: number, total: number, note: string) => void;
  /** Extra attempts when the reply won't coerce. Default 1 (so 2 calls max). */
  retries?: number;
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
  const retries = opts.retries ?? 1;
  const slides = sections.map((s, i) => deterministicSlide(s, i));
  if (!brain) {
    onProgress?.(slides.length, slides.length, 'Built slides from the document structure');
    return slides;
  }

  const schema = slideSchema();
  for (let i = 0; i < sections.length; i++) {
    if (signal?.aborted) break;
    onProgress?.(i, sections.length, `Writing slide ${i + 1} of ${sections.length}…`);

    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal?.aborted) break;
      const messages: ChatTurn[] = [
        { role: 'system', content: SYSTEM },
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
  }

  onProgress?.(sections.length, sections.length, 'Slides ready');
  return slides;
}

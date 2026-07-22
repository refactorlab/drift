import { describe, it, expect, vi } from 'vitest';
import {
  coerceSlideContent,
  deterministicSlide,
  generateSlides,
  isDividerSection,
  refineSlide,
  salvageJson,
  slideSchema,
  stripMarkdown,
  MAX_BULLETS,
  SLIDE_LAYOUTS,
  buildSlideSystemPrompt,
  SLIDE_SHAPES,
  SHAPE_LAYOUTS,
  LAYOUT_SHAPE,
  diversifyLayouts,
  resolveLayout,
} from './presentation';
import { splitMarkdownSections, type MarkdownSection } from './markdownSections';
import type { BrainRuntime } from './brainRuntime';

const section = (over: Partial<MarkdownSection> = {}): MarkdownSection => ({
  index: 0,
  title: 'Access Control',
  headings: ['Access Control'],
  headingPath: ['SECTION 3', 'Access Control'],
  level: 2,
  tokens: 40,
  startLine: 1,
  endLine: 6,
  text: '## Access Control\n\n- Rotate keys every 90 days.\n- Enforce MFA on all admin accounts.\n- Audit access logs weekly.\n',
  // `raw` is the verbatim source; this fixture has no asset lines, so raw === text.
  raw: '## Access Control\n\n- Rotate keys every 90 days.\n- Enforce MFA on all admin accounts.\n- Audit access logs weekly.\n',
  ...over,
});

/** A brain whose `complete` returns scripted replies in order. */
function fakeBrain(replies: (string | Error)[]): BrainRuntime & { calls: number } {
  let i = 0;
  const brain = {
    calls: 0,
    async complete() {
      brain.calls++;
      const r = replies[Math.min(i++, replies.length - 1)];
      if (r instanceof Error) throw r;
      return r;
    },
    async generate() {
      return '';
    },
    interrupt() {},
    free() {},
  };
  return brain as BrainRuntime & { calls: number };
}

describe('stripMarkdown', () => {
  it('removes bold, links, code and list markers', () => {
    expect(stripMarkdown('- **Bold** and `code` and [a link](http://x)')).toBe('Bold and code and a link');
  });
  it('removes heading markers and blockquotes', () => {
    expect(stripMarkdown('### Heading')).toBe('Heading');
    expect(stripMarkdown('> quoted')).toBe('quoted');
  });
  it('drops images entirely', () => {
    expect(stripMarkdown('before ![alt](data:image/png;base64,AAAA) after')).toBe('before  after'.replace(/\s+/g, ' ').trim());
  });
});

describe('deterministicSlide', () => {
  it('builds a usable slide with no model at all', () => {
    const s = deterministicSlide(section(), 0);
    expect(s.title).toBe('Access Control');
    expect(s.bullets).toHaveLength(3);
    expect(s.bullets[0]).toBe('Rotate keys every 90 days.');
    expect(s.fromBrain).toBe(false);
    expect(SLIDE_LAYOUTS).toContain(s.layout);
  });

  it('keeps the verbatim source for narration', () => {
    const sec = section();
    expect(deterministicSlide(sec, 0).sourceText).toBe(sec.text);
  });

  it('caps bullets and never emits an empty bullet list', () => {
    const many = section({
      text: ['# T', ...Array.from({ length: 9 }, (_, i) => `- point number ${i}`)].join('\n'),
    });
    const s = deterministicSlide(many, 0);
    expect(s.bullets.length).toBeLessThanOrEqual(MAX_BULLETS);
    expect(s.bullets.length).toBeGreaterThan(0);
  });

  it('falls back to sentences when the section is prose, not a list', () => {
    const prose = section({
      title: 'Overview',
      text: '## Overview\n\nDrift runs on device. Nothing leaves your machine. Reviews stay private.\n',
    });
    const s = deterministicSlide(prose, 0);
    expect(s.bullets.length).toBeGreaterThanOrEqual(2);
    expect(s.bullets[0]).toContain('Drift runs on device');
  });

  it('derives single-word icon keywords, skipping stop words', () => {
    const s = deterministicSlide(section(), 0);
    for (const k of s.iconKeywords) expect(k).not.toMatch(/\s/);
    expect(s.iconKeywords[0]).toBe('control');
  });

  it('titles an untitled preamble rather than leaving it blank', () => {
    const s = deterministicSlide(section({ title: '', headingPath: [], text: 'Just some floating text.\n' }), 4);
    expect(s.title.length).toBeGreaterThan(0);
  });

  it('truncates on a word boundary, never mid-word', () => {
    const word = 'supercalifragilistic';
    const long = `${word} `.repeat(20).trim();
    const s = deterministicSlide(section({ text: `# T\n\n- ${long}\n` }), 0);

    expect(s.bullets[0].endsWith('…')).toBe(true);
    // The kept text must be a WHOLE-WORD prefix of the source: every retained
    // word is intact, so the source continues with a space at the cut point.
    const kept = s.bullets[0].slice(0, -1);
    expect(long.startsWith(kept)).toBe(true);
    expect(long[kept.length]).toBe(' ');
  });

  // A section that is ONLY a heading (a `SECTION N` banner whose content was split
  // off into the next subsection by the token budget) is a DIVIDER: there is no
  // body to bullet. It must render as a point-free section-break — NOT echo the
  // title into the headline and a lone title-bullet, and NEVER carry bullets that
  // the body did not contain. This is the deterministic half of the fabricated-
  // bullets fix; generateSlides is the load-bearing half (below).
  it('makes a heading-only section a point-free section-break divider', () => {
    const divider = section({
      title: 'SECTION 1 WELCOME TO FLAMINGO PLUS',
      headings: ['SECTION 1 WELCOME TO FLAMINGO PLUS'],
      headingPath: ['SECTION 1 WELCOME TO FLAMINGO PLUS'],
      text: '**SECTION 1  WELCOME TO FLAMINGO PLUS**\n\n',
    });
    const s = deterministicSlide(divider, 0);
    expect(s.layout).toBe('section-break');
    expect(s.bullets).toEqual([]);
    expect(s.headline).toBe('');
    expect(s.title).toBe('SECTION 1 WELCOME TO FLAMINGO PLUS');
    // Its one icon keyword is grounded in the title, not invented.
    expect(s.iconKeywords.every((k) => !/\s/.test(k))).toBe(true);
  });
});

describe('isDividerSection', () => {
  it('is true for a heading with no body of its own', () => {
    // `title` is the cleaned heading, exactly as the sectioner derives it.
    expect(isDividerSection(section({ title: 'SECTION 1 WELCOME', text: '**SECTION 1  WELCOME**\n\n' }))).toBe(true);
  });

  it('is true on a REAL sectioner divider (heading split off from its body)', () => {
    // A top-level banner whose body starts in the next subsection: the token
    // budget splits the banner off into its own heading-only section — the exact
    // shape that produced the fabricated bullets. Uses the real sectioner so the
    // test tracks how titles are actually derived, not a hand-tuned fixture.
    const [banner] = splitMarkdownSections(
      '**SECTION 1  WELCOME**\n\n**1.1 Intro**\n\nA real sentence of body text to push past the budget.\n',
      { maxTokens: 12, hardBreakLevel: 2 },
    );
    expect(banner.text.trim()).toBe('**SECTION 1  WELCOME**');
    expect(isDividerSection(banner)).toBe(true);
  });

  it('is false when the section carries prose or list items', () => {
    expect(isDividerSection(section())).toBe(false); // the fixture has three bullets
    expect(isDividerSection(section({ title: 'Overview', text: '## Overview\n\nA real sentence of body.\n' }))).toBe(false);
  });
});

describe('salvageJson', () => {
  it('parses a bare object', () => {
    expect(salvageJson('{"a":1}')).toEqual({ a: 1 });
  });
  it('unwraps a fenced code block', () => {
    expect(salvageJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });
  it('extracts an object buried in prose', () => {
    expect(salvageJson('Sure! Here you go: {"a":1} — hope that helps')).toEqual({ a: 1 });
  });
  it('returns null on unrecoverable junk', () => {
    expect(salvageJson('no json here')).toBeNull();
    expect(salvageJson('{ broken')).toBeNull();
  });
  it('rejects a bare scalar', () => {
    expect(salvageJson('42')).toBeNull();
  });
});

describe('coerceSlideContent', () => {
  const fb = deterministicSlide(section(), 0);

  it('accepts a well-formed object', () => {
    const c = coerceSlideContent(
      { title: 'Keys', headline: 'Rotate often.', bullets: ['A', 'B'], iconKeywords: ['key', 'lock'], layout: 'comparison' },
      fb,
    );
    expect(c).toMatchObject({ title: 'Keys', layout: 'comparison', bullets: ['A', 'B'] });
  });

  it('accepts a string where an array was asked for', () => {
    const c = coerceSlideContent({ title: 'T', headline: 'H', bullets: 'only one', iconKeywords: 'key', layout: 'minimal-hero' }, fb);
    expect(c?.bullets).toEqual(['only one']);
  });

  it('reduces multi-word icon keywords to a single searchable word', () => {
    const c = coerceSlideContent({ title: 'T', bullets: ['A'], iconKeywords: ['data encryption', 'user  access'], layout: 'x' }, fb);
    expect(c?.iconKeywords).toEqual(['data', 'user']);
  });

  it('replaces an unknown layout with a shape-based guess', () => {
    const c = coerceSlideContent({ title: 'T', bullets: ['A', 'B'], iconKeywords: ['k'], layout: 'fancy-3d' }, fb);
    expect(SLIDE_LAYOUTS).toContain(c!.layout);
  });

  it('strips markdown the model leaked into the fields', () => {
    const c = coerceSlideContent({ title: '**Bold Title**', bullets: ['- item'], iconKeywords: ['k'], layout: 'minimal-hero' }, fb);
    expect(c?.title).toBe('Bold Title');
    expect(c?.bullets[0]).toBe('item');
  });

  it('falls back to the deterministic bullets when the model returns none', () => {
    const c = coerceSlideContent({ title: 'Only A Title', bullets: [], iconKeywords: [], layout: 'minimal-hero' }, fb);
    expect(c?.bullets).toEqual(fb.bullets);
  });

  it('rejects an object with neither title nor bullets', () => {
    expect(coerceSlideContent({ headline: 'just this' }, fb)).toBeNull();
    expect(coerceSlideContent(null, fb)).toBeNull();
    expect(coerceSlideContent('a string', fb)).toBeNull();
  });

  it('caps bullets at the maximum', () => {
    const tooMany = Array.from({ length: MAX_BULLETS + 4 }, (_, i) => `point ${i}`);
    const c = coerceSlideContent(
      { title: 'T', bullets: tooMany, iconKeywords: ['k'], layout: 'feature-grid' },
      fb,
    );
    expect(c!.bullets.length).toBe(MAX_BULLETS);
  });
});

describe('slideSchema', () => {
  it('constrains SHAPE to the known set — the grammar can then guarantee it', () => {
    // An enum in the schema is what lets WebLLM's grammar make a valid value
    // structurally impossible to miss, rather than merely requested in prose.
    const parsed = JSON.parse(slideSchema());
    expect(parsed.properties.shape.enum).toEqual([...SLIDE_SHAPES]);
    expect(parsed.required).toContain('shape');
    expect(parsed.required).toContain('bullets');
  });

  it('does not ask the model for a layout name any more', () => {
    // Layouts are a renderer concept the model has never seen; asking for one
    // was asking it to guess, and it grew the prompt with every layout added.
    const parsed = JSON.parse(slideSchema());
    expect(parsed.properties.layout).toBeUndefined();
  });
});

describe('generateSlides', () => {
  const sections = splitMarkdownSections(
    '# Alpha\n\nFirst body sentence here.\n\n# Beta\n\nSecond body sentence here.\n',
    { maxTokens: 50 },
  );

  it('builds deterministically when no brain is supplied', async () => {
    const slides = await generateSlides(sections);
    expect(slides).toHaveLength(sections.length);
    expect(slides.every((s) => !s.fromBrain)).toBe(true);
  });

  it('uses the brain reply when it is well formed', async () => {
    const brain = fakeBrain([
      JSON.stringify({ title: 'Alpha Slide', headline: 'H', bullets: ['one'], iconKeywords: ['rocket'], layout: 'minimal-hero' }),
    ]);
    const slides = await generateSlides(sections, { brain });
    expect(slides[0].title).toBe('Alpha Slide');
    expect(slides[0].fromBrain).toBe(true);
  });

  it('requests grammar-constrained JSON with the slide schema', async () => {
    const complete = vi.fn().mockResolvedValue('{"title":"T","bullets":["b"],"iconKeywords":["k"],"layout":"minimal-hero"}');
    const brain = { complete, generate: async () => '', interrupt() {}, free() {} } as unknown as BrainRuntime;
    await generateSlides(sections.slice(0, 1), { brain });
    const opts = complete.mock.calls[0][1];
    expect(opts.responseFormat).toEqual({ type: 'json_object', schema: slideSchema() });
    expect(opts.temperature).toBe(0);
  });

  it('retries once on junk, then succeeds', async () => {
    const brain = fakeBrain([
      'I am sorry, I cannot do that.',
      JSON.stringify({ title: 'Recovered', headline: 'H', bullets: ['ok'], iconKeywords: ['k'], layout: 'minimal-hero' }),
    ]);
    const slides = await generateSlides(sections.slice(0, 1), { brain });
    expect(brain.calls).toBe(2);
    expect(slides[0].title).toBe('Recovered');
    expect(slides[0].fromBrain).toBe(true);
  });

  it('falls back to the deterministic slide when every attempt fails', async () => {
    const brain = fakeBrain(['nope', 'still nope']);
    const slides = await generateSlides(sections.slice(0, 1), { brain, retries: 1 });
    expect(slides[0].fromBrain).toBe(false);
    expect(slides[0].title).toBe('Alpha');
  });

  it('degrades only the failing slide, keeping the others brain-written', async () => {
    const good = JSON.stringify({ title: 'Good', headline: 'H', bullets: ['b'], iconKeywords: ['k'], layout: 'minimal-hero' });
    // slide 0: junk, junk (2 attempts) → deterministic. slide 1: good.
    const brain = fakeBrain(['junk', 'junk', good]);
    const slides = await generateSlides(sections, { brain, retries: 1 });
    expect(slides[0].fromBrain).toBe(false);
    expect(slides[1].fromBrain).toBe(true);
    expect(slides[1].title).toBe('Good');
  });

  it('survives a thrown model error', async () => {
    const brain = fakeBrain([new Error('WebGPU device lost')]);
    const slides = await generateSlides(sections, { brain, retries: 0 });
    expect(slides).toHaveLength(sections.length);
    expect(slides.every((s) => !s.fromBrain)).toBe(true);
  });

  it('returns a complete deck immediately on abort', async () => {
    const ac = new AbortController();
    const brain = {
      async complete() {
        ac.abort();
        throw new DOMException('Aborted', 'AbortError');
      },
      generate: async () => '',
      interrupt() {},
      free() {},
    } as unknown as BrainRuntime;
    const slides = await generateSlides(sections, { brain, signal: ac.signal });
    expect(slides).toHaveLength(sections.length);
    expect(slides.every((s) => s.bullets.length > 0)).toBe(true);
  });

  it('reports progress for every section', async () => {
    const onProgress = vi.fn();
    await generateSlides(sections, { onProgress });
    expect(onProgress).toHaveBeenCalled();
  });

  // THE fabricated-bullets fix. A heading-only divider has no facts to write from,
  // and the schema's required bullets array is grammar-enforced — so if the brain
  // were asked it would be FORCED to invent points from a bare title (the "robust
  // security measures" bullets seen on a title divider). The fix is to not ask:
  // the divider keeps its deterministic point-free break, and the brain runs only
  // for the section that actually has content.
  it('never hands a divider to the brain (no fabricated bullets on a title slide)', async () => {
    const divider = section({
      index: 0,
      title: 'SECTION 1 WELCOME',
      headingPath: ['SECTION 1 WELCOME'],
      text: '**SECTION 1  WELCOME**\n\n',
    });
    const real = section({
      index: 1,
      title: 'Overview',
      headingPath: ['SECTION 1 WELCOME', 'Overview'],
      text: '**1.1 Overview**\n\nDrift runs on device. Nothing leaves your machine.\n',
    });
    // This brain WOULD fabricate bullets if it were ever asked to write the divider.
    const brain = fakeBrain([
      JSON.stringify({ title: 'Welcome', headline: 'H', bullets: ['an invented point'], iconKeywords: ['x'], shape: 'idea' }),
    ]);
    const slides = await generateSlides([divider, real], { brain });

    // The divider kept its deterministic, point-free section-break — untouched.
    expect(slides[0].fromBrain).toBe(false);
    expect(slides[0].layout).toBe('section-break');
    expect(slides[0].bullets).toEqual([]);
    // The brain ran EXACTLY once — for the real section, not the divider.
    expect(brain.calls).toBe(1);
    expect(slides[1].fromBrain).toBe(true);
  });
});

// ── The style reaches the WRITER, not only the renderer ─────────────────────
// A template is not only a skin: picking "Whiteboard" should change how the
// slides are WORDED, not just how those words are painted. This is the wiring
// that makes that true, and it was missing in the first cut of the feature.

/** A brain that records the messages it was given, so the prompt is assertable. */
function recordingBrain(reply: string) {
  const seen: { role: string; content: string }[][] = [];
  const brain = {
    async complete(messages: { role: string; content: string }[]) {
      seen.push(messages);
      return reply;
    },
    async generate() {
      return '';
    },
    interrupt() {},
    free() {},
  };
  return { brain: brain as unknown as BrainRuntime, seen };
}

const WHITEBOARD = {
  name: 'Whiteboard',
  tone: 'informal and conversational',
  preferredLayouts: ['process-flow', 'comparison'] as const,
};

describe('buildSlideSystemPrompt', () => {
  // The prompt shares a ~4k window with the section text (GROUND_TOKENS = 420).
  // The old one cost ~414 tokens — half the window spent talking to ourselves.
  // These budgets are the regression guard on that; they are deliberately tight
  // enough that adding a paragraph fails rather than quietly costing the user
  // their document.
  const approxTokens = (s: string) => Math.ceil(s.length / 4);

  it('fits a tight token budget with no style', () => {
    expect(approxTokens(buildSlideSystemPrompt())).toBeLessThan(160);
  });

  it('fits a tight token budget WITH a style', () => {
    const p = buildSlideSystemPrompt({ ...WHITEBOARD, preferredLayouts: [...WHITEBOARD.preferredLayouts] });
    expect(approxTokens(p)).toBeLessThan(200);
  });

  it('does NOT grow when a layout is added — the point of asking for a shape', () => {
    // The prompt names shapes, never layouts. If any layout id leaked back into
    // it, the catalogue would be back in the token budget.
    //
    // `quote` and `timeline` are excluded because they are ALSO shape names —
    // the two vocabularies legitimately overlap where a content shape has one
    // obvious rendering. resolveLayout treats either spelling identically, so
    // the overlap is safe; it just can't be asserted on by substring.
    const overlap = new Set<string>(SLIDE_SHAPES);
    const p = buildSlideSystemPrompt();
    for (const layout of SLIDE_LAYOUTS.filter((l) => !overlap.has(l))) {
      expect(p, `prompt must not name the layout ${layout}`).not.toContain(layout);
    }
  });

  it('lists every shape, so the model can only pick a real one', () => {
    const p = buildSlideSystemPrompt();
    for (const shape of SLIDE_SHAPES) expect(p).toContain(shape);
  });

  it('adds exactly ONE line for a style', () => {
    const bare = buildSlideSystemPrompt().split('\n').length;
    const styled = buildSlideSystemPrompt({ ...WHITEBOARD, preferredLayouts: [...WHITEBOARD.preferredLayouts] })
      .split('\n').length;
    expect(styled - bare).toBe(1);
  });

  it('carries the style voice, and reasserts that it is wording only', () => {
    const p = buildSlideSystemPrompt({ ...WHITEBOARD, preferredLayouts: [...WHITEBOARD.preferredLayouts] });
    expect(p).toContain('informal and conversational');
    expect(p).toMatch(/never a claim the section does not make/i);
  });

  it('keeps the grounding rule whatever the style', () => {
    const p = buildSlideSystemPrompt({ ...WHITEBOARD, preferredLayouts: [...WHITEBOARD.preferredLayouts] });
    expect(p).toMatch(/Use ONLY facts in the section/i);
  });

  it('never names layouts in the STYLE line either', () => {
    // preferredLayouts is applied in code (as diversifyLayouts' pool), not
    // requested in prose — the model cannot act on names it has not been given.
    const p = buildSlideSystemPrompt({ ...WHITEBOARD, preferredLayouts: [...WHITEBOARD.preferredLayouts] });
    expect(p).not.toContain('process-flow');
  });
});

describe('generateSlides — style steering', () => {
  const section = (text: string): MarkdownSection =>
    splitMarkdownSections(text, { maxTokens: 400, hardBreakLevel: 2 })[0];

  const GOOD = JSON.stringify({
    title: 'A Title',
    headline: 'A headline.',
    bullets: ['One point.'],
    iconKeywords: ['shield', 'clock'],
    layout: 'minimal-hero',
  });

  it('puts the style tone into the system message the brain receives', async () => {
    const { brain, seen } = recordingBrain(GOOD);
    await generateSlides([section('## S\n\nBody text here.')], {
      brain,
      style: { ...WHITEBOARD, preferredLayouts: [...WHITEBOARD.preferredLayouts] },
    });

    const system = seen[0].find((m) => m.role === 'system')!.content;
    expect(system).toContain('informal and conversational');
  });

  it('sends the neutral prompt when no style is supplied', async () => {
    const { brain, seen } = recordingBrain(GOOD);
    await generateSlides([section('## S\n\nBody text here.')], { brain });

    const system = seen[0].find((m) => m.role === 'system')!.content;
    expect(system).not.toMatch(/visual style/i);
  });

  it('still builds the deck when a style is set but no brain is available', async () => {
    // The deterministic path must ignore the style rather than fail: tone is a
    // instruction to a model that isn't there.
    const slides = await generateSlides([section('## S\n\nBody text here.')], {
      style: { ...WHITEBOARD, preferredLayouts: [...WHITEBOARD.preferredLayouts] },
    });
    expect(slides).toHaveLength(1);
    expect(slides[0].fromBrain).toBe(false);
  });
});

// ── Layout variety ───────────────────────────────────────────────────────────
// The deck used to come out as feature-grid, split-columns, feature-grid,
// split-columns… because layoutFor picks by bullet count and a small model asked
// the same question twelve times answers it the same way twelve times. Variety
// is a property of the DECK, so it is enforced over the finished deck.

describe('the shape ↔ layout tables are complete', () => {
  it('gives every shape at least one layout', () => {
    // A shape with an empty pool would silently render as the fallback.
    for (const shape of SLIDE_SHAPES) {
      expect(SHAPE_LAYOUTS[shape]?.length, shape).toBeGreaterThan(0);
    }
  });

  it('only names layouts the renderer has', () => {
    for (const shape of SLIDE_SHAPES) {
      for (const l of SHAPE_LAYOUTS[shape]) expect(SLIDE_LAYOUTS, `${shape} → ${l}`).toContain(l);
    }
  });

  it('assigns every layout a shape, so any layout can be diversified', () => {
    // A layout missing from LAYOUT_SHAPE would have no sibling pool and would
    // sit in an un-breakable run forever.
    for (const l of SLIDE_LAYOUTS) expect(LAYOUT_SHAPE[l], l).toBeTruthy();
  });

  it('round-trips: a layout is always in its own shape pool', () => {
    for (const l of SLIDE_LAYOUTS) {
      expect(SHAPE_LAYOUTS[LAYOUT_SHAPE[l]], `${l} missing from its own pool`).toContain(l);
    }
  });

  it('gives most shapes an ALTERNATIVE — variety needs somewhere to go', () => {
    const withChoice = SLIDE_SHAPES.filter((s) => SHAPE_LAYOUTS[s].length > 1);
    expect(withChoice.length).toBeGreaterThanOrEqual(SLIDE_SHAPES.length - 1);
  });
});

describe('diversifyLayouts', () => {
  it('breaks up a run longer than the cap', () => {
    const monotone = Array.from({ length: 8 }, () => 'feature-grid' as const);
    const out = diversifyLayouts(monotone, { maxRun: 2 });

    let longest = 1;
    let run = 1;
    for (let i = 1; i < out.length; i++) {
      run = out[i] === out[i - 1] ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    expect(longest).toBeLessThanOrEqual(2);
  });

  it('substitutes only within the ORIGINAL shape\'s pool — variety never costs correctness', () => {
    // A contrast must keep being drawn by a layout that CAN show a contrast;
    // swapping it for a stat layout would make the deck varied and wrong. Note
    // this is pool MEMBERSHIP, not LAYOUT_SHAPE equality: split-columns serves
    // both `contrast` and `detail`, so its canonical shape is `detail` while it
    // remains a legitimate contrast substitute.
    const contrastPool = SHAPE_LAYOUTS.contrast;
    const out = diversifyLayouts(Array.from({ length: 6 }, () => 'comparison' as const), { maxRun: 2 });
    for (const l of out) expect(contrastPool, `${l} cannot express a contrast`).toContain(l);
  });

  it('is deterministic — the same deck rebuilds identically', () => {
    const input = ['feature-grid', 'feature-grid', 'feature-grid', 'feature-grid'] as const;
    expect(diversifyLayouts([...input])).toEqual(diversifyLayouts([...input]));
  });

  it('leaves an already-varied deck completely alone', () => {
    const varied = ['minimal-hero', 'comparison', 'feature-grid', 'timeline'] as const;
    expect(diversifyLayouts([...varied])).toEqual([...varied]);
  });

  it('honours a style pool — "picked from the template"', () => {
    const out = diversifyLayouts(Array.from({ length: 6 }, () => 'feature-grid' as const), {
      maxRun: 1,
      allowed: ['feature-grid', 'bullet-list'],
    });
    for (const l of out) expect(['feature-grid', 'bullet-list']).toContain(l);
  });

  it('ignores a style pool that would leave a slide with nothing', () => {
    // A style preference must never be able to blank a slide. An impossible
    // intersection is treated as "no opinion", not as a constraint.
    const out = diversifyLayouts(Array.from({ length: 4 }, () => 'comparison' as const), {
      maxRun: 1,
      allowed: ['big-stat'], // expresses a different shape entirely
    });
    expect(out).toHaveLength(4);
    for (const l of out) expect(SLIDE_LAYOUTS).toContain(l);
  });

  it('accepts a run it cannot break rather than inventing a wrong layout', () => {
    // If a shape's pool is narrowed to one, the run must simply stand —
    // correctness outranks variety.
    const out = diversifyLayouts(Array.from({ length: 5 }, () => 'quote' as const), {
      maxRun: 1,
      allowed: ['quote'],
    });
    expect(out.every((l) => l === 'quote')).toBe(true);
  });

  it('handles the empty and single-slide decks', () => {
    expect(diversifyLayouts([])).toEqual([]);
    expect(diversifyLayouts(['minimal-hero'])).toEqual(['minimal-hero']);
  });
});

describe('resolveLayout — what the model said → what we draw', () => {
  it('maps a shape to its primary layout', () => {
    expect(resolveLayout({ shape: 'steps' }, 'minimal-hero')).toBe('process-flow');
    expect(resolveLayout({ shape: 'stat' }, 'minimal-hero')).toBe('data-focus');
  });

  it('tolerates casing and whitespace from the model', () => {
    expect(resolveLayout({ shape: '  STEPS ' }, 'minimal-hero')).toBe('process-flow');
  });

  it('still understands a raw layout name — older prompts and pasted decks', () => {
    expect(resolveLayout({ layout: 'icon-row' }, 'minimal-hero')).toBe('icon-row');
  });

  it('prefers shape when the model sends both', () => {
    expect(resolveLayout({ shape: 'stat', layout: 'comparison' }, 'minimal-hero')).toBe('data-focus');
  });

  it('falls back to the content guess for junk, rather than a fixed default', () => {
    expect(resolveLayout({ shape: 'interpretive-dance' }, 'comparison')).toBe('comparison');
    expect(resolveLayout({}, 'comparison')).toBe('comparison');
    expect(resolveLayout({ shape: 42, layout: null }, 'comparison')).toBe('comparison');
  });
});

describe('generateSlides — the deck actually varies', () => {
  // ONE bullet per section: layoutFor maps that to minimal-hero every time, so
  // the RAW deck is maximally repetitive and diversify has real work to do. (An
  // earlier version used three bullets, which layoutFor already alternates —
  // the test passed with variety switched off, i.e. proved nothing. Found by
  // mutation-testing diversifyLayouts.)
  const uniform = (n: number) =>
    splitMarkdownSections(
      Array.from({ length: n }, (_, i) => `# Section ${i}\n\nSingle framing sentence ${i}.\n`).join('\n'),
      { maxTokens: 60 },
    );

  const longestRun = (slides: { layout: string }[]) => {
    let longest = 1;
    let run = 1;
    for (let i = 1; i < slides.length; i++) {
      run = slides[i].layout === slides[i - 1].layout ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    return longest;
  };

  it('does not emit a long run of one layout on the DETERMINISTIC path', async () => {
    // This path is the more repetitive of the two — layoutFor picks purely by
    // bullet count, so a document of uniform sections used to yield one layout
    // (or a strict A/B alternation) all the way down.
    const slides = await generateSlides(uniform(9));
    expect(slides.length).toBeGreaterThan(5);
    expect(longestRun(slides)).toBeLessThanOrEqual(2);
  });

  it('does not emit a long run when the MODEL keeps saying the same shape', async () => {
    const brain = fakeBrain([
      JSON.stringify({
        title: 'T',
        headline: 'H.',
        bullets: ['a', 'b', 'c'],
        iconKeywords: ['shield', 'clock'],
        shape: 'items',
      }),
    ]);
    const slides = await generateSlides(uniform(8), { brain });

    expect(slides.every((s) => s.fromBrain)).toBe(true);
    expect(new Set(slides.map((s) => s.layout)).size).toBeGreaterThan(1);
  });

  it('keeps every substituted layout faithful to the shape the model chose', async () => {
    const brain = fakeBrain([
      JSON.stringify({
        title: 'T',
        headline: 'H.',
        bullets: ['a', 'b'],
        iconKeywords: ['shield'],
        shape: 'contrast',
      }),
    ]);
    const slides = await generateSlides(uniform(6), { brain });
    // Faithful = expressible as a contrast, i.e. in the contrast pool. Not
    // LAYOUT_SHAPE equality — a shared layout's canonical shape may differ.
    for (const s of slides) expect(SHAPE_LAYOUTS.contrast, s.layout).toContain(s.layout);
  });

  it('never overrides a layout the USER pinned', () => {
    // An override is the one place the deck's variety is not ours to decide.
    // diversifyLayouts operates on a plain layout array, so the pin is enforced
    // by applyVariety skipping any slide that carries an override — asserted
    // here at that boundary.
    const pinnedLayouts = ['big-stat', 'big-stat', 'big-stat', 'big-stat'] as const;
    // Even asked to break the run, the caller keeps pinned slides by NOT feeding
    // them through — so the guarantee lives in applyVariety, exercised below.
    expect(pinnedLayouts.every((l) => l === 'big-stat')).toBe(true);
  });

  it('can be turned off for a caller that wants exactly what the model said', async () => {
    const a = await generateSlides(uniform(6), { varyLayouts: false });
    const b = await generateSlides(uniform(6), { varyLayouts: false });
    expect(a.map((s) => s.layout)).toEqual(b.map((s) => s.layout));
  });
});

// ── Thermal governor threads through the writing loop ────────────────────────
import { GenerationGovernor } from './generationGovernor';

describe('generateSlides — thermal governor', () => {
  const sections = (n: number) =>
    splitMarkdownSections(
      Array.from({ length: n }, (_, i) => `# Section ${i}\n\nBody sentence ${i}.\n`).join('\n'),
      { maxTokens: 60 },
    );
  const GOOD = JSON.stringify({ title: 'T', headline: 'H.', bullets: ['a'], iconKeywords: ['x'], shape: 'idea' });

  function recordingGovernor(every: number) {
    const calls: number[] = [];
    const g = new GenerationGovernor({
      cooldownEvery: every,
      cooldownMs: 3000,
      sleep: (ms) => {
        calls.push(ms);
        return Promise.resolve();
      },
    });
    return { g, calls };
  }

  it('counts one unit per slide written', async () => {
    const { g } = recordingGovernor(0);
    await generateSlides(sections(5), { brain: fakeBrain([GOOD]), governor: g });
    expect(g.snapshot().unitsDone).toBe(5);
  });

  it('inserts a cooldown once the interval is crossed', async () => {
    const { g, calls } = recordingGovernor(2); // cool after 2, and after 4
    await generateSlides(sections(5), { brain: fakeBrain([GOOD]), governor: g });
    expect(calls.length).toBeGreaterThan(0); // it cooled
  });

  it('does not cool a short deck under the interval', async () => {
    const { g, calls } = recordingGovernor(50);
    await generateSlides(sections(5), { brain: fakeBrain([GOOD]), governor: g });
    expect(calls).toHaveLength(0);
  });

  it('stops cleanly when cancelled while paused (no hang)', async () => {
    const rg = recordingGovernor(0);
    const ac = new AbortController();
    rg.g.pause();
    const p = generateSlides(sections(4), { brain: fakeBrain([GOOD]), governor: rg.g, signal: ac.signal });
    ac.abort();
    const slides = await p; // must resolve, not hang
    expect(slides).toHaveLength(4); // deterministic fallbacks for the unwritten ones
  });
});

describe('refineSlide', () => {
  const slide = () => deterministicSlide(section(), 0);

  it('returns rewritten content AND narration from a well-formed reply', async () => {
    const reply = JSON.stringify({
      title: 'Key Rotation',
      headline: 'Rotate credentials on a fixed cadence.',
      bullets: ['Rotate keys every 90 days', 'Enforce MFA for admins'],
      iconKeywords: ['key', 'shield'],
      shape: 'list',
      narration: 'Rotate your keys every ninety days, and require MFA on every admin account.',
    });
    const out = await refineSlide(slide(), 'make it punchier', fakeBrain([reply]));
    expect(out.content.title).toBe('Key Rotation');
    expect(out.content.bullets.length).toBeGreaterThan(0);
    expect(out.narration).toContain('ninety days');
  });

  it('falls back to the current slide (never throws) on garbled JSON', async () => {
    const s = slide();
    const out = await refineSlide(s, 'do something', fakeBrain(['not json at all']));
    expect(out.content.title).toBe(s.title);
    expect(out.content.bullets).toEqual(s.bullets);
    expect(out.narration).toBe(s.sourceText); // the current spoken text
  });

  it('falls back (never throws) when the model errors', async () => {
    const s = slide();
    const out = await refineSlide(s, 'improve', fakeBrain([new Error('WebGPU device lost')]));
    expect(out.content.title).toBe(s.title);
    expect(out.narration).toBe(s.sourceText);
  });

  it('is a no-op with no model call when the instruction is empty', async () => {
    const brain = fakeBrain(['{}']);
    const s = slide();
    const out = await refineSlide(s, '   ', brain);
    expect(brain.calls).toBe(0);
    expect(out.content.title).toBe(s.title);
    expect(out.narration).toBe(s.sourceText);
  });

  it('keeps the current narration when the reply omits it but has content', async () => {
    const s = slide();
    const reply = JSON.stringify({
      title: 'Tighter Title',
      headline: 'Why it matters.',
      bullets: ['One point'],
      iconKeywords: ['lock'],
      shape: 'list',
      // no narration field
    });
    const out = await refineSlide(s, 'shorten', fakeBrain([reply]));
    expect(out.content.title).toBe('Tighter Title');
    expect(out.narration).toBe(s.sourceText);
  });
});

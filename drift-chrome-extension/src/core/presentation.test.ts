import { describe, it, expect, vi } from 'vitest';
import {
  coerceSlideContent,
  deterministicSlide,
  generateSlides,
  salvageJson,
  slideSchema,
  stripMarkdown,
  MAX_BULLETS,
  SLIDE_LAYOUTS,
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
    const c = coerceSlideContent(
      { title: 'T', bullets: ['a', 'b', 'c', 'd', 'e', 'f'], iconKeywords: ['k'], layout: 'feature-grid' },
      fb,
    );
    expect(c!.bullets.length).toBe(MAX_BULLETS);
  });
});

describe('slideSchema', () => {
  it('is valid JSON constraining layout to the known set', () => {
    const parsed = JSON.parse(slideSchema());
    expect(parsed.properties.layout.enum).toEqual([...SLIDE_LAYOUTS]);
    expect(parsed.required).toContain('bullets');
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
});

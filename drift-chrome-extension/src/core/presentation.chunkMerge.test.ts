// Reading a big section in FULL: chunk → write each → merge into one slide.
//
// The writer grounds on GROUND_TOKENS of text per call. A section larger than that
// used to be truncated to its head, so the slide represented only its opening.
// Now the section is split into chunks that each fit, a slide JSON is written per
// chunk, and the JSONs are merged back into the ONE slide the section owns
// (1 slide = 1 section). These tests pin the chunker, the merge priority, and the
// end-to-end guarantee that every chunk is actually read.

import { describe, it, expect } from 'vitest';
import {
  chunkForWriter,
  mergeSlideContents,
  generateSlides,
  deterministicSlide,
  GROUND_TOKENS,
  MAX_BULLETS,
  type SlideContent,
} from './presentation';
import { estimateTokens } from './chatContext';
import type { MarkdownSection } from './markdownSections';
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
  text: '## Access Control\n\n- Rotate keys every 90 days.\n- Enforce MFA on all admin accounts.\n',
  raw: '## Access Control\n\n- Rotate keys every 90 days.\n- Enforce MFA on all admin accounts.\n',
  ...over,
});

/** A brain whose `complete` returns scripted replies in order (one per call). */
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

/** A section whose prose comfortably exceeds one grounding budget, in paragraphs. */
function bigSectionText(): string {
  const para = (n: number) =>
    `Paragraph ${n} explains a distinct policy in careful and deliberately verbose prose. ` +
    `It restates the rule, gives the rationale behind the rule, and then walks through an ` +
    `example so the reader is left in no doubt about how the rule is meant to be applied daily.`;
  return `## Big Section\n\n${Array.from({ length: 10 }, (_, i) => para(i + 1)).join('\n\n')}\n`;
}

describe('chunkForWriter', () => {
  it('returns a section that already fits as a single chunk (the common case)', () => {
    const s = section().text;
    expect(estimateTokens(s)).toBeLessThan(GROUND_TOKENS);
    expect(chunkForWriter(s, GROUND_TOKENS)).toEqual([s]);
  });

  it('splits an oversized section into chunks that each fit the budget', () => {
    const text = bigSectionText();
    expect(estimateTokens(text)).toBeGreaterThan(GROUND_TOKENS);
    const chunks = chunkForWriter(text, GROUND_TOKENS);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(estimateTokens(c)).toBeLessThanOrEqual(GROUND_TOKENS);
  });

  it('loses no words — the chunks together carry every word of the section', () => {
    const text = bigSectionText();
    const words = (s: string) => s.split(/\s+/).filter(Boolean);
    const original = words(text).sort();
    const combined = words(chunkForWriter(text, GROUND_TOKENS).join('\n\n')).sort();
    expect(combined).toEqual(original);
  });

  it('caps the chunk count so a pathological section cannot fan out calls', () => {
    // A huge section against a tiny budget would otherwise be dozens of chunks.
    const huge = Array.from({ length: 200 }, (_, i) => `Sentence number ${i} with several words in it.`).join(' ');
    expect(chunkForWriter(huge, 20).length).toBeLessThanOrEqual(6);
  });

  it('never splits a word, even a monster with no sentence breaks', () => {
    const run = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
    const chunks = chunkForWriter(run, 30);
    expect(chunks.join(' ').split(/\s+/).sort()).toEqual(run.split(/\s+/).sort());
  });
});

describe('mergeSlideContents', () => {
  const content = (over: Partial<SlideContent>): SlideContent => ({
    title: 'T',
    headline: 'H',
    bullets: ['b'],
    iconKeywords: ['lead'],
    layout: 'feature-grid',
    ...over,
  });
  const fb = deterministicSlide(section(), 0);

  it('returns the single part unchanged (the ordinary one-chunk merge is a no-op)', () => {
    const only = content({ title: 'Only', bullets: ['x'] });
    expect(mergeSlideContents([only], fb)).toBe(only);
  });

  it('falls back to the whole-section slide when no chunk produced content', () => {
    const merged = mergeSlideContents([], fb);
    expect(merged.title).toBe(fb.title);
    expect(merged.bullets).toEqual(fb.bullets);
  });

  it('takes the title and headline from the first chunk', () => {
    const a = content({ title: 'First Title', headline: 'First headline' });
    const b = content({ title: 'Second Title', headline: 'Second headline' });
    const merged = mergeSlideContents([a, b], fb);
    expect(merged.title).toBe('First Title');
    expect(merged.headline).toBe('First headline');
  });

  it('unions bullets across chunks in reading order and dedupes near-duplicates', () => {
    const a = content({ bullets: ['Rotate keys', 'Enforce MFA'], iconKeywords: ['lead', 'k1', 'k2'] });
    const b = content({ bullets: ['enforce mfa!', 'Audit logs'], iconKeywords: ['lead2', 'k3', 'k4'] });
    const merged = mergeSlideContents([a, b], fb);
    expect(merged.bullets).toEqual(['Rotate keys', 'Enforce MFA', 'Audit logs']); // 'enforce mfa!' deduped
  });

  it('downsamples to MAX_BULLETS while keeping the first and last points (whole-section coverage)', () => {
    // More points than the cap, so the downsample actually fires.
    const a = content({ bullets: Array.from({ length: MAX_BULLETS }, (_, i) => `A${i}`) });
    const b = content({ bullets: ['B0', 'B1', 'B2'] });
    const merged = mergeSlideContents([a, b], fb);
    expect(merged.bullets.length).toBe(MAX_BULLETS);
    expect(merged.bullets[0]).toBe('A0');
    expect(merged.bullets[merged.bullets.length - 1]).toBe('B2');
  });

  it('keeps the icon keyword aligned to each surviving bullet', () => {
    const a = content({ bullets: ['Alpha', 'Beta'], iconKeywords: ['leadA', 'iconAlpha', 'iconBeta'] });
    const b = content({ bullets: ['Gamma'], iconKeywords: ['leadB', 'iconGamma'] });
    const merged = mergeSlideContents([a, b], fb);
    // lead keyword from the first chunk, then one per kept bullet in order.
    expect(merged.iconKeywords[0]).toBe('leadA');
    expect(merged.iconKeywords.slice(1)).toEqual(['iconAlpha', 'iconBeta', 'iconGamma']);
  });

  it('picks the layout by majority vote, breaking ties toward the first chunk', () => {
    const grid = content({ layout: 'feature-grid' });
    const list = content({ layout: 'bullet-list' });
    expect(mergeSlideContents([grid, grid, list], fb).layout).toBe('feature-grid'); // majority
    expect(mergeSlideContents([content({ layout: 'comparison' }), content({ layout: 'quote' })], fb).layout).toBe(
      'comparison', // tie → first
    );
  });
});

describe('generateSlides reads a big section across chunks and merges them', () => {
  it('calls the brain once per chunk and the slide draws points from every chunk', async () => {
    const big = section({ title: 'Big Section', headingPath: ['SECTION 9', 'Big'], text: bigSectionText() });
    const chunks = chunkForWriter(big.text, GROUND_TOKENS);
    expect(chunks.length).toBeGreaterThan(1);

    const markers = ['Alphaword', 'Bravoword', 'Charlieword', 'Deltaword', 'Echoword', 'Foxword'];
    const replies = chunks.map((_, k) =>
      JSON.stringify({
        title: 'Big Section',
        headline: 'Why it matters',
        bullets: [`Point about ${markers[k]} one`, `Point about ${markers[k]} two`],
        iconKeywords: ['shield', 'lock', 'clock'],
        shape: 'items',
      }),
    );
    const brain = fakeBrain(replies);

    const [slide] = await generateSlides([big], { brain, retries: 0 });

    // Every chunk was actually read — the whole section reached the model.
    expect(brain.calls).toBe(chunks.length);
    expect(slide.fromBrain).toBe(true);
    // The merged slide represents the section start-to-end, not just its opening.
    const joined = slide.bullets.join(' | ');
    expect(joined).toContain(markers[0]);
    expect(joined).toContain(markers[chunks.length - 1]);
    expect(slide.bullets.length).toBeLessThanOrEqual(MAX_BULLETS);
  });

  it('keeps the whole-section deterministic slide when every chunk fails to parse', async () => {
    const big = section({ title: 'Big Section', text: bigSectionText() });
    const chunks = chunkForWriter(big.text, GROUND_TOKENS);
    const brain = fakeBrain(chunks.map(() => 'not json at all'));

    const [slide] = await generateSlides([big], { brain, retries: 0 });
    expect(slide.fromBrain).toBe(false);
    // Deterministic content is derived from the WHOLE section (never truncated).
    expect(slide.bullets.length).toBeGreaterThan(0);
  });
});

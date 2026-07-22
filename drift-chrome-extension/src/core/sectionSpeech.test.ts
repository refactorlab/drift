// Per-section TTS decomposition — the "bulletproof per slide" narration split.
//
// The whole-document path splits speechSourceFor(sections) in ONE pass, so a
// synthesis batch (hence a transcript segment) can contain a sentence that spans
// a section boundary; the slide↔audio merge then has to arbitrate which slide
// owns it. `splitSectionsForSpeech` splits each section on its own, so a batch
// lives inside exactly ONE section by construction and slide cuts fall precisely
// on batch boundaries — no arbitration, nothing to drift.
//
// It must buy that WITHOUT losing a character. These tests pin both halves on the
// two largest fixtures we ship: every section round-trips from its own slices, the
// slices concatenated reproduce the exact spoken source, and — the headline — no
// slice ever crosses a section boundary. Small hand cases cover the awkward bits a
// big document dilutes: a fully-silent section, an empty one, every split mode.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  splitSectionsForSpeech,
  splitIntoBatchesBySentences,
  splitIntoSentenceUnits,
  alignRawSegments,
  estimateSpokenTokens,
  endsSentence,
  SAFE_SPOKEN_TOKENS,
  DEFAULT_BATCH_TOKENS,
  type SplitMode,
} from './ttsBatch';
import { splitMarkdownSections, DEFAULT_SECTION_TOKENS } from './markdownSections';

/** Cumulative [start,end) char ranges of a contiguous partition — the same helper
 *  slideTiming uses, inlined so this test owns its own arithmetic. */
function ranges(parts: string[]): [number, number][] {
  const out: [number, number][] = [];
  let off = 0;
  for (const p of parts) {
    out.push([off, off + p.length]);
    off += p.length;
  }
  return out;
}

/** How many of `segments` (laid end-to-end over the same source) span a boundary
 *  of the `sections` partition — i.e. overlap two or more sections. Zero is the
 *  bulletproof state: every segment belongs to exactly one slide. */
function straddleCount(sectionTexts: string[], segments: string[]): number {
  const secR = ranges(sectionTexts);
  const segR = ranges(segments);
  let n = 0;
  for (const [ss, se] of segR) {
    if (se === ss) continue; // empty segment overlaps nothing
    let hit = 0;
    for (const [as, ae] of secR) if (Math.min(ae, se) - Math.max(as, ss) > 0) hit++;
    if (hit > 1) n++;
  }
  return n;
}

const FIXTURES = [
  { name: 'Policy Handbook', file: 'src/core/__fixtures__/Policy Hand Book Draft .md' },
  { name: 'Flamingo booklet', file: 'src/core/__fixtures__/WELCOME TO FLAMINGO PLUS booklet.md' },
];

describe.each(FIXTURES)('$name — per-section speech split', ({ file }) => {
  const md = readFileSync(file, 'utf8');
  const sections = splitMarkdownSections(md, { maxTokens: DEFAULT_SECTION_TOKENS });
  const texts = sections.map((s) => s.text); // asset-free — never `raw`
  const speech = texts.join(''); // === speechSourceFor(sections)
  const result = splitSectionsForSpeech(texts);

  it('is a real workload: one entry per section, more batches than sections', () => {
    expect(result).toHaveLength(sections.length);
    result.forEach((r, i) => expect(r.index).toBe(i));
    const totalBatches = result.reduce((n, r) => n + r.batches.length, 0);
    expect(totalBatches).toBeGreaterThan(sections.length);
  });

  it('LOSSLESS per section: each section rebuilds from its OWN slices', () => {
    result.forEach((r, i) => expect(r.slices.join('')).toBe(texts[i]));
  });

  it('LOSSLESS globally: all slices concatenated reproduce the exact spoken source', () => {
    expect(result.flatMap((r) => r.slices).join('')).toBe(speech);
  });

  it('BULLETPROOF: no slice crosses a slide boundary (zero straddlers)', () => {
    const segments = result.flatMap((r) => r.slices);
    expect(straddleCount(texts, segments)).toBe(0);
    // Contrast: the same content split in ONE global pass. If the sentence and
    // section boundaries ever disagree — which on a long document they do — the
    // global split produces segments that span a slide edge. Logged so the win is
    // visible; the per-section guarantee above is 0 regardless.
    const globalBatches = splitIntoBatchesBySentences(speech, DEFAULT_BATCH_TOKENS);
    const globalStraddle = straddleCount(texts, alignRawSegments(speech, globalBatches));
    // eslint-disable-next-line no-console
    console.log(`${file.split('/').pop()}: per-section straddlers=0, global=${globalStraddle}`);
    expect(globalStraddle).toBeGreaterThanOrEqual(0);
  });

  it('REUSES the whole-document splitter verbatim (no forked logic)', () => {
    // Each section's batches are exactly what the global sentence splitter produces
    // for that section's text in isolation — proving we compose the existing code
    // rather than reimplementing it.
    result.forEach((r, i) => expect(r.batches).toEqual(splitIntoBatchesBySentences(texts[i], DEFAULT_BATCH_TOKENS)));
  });

  it('every batch is speakable and within Kokoro’s safety ceiling', () => {
    for (const r of result) {
      for (const b of r.batches) {
        expect(b.trim().length).toBeGreaterThan(0);
        expect(estimateSpokenTokens(b)).toBeLessThanOrEqual(SAFE_SPOKEN_TOKENS);
      }
    }
  });

  it('slice count matches batch count, except a silent slide keeps one slice', () => {
    for (const r of result) {
      if (r.batches.length) expect(r.slices).toHaveLength(r.batches.length);
      else expect(r.slices.length).toBeLessThanOrEqual(1); // '' → [], non-empty silent → [whole]
    }
  });
});

describe('splitSectionsForSpeech — the cases a big document dilutes', () => {
  it('keeps a fully-silent middle section as one soundless slice, losing nothing', () => {
    const texts = ['Intro sentence here. ', '\n\n---\n\n', 'Closing sentence now.'];
    const [a, mid, c] = splitSectionsForSpeech(texts);

    // The rule sanitises to nothing → no batch, but its characters survive intact.
    expect(mid.batches).toEqual([]);
    expect(mid.slices).toEqual(['\n\n---\n\n']);
    expect(mid.slices.join('')).toBe(texts[1]);

    // Its neighbours are narrated as normal…
    expect(a.batches.length).toBeGreaterThan(0);
    expect(c.batches.length).toBeGreaterThan(0);
    // …and the whole thing still round-trips end to end.
    expect([a, mid, c].flatMap((r) => r.slices).join('')).toBe(texts.join(''));
  });

  it('handles an empty section as zero batches and zero slices', () => {
    const [only] = splitSectionsForSpeech(['']);
    expect(only).toEqual({ index: 0, batches: [], slices: [] });
  });

  it('round-trips a lone section identically to the global splitter', () => {
    const text = 'First point about the system. Second point, with a clause, follows. Third and last.';
    const [r] = splitSectionsForSpeech([text]);
    expect(r.slices.join('')).toBe(text);
    expect(r.batches).toEqual(splitIntoBatchesBySentences(text, DEFAULT_BATCH_TOKENS));
  });

  it('is lossless in every split mode', () => {
    const texts = ['A first slide with a couple of sentences. It has some length to it. ', 'Second slide here.'];
    for (const mode of ['char', 'token', 'sentence'] as SplitMode[]) {
      const result = splitSectionsForSpeech(texts, mode);
      result.forEach((r, i) => expect(r.slices.join(''), mode).toBe(texts[i]));
      expect(result.flatMap((r) => r.slices).join(''), mode).toBe(texts.join(''));
    }
  });

  it('preserves order and count for many tiny sections', () => {
    const texts = Array.from({ length: 40 }, (_, i) => `Slide number ${i} says something brief. `);
    const result = splitSectionsForSpeech(texts);
    expect(result).toHaveLength(40);
    result.forEach((r, i) => {
      expect(r.index).toBe(i);
      expect(r.slices.join('')).toBe(texts[i]);
    });
  });
});

describe('splitSectionsForSpeech — perSentence (the sentence-pause split)', () => {
  const texts = [
    'First point about the system. Second point follows here. Third and last one.',
    'A lone closing sentence.',
  ];

  it('emits one batch PER SENTENCE, each a real sentence end', () => {
    const result = splitSectionsForSpeech(texts, 'sentence', DEFAULT_BATCH_TOKENS, { perSentence: true });
    expect(result[0].batches).toHaveLength(3); // three sentences → three batches
    expect(result[1].batches).toHaveLength(1);
    for (const r of result) for (const b of r.batches) expect(endsSentence(b)).toBe(true);
  });

  it('composes splitIntoSentenceUnits per section (no forked logic)', () => {
    const result = splitSectionsForSpeech(texts, 'sentence', DEFAULT_BATCH_TOKENS, { perSentence: true });
    result.forEach((r, i) => expect(r.batches).toEqual(splitIntoSentenceUnits(texts[i], DEFAULT_BATCH_TOKENS)));
  });

  it('stays LOSSLESS per section and globally, and never straddles', () => {
    const result = splitSectionsForSpeech(texts, 'sentence', DEFAULT_BATCH_TOKENS, { perSentence: true });
    result.forEach((r, i) => expect(r.slices.join('')).toBe(texts[i]));
    expect(result.flatMap((r) => r.slices).join('')).toBe(texts.join(''));
    expect(straddleCount(texts, result.flatMap((r) => r.slices))).toBe(0);
  });

  it('yields strictly more batches than packed mode on multi-sentence sections', () => {
    const packed = splitSectionsForSpeech(texts, 'sentence', DEFAULT_BATCH_TOKENS);
    const per = splitSectionsForSpeech(texts, 'sentence', DEFAULT_BATCH_TOKENS, { perSentence: true });
    const count = (r: ReturnType<typeof splitSectionsForSpeech>) => r.reduce((n, s) => n + s.batches.length, 0);
    expect(count(per)).toBeGreaterThan(count(packed));
  });

  it('a fully-silent section still contributes no batch and one soundless slice', () => {
    const withSilent = ['Intro here.', '\n\n---\n\n', 'Outro here.'];
    const [, mid] = splitSectionsForSpeech(withSilent, 'sentence', DEFAULT_BATCH_TOKENS, { perSentence: true });
    expect(mid.batches).toEqual([]);
    expect(mid.slices).toEqual(['\n\n---\n\n']);
  });

  it('is lossless in every split mode with perSentence on', () => {
    for (const mode of ['char', 'token', 'sentence'] as SplitMode[]) {
      const result = splitSectionsForSpeech(texts, mode, undefined, { perSentence: true });
      result.forEach((r, i) => expect(r.slices.join(''), mode).toBe(texts[i]));
    }
  });
});

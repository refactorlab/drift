import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  synthesizeToMp3,
  synthesizeSectionsToMp3,
  splitIntoBatches,
  splitIntoBatchesByTokens,
  splitIntoBatchesBySentences,
  splitSectionsForSpeech,
  alignRawSegments,
  estimateSpokenTokens,
  DEFAULT_BATCH_CHARS,
  DEFAULT_BATCH_TOKENS,
  SAFE_SPOKEN_TOKENS,
  KOKORO_MAX_TOKENS,
} from './ttsBatch';
import { prepareForTts, sanitizeForTts } from './ttsSanitize';
import { countTokens } from './chatContext';
import type { TtsProvider, SynthRequest, SynthResult } from './ttsProvider';
import { encodeWavFromFloat32, KOKORO_SAMPLE_RATE } from './wav';

// A fake provider that returns real WAV bytes (0.1s of silence per call) so the
// batch orchestrator's WAV→PCM→MP3 path runs against a real lamejs encoder — no
// ~92 MB model. Records the batched text it was asked to speak.
function fakeProvider(secondsPerCall = 0.1): TtsProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    id: 'fake',
    label: 'Fake',
    calls,
    async isAvailable() {
      return true;
    },
    async synthesize(req: SynthRequest): Promise<SynthResult> {
      if (req.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const spoken = prepareForTts(req.text);
      calls.push(req.text);
      const samples = new Float32Array(Math.round(KOKORO_SAMPLE_RATE * secondsPerCall));
      const wav = encodeWavFromFloat32(samples, KOKORO_SAMPLE_RATE);
      return { wav, durationSeconds: secondsPerCall, sampleRate: KOKORO_SAMPLE_RATE, voice: req.voice ?? 'af_heart', spoken };
    },
  };
}

describe('splitIntoBatches', () => {
  it('returns empty for text that sanitises to nothing', () => {
    expect(splitIntoBatches('🎉🚀')).toEqual([]);
    expect(splitIntoBatches('   ')).toEqual([]);
  });

  it('keeps a short text as a single batch', () => {
    expect(splitIntoBatches('Hello there. How are you?')).toHaveLength(1);
  });

  it('groups sentences up to the char budget', () => {
    const sentence = 'This is a sentence with several words in it.';
    const text = Array.from({ length: 20 }, () => sentence).join(' ');
    const batches = splitIntoBatches(text, 120);
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) expect(b.length).toBeLessThanOrEqual(120 + sentence.length);
  });

  it('never drops content — every batch is non-empty', () => {
    const batches = splitIntoBatches('One. Two. Three. Four. Five.', 10);
    expect(batches.every((b) => b.trim().length > 0)).toBe(true);
    expect(batches.length).toBeGreaterThan(1);
  });
});

describe('splitIntoBatchesByTokens (mode: token)', () => {
  const tok = (s: string) => countTokens(s);

  it('returns empty for text that sanitises to nothing', () => {
    expect(splitIntoBatchesByTokens('🎉🚀')).toEqual([]);
  });

  it('keeps every produced batch within the token budget', () => {
    const text = Array.from({ length: 30 }, (_, i) => `This is sentence number ${i} in the article.`).join(' ');
    const budget = 40;
    const batches = splitIntoBatchesByTokens(text, budget);
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) expect(tok(b)).toBeLessThanOrEqual(budget);
  });

  it('escalates an oversize sentence down to clauses/words without exceeding the budget', () => {
    // A long comma-free-ish run forced under a tiny budget must still split.
    const text = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi.';
    const budget = 4;
    const batches = splitIntoBatchesByTokens(text, budget);
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) expect(tok(b)).toBeLessThanOrEqual(budget);
    // No content dropped — every word survives somewhere.
    const joined = batches.join(' ');
    for (const w of ['alpha', 'omicron', 'pi']) expect(joined).toContain(w);
  });

  it('uses the default token budget when none is given', () => {
    const batches = splitIntoBatchesByTokens('A short clip. Just two sentences.');
    expect(batches.length).toBe(1);
    expect(tok(batches[0])).toBeLessThanOrEqual(DEFAULT_BATCH_TOKENS);
  });
});

describe('splitIntoBatchesBySentences (mode: sentence)', () => {
  it('returns empty for text that sanitises to nothing', () => {
    expect(splitIntoBatchesBySentences('🎉🚀')).toEqual([]);
  });

  it('splits multi-sentence text and stays within budget + ceiling', () => {
    const text = Array.from({ length: 20 }, (_, i) => `Sentence ${i} has a handful of ordinary words here.`).join(' ');
    const batches = splitIntoBatchesBySentences(text, 40);
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) {
      expect(countTokens(b)).toBeLessThanOrEqual(40);
      expect(estimateSpokenTokens(b)).toBeLessThanOrEqual(SAFE_SPOKEN_TOKENS);
    }
  });
});

describe('Kokoro window safety — spoken-token ceiling', () => {
  // Regression for the reported bug: a number/abbreviation-dense address
  // ("1512 St. James Street, Winnipeg, Manitoba…") packed into one batch whose
  // PHONEMIZED length crossed Kokoro's 512-token window, so kokoro-js silently
  // truncated the tail — the words were never spoken. Chars/BPE tokens under-count
  // this; the spoken-token ceiling is what forces the safe split.
  const s11 =
    'Employees may request to review their personnel file by providing at least seven (7) days written notice to management. ' +
    'For the purpose of calculating notice, Saturdays, Sundays, and statutory holidays will not count toward the seven (7) day notice period. ' +
    'All employee personnel files are maintained at the Head Office located at 1512 St. James Street, Winnipeg, Manitoba. ' +
    'Personnel file reviews will be scheduled at this location and conducted in accordance with applicable privacy.';

  it('estimateSpokenTokens weights digits far above their char count', () => {
    // "1512" is 4 chars but speaks as "one thousand five hundred twelve".
    expect(estimateSpokenTokens('1512')).toBeGreaterThan('1512'.length * 4);
    expect(SAFE_SPOKEN_TOKENS).toBeLessThan(KOKORO_MAX_TOKENS);
  });

  it('estimate is a conservative UPPER BOUND on real espeak-ng phonemes (calibration)', () => {
    // Measured against phonemizer/espeak-ng (en-us) — the exact phonemizer
    // kokoro-js@1.2.1 uses. The estimate MUST stay ≥ the real phoneme count, or a
    // batch it deems safe could still overrun Kokoro's window and clip. If a future
    // change makes the estimate cheaper and these break, the ceiling is no longer safe.
    const measured: [string, number][] = [
      ['They deserve education, guidance, and genuine service from people who care.', 80],
      ['All employee personnel files are maintained at the Head Office located at 1512 St. James Street, Winnipeg, Manitoba.', 157],
      [Array.from({ length: 60 }, () => 'word').join(' '), 359],
      [
        'Employees may request to review their personnel file by providing at least seven days written notice to management. ' +
          'For the purpose of calculating notice, Saturdays, Sundays, and statutory holidays will not count toward the seven day notice period. ' +
          'All employee personnel files are maintained at the Head Office located at 1512 St. James Street, Winnipeg, Manitoba.',
        429,
      ],
    ];
    for (const [text, realPhonemes] of measured) {
      expect(estimateSpokenTokens(text)).toBeGreaterThanOrEqual(realPhonemes);
    }
    // …and the ceiling leaves headroom below the model window even for the densest text.
    expect(SAFE_SPOKEN_TOKENS).toBeLessThanOrEqual(KOKORO_MAX_TOKENS - 20);
  });

  it('splits a welcome letter so "…who care." is never clipped (regression)', () => {
    // Reported: the last words of the opening section ("…people who care.") were
    // dropped from the audio. As ONE batch its ~377 non-space chars phonemize to
    // ~565 tokens > Kokoro's window, so the tail was truncated. It must now split.
    const welcome =
      'Dear Team Member, Welcome to Flamingo Plus Cannabis. We are genuinely excited to have you join our team. ' +
      'When Flamingo Plus was created, our goal was simple: build a retail experience that is welcoming, ' +
      'knowledgeable, professional, and customer-focused. We believe customers deserve more than a transactional ' +
      'experience. They deserve education, guidance, and genuine service from people who care.';
    for (const batches of [
      splitIntoBatches(welcome),
      splitIntoBatchesByTokens(welcome),
      splitIntoBatchesBySentences(welcome),
    ]) {
      expect(batches.length).toBeGreaterThan(1); // it must NOT be one over-long batch
      for (const b of batches) expect(estimateSpokenTokens(b)).toBeLessThanOrEqual(SAFE_SPOKEN_TOKENS);
      expect(batches.join(' ').toLowerCase()).toContain('who care');
    }
  });

  it('keeps the 1512 address content and never exceeds the ceiling (all modes)', async () => {
    for (const batches of [
      splitIntoBatches(s11),
      splitIntoBatchesByTokens(s11),
      splitIntoBatchesBySentences(s11),
    ]) {
      for (const b of batches) expect(estimateSpokenTokens(b)).toBeLessThanOrEqual(SAFE_SPOKEN_TOKENS);
      const joined = batches.join(' ').toLowerCase();
      for (const w of ['1512', 'james', 'street', 'winnipeg', 'manitoba', 'privacy']) expect(joined).toContain(w);
    }
  });

  // Full real-document fixtures — the end-to-end "no word is ever lost" contract.
  // For each fixture × each mode we prove, against the WHOLE file:
  //   1. merge(split(clean(raw))) === clean(raw)   — split→combine is exactly lossless
  //   2. every alphanumeric token of the raw file survives into the spoken output
  //      (numbers preserved — a document reader speaks "18650", not "number")
  //   3. no word is broken across a batch boundary (word integrity)
  //   4. no batch exceeds the per-mode budget OR the Kokoro spoken-token ceiling
  //   5. no empty batches
  const FIXTURES = ['text-to-speech.txt', 'text-to-speech-test-2-bigger.txt'] as const;
  const MODES = [
    ['char', splitIntoBatches, (b: string) => b.length <= DEFAULT_BATCH_CHARS],
    ['token', splitIntoBatchesByTokens, (b: string) => countTokens(b) <= DEFAULT_BATCH_TOKENS],
    ['sentence', splitIntoBatchesBySentences, (b: string) => countTokens(b) <= DEFAULT_BATCH_TOKENS],
  ] as const;
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const tokens = (s: string) => s.toLowerCase().match(/[a-z0-9]+/g) ?? [];

  for (const file of FIXTURES) {
    describe(file, () => {
      const raw = readFileSync(`src/core/__fixtures__/${file}`, 'utf8');
      // The reference the batches must reconstruct: the cleaned raw with numbers
      // preserved (exactly what the Playground path feeds Kokoro).
      const cleaned = prepareForTts(raw, undefined, { preserveNumbers: true });
      const rawTokens = new Set(tokens(raw));

      it('cleaning keeps every raw word/number token (nothing silently dropped)', () => {
        const kept = new Set(tokens(cleaned));
        const missing = [...rawTokens].filter((t) => !kept.has(t));
        expect(missing).toEqual([]); // includes 5+ digit numbers like 18650, 21700
      });

      for (const [mode, splitFn, withinBudget] of MODES) {
        it(`[${mode}] merge(split(clean(raw))) === clean(raw), verbatim`, () => {
          const batches = splitFn(raw);
          // (1) exact reconstruction: no word dropped, added, reordered, or overlapped.
          expect(norm(batches.join(' '))).toBe(norm(cleaned));
        });

        it(`[${mode}] every raw token survives; words stay whole; budgets + ceiling hold`, () => {
          const batches = splitFn(raw);
          expect(batches.length).toBeGreaterThan(0);

          // (2) every raw token appears somewhere in the batches.
          const out = new Set(tokens(batches.join(' ')));
          expect([...rawTokens].filter((t) => !out.has(t))).toEqual([]);

          // (3) word integrity: every whole token in every batch is a real token of
          //     the cleaned text — a mid-word break would create a fragment that isn't.
          const cleanedTokens = new Set(tokens(cleaned));
          for (const b of batches) {
            for (const t of tokens(b)) expect(cleanedTokens.has(t)).toBe(true);
          }

          for (const b of batches) {
            // (5) no empty batch.
            expect(b.trim().length).toBeGreaterThan(0);
            // (4) within the per-mode budget AND under Kokoro's window.
            expect(withinBudget(b)).toBe(true);
            expect(estimateSpokenTokens(b)).toBeLessThanOrEqual(SAFE_SPOKEN_TOKENS);
          }
        });
      }
    });
  }
});

describe('edge cases — no loss, never over the ceiling', () => {
  const overCeiling = (b: string) => estimateSpokenTokens(b) > SAFE_SPOKEN_TOKENS;

  it('preserveNumbers keeps a real number verbatim; default collapses it', () => {
    expect(sanitizeForTts('battery 18650 type')).toContain('number');
    expect(sanitizeForTts('battery 18650 type')).not.toContain('18650');
    expect(sanitizeForTts('battery 18650 type', { preserveNumbers: true })).toContain('18650');
  });

  it('the batch path speaks real numbers (18650) rather than "number"', () => {
    const joined = splitIntoBatches('The most common battery format is 18650.').join(' ');
    expect(joined).toContain('18650');
  });

  it('chunks a pathological long token to fit; no batch over the ceiling; nothing lost', () => {
    // A single 4000-char token can never fit one batch. It gets chunked (the only
    // case a token is broken) rather than clipped. Every 'x' survives and no batch
    // overruns the window. (Content check counts chars, since the cleaner inserts
    // its own ". " separators when it hard-caps.)
    const batches = splitIntoBatches('x'.repeat(4000));
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) expect(overCeiling(b)).toBe(false);
    expect(batches.join('').replace(/[^x]/g, '').length).toBe(4000);
  });

  it('a long pure-digit run is hard-split to fit (never clipped), every digit kept', () => {
    // 120-digit sentences phonemize to >480 tokens, so this exercises hardSplitToken.
    const digits = '1'.repeat(2000);
    const batches = splitIntoBatchesByTokens(digits);
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) expect(overCeiling(b)).toBe(false);
    expect(batches.join('').replace(/[^1]/g, '').length).toBe(2000);
  });

  it('sentence mode keeps unpunctuated trailing content (no dropped node)', () => {
    // "Period of employment\nNotice\n1-3 years" — headings/fragments with no
    // terminator must still appear.
    const text = 'First sentence here. Period of employment\nNotice\nTwo weeks';
    const joined = splitIntoBatchesBySentences(text).join(' ').toLowerCase();
    for (const w of ['period', 'employment', 'notice', 'weeks']) expect(joined).toContain(w);
  });

  it('empty / whitespace / emoji-only inputs yield no batches (all modes)', () => {
    for (const empty of ['', '   \n\t', '🎉🚀', '...']) {
      expect(splitIntoBatches(empty)).toEqual([]);
      expect(splitIntoBatchesByTokens(empty)).toEqual([]);
      expect(splitIntoBatchesBySentences(empty)).toEqual([]);
    }
  });
});

describe('alignRawSegments — verbatim raw text per segment', () => {
  const example =
    "Why a dedicated splitter vs. ttsBatch? ttsBatch chops prose into sentence batches — it is structure-blind. " +
    "A document reader wants chunks that respect the document's shape: keep a heading with its body. " +
    "Same tokenizer (cl100k via chatContext.countTokens, the app's BPE, i.e. tiktoken's). Amount: 12,345 dollars.";

  it('returns [] for no batches', () => {
    expect(alignRawSegments('anything', [])).toEqual([]);
  });

  it('is lossless: concatenating every raw segment reproduces the input exactly', () => {
    for (const batches of [
      splitIntoBatches(example, 100),
      splitIntoBatchesByTokens(example, 40),
      splitIntoBatchesBySentences(example, 40),
    ]) {
      const raws = alignRawSegments(example, batches);
      expect(raws).toHaveLength(batches.length);
      expect(raws.join('')).toBe(example); // ← the "as-is" guarantee
    }
  });

  it('preserves original casing and punctuation the sanitiser strips', () => {
    const raws = alignRawSegments(example, splitIntoBatches(example, 100));
    const all = raws.join('');
    // These survive ONLY in the raw text (the cleaned text lowercases/removes them).
    expect(all).toContain('Why a dedicated');
    expect(all).toContain('structure-blind'); // hyphen kept
    expect(all).toContain('(cl100k'); // parenthesis kept
    expect(all).toContain('i.e.'); // dotted abbreviation kept
    expect(all).toContain('12,345'); // thousands-comma kept (cleaned → "12345")
  });

  it('handles the thousands-comma merge (raw "12,345" ↔ cleaned "12345")', () => {
    const batches = splitIntoBatches('Balance is 12,345 dollars today.');
    const raws = alignRawSegments('Balance is 12,345 dollars today.', batches);
    expect(raws.join('')).toBe('Balance is 12,345 dollars today.');
    expect(raws.some((r) => r.includes('12,345'))).toBe(true);
  });

  it('every cleaned word of a segment appears in that segment’s raw slice', () => {
    const raws = alignRawSegments(example, splitIntoBatches(example, 100));
    const batches = splitIntoBatches(example, 100);
    const tok = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? []);
    batches.forEach((b, i) => {
      const rawTokens = tok(raws[i]);
      for (const w of tok(b)) {
        // digits merged by the comma-strip won't match char-for-char; skip pure digits.
        if (/^\d+$/.test(w)) continue;
        expect(rawTokens.has(w)).toBe(true);
      }
    });
  });

  const FILES = ['text-to-speech.txt', 'text-to-speech-test-2-bigger.txt'] as const;
  for (const file of FILES) {
    it(`${file}: lossless raw alignment in all modes`, () => {
      const raw = readFileSync(`src/core/__fixtures__/${file}`, 'utf8');
      for (const batches of [splitIntoBatches(raw), splitIntoBatchesByTokens(raw), splitIntoBatchesBySentences(raw)]) {
        expect(alignRawSegments(raw, batches).join('')).toBe(raw);
      }
    });
  }
});

describe('synthesizeToMp3', () => {
  it('produces a single audio/mpeg Blob from batched synthesis', async () => {
    const provider = fakeProvider();
    const longText = Array.from({ length: 12 }, (_, i) => `Sentence number ${i} says something meaningful here.`).join(' ');
    const res = await synthesizeToMp3(longText, provider, { batchChars: 80 });

    expect(res.mp3.type).toBe('audio/mpeg');
    expect(res.bytes).toBeGreaterThan(0);
    expect(res.batchCount).toBeGreaterThan(1);
    expect(provider.calls.length).toBe(res.batchCount);
    expect(res.durationSeconds).toBeCloseTo(0.1 * res.batchCount, 1);
    expect(res.voice).toBe('af_heart');
  });

  it('reports monotonic progress from preparing → done', async () => {
    const provider = fakeProvider();
    const progress: number[] = [];
    const phases: string[] = [];
    await synthesizeToMp3('One. Two. Three. Four.', provider, {
      batchChars: 10,
      onProgress: (p) => {
        if (p.fraction != null) progress.push(p.fraction);
        phases.push(p.phase);
      },
    });
    expect(phases[0]).toBe('preparing');
    expect(phases.at(-1)).toBe('done');
    expect(progress.at(-1)).toBe(1);
    // Fractions never decrease.
    for (let i = 1; i < progress.length; i++) expect(progress[i]).toBeGreaterThanOrEqual(progress[i - 1]);
  });

  it('throws on empty input', async () => {
    await expect(synthesizeToMp3('🎉', fakeProvider())).rejects.toThrow(/nothing to speak/i);
  });

  it('honours an abort signal before the first batch', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(synthesizeToMp3('Hello there.', fakeProvider(), { signal: ac.signal })).rejects.toThrow(/abort/i);
  });

  it('stops synthesising once aborted mid-run', async () => {
    const provider = fakeProvider();
    const ac = new AbortController();
    const spy = vi.spyOn(provider, 'synthesize');
    const p = synthesizeToMp3('One. Two. Three. Four. Five. Six.', provider, {
      batchChars: 10,
      signal: ac.signal,
      onProgress: (pr) => {
        if (pr.batchIndex === 1) ac.abort();
      },
    });
    await expect(p).rejects.toThrow(/abort/i);
    // Aborted right after batch 1 was requested — it must not run all six.
    expect(spy.mock.calls.length).toBeLessThan(6);
  });

  it('uses the default batch size when none is given', async () => {
    expect(DEFAULT_BATCH_CHARS).toBeGreaterThan(0);
    const res = await synthesizeToMp3('A short clip. Just two sentences.', fakeProvider());
    expect(res.batchCount).toBe(1);
  });

  // A batch boundary is an audible seam, so it belongs on a sentence end rather
  // than wherever a character budget runs out. Every entry point agrees on this
  // now — the tools, buildPresentation, and this fallback.
  it('defaults to sentence mode when no mode is given', async () => {
    const provider = fakeProvider();
    // Long enough that char mode would split mid-sentence at DEFAULT_BATCH_CHARS
    // while the sentence splitter breaks only between sentences.
    const text = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} carries a few words along.`).join(' ');
    const res = await synthesizeToMp3(text, provider);

    expect(res.batchCount).toBeGreaterThan(1);
    // Every batch the provider was handed ends on sentence-final punctuation.
    for (const text of provider.calls) expect(text.trim()).toMatch(/[.!?]$/);
  });

  it('supports token mode end-to-end (produces one MP3 via the tiktoken splitter)', async () => {
    const provider = fakeProvider();
    const text = Array.from({ length: 15 }, (_, i) => `Token mode sentence ${i} carries some words.`).join(' ');
    const res = await synthesizeToMp3(text, provider, { mode: 'token', batchTokens: 30 });
    expect(res.mp3.type).toBe('audio/mpeg');
    expect(res.batchCount).toBeGreaterThan(1);
    expect(provider.calls.length).toBe(res.batchCount);
  });

  it('supports sentence mode end-to-end (produces one MP3 via sentence-splitter)', async () => {
    const provider = fakeProvider();
    const text = Array.from({ length: 15 }, (_, i) => `Sentence mode clip ${i} carries some words.`).join(' ');
    const res = await synthesizeToMp3(text, provider, { mode: 'sentence', batchTokens: 30 });
    expect(res.mp3.type).toBe('audio/mpeg');
    expect(res.batchCount).toBeGreaterThan(1);
    expect(provider.calls.length).toBe(res.batchCount);
  });

  it('returns a gapless timed transcript (one segment per batch)', async () => {
    const provider = fakeProvider(0.1); // 0.1s of audio per batch
    const text = Array.from({ length: 6 }, (_, i) => `Segment ${i} of the transcript here.`).join(' ');
    const res = await synthesizeToMp3(text, provider, { batchChars: 40 });

    // One segment per batch, in order.
    expect(res.transcript).toHaveLength(res.batchCount);
    res.transcript.forEach((s, i) => expect(s.index).toBe(i + 1));

    // Starts at 0, gapless (each end == next start), monotonic, ends at total duration.
    expect(res.transcript[0].start).toBe(0);
    for (let i = 1; i < res.transcript.length; i++) {
      expect(res.transcript[i].start).toBe(res.transcript[i - 1].end);
      expect(res.transcript[i].end).toBeGreaterThan(res.transcript[i].start);
    }
    expect(res.transcript.at(-1)!.end).toBeCloseTo(res.durationSeconds, 3);

    // Each segment carries the text spoken during it AND its verbatim raw source;
    // concatenating every segment's raw reproduces the original input exactly.
    for (const s of res.transcript) {
      expect(s.text.trim().length).toBeGreaterThan(0);
      expect(typeof s.raw).toBe('string');
    }
    expect(res.transcript.map((s) => s.raw).join('')).toBe(text);
  });
});

describe('synthesizeSectionsToMp3 (the deck path — per-section batching)', () => {
  // Words of each section, for the no-straddle check. Two sections never share a
  // word here, so a batch's words pinpoint exactly one section.
  const wordsOf = (s: string) => (s.toLowerCase().match(/[a-z0-9]+/g) ?? []);

  // DISJOINT vocabularies — no two sections share a word — so a batch's words
  // pinpoint exactly one section with no shared-function-word ambiguity.
  const SECTIONS = [
    'Alpha apples orchards ripen sweetly. Baskets overflow quickly.',
    'Bravo bicycles gears spinning fast. Wheels descending downhill.',
    'Charlie clouds drifting overhead. Rainfall arrives softly tonight.',
  ];

  it('produces one gapless MP3 whose transcript tiles the joined section text', async () => {
    const provider = fakeProvider();
    const res = await synthesizeSectionsToMp3(SECTIONS, provider);
    expect(res.mp3.type).toBe('audio/mpeg');
    expect(res.batchCount).toBeGreaterThanOrEqual(SECTIONS.length);
    expect(res.transcript.map((s) => s.raw).join('')).toBe(SECTIONS.join(''));
    // Gapless, monotonic, starts at 0.
    expect(res.transcript[0].start).toBe(0);
    for (let i = 1; i < res.transcript.length; i++) {
      expect(res.transcript[i].start).toBe(res.transcript[i - 1].end);
    }
  });

  it('the transcript is exactly the per-section batches, laid end to end', async () => {
    const res = await synthesizeSectionsToMp3(SECTIONS, fakeProvider());
    const expected = splitSectionsForSpeech(SECTIONS, 'sentence', DEFAULT_BATCH_TOKENS).flatMap((s) => s.batches);
    expect(res.batchCount).toBe(expected.length);
    expect(res.transcript).toHaveLength(expected.length);
  });

  it('NO batch carries words from more than one section (the bulletproof property)', async () => {
    const provider = fakeProvider();
    await synthesizeSectionsToMp3(SECTIONS, provider);
    const sectionWordSets = SECTIONS.map((s) => new Set(wordsOf(s)));
    for (const spoken of provider.calls) {
      const owners = new Set<number>();
      for (const w of wordsOf(spoken)) sectionWordSets.forEach((set, i) => set.has(w) && owners.add(i));
      expect(owners.size, `batch "${spoken}" spans ${owners.size} sections`).toBe(1);
    }
  });

  it('each raw slice stays within a single section (no boundary bleed)', async () => {
    const res = await synthesizeSectionsToMp3(SECTIONS, fakeProvider());
    const ranges: [number, number][] = [];
    let off = 0;
    for (const s of SECTIONS) {
      ranges.push([off, off + s.length]);
      off += s.length;
    }
    let cur = 0;
    for (const seg of res.transcript) {
      const [ss, se] = [cur, cur + seg.raw.length];
      cur = se;
      const hit = ranges.filter(([a, b]) => {
        for (let c = Math.max(ss, a); c < Math.min(se, b); c++) if (/[A-Za-z0-9]/.test(SECTIONS.join('')[c])) return true;
        return false;
      });
      expect(hit.length).toBeLessThanOrEqual(1);
    }
  });

  it('a fully silent section makes no batch, loses no characters, and never straddles', async () => {
    const withSilent = ['Opening words here, spoken aloud.', '\n\n---\n\n', 'Closing words here, also spoken.'];
    const provider = fakeProvider();
    const res = await synthesizeSectionsToMp3(withSilent, provider);
    // The rule sanitises to nothing → no batch was synthesised for it…
    expect(provider.calls.every((c) => c.includes('---') === false)).toBe(true);
    // …yet its characters survive: the transcript still tiles the joined text.
    expect(res.transcript.map((s) => s.raw).join('')).toBe(withSilent.join(''));
    // and the '---' rode along inside a neighbouring segment (it has no words).
    expect(res.transcript.some((s) => s.raw.includes('---'))).toBe(true);
  });

  it('throws when nothing is speakable across all sections', async () => {
    await expect(synthesizeSectionsToMp3(['---', '***', '   '], fakeProvider())).rejects.toThrow(/nothing to speak/i);
  });

  it('honours an abort signal before the first batch', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(synthesizeSectionsToMp3(SECTIONS, fakeProvider(), { signal: ac.signal })).rejects.toThrow(/abort/i);
  });

  it('matches synthesizeToMp3 on a single section (degenerate case)', async () => {
    const one = 'A single section with two short sentences. Here is the second.';
    const sectioned = await synthesizeSectionsToMp3([one], fakeProvider());
    // One section, split on its own, equals splitting that lone string globally.
    const flat = await synthesizeToMp3(one, fakeProvider());
    expect(sectioned.batchCount).toBe(flat.batchCount);
    expect(sectioned.transcript.map((s) => s.raw).join('')).toBe(one);
  });
});

// ── Thermal governor threads through the audio loop ──────────────────────────
import { GenerationGovernor } from './generationGovernor';

describe('synthesizeToMp3 — thermal governor', () => {
  function recordingGovernor(every: number) {
    const calls: number[] = [];
    const g = new GenerationGovernor({
      cooldownEvery: every,
      cooldownMs: 2000,
      sleep: (ms) => {
        calls.push(ms);
        return Promise.resolve();
      },
    });
    return { g, calls };
  }

  const manyBatches = Array.from({ length: 6 }, (_, i) => `Batch sentence number ${i} here.`).join(' ');

  it('counts one unit per synthesised batch', async () => {
    const { g } = recordingGovernor(0);
    const res = await synthesizeToMp3(manyBatches, fakeProvider(), { mode: 'sentence', batchTokens: 8, governor: g });
    expect(res.batchCount).toBeGreaterThan(1);
    expect(g.snapshot().unitsDone).toBe(res.batchCount);
  });

  it('cools when the batch count crosses the interval', async () => {
    const { g, calls } = recordingGovernor(2);
    await synthesizeToMp3(manyBatches, fakeProvider(), { mode: 'sentence', batchTokens: 8, governor: g });
    expect(calls.length).toBeGreaterThan(0);
  });

  it('runs unthrottled when no governor is given (the plain TTS tool)', async () => {
    const provider = fakeProvider();
    const res = await synthesizeToMp3(manyBatches, provider, { mode: 'sentence', batchTokens: 8 });
    expect(res.batchCount).toBe(provider.calls.length); // every batch synthesised, no gate
  });

  it('a shared governor accumulates across two synth passes (writing-then-audio model)', async () => {
    const { g } = recordingGovernor(50);
    await synthesizeToMp3(manyBatches, fakeProvider(), { mode: 'sentence', batchTokens: 8, governor: g });
    const first = g.snapshot().unitsDone;
    await synthesizeToMp3(manyBatches, fakeProvider(), { mode: 'sentence', batchTokens: 8, governor: g });
    expect(g.snapshot().unitsDone).toBeGreaterThan(first); // count carried over
  });
});

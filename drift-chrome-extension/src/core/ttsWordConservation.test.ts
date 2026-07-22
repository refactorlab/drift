import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { splitMarkdownSections } from './markdownSections';
import { speechSourceFor } from './slideTiming';
import { prepareForTts } from './ttsSanitize';

// ─────────────────────────────────────────────────────────────────────────────
// TTS WORD-CONSERVATION SWEEP
//
// The presentation speaks `sections.map(s => s.text)` — a verbatim slice of the
// user's markdown — after running each section through `prepareForTts`
// (sanitise + sentence-cap, the exact string handed to Kokoro/eSpeak). The
// sanitiser deliberately RESHAPES text (lowercases acronyms, strips thousands
// commas, de-spells file extensions, folds terminators, drops emoji/box-drawing,
// normalises quotes and diacritics). What it must NEVER do is silently LOSE a
// spoken word — that is the difference between a deck that reads the document and
// one that quietly skips sentences.
//
// This suite proves the invariant over EVERY real document in __fixtures__
// (discovered, not listed — a new doc dropped in is covered automatically):
//
//   for every letter-bearing word in the spoken source, an equivalent word
//   survives in the sanitised output — same count or more.
//
// "Equivalent" is compared in a canonical form that ABSORBS the sanitiser's
// intentional transforms (case, diacritics, compatibility forms, apostrophe
// style) so those never register as loss — while a genuinely dropped or
// internally-split word (the "don't" → "don t" bug) still fails loudly.
//
// SCOPE: only tokens containing at least one letter are enforced. Pure-digit
// tokens are excluded on purpose — thousands-comma stripping ("12,345"→"12345")
// and the optional digit-cap intentionally reshape numbers, and the deck runs
// with preserveNumbers:true so real numbers are spoken regardless. Number
// fidelity is a separate concern from word loss.
// ─────────────────────────────────────────────────────────────────────────────

const FIXTURES = join(__dirname, '__fixtures__');

function fixtures(): { name: string; markdown: string }[] {
  return readdirSync(FIXTURES)
    .filter((f) => /\.(md|txt)$/i.test(f))
    .sort()
    .map((name) => ({ name, markdown: readFileSync(join(FIXTURES, name), 'utf8') }));
}

// A "word" for conservation purposes: a maximal run of letters, marks, digits,
// or any apostrophe variant. Splitting on everything else matches how the
// sanitiser breaks words (spaces, dashes, dots between letters, punctuation),
// so "customer-focused" is two tokens on BOTH sides and never looks like loss.
const WORD_RE = /[\p{L}\p{N}\p{M}'‘’ʼ＇՚]+/gu;
const APOSTROPHES = /['‘’ʼ＇՚`´]/gu;

/**
 * Canonical form of a raw token, absorbing every INTENTIONAL sanitiser transform:
 *   NFKC (fullwidth/ligatures → ASCII) → strip diacritics → lowercase →
 *   drop apostrophes → keep only [a-z0-9].
 * Two tokens the sanitiser would consider "the same word" canonicalise equal.
 * Returns '' for tokens with no ASCII-representable content (e.g. pure emoji or
 * non-Latin script) — those are not enforced.
 */
function canon(tok: string): string {
  return tok
    .normalize('NFKC')
    .normalize('NFD')
    .replace(/[̀-ͯ]/gu, '')
    .toLowerCase()
    .replace(APOSTROPHES, '')
    .replace(/[^a-z0-9]/gu, '');
}

/** Multiset of canonical, letter-bearing word tokens in `text`. */
function wordCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const raw of text.match(WORD_RE) ?? []) {
    const c = canon(raw);
    if (!c || !/[a-z]/.test(c)) continue; // require a real letter; skip pure-digit
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return counts;
}

/** The exact spoken source (verbatim section text) and its sanitised form,
 *  built the SAME way the deck builds them: split → per-section prepareForTts
 *  with preserveNumbers:true (matches ttsProvider/ttsBatch in the build path). */
function spokenAndSanitised(markdown: string): { source: string; sanitised: string } {
  const sections = splitMarkdownSections(markdown);
  const source = speechSourceFor(sections); // === sections.map(s => s.text).join('')
  const sanitised = sections
    .map((s) => prepareForTts(s.text, undefined, { preserveNumbers: true }))
    .join(' ');
  return { source, sanitised };
}

/** Words present in the source but under-represented in the sanitised output,
 *  with a short raw-context snippet for the first few — the "diff" a human reads. */
function lostWords(source: string, sanitised: string) {
  const src = wordCounts(source);
  const san = wordCounts(sanitised);
  const lost: { word: string; expected: number; got: number; context: string }[] = [];
  for (const [word, expected] of src) {
    const got = san.get(word) ?? 0;
    if (got < expected) {
      lost.push({ word, expected, got, context: snippetAround(source, word) });
    }
  }
  return lost;
}

/** First raw occurrence of a canonical word, with ~40 chars of surrounding text,
 *  so a failure shows WHERE in the document a word vanished. */
function snippetAround(source: string, canonWord: string): string {
  let i = 0;
  for (const m of source.matchAll(WORD_RE)) {
    if (canon(m[0]) === canonWord) {
      i = m.index ?? 0;
      break;
    }
  }
  const start = Math.max(0, i - 20);
  const end = Math.min(source.length, i + 40);
  return `…${source.slice(start, end).replace(/\s+/g, ' ').trim()}…`;
}

describe('TTS word conservation — no spoken word is lost by sanitisation', () => {
  const docs = fixtures();

  it('the corpus is present (guards against a moved/emptied __fixtures__)', () => {
    expect(docs.length, 'no .md/.txt fixtures found — did __fixtures__ move?').toBeGreaterThanOrEqual(4);
  });

  for (const { name, markdown } of docs) {
    it(`${name}: every letter-bearing word survives sanitisation`, () => {
      const { source, sanitised } = spokenAndSanitised(markdown);
      const lost = lostWords(source, sanitised);

      const report = lost
        .slice(0, 25)
        .map((l) => `  • "${l.word}" expected ${l.expected}, got ${l.got}  ${l.context}`)
        .join('\n');
      expect(
        lost.length,
        `${name}: ${lost.length} word(s) lost by sanitisation:\n${report}` +
          (lost.length > 25 ? `\n  …and ${lost.length - 25} more` : ''),
      ).toBe(0);
    });
  }

  // Targeted regression cases — lock the specific failure modes this feature
  // hardens, so a future keep-set edit can't silently reintroduce them.
  const HARD_CASES: [label: string, input: string][] = [
    ['smart apostrophe contractions', 'We’re ready. Don’t worry, you’re fine and it’ll work.'],
    ['contractions that would become wrong words', 'we’ll wait, he’ll go, she’ll stay, I’ll drive.'],
    ['accented Latin words', 'The café served jalapeño résumé naïve Beyoncé Zoë.'],
    ['fullwidth + ligature', 'ﬁle the ﬂag with Ａｃｍｅ Ｃｏｒｐ today.'],
    ['mixed real-world sentence', 'The team’s naïve café-menu — see comment.test.ts — shipped 12,345 items!'],
  ];

  for (const [label, input] of HARD_CASES) {
    it(`hard case: ${label} — words survive`, () => {
      const sanitised = prepareForTts(input, undefined, { preserveNumbers: true });
      const lost = lostWords(input, sanitised);
      expect(
        lost.map((l) => l.word),
        `lost words from ${JSON.stringify(input)} → ${JSON.stringify(sanitised)}`,
      ).toEqual([]);
    });
  }
});

import { describe, it, expect } from 'vitest';
import { sanitizeForTts, capSentences, prepareForTts, TTS_MAXLEN } from './ttsSanitize';

// Mirrors the action's audio-sanitize contract (action.yml step 8d): the
// extension synthesizes through the SAME Kokoro/eSpeak pipeline, so the text it
// feeds the model must be shaped the same way.
describe('sanitizeForTts — SSOT parity with the action', () => {
  it('lowercases acronyms (2+ uppercase runs) so eSpeak says pseudo-words', () => {
    expect(sanitizeForTts('We touched the API and the JSON parser.')).toBe(
      'We touched the api and the json parser.',
    );
  });

  it('de-spells file extensions: letter-dot-letter → space', () => {
    expect(sanitizeForTts('Edited comment.test.ts and runtime.ts.')).toBe(
      'Edited comment test ts and runtime ts.',
    );
  });

  it('strips thousands commas and caps long digit runs to "number"', () => {
    expect(sanitizeForTts('It touched 12,345 lines in commit a1b2c3d4e5.')).toBe(
      'It touched number lines in commit a1b2c3d4e5.',
    );
    // 4-digit years / short versions survive (run < 5 digits).
    expect(sanitizeForTts('Released in 2026.')).toBe('Released in 2026.');
  });

  it('folds weak terminators to "." and drops anything outside the keep-set', () => {
    expect(sanitizeForTts('Risk: high! Ready? Yes; go — now 🎉')).toBe(
      'Risk. high. Ready. Yes. go now',
    );
  });

  it('collapses repeated spaces/dots and trims', () => {
    expect(sanitizeForTts('  hello   world ...  ')).toBe('hello world.');
  });

  it("keeps apostrophes and commas for natural prosody", () => {
    expect(sanitizeForTts("don't break, please.")).toBe("don't break, please.");
  });

  it("folds typographic apostrophes to ASCII so contractions stay one token", () => {
    // U+2019 RIGHT SINGLE QUOTATION MARK — what LLM narration and macOS
    // smart-quotes substitution emit. Must NOT split "don't" into "don t".
    expect(sanitizeForTts('don’t break, you’re fine.')).toBe("don't break, you're fine.");
    // The other apostrophe-family codepoints normalise the same way.
    expect(sanitizeForTts('isn‘t')).toBe("isn't"); // U+2018 LEFT SINGLE QUOTATION MARK
    expect(sanitizeForTts('canʼt')).toBe("can't"); // U+02BC MODIFIER LETTER APOSTROPHE
    expect(sanitizeForTts('won＇t')).toBe("won't"); // U+FF07 FULLWIDTH APOSTROPHE
    // Contractions that would become WRONG words if the apostrophe were dropped.
    expect(sanitizeForTts('he’ll go and we’ll wait.')).toBe("he'll go and we'll wait.");
  });
});

describe('capSentences — no chunk overruns the cap', () => {
  it('leaves short sentences untouched', () => {
    expect(capSentences('A short one. And another.')).toBe('A short one. And another.');
  });

  it('splits an over-long sentence so every chunk stays within the cap', () => {
    const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(', ');
    const out = capSentences(`${long}.`, TTS_MAXLEN);
    for (const sentence of out.split('. ')) {
      expect(sentence.length).toBeLessThanOrEqual(TTS_MAXLEN + 1); // +1 for the trailing dot
    }
  });

  it('protects decimal/version numbers from the sentence splitter', () => {
    expect(capSentences('Version 1.2.3 ships pi 3.14 today.')).toContain('1.2.3');
    expect(capSentences('Version 1.2.3 ships pi 3.14 today.')).toContain('3.14');
  });

  it('hard-cuts a single comma-less monster at a space', () => {
    const monster = 'a'.repeat(60) + ' ' + 'b'.repeat(80);
    const out = capSentences(`${monster}.`, TTS_MAXLEN);
    for (const s of out.split('. ')) expect(s.replace(/\.$/, '').length).toBeLessThanOrEqual(TTS_MAXLEN);
  });
});

describe('prepareForTts — full pipeline', () => {
  it('sanitises then caps in one call', () => {
    expect(prepareForTts('API change in comment.test.ts.')).toBe('api change in comment test ts.');
  });
  it('returns empty when nothing survives sanitising', () => {
    expect(prepareForTts('🎉🚀✨')).toBe('');
  });
});

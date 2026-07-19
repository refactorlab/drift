// Batch text → ONE big MP3. The Playground's "Text to Speech" export path.
//
// WHY THIS EXISTS: the SpokenSummary card synthesises a short briefing in a
// single `provider.synthesize()` call and plays the WAV. That's fine for a
// paragraph, but the Playground accepts an ENTIRE file (a long article, a whole
// README, tens of thousands of chars). Feeding that to the model in one shot
// would: block with no incremental progress, hold a huge WAV in memory (24 kHz
// mono 16-bit ≈ 48 KB per second → a 20-min clip ≈ 57 MB of WAV), and give the
// user no way to cancel. So we BATCH — the same "solve it at scale" move the
// action already makes server-side, brought in-tab.
//
// The pipeline, per batch:
//   text → prepareForTts (SSOT sanitise+sentence-cap) → sentence-grouped batches
//        → provider.synthesize() [off-main-thread Kokoro worker] → 24 kHz WAV
//        → strip the 44-byte header → Int16 PCM → feed lamejs (ONE encoder for
//          the whole file, so the frames are gapless) → collect MP3 frames
//   …then flush the encoder once → a single `audio/mpeg` Blob.
//
// The provider is INJECTED (like ttsProvider/scanProvider) so this orchestration
// is unit-testable against a fake that returns canned WAV bytes — no model load.

import { Mp3Encoder } from '@breezystack/lamejs';
import { split, SentenceSplitterSyntax } from 'sentence-splitter';
import type { TtsProvider } from './ttsProvider';
import { prepareForTts } from './ttsSanitize';
import { countTokens } from './chatContext';
import { KOKORO_SAMPLE_RATE, readWavHeader } from './wav';

/** Coarse-grained phase for the progress UI. */
export type BatchPhase = 'preparing' | 'synthesizing' | 'encoding' | 'finalizing' | 'done';

export type BatchProgress = {
  phase: BatchPhase;
  /** Human-readable status line. */
  message: string;
  /** 0..1 overall completion, or null when indeterminate. */
  fraction: number | null;
  /** 1-based index of the batch currently being synthesised. */
  batchIndex?: number;
  batchCount?: number;
  /** Seconds of audio produced so far (grows as batches complete). */
  audioSeconds?: number;
};

/** How the text is chopped into synthesis batches. EVERY mode also enforces the
 *  shared spoken-token safety ceiling (see {@link SAFE_SPOKEN_TOKENS}) so no batch
 *  can overrun Kokoro's window and get silently clipped.
 *  • 'char'     — greedy pack sentences up to a CHARACTER budget. Synchronous,
 *                 zero extra weight, closest to the server action. Default.
 *  • 'token'    — greedy pack up to a BPE-TOKEN budget (cl100k_base, the app's
 *                 shared tokenizer), with a sentence→clause→word escalation.
 *  • 'sentence' — boundaries from `sentence-splitter`'s AST (abbreviation/decimal/
 *                 quote aware), then the same token-budget packing. The library is
 *                 LAZY-loaded, so char/token users never pay for it. */
export type SplitMode = 'char' | 'token' | 'sentence';

export type BatchOptions = {
  /** Kokoro voice name; falls back to af_heart when unknown. */
  voice?: string;
  speed?: number;
  /** Which splitter to use (see {@link SplitMode}). Defaults to 'char'. */
  mode?: SplitMode;
  /** Target max characters per batch (mode 'char'). Smaller → finer progress +
   *  lower peak memory; larger → fewer worker round-trips. */
  batchChars?: number;
  /** Target max BPE tokens per batch (modes 'token' + 'sentence'). */
  batchTokens?: number;
  /** MP3 bitrate (kbps). 24 kHz mono speech is clean at 64; 96 is a safe default. */
  kbps?: number;
  onProgress?: (p: BatchProgress) => void;
  signal?: AbortSignal;
};

/** One timed span of the MP3: which text plays from `start` to `end` seconds.
 *  The segments are contiguous and gapless (segment N ends exactly where N+1
 *  begins), so they double as a synced transcript / captions track. */
export type TranscriptSegment = {
  /** 1-based batch index. */
  index: number;
  /** Start time in the MP3, seconds (rounded to ms). */
  start: number;
  /** End time in the MP3, seconds (rounded to ms). */
  end: number;
  /** The (cleaned) text actually spoken during this span. */
  text: string;
  /** The verbatim slice of the ORIGINAL input this span came from — original
   *  casing, punctuation, and spacing preserved. Concatenating every segment's
   *  `raw` reproduces the input exactly. */
  raw: string;
};

export type BatchResult = {
  /** The finished single MP3. */
  mp3: Blob;
  bytes: number;
  durationSeconds: number;
  /** How many synthesis batches were run. */
  batchCount: number;
  /** The voice actually used (after the provider's fail-soft). */
  voice: string;
  /** The sanitised text that was actually spoken. */
  spoken: string;
  /** Per-segment timing — the spoken text and its [start, end] in the MP3. */
  transcript: TranscriptSegment[];
};

export const DEFAULT_BATCH_CHARS = 600;
/** 120 BPE tokens ≈ 330–430 chars — a tight, safe fraction of Kokoro's window. */
export const DEFAULT_BATCH_TOKENS = 120;
export const DEFAULT_MP3_KBPS = 96;

// ── Kokoro window safety ────────────────────────────────────────────────────
// Kokoro's model context is 512 tokens, and kokoro-js@1.2.1 tokenizes every
// generate() call with `truncation: true` — so ANY batch whose PHONEMIZED length
// crosses ~510 tokens is SILENTLY CLIPPED; the tail is never spoken. This is the
// "a chunk of text was skipped / not read" bug (e.g. "…people who care." dropped).
//
// The catch: the token count is over PHONEMES, and eSpeak emits MORE phonemes than
// input characters. Measured against the real phonemizer kokoro-js uses (espeak-ng,
// en-us), the phoneme-string length is ~1.5× the non-space char count for plain
// prose and ~1.6× for number-dense text ("1512 St. James" → 99 chars → 157
// phonemes). Plain chars therefore UNDER-count the real token cost by ~1.5×, which
// is why an earlier char-based ceiling still let a ~377-char batch (~565 phonemes)
// through and clip.
//
// So {@link estimateSpokenTokens} approximates the REAL phoneme count with the
// measured per-char weights (a deliberate over-estimate), and the ceiling sits a
// safe margin below 512. Enforced by EVERY mode on top of its own budget.
export const KOKORO_MAX_TOKENS = 510;
export const SAFE_SPOKEN_TOKENS = 480;

/** Per-character phoneme weights, calibrated against espeak-ng (en-us) — see the
 *  note above. Letters/punctuation average ~1.5 phonemes/char in prose; we use a
 *  conservative 1.75 so the estimate stays an UPPER bound. A digit is spoken as
 *  (part of) a multi-word number, which is far heavier (~7–8 phonemes/digit). */
const PHONEMES_PER_CHAR = 1.75;
const PHONEMES_PER_DIGIT = 9;

/**
 * Conservative upper-bound estimate of how many phoneme-tokens eSpeak will emit for
 * `text` — the real budget Kokoro truncates on. Whitespace is free; digits are
 * weighted heavily; every other visible char uses the calibrated per-char weight.
 * We don't run the phonemizer at split time (it's a heavy WASM call), so this is an
 * over-estimate on purpose: better to make one extra batch than to overrun the
 * window and drop words.
 */
export function estimateSpokenTokens(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) continue; // whitespace
    n += c >= 48 && c <= 57 ? PHONEMES_PER_DIGIT : PHONEMES_PER_CHAR;
  }
  return Math.ceil(n);
}

/** Wrap a per-mode budget check with the shared spoken-token safety ceiling. A
 *  candidate batch is only allowed if it satisfies BOTH. */
function withSpokenCeiling(withinBudget: (s: string) => boolean): (s: string) => boolean {
  return (s) => withinBudget(s) && estimateSpokenTokens(s) <= SAFE_SPOKEN_TOKENS;
}

/**
 * Greedy-pack pre-split sentence units into batches, where `fits(candidate)` is
 * true iff the candidate stays within BOTH the per-mode budget and the spoken
 * ceiling. An oversize unit ESCALATES sentence → clauses (`,;:—`) → words → the
 * lone word, so a single long/number-dense unit can never overrun the window.
 * Content-preserving: every unit lands in exactly one batch (nothing dropped).
 */
function packUnits(sentences: string[], fits: (s: string) => boolean): string[] {
  const batches: string[] = [];
  let acc = '';
  const flush = () => {
    if (acc) batches.push(acc);
    acc = '';
  };
  const add = (unit: string) => {
    if (!acc) {
      acc = unit;
      return;
    }
    if (fits(`${acc} ${unit}`)) acc = `${acc} ${unit}`;
    else {
      flush();
      acc = unit;
    }
  };

  for (const sentence of sentences) {
    if (fits(sentence)) {
      add(sentence);
      continue;
    }
    flush(); // oversize sentence → escalate to clauses
    for (const clause of sentence.split(/(?<=[,;:—])\s+/).map((c) => c.trim()).filter(Boolean)) {
      if (fits(clause)) {
        add(clause);
        continue;
      }
      flush(); // oversize clause → escalate to words
      for (const word of clause.split(/\s+/).filter(Boolean)) {
        if (!fits(word)) {
          // A single "word" longer than a whole batch (a ~270+ char token or a
          // ~50+ digit run) can't fit intact. Hard-split into the largest pieces
          // that DO fit so NO batch ever overruns the window — breaking a freak
          // token is strictly better than Kokoro clipping (dropping) it. Normal
          // words never reach here, so words are never broken in practice.
          flush();
          for (const piece of hardSplitToken(word, fits)) batches.push(piece);
          continue;
        }
        add(word);
      }
    }
  }
  flush();
  return batches;
}

/** Break a single token that alone exceeds the budget into the largest leading
 *  char-chunks that still fit. Only used as packUnits' last resort. */
function hardSplitToken(word: string, fits: (s: string) => boolean): string[] {
  const out: string[] = [];
  let piece = '';
  for (const ch of word) {
    if (piece && !fits(piece + ch)) {
      out.push(piece);
      piece = ch;
    } else {
      piece += ch;
    }
  }
  if (piece) out.push(piece);
  return out;
}

/** Sentence boundaries via the sanitiser's ". "-join convention (modes char/token). */
function sentencesByPeriod(prepared: string): string[] {
  return prepared
    .split(/(?<=\.)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Aborted? Throw the canonical DOMException so callers/UI treat it as a cancel. */
function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

/**
 * Char-budget splitter (mode 'char', default). Groups the sanitiser's sentences
 * up to `batchChars`, but ALWAYS under the spoken-token safety ceiling so a
 * number-dense group can't overrun Kokoro's window (see {@link estimateSpokenTokens}).
 */
export function splitIntoBatches(text: string, batchChars = DEFAULT_BATCH_CHARS): string[] {
  const prepared = prepareForTts(text, undefined, { preserveNumbers: true });
  if (!prepared.trim()) return [];
  return packUnits(sentencesByPeriod(prepared), withSpokenCeiling((s) => s.length <= batchChars));
}

/**
 * Token-budget splitter (mode 'token'). Same sentence boundaries as 'char', but
 * packs to a BPE-token budget (plus the spoken ceiling). The budget check
 * RE-ENCODES the candidate rather than summing per-unit counts — a standalone word
 * and the same word joined with a space tokenize DIFFERENTLY under BPE
 * (`"beta"` ≠ `" beta"`), so a per-unit sum isn't a valid bound. Re-encoding is
 * exact and, because each batch is capped, effectively linear overall.
 *
 * Token counting reuses the app's single shared cl100k tokenizer (chatContext.
 * countTokens) — already bundled for the chat brain, so this adds NO weight.
 */
export function splitIntoBatchesByTokens(text: string, batchTokens = DEFAULT_BATCH_TOKENS): string[] {
  const prepared = prepareForTts(text, undefined, { preserveNumbers: true });
  if (!prepared.trim()) return [];
  return packUnits(sentencesByPeriod(prepared), withSpokenCeiling((s) => countTokens(s) <= batchTokens));
}

/**
 * Sentence-budget splitter (mode 'sentence'). Gets boundaries from
 * `sentence-splitter`'s AST — which is abbreviation/decimal/quote aware, so it
 * won't break on "St." or "3.14" the way a plain `.`-split can — then packs to the
 * token budget with the same spoken ceiling.
 */
export function splitIntoBatchesBySentences(text: string, batchTokens = DEFAULT_BATCH_TOKENS): string[] {
  const prepared = prepareForTts(text, undefined, { preserveNumbers: true });
  if (!prepared.trim()) return [];
  // Keep EVERY non-whitespace node — not just `Sentence` nodes. A stray `Str` or
  // `Punctuation` node (content the AST didn't wrap in a sentence) still carries
  // words, so dropping it would lose content. Nodes are disjoint + gapless, so
  // collecting all non-whitespace ones reconstructs the text exactly (modulo the
  // inter-node spaces, which the ` `-join restores).
  const sentences = split(prepared)
    .filter((n) => n.type !== SentenceSplitterSyntax.WhiteSpace)
    .map((n) => n.raw.trim())
    .filter(Boolean);
  return packUnits(sentences, withSpokenCeiling((s) => countTokens(s) <= batchTokens));
}

/**
 * Align cleaned `batches` back to contiguous, gapless slices of the ORIGINAL raw
 * text — so each synthesis segment can carry the verbatim source it came from.
 * Splitting itself is untouched; this is a pure post-step over its output.
 *
 * How: sanitising preserves word ORDER (it only changes case/punctuation, splits
 * hyphens/apostrophes, and strips thousands-commas), and those same splits happen
 * when the RAW text is tokenised with `/[A-Za-z0-9]+/`. So we walk the raw word
 * tokens with a monotonic cursor, consume each batch's words in turn, and cut the
 * raw text at each batch's first-word offset. Concatenating the returned slices
 * reproduces `raw` exactly (lossless) — the strongest "as-is" guarantee.
 */
export function alignRawSegments(raw: string, batches: string[]): string[] {
  if (batches.length === 0) return [];
  const rawWords: { lower: string; start: number }[] = [];
  const re = /[A-Za-z0-9]+/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) rawWords.push({ lower: m[0].toLowerCase(), start: m.index });

  let ri = 0;
  const firstOffset: number[] = [];
  for (const batch of batches) {
    firstOffset.push(ri < rawWords.length ? rawWords[ri].start : raw.length);
    for (const w of batch.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      if (ri >= rawWords.length) break;
      if (rawWords[ri].lower === w) {
        ri++;
        continue;
      }
      // Merge case: the sanitiser joined several raw tokens into one cleaned word
      // (only "12,345" → "12345"). Consume the raw tokens that build up to `w`.
      let acc = '';
      const startRi = ri;
      while (ri < rawWords.length && w.startsWith(acc + rawWords[ri].lower)) {
        acc += rawWords[ri].lower;
        ri++;
        if (acc === w) break;
      }
      // Unmatched (a >120-char hard-cut fragment, etc.) → advance one, stay monotonic.
      if (acc !== w) ri = startRi + 1;
    }
  }

  // Cut at each batch's first-word offset; segment 0 keeps any leading text, the
  // last segment runs to end. slice() boundaries are contiguous → concat === raw.
  const points = [0, ...firstOffset.slice(1), raw.length];
  return batches.map((_, i) => raw.slice(points[i], points[i + 1]));
}

/** Extract mono 16-bit PCM from a 44-byte-header WAV as an Int16Array. `slice()`
 *  copies into a fresh, 2-byte-aligned buffer so the Int16 view is always valid
 *  regardless of the source Uint8Array's byteOffset. */
function wavToInt16(wav: Uint8Array): Int16Array {
  const HEADER = 44;
  if (wav.byteLength <= HEADER) return new Int16Array(0);
  const pcmBytes = wav.subarray(HEADER).slice(); // copy → own buffer, offset 0
  return new Int16Array(pcmBytes.buffer, 0, pcmBytes.byteLength >> 1);
}

/**
 * Synthesise `text` to a single MP3, batching so it scales to whole files.
 *
 * One {@link Mp3Encoder} spans every batch, so the output is one continuous,
 * gapless MP3 rather than concatenated clips. Progress is reported per batch and
 * the run is fully cancellable via `opts.signal`. Fails hard (rejects) on a
 * synth error so the UI can surface it — a half-file MP3 is never returned.
 */
export async function synthesizeToMp3(
  text: string,
  provider: TtsProvider,
  opts: BatchOptions = {},
): Promise<BatchResult> {
  const { voice, speed, signal } = opts;
  const mode: SplitMode = opts.mode ?? 'char';
  const kbps = opts.kbps ?? DEFAULT_MP3_KBPS;
  const report = opts.onProgress ?? (() => {});

  throwIfAborted(signal);
  report({ phase: 'preparing', message: 'Preparing text…', fraction: 0 });

  // Dispatch to the selected splitter (all synchronous).
  const batches =
    mode === 'sentence'
      ? splitIntoBatchesBySentences(text, opts.batchTokens ?? DEFAULT_BATCH_TOKENS)
      : mode === 'token'
        ? splitIntoBatchesByTokens(text, opts.batchTokens ?? DEFAULT_BATCH_TOKENS)
        : splitIntoBatches(text, opts.batchChars ?? DEFAULT_BATCH_CHARS);
  if (batches.length === 0) throw new Error('Nothing to speak — the input is empty after cleanup.');

  // Map each cleaned batch back to its verbatim slice of the raw input (for the
  // transcript). Pure post-step — the splitting above is unchanged.
  const rawSegments = alignRawSegments(text, batches);

  // The encoder + sample rate are created on the first batch, once we know the
  // model's real sample rate (24 kHz, but read it rather than assume).
  let encoder: Mp3Encoder | null = null;
  let sampleRate = KOKORO_SAMPLE_RATE;
  const mp3Frames: Uint8Array[] = [];
  let totalSamples = 0;
  let usedVoice = voice ?? '';
  const spokenParts: string[] = [];
  const transcript: TranscriptSegment[] = [];
  const toMs = (samples: number) => Math.round((samples / sampleRate) * 1000) / 1000;

  // lamejs is happiest fed in fixed blocks; 1152 samples is one MPEG frame.
  const BLOCK = 1152;
  const encodeInt16 = (pcm: Int16Array) => {
    for (let i = 0; i < pcm.length; i += BLOCK) {
      const frame = encoder!.encodeBuffer(pcm.subarray(i, i + BLOCK));
      if (frame.length) mp3Frames.push(frame);
    }
  };

  for (let i = 0; i < batches.length; i++) {
    throwIfAborted(signal);
    const batchIndex = i + 1;
    report({
      phase: 'synthesizing',
      message: `Synthesising ${batchIndex} of ${batches.length}…`,
      fraction: i / batches.length,
      batchIndex,
      batchCount: batches.length,
      audioSeconds: totalSamples / sampleRate,
    });

    // preserveNumbers keeps the batch's numbers intact through the provider's
    // re-sanitise — the batches already preserved them, so the two must agree.
    const res = await provider.synthesize({ text: batches[i], voice, speed, signal, preserveNumbers: true });
    throwIfAborted(signal);

    usedVoice = res.voice;
    spokenParts.push(res.spoken);

    if (!encoder) {
      sampleRate = res.sampleRate || readWavHeader(res.wav).sampleRate || KOKORO_SAMPLE_RATE;
      encoder = new Mp3Encoder(1, sampleRate, kbps);
    }

    const pcm = wavToInt16(res.wav);
    const startSamples = totalSamples;
    totalSamples += pcm.length;
    // Timing is exact: this segment plays from the samples emitted so far to the
    // new running total. Gapless, so segment ends == next segment's start.
    transcript.push({
      index: batchIndex,
      start: toMs(startSamples),
      end: toMs(totalSamples),
      text: res.spoken,
      raw: rawSegments[i] ?? '',
    });
    report({
      phase: 'encoding',
      message: `Encoding ${batchIndex} of ${batches.length}…`,
      fraction: (i + 0.5) / batches.length,
      batchIndex,
      batchCount: batches.length,
      audioSeconds: totalSamples / sampleRate,
    });
    encodeInt16(pcm);
  }

  report({ phase: 'finalizing', message: 'Finalising MP3…', fraction: 0.99 });
  const tail = encoder!.flush();
  if (tail.length) mp3Frames.push(tail);

  const mp3 = new Blob(mp3Frames as BlobPart[], { type: 'audio/mpeg' });
  const durationSeconds = totalSamples / sampleRate;
  report({
    phase: 'done',
    message: `Done · ${durationSeconds.toFixed(1)}s · ${(mp3.size / 1024).toFixed(0)} KB`,
    fraction: 1,
    batchCount: batches.length,
    audioSeconds: durationSeconds,
  });

  return {
    mp3,
    bytes: mp3.size,
    durationSeconds,
    batchCount: batches.length,
    voice: usedVoice,
    spoken: spokenParts.join(' '),
    transcript,
  };
}

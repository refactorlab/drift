// WebVTT and SRT, in and out.
//
// WHY CAPTIONS ARE AN INPUT AND NOT AN OUTPUT OF THIS TOOL — the decision that
// shaped the whole feature:
//
//  1. `decodeAudioData()` cannot read the audio track inside an MP4. The container
//     has to be demuxed first, so "just transcribe the video" is a demuxer plus a
//     model plus a GPU requirement plus minutes of waiting.
//  2. WCAG 1.2.2 requires captions for prerecorded training video ANYWAY. The
//     author has to produce them regardless of what we do.
//  3. Auto-generated captions do not meet the accuracy bar for compliance, so even
//     a perfect transcriber would produce something needing review.
//
// Three facts pointing the same way: ask for the file. It arrives in seconds, it
// satisfies an obligation the author already had, and it gives us the transcript
// for free — which is the surface an author clicks to set a question's rewatch cue.
//
// Cues are parsed into `TranscriptSegment`, the shape the rest of this codebase
// already uses, so the caption list, the cue picker and the exporters all speak one
// language. `raw` keeps the verbatim cue text (settings, positioning, voice spans
// and all) so a re-serialise round-trips things we deliberately do not model.
//
// Pure + framework-free → unit-tested directly.

import type { TranscriptSegment } from './ttsBatch';

export interface CaptionParse {
  cues: TranscriptSegment[];
  /** Non-fatal problems. A malformed cue is skipped and reported; the file still
   *  imports, because one bad timestamp must not cost the author their captions. */
  problems: string[];
  /** VTT `NOTE`/header metadata worth keeping, e.g. an X-TIMESTAMP-MAP. */
  header?: string;
  kind: 'captions' | 'chapters';
}

/** `HH:MM:SS.mmm`, `MM:SS.mmm` or SRT's comma form → seconds. NaN when unparseable. */
export function parseTimestamp(text: string): number {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(text.trim());
  if (!m) return NaN;
  const h = Number(m[1] ?? 0);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const ms = Number((m[4] ?? '0').padEnd(3, '0'));
  return h * 3600 + min * 60 + sec + ms / 1000;
}

/** Seconds → `HH:MM:SS.mmm`. Derived from total milliseconds so rounding can never
 *  overflow the ms field to 1000 (the bug the Playground's fmtTimestamp already
 *  documents). */
export function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds * 1000));
  const ms = total % 1000;
  const s = Math.floor(total / 1000) % 60;
  const m = Math.floor(total / 60000) % 60;
  const h = Math.floor(total / 3600000);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)}.${String(ms).padStart(3, '0')}`;
}

/**
 * WebVTT.
 *
 * Handles the parts that appear in real files: the `WEBVTT` header with trailing
 * text, `NOTE` blocks, `STYLE`/`REGION` blocks, optional cue identifiers, cue
 * settings after the arrow, and `<v Speaker>` voice spans.
 *
 * A `kind=chapters` track has one short line per cue and no overlaps; we detect
 * that shape rather than trusting a declaration, because the declaration lives in
 * the HTML `<track>` element and not in the file.
 */
export function parseVtt(text: string): CaptionParse {
  const problems: string[] = [];
  const cues: TranscriptSegment[] = [];
  const normalised = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const blocks = normalised.split(/\n{2,}/);

  let header: string | undefined;
  if (blocks.length && /^WEBVTT/.test(blocks[0])) {
    const rest = blocks.shift()!.slice('WEBVTT'.length).trim();
    if (rest) header = rest;
  } else {
    problems.push('That file has no WEBVTT header — parsed it anyway.');
  }

  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    // Blocks that are not cues. STYLE and REGION are dropped deliberately: we
    // render captions through the browser's own track engine and our own CSS, so
    // an imported STYLE block could only fight us.
    if (/^(NOTE|STYLE|REGION)\b/.test(trimmed)) continue;

    const lines = trimmed.split('\n');
    let arrowIndex = lines.findIndex((l) => l.includes('-->'));
    if (arrowIndex < 0) {
      problems.push(`Skipped a block with no timing line: "${clip(lines[0] ?? '')}"`);
      continue;
    }
    const timing = lines[arrowIndex];
    const [fromRaw, toPart] = timing.split('-->');
    const toRaw = (toPart ?? '').trim().split(/\s+/)[0] ?? '';
    const start = parseTimestamp(fromRaw ?? '');
    const end = parseTimestamp(toRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      problems.push(`Skipped a cue with an unreadable timestamp: "${clip(timing)}"`);
      continue;
    }
    const bodyLines = lines.slice(arrowIndex + 1);
    const raw = bodyLines.join('\n');
    const plain = stripCueMarkup(raw);
    if (!plain) continue;
    cues.push({ index: cues.length, start, end: Math.max(start, end), text: plain, raw });
  }

  return { cues, problems, header, kind: looksLikeChapters(cues) ? 'chapters' : 'captions' };
}

/** SRT: numbered blocks, comma decimals, otherwise the same shape. */
export function parseSrt(text: string): CaptionParse {
  const problems: string[] = [];
  const cues: TranscriptSegment[] = [];
  const blocks = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);

  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (!lines.length || !lines[0]) continue;
    // Drop the sequence number when present; it is positional and we renumber.
    const start0 = /^\d+$/.test(lines[0].trim()) ? 1 : 0;
    const timing = lines[start0];
    if (!timing || !timing.includes('-->')) {
      problems.push(`Skipped a block with no timing line: "${clip(lines[0])}"`);
      continue;
    }
    const [fromRaw, toRaw] = timing.split('-->');
    const start = parseTimestamp(fromRaw ?? '');
    const end = parseTimestamp((toRaw ?? '').trim().split(/\s+/)[0] ?? '');
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      problems.push(`Skipped a cue with an unreadable timestamp: "${clip(timing)}"`);
      continue;
    }
    const raw = lines.slice(start0 + 1).join('\n');
    const plain = stripCueMarkup(raw);
    if (!plain) continue;
    cues.push({ index: cues.length, start, end: Math.max(start, end), text: plain, raw });
  }

  return { cues, problems, kind: looksLikeChapters(cues) ? 'chapters' : 'captions' };
}

/** Sniff the format and parse. `.srt` and `.vtt` are near-identical, and people
 *  rename them constantly, so the bytes decide. */
export function parseCaptions(text: string, fileName = ''): CaptionParse {
  if (/^\s*﻿?WEBVTT/.test(text)) return parseVtt(text);
  if (/\.vtt$/i.test(fileName)) return parseVtt(text);
  if (/\d{2}:\d{2}:\d{2},\d{3}\s*-->/.test(text)) return parseSrt(text);
  if (/\.srt$/i.test(fileName)) return parseSrt(text);
  return parseVtt(text);
}

/**
 * Chapters, from any of the three ways they arrive.
 *
 * The pasted-timestamp form ("04:12 Role & Standards") matters more than it looks:
 * it is what a YouTube description contains, and it is what somebody types from
 * their own notes. Supporting it turns "I know where the sections are" into a
 * paste rather than a data-entry exercise.
 */
export function parseChapters(text: string, fileName = ''): CaptionParse {
  const asTrack = /-->/.test(text) ? parseCaptions(text, fileName) : null;
  if (asTrack && asTrack.cues.length) return { ...asTrack, kind: 'chapters' };

  const problems: string[] = [];
  const marks: Array<{ start: number; title: string }> = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = /^(?:\(?)((?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)(?:\)?)\s*[-–—:|]?\s*(.*)$/.exec(trimmed);
    if (!m) {
      problems.push(`Could not read a chapter from "${clip(trimmed)}"`);
      continue;
    }
    const start = parseTimestamp(m[1]);
    if (!Number.isFinite(start)) {
      problems.push(`Could not read the time in "${clip(trimmed)}"`);
      continue;
    }
    marks.push({ start, title: m[2].trim() });
  }

  marks.sort((a, b) => a.start - b.start);
  const cues: TranscriptSegment[] = marks.map((mark, i) => ({
    index: i,
    start: mark.start,
    // The last chapter's end is unknown from the text alone; the caller closes it
    // with the video's real duration (see `chaptersToClips`).
    end: marks[i + 1]?.start ?? mark.start,
    text: mark.title,
    raw: mark.title,
  }));
  return { cues, problems, kind: 'chapters' };
}

/**
 * Chapter cues + a duration → the clip ranges for a set of units.
 *
 * GAPLESS AND EXHAUSTIVE, by construction: chapter *n* ends exactly where *n+1*
 * begins and the last one ends at the video's duration. A gap would be footage no
 * unit covers — content the learner is never shown while the course claims to have
 * taught it, which is the failure mode this function exists to make impossible.
 * (Same discipline as slideTimeline's partition.)
 */
export function chaptersToClips(cues: TranscriptSegment[], duration: number): Array<{ start: number; end: number; title: string }> {
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  const out: Array<{ start: number; end: number; title: string }> = [];
  sorted.forEach((cue, i) => {
    const start = Math.max(0, Math.min(cue.start, duration));
    const end = i === sorted.length - 1 ? duration : Math.max(start, Math.min(sorted[i + 1].start, duration));
    if (end - start < 0.5) return; // a zero-length chapter is a typo, not a section
    out.push({ start, end, title: cue.text || `Section ${out.length + 1}` });
  });
  // A file whose first chapter does not start at 0 would leave the opening
  // unassigned — extend the first one back rather than inventing a unit for it.
  if (out.length && out[0].start > 0.5) out[0].start = 0;
  return out;
}

/** Cues → a WebVTT file. Uses each cue's `raw` so anything we did not model comes
 *  back out unchanged. */
export function serialiseVtt(cues: TranscriptSegment[], header?: string): string {
  const head = header ? `WEBVTT ${header}` : 'WEBVTT';
  const body = cues
    .map((c, i) => `${i + 1}\n${formatTimestamp(c.start)} --> ${formatTimestamp(c.end)}\n${c.raw ?? c.text}`)
    .join('\n\n');
  return `${head}\n\n${body}\n`;
}

/** The cue covering `time`, for "which line is being spoken now". */
export function cueAt(cues: TranscriptSegment[], time: number): TranscriptSegment | null {
  for (const c of cues) if (time >= c.start && time < c.end) return c;
  return null;
}

/** Cues within a clip, re-based to the clip's own timeline — what a unit needs when
 *  several units share one long video. */
export function cuesForClip(cues: TranscriptSegment[], clipRange?: { start: number; end: number }): TranscriptSegment[] {
  if (!clipRange) return cues;
  return cues
    .filter((c) => c.end > clipRange.start && c.start < clipRange.end)
    .map((c, i) => ({ ...c, index: i, start: Math.max(0, c.start - clipRange.start), end: Math.max(0, Math.min(c.end, clipRange.end) - clipRange.start) }));
}

/**
 * Cue text → plain text.
 *
 * Voice spans (`<v Speaker>text`) keep the speaker as a prefix because in a
 * training video "Manager: …" is meaningful content, not markup. Everything else
 * (`<c>`, `<i>`, `<00:01.000>` timings) is dropped.
 */
function stripCueMarkup(raw: string): string {
  return raw
    .replace(/<v[^>]*?\s+([^>]+)>/gi, (_, who: string) => `${who.trim()}: `)
    .replace(/<\/?[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Chapters look like: few cues, short single-line text, and no overlaps. Guessed
 *  from the shape because the `kind` lives on the HTML element, not in the file. */
function looksLikeChapters(cues: TranscriptSegment[]): boolean {
  if (cues.length < 2 || cues.length > 40) return false;
  const shortText = cues.every((c) => c.text.length <= 64 && !c.text.includes('\n'));
  const longSpans = cues.every((c, i) => (i === cues.length - 1 ? true : c.end <= cues[i + 1].start + 0.05));
  const averageSpan = cues.reduce((n, c) => n + (c.end - c.start), 0) / cues.length;
  return shortText && longSpans && averageSpan > 20;
}

function clip(s: string, n = 40): string {
  const t = s.trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

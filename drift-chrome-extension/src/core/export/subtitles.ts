// WebVTT and SRT for the narration, plus slide chapter markers.
//
// These are in the container because they are the lingua franca of every timeline
// tool there is: Premiere, Resolve, After Effects and YouTube all import one or
// both, and neither needs anyone to write a parser for our manifest first. If a
// user only wants to line the narration up against the artboards, dropping a .vtt
// on a timeline is the shortest path there is.
//
// The two formats differ in exactly two ways — the header and the decimal
// separator — so they share one renderer rather than being written twice.

import type { TimedSlide } from '../slideRender';
import type { TranscriptSegment } from '../ttsBatch';

interface Cue {
  start: number;
  end: number;
  text: string;
}

/** `HH:MM:SS.mmm`, or with a comma for SRT. */
function stamp(seconds: number, separator: '.' | ','): string {
  const clamped = Math.max(0, seconds);
  const whole = Math.floor(clamped);
  const ms = Math.round((clamped - whole) * 1000);
  const hh = String(Math.floor(whole / 3600)).padStart(2, '0');
  const mm = String(Math.floor((whole % 3600) / 60)).padStart(2, '0');
  const ss = String(whole % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}${separator}${String(ms).padStart(3, '0')}`;
}

function toCues(transcript: TranscriptSegment[]): Cue[] {
  return transcript
    .map((segment) => ({
      start: segment.start,
      end: segment.end,
      text: (segment.raw?.trim() || segment.text?.trim() || '').replace(/\s+/g, ' '),
    }))
    .filter((cue) => cue.text && cue.end > cue.start);
}

export function toWebVtt(transcript: TranscriptSegment[]): string {
  const cues = toCues(transcript);
  const body = cues
    .map((cue, index) => `${index + 1}\n${stamp(cue.start, '.')} --> ${stamp(cue.end, '.')}\n${cue.text}`)
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}

export function toSrt(transcript: TranscriptSegment[]): string {
  const cues = toCues(transcript);
  return (
    cues
      .map((cue, index) => `${index + 1}\n${stamp(cue.start, ',')} --> ${stamp(cue.end, ',')}\n${cue.text}`)
      .join('\n\n') + '\n'
  );
}

/**
 * Slide boundaries as WebVTT chapters — one cue per slide, named for the slide.
 *
 * Chapters rather than captions because this is the track that maps artboards to
 * time: dropped on a timeline it marks exactly where each PDF page begins.
 */
export function toChapterVtt(slides: TimedSlide[]): string {
  const body = slides
    .map((slide, index) => {
      const name = (slide.title || slide.headline || `Slide ${index + 1}`).replace(/\s+/g, ' ').trim();
      return `${index + 1}\n${stamp(slide.start, '.')} --> ${stamp(slide.end, '.')}\n${String(index + 1).padStart(2, '0')} ${name}`;
    })
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}

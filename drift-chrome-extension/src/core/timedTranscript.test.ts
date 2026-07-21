import { describe, it, expect } from 'vitest';
import { buildTimedTranscript, toChapterVtt } from './timedTranscript';
import type { TimedSlide } from './slideRender';

/** A slide with just the fields the merge reads. */
function slide(over: Partial<TimedSlide> & Pick<TimedSlide, 'index' | 'start' | 'end'>): TimedSlide {
  return {
    sectionIndex: over.index,
    title: `Slide ${over.index}`,
    headline: '',
    bullets: [],
    iconKeywords: [],
    layout: 'minimal-hero',
    headingPath: [],
    sourceText: '',
    fromBrain: false,
    overrides: {},
    duration: over.end - over.start,
    segmentIndices: [],
    narrated: true,
    ...over,
  } as TimedSlide;
}

const seg = (index: number, start: number, end: number, text: string) => ({
  index,
  start,
  end,
  text,
  raw: text,
});

describe('buildTimedTranscript — the exact join', () => {
  // Three slides, each owning consecutive segments — the shape a real build has.
  const slides = [
    slide({ index: 0, start: 0, end: 4, title: 'Intro', segmentIndices: [0], headingPath: ['Intro'] }),
    slide({ index: 1, start: 4, end: 10, title: 'Body', segmentIndices: [1, 2], headingPath: ['Body'] }),
    slide({ index: 2, start: 10, end: 14, title: 'End', segmentIndices: [3], headingPath: ['End'] }),
  ];
  const transcript = [
    seg(1, 0, 4, 'Welcome to the deck.'),
    seg(2, 4, 7, 'Here is the first point.'),
    seg(3, 7, 10, 'And the second point.'),
    seg(4, 10, 14, 'Thanks for watching.'),
  ];

  it('tags every segment with the slide whose words it is', () => {
    const t = buildTimedTranscript(slides, transcript, 14);
    expect(t.segments.map((s) => s.slideIndex)).toEqual([0, 1, 1, 2]);
    expect(t.segments.map((s) => s.slideTitle)).toEqual(['Intro', 'Body', 'Body', 'End']);
  });

  it('carries the owning slide\'s TIME onto each segment', () => {
    const t = buildTimedTranscript(slides, transcript, 14);
    // Segment 2 (index 1) belongs to Body [4,10].
    expect(t.segments[1].slideStart).toBe(4);
    expect(t.segments[1].slideEnd).toBe(10);
  });

  it('is the exact inverse of segmentIndices — grouping cues rebuilds it', () => {
    const t = buildTimedTranscript(slides, transcript, 14);
    slides.forEach((s, i) => {
      // The transcript positions whose cue points back at slide i must equal the
      // slide's own segmentIndices — the bijection the whole design rests on.
      const positions = t.segments.map((c, pos) => (c.slideIndex === i ? pos : -1)).filter((p) => p >= 0);
      expect(positions).toEqual(s.segmentIndices);
      // …and the chapter reports the identical list.
      expect(t.slides[i].segmentIndices).toEqual(s.segmentIndices);
    });
  });

  it('emits the slide timeline as ordered chapters', () => {
    const t = buildTimedTranscript(slides, transcript, 14);
    expect(t.slideCount).toBe(3);
    expect(t.segmentCount).toBe(4);
    expect(t.slides.map((c) => [c.index, c.start, c.end, c.title])).toEqual([
      [0, 0, 4, 'Intro'],
      [1, 4, 10, 'Body'],
      [2, 10, 14, 'End'],
    ]);
    expect(t.slides[1].segmentIndices).toEqual([1, 2]);
  });

  it('formats readable timecodes on both tracks', () => {
    const t = buildTimedTranscript(slides, transcript, 14);
    expect(t.segments[0].timeStart).toBe('00:00:00.000');
    expect(t.slides[2].timeEnd).toBe('00:00:14.000');
  });

  it('reports the caller-supplied total, not the last slide end', () => {
    // A real build passes the decoded MP3 length; it may exceed the last cue.
    expect(buildTimedTranscript(slides, transcript, 15.2).durationSeconds).toBe(15.2);
    // …and defaults to the last slide end when omitted.
    expect(buildTimedTranscript(slides, transcript).durationSeconds).toBe(14);
  });
});

describe('buildTimedTranscript — silent title cards', () => {
  // A heading-only slide owns no segments; its neighbours own all of them.
  const slides = [
    slide({ index: 0, start: 0, end: 2, title: 'Chapter One', narrated: false, segmentIndices: [] }),
    slide({ index: 1, start: 2, end: 8, title: 'Details', segmentIndices: [0, 1] }),
  ];
  const transcript = [seg(1, 2, 5, 'First detail.'), seg(2, 5, 8, 'Second detail.')];

  it('keeps the silent slide as a chapter with no segments', () => {
    const t = buildTimedTranscript(slides, transcript, 8);
    expect(t.slides[0].narrated).toBe(false);
    expect(t.slides[0].segmentIndices).toEqual([]);
    // Every real segment still found its owner.
    expect(t.segments.every((s) => s.slideIndex >= 0)).toBe(true);
    expect(t.segments.map((s) => s.slideIndex)).toEqual([1, 1]);
  });
});

describe('buildTimedTranscript — degenerate inputs', () => {
  it('handles an empty deck', () => {
    const t = buildTimedTranscript([], [], 0);
    expect(t).toMatchObject({ slideCount: 0, segmentCount: 0, slides: [], segments: [] });
  });

  it('leaves an unowned segment tagged -1 rather than crashing', () => {
    // A segment no slide claims (cannot happen in a real build, but the export
    // must never throw on malformed input).
    const slides = [slide({ index: 0, start: 0, end: 5, segmentIndices: [0] })];
    const transcript = [seg(1, 0, 3, 'owned'), seg(2, 3, 5, 'orphan')];
    const t = buildTimedTranscript(slides, transcript, 5);
    expect(t.segments[0].slideIndex).toBe(0);
    expect(t.segments[1].slideIndex).toBe(-1);
    expect(t.segments[1].slideTitle).toBe('');
  });
});

describe('toChapterVtt', () => {
  const slides = [
    slide({ index: 0, start: 0, end: 4.5, title: 'Intro' }),
    slide({ index: 1, start: 4.5, end: 12, title: '' }), // untitled → numbered fallback
  ];

  it('emits a valid WebVTT chapter track', () => {
    const vtt = toChapterVtt(buildTimedTranscript(slides, [], 12));
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    expect(vtt).toContain('00:00:00.000 --> 00:00:04.500');
    expect(vtt).toContain('1. Intro');
    // Untitled slide gets a numbered label rather than a blank line.
    expect(vtt).toContain('00:00:04.500 --> 00:00:12.000');
    expect(vtt).toContain('2. Slide 2');
  });

  it('has one cue per slide', () => {
    const vtt = toChapterVtt(buildTimedTranscript(slides, [], 12));
    const arrows = vtt.split('\n').filter((l) => l.includes('-->'));
    expect(arrows).toHaveLength(2);
  });

  it('neutralises a --> inside a title so it cannot corrupt the track', () => {
    // WebVTT reads `-->` as a timing marker; a heading like a mermaid arrow or an
    // HTML comment close carries one. A real fixture (andy-comment.md) does.
    const dangerous = [
      slide({ index: 0, start: 0, end: 3, title: 'flow: a --> b' }),
      slide({ index: 1, start: 3, end: 6, title: '<!-- drift:sticky -->' }),
    ];
    const vtt = toChapterVtt(buildTimedTranscript(dangerous, [], 6));
    // Exactly the two timing lines carry `-->` — no title leaked one through.
    expect(vtt.split('\n').filter((l) => l.includes('-->'))).toHaveLength(2);
    expect(vtt).toContain('1. flow: a → b');
  });

  it('collapses a newline in a title so it cannot end the cue early', () => {
    const vtt = toChapterVtt(buildTimedTranscript([slide({ index: 0, start: 0, end: 3, title: 'line one\nline two' })], [], 3));
    expect(vtt).toContain('1. line one line two');
    // The only blank line is the cue separator at the end, not mid-title.
    expect(vtt.split('\n\n').length).toBe(2);
  });
});

import { describe, expect, it } from 'vitest';
import { chaptersToClips, cueAt, cuesForClip, formatTimestamp, parseCaptions, parseChapters, parseSrt, parseTimestamp, parseVtt, serialiseVtt } from './captions';

const VTT = `WEBVTT

NOTE this comment must be ignored

1
00:00:00.000 --> 00:00:04.500
Welcome to Flamingo Plus.

2
00:00:04.500 --> 00:00:09.000 line:90% align:middle
<v Manager>We measure success by customer satisfaction.

3
00:01:12.250 --> 00:01:16.000
Our job title is Experience Specialist.
`;

describe('timestamps', () => {
  it('parses hours, minutes and the SRT comma form', () => {
    expect(parseTimestamp('00:00:04.500')).toBe(4.5);
    expect(parseTimestamp('01:02:03.004')).toBe(3723.004);
    expect(parseTimestamp('00:00:04,500')).toBe(4.5);
    expect(parseTimestamp('04:12')).toBe(252);
  });

  it('returns NaN for nonsense rather than a wrong number', () => {
    expect(parseTimestamp('later')).toBeNaN();
  });

  it('formats without ever overflowing the ms field', () => {
    expect(formatTimestamp(4.5)).toBe('00:00:04.500');
    // 0.9999s must not become …:00.1000
    expect(formatTimestamp(0.9999)).toBe('00:00:01.000');
    expect(formatTimestamp(3723.004)).toBe('01:02:03.004');
  });
});

describe('WebVTT', () => {
  it('parses cues and skips NOTE blocks', () => {
    const parsed = parseVtt(VTT);
    expect(parsed.cues).toHaveLength(3);
    expect(parsed.problems).toEqual([]);
    expect(parsed.cues[0]).toMatchObject({ index: 0, start: 0, end: 4.5, text: 'Welcome to Flamingo Plus.' });
  });

  it('ignores cue settings after the timestamp', () => {
    expect(parseVtt(VTT).cues[1].end).toBe(9);
  });

  it('keeps a voice span’s speaker, because "Manager:" is content', () => {
    expect(parseVtt(VTT).cues[1].text).toBe('Manager: We measure success by customer satisfaction.');
  });

  it('preserves the verbatim cue body on `raw` so a re-serialise round-trips', () => {
    const parsed = parseVtt(VTT);
    expect(parsed.cues[1].raw).toContain('<v Manager>');
    expect(serialiseVtt(parsed.cues)).toContain('<v Manager>');
  });

  it('skips a malformed cue and keeps the rest', () => {
    const broken = `WEBVTT\n\n1\nnot a timestamp\nhello\n\n2\n00:00:01.000 --> 00:00:02.000\nworld\n`;
    const parsed = parseVtt(broken);
    expect(parsed.cues).toHaveLength(1);
    expect(parsed.problems).toHaveLength(1);
  });

  it('parses a file with no header, reporting it', () => {
    const parsed = parseVtt('00:00:01.000 --> 00:00:02.000\nhello\n');
    expect(parsed.cues).toHaveLength(1);
    expect(parsed.problems[0]).toContain('WEBVTT');
  });
});

describe('SRT', () => {
  const SRT = '1\n00:00:00,000 --> 00:00:02,000\nFirst line.\n\n2\n00:00:02,000 --> 00:00:04,000\nSecond line.\n';

  it('parses numbered blocks with comma decimals', () => {
    const parsed = parseSrt(SRT);
    expect(parsed.cues.map((c) => c.text)).toEqual(['First line.', 'Second line.']);
    expect(parsed.cues[1].start).toBe(2);
  });

  it('is picked automatically from the bytes', () => {
    expect(parseCaptions(SRT).cues).toHaveLength(2);
    expect(parseCaptions(VTT).cues).toHaveLength(3);
  });

  it('exports as WebVTT so the runtime can wire a <track>', () => {
    const vtt = serialiseVtt(parseSrt(SRT).cues);
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    expect(vtt).toContain('00:00:02.000 --> 00:00:04.000');
  });
});

describe('chapters', () => {
  it('parses a pasted timestamp list — what a YouTube description contains', () => {
    const text = ['00:00 Brand Foundation', '04:12 — Core Values', '(09:30) Role & Standards'].join('\n');
    const parsed = parseChapters(text);
    expect(parsed.kind).toBe('chapters');
    expect(parsed.cues.map((c) => [c.start, c.text])).toEqual([
      [0, 'Brand Foundation'],
      [252, 'Core Values'],
      [570, 'Role & Standards'],
    ]);
  });

  it('reports a line it cannot read instead of dropping it silently', () => {
    expect(parseChapters('00:00 fine\nsomething else entirely').problems).toHaveLength(1);
  });

  it('sorts out-of-order marks', () => {
    expect(parseChapters('04:00 second\n00:00 first').cues.map((c) => c.text)).toEqual(['first', 'second']);
  });
});

describe('chaptersToClips: a gapless, exhaustive partition', () => {
  it('closes each chapter at the next one and the last at the duration', () => {
    const cues = parseChapters('00:00 A\n01:00 B\n02:00 C').cues;
    expect(chaptersToClips(cues, 180)).toEqual([
      { start: 0, end: 60, title: 'A' },
      { start: 60, end: 120, title: 'B' },
      { start: 120, end: 180, title: 'C' },
    ]);
  });

  it('leaves NO gap — a gap is footage no unit covers', () => {
    const clips = chaptersToClips(parseChapters('00:10 A\n01:00 B').cues, 120);
    // The opening is extended back rather than becoming an unassigned orphan.
    expect(clips[0].start).toBe(0);
    for (let i = 1; i < clips.length; i++) expect(clips[i].start).toBe(clips[i - 1].end);
    expect(clips[clips.length - 1].end).toBe(120);
  });

  it('drops a zero-length chapter, which is a typo and not a section', () => {
    expect(chaptersToClips(parseChapters('00:00 A\n00:00 B\n01:00 C').cues, 120)).toHaveLength(2);
  });

  it('clamps a chapter past the end of the video', () => {
    const clips = chaptersToClips(parseChapters('00:00 A\n05:00 B').cues, 60);
    expect(clips.every((c) => c.end <= 60)).toBe(true);
  });
});

describe('cues within a clip', () => {
  const cues = parseVtt(VTT).cues;

  it('re-bases a clip’s cues onto its own timeline', () => {
    const scoped = cuesForClip(cues, { start: 4.5, end: 80 });
    expect(scoped[0].start).toBe(0);
    expect(scoped[0].text).toContain('Manager');
  });

  it('excludes cues outside the clip', () => {
    expect(cuesForClip(cues, { start: 0, end: 5 })).toHaveLength(2);
  });

  it('returns everything when there is no clip', () => {
    expect(cuesForClip(cues)).toHaveLength(3);
  });
});

describe('cueAt', () => {
  it('finds the line being spoken', () => {
    expect(cueAt(parseVtt(VTT).cues, 5)?.text).toContain('Manager');
    expect(cueAt(parseVtt(VTT).cues, 30)).toBeNull();
  });
});

import { describe, it, expect } from 'vitest';
import { activeSlideAt, collectIconKeywords, spring, wrapLines, FPS } from './slideRender';
import { pickVideoMime, extensionFor, deckDuration } from './slideVideo';
import { DEFAULT_THEME, applyPreset, hasOverrides, resolveSlideStyle, THEME_PRESETS } from './slideTheme';

describe('spring', () => {
  it('starts at `from` and settles at `to`', () => {
    expect(spring({ frame: 0 })).toBe(0);
    expect(spring({ frame: 300 })).toBeCloseTo(1, 3);
  });

  it('is monotonic in time for a critically damped config', () => {
    const cfg = { stiffness: 100, damping: 30, mass: 0.6 };
    let prev = -Infinity;
    for (let f = 0; f <= 60; f++) {
      const v = spring({ frame: f, ...cfg });
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
    }
  });

  it('overshoots past 1 when underdamped (that is the bounce)', () => {
    const values = Array.from({ length: 60 }, (_, f) => spring({ frame: f, stiffness: 200, damping: 5, mass: 0.5 }));
    expect(Math.max(...values)).toBeGreaterThan(1);
  });

  it('clamps a negative frame (a staggered element not yet due) to `from`', () => {
    expect(spring({ frame: -20 })).toBe(0);
  });

  it('honours a custom range', () => {
    expect(spring({ frame: 0, from: 10, to: 40 })).toBe(10);
    expect(spring({ frame: 300, from: 10, to: 40 })).toBeCloseTo(40, 2);
  });

  it('never returns NaN, even for degenerate physics', () => {
    for (const cfg of [{ mass: 0 }, { stiffness: 0 }, { damping: 0 }]) {
      expect(Number.isFinite(spring({ frame: 10, ...cfg }))).toBe(true);
    }
  });
});

describe('activeSlideAt', () => {
  const slides = [
    { start: 0, end: 5 },
    { start: 5, end: 12 },
    { start: 12, end: 20 },
  ];

  it('finds the slide live at a timestamp', () => {
    expect(activeSlideAt(slides, 0)).toBe(0);
    expect(activeSlideAt(slides, 4.99)).toBe(0);
    expect(activeSlideAt(slides, 5)).toBe(1);
    expect(activeSlideAt(slides, 19.9)).toBe(2);
  });

  it('holds the last slide past the end rather than flashing to black', () => {
    expect(activeSlideAt(slides, 999)).toBe(2);
  });

  it('clamps a negative time to the first slide', () => {
    expect(activeSlideAt(slides, -3)).toBe(0);
  });

  it('returns -1 for an empty deck', () => {
    expect(activeSlideAt([], 1)).toBe(-1);
  });

  it('skips zero-length slides to the one that is really showing', () => {
    // A silent slide squeezed to nothing must not win at its own timestamp.
    const withEmpty = [
      { start: 0, end: 3 },
      { start: 3, end: 3 },
      { start: 3, end: 9 },
    ];
    expect(activeSlideAt(withEmpty, 3)).toBe(2);
  });
});

describe('wrapLines', () => {
  // A measurer where every character is 10 units wide.
  const measure = (s: string) => s.length * 10;

  it('wraps at the width boundary', () => {
    expect(wrapLines('aaa bbb ccc', 70, measure)).toEqual(['aaa bbb', 'ccc']);
  });

  it('keeps a short string on one line', () => {
    expect(wrapLines('hello', 500, measure)).toEqual(['hello']);
  });

  it('returns [] for empty or whitespace input', () => {
    expect(wrapLines('', 100, measure)).toEqual([]);
    expect(wrapLines('   ', 100, measure)).toEqual([]);
  });

  // A word with no break opportunity used to get its own OVERFLOWING line, which
  // is the one hole real content could still escape the safe frame through — a
  // URL, a hash, or the `=====` rule a real fixture carries walked off the stage
  // whatever width the layout had fitted. It is now broken across lines instead:
  // every character survives, and no line is wider than it was told.
  it('breaks an unbreakably long word across lines instead of overflowing', () => {
    const lines = wrapLines('hi supercalifragilisticexpialidocious there', 50, measure);
    expect(lines.join('').replace(/ /g, '')).toContain('supercalifragilisticexpialidocious');
    for (const line of lines) expect(measure(line)).toBeLessThanOrEqual(50);
  });

  it('emits a character too wide to break rather than dropping it', () => {
    // The degenerate case: nothing fits, but content must never silently vanish.
    expect(wrapLines('WWW', 1, measure).join('')).toBe('WWW');
  });

  it('collapses runs of whitespace', () => {
    expect(wrapLines('a\n\n  b', 500, measure)).toEqual(['a b']);
  });

  it('preserves every word across the wrap', () => {
    const text = 'one two three four five six seven eight nine ten';
    expect(wrapLines(text, 90, measure).join(' ').split(' ')).toEqual(text.split(' '));
  });
});

describe('collectIconKeywords', () => {
  it('dedupes across slides', () => {
    const kws = collectIconKeywords([{ iconKeywords: ['shield', 'lock'] }, { iconKeywords: ['shield', 'key'] }]);
    expect(kws.sort()).toEqual(['key', 'lock', 'shield']);
  });

  it('drops empties', () => {
    expect(collectIconKeywords([{ iconKeywords: ['', 'box'] }])).toEqual(['box']);
  });
});

describe('theme resolution', () => {
  const slide = { layout: 'feature-grid' as const, overrides: {} };

  it('inherits the deck theme when nothing is pinned', () => {
    const style = resolveSlideStyle(slide, DEFAULT_THEME);
    expect(style.background).toBe(DEFAULT_THEME.background);
    expect(style.accent).toBe(DEFAULT_THEME.accent);
    expect(style.layout).toBe('feature-grid'); // layoutMode 'auto' keeps the slide's own
  });

  it('lets a per-slide override beat the theme', () => {
    const style = resolveSlideStyle({ ...slide, overrides: { accent: '#ff0000', layout: 'comparison' } }, DEFAULT_THEME);
    expect(style.accent).toBe('#ff0000');
    expect(style.layout).toBe('comparison');
  });

  it('pins the whole deck when layoutMode is not auto', () => {
    const style = resolveSlideStyle(slide, { ...DEFAULT_THEME, layoutMode: 'minimal-hero' });
    expect(style.layout).toBe('minimal-hero');
  });

  it('still lets a slide override a pinned deck layout', () => {
    const style = resolveSlideStyle(
      { ...slide, overrides: { layout: 'process-flow' } },
      { ...DEFAULT_THEME, layoutMode: 'minimal-hero' },
    );
    expect(style.layout).toBe('process-flow');
  });

  it('applyPreset swaps colours but keeps the logo and physics', () => {
    const themed = applyPreset({ ...DEFAULT_THEME, logoText: 'ACME', staggerFrames: 3 }, 'minimal-light');
    expect(themed.background).toBe('#f8fafc');
    expect(themed.logoText).toBe('ACME');
    expect(themed.staggerFrames).toBe(3);
  });

  it('applyPreset ignores an unknown id', () => {
    expect(applyPreset(DEFAULT_THEME, 'nope')).toEqual(DEFAULT_THEME);
  });

  it('every preset is a complete, valid colour set with a unique id', () => {
    for (const p of THEME_PRESETS) {
      for (const c of [p.background, p.accent, p.foreground]) expect(c, p.id).toMatch(/^#[0-9a-f]{6}$/i);
    }
    const ids = THEME_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('hasOverrides detects a customised slide', () => {
    expect(hasOverrides({ overrides: {} })).toBe(false);
    expect(hasOverrides({ overrides: { accent: undefined } })).toBe(false);
    expect(hasOverrides({ overrides: { accent: '#fff' } })).toBe(true);
  });
});

describe('video container selection', () => {
  it('prefers MP4 when the browser can encode it', () => {
    expect(pickVideoMime((m) => m.includes('mp4'))).toContain('mp4');
  });

  it('falls back to WebM when MP4 is unavailable', () => {
    expect(pickVideoMime((m) => m.startsWith('video/webm'))).toContain('webm');
  });

  it('returns null when nothing is supported', () => {
    expect(pickVideoMime(() => false)).toBeNull();
  });

  it('survives a probe that throws', () => {
    expect(
      pickVideoMime((m) => {
        if (m.includes('mp4')) throw new TypeError('bad mime');
        return m.startsWith('video/webm');
      }),
    ).toContain('webm');
  });

  it('maps a mime to the extension a user expects', () => {
    expect(extensionFor('video/mp4;codecs=h264')).toBe('mp4');
    expect(extensionFor('video/webm;codecs=vp9')).toBe('webm');
  });
});

describe('deckDuration', () => {
  it('is the last slide end', () => {
    expect(deckDuration([{ end: 5 }, { end: 11.25 }])).toBe(11.25);
  });
  it('is 0 for an empty deck', () => {
    expect(deckDuration([])).toBe(0);
  });
});

describe('FPS', () => {
  it('is the 30fps the timing, renderer and encoder all assume', () => {
    expect(FPS).toBe(30);
  });
});

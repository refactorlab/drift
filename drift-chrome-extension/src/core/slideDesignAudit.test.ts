import { describe, it, expect } from 'vitest';
import {
  auditDeck,
  auditGeometry,
  auditRender,
  auditSlide,
  auditSlideFull,
  fontPx,
  isBodyText,
  recordingSurface,
  ruleBook,
  suggestFixes,
  suggestTitle,
  summarize,
  type DesignFinding,
} from './slideDesignAudit';
import { CANVAS, SAFE, TITLE_MAX_WORDS, contentCaps, safeArea, wordCount } from './slideDesignSystem';

const caps = contentCaps();

/** The finding rules present, for terse expectations. */
const rules = (f: DesignFinding[]) => f.map((x) => x.rule);

const OK_SLIDE = {
  title: 'Rendering On A Strict Grid',
  headline: 'Every block derives from one type scale.',
  bullets: ['Margins are 8% on all four sides', 'Body copy caps at 75 characters'],
};

describe('text audit', () => {
  it('passes a slide that is inside every limit', () => {
    expect(auditSlide(OK_SLIDE)).toEqual([]);
  });

  it('flags a title past ten words as an error', () => {
    const title = 'A Title That Simply Keeps Going Well Past Any Reasonable Length For One Slide';
    expect(wordCount(title)).toBeGreaterThan(TITLE_MAX_WORDS);
    const found = auditSlide({ ...OK_SLIDE, title });
    expect(rules(found)).toContain('title-words');
    expect(found[0].severity).toBe('error');
    expect(found[0].message).toMatch(/\d+ words/);
    expect(found[0].fix).toBeTruthy();
  });

  it('flags a title that cannot fit its two lines even within the word count', () => {
    // Ten words, but each one long: the word rule passes and the character rule
    // is the one that catches it.
    const title = 'Internationalisation Standardisation Interoperability Reconfiguration Instrumentation Synchronisation Authentication Authorisation Orchestration Virtualisation';
    expect(wordCount(title)).toBeLessThanOrEqual(TITLE_MAX_WORDS);
    expect(rules(auditSlide({ title }))).toContain('title-length');
  });

  it('flags a headline that has stopped being one sentence', () => {
    const headline = `${'This headline keeps adding clauses and qualifiers and asides. '.repeat(4)}`;
    expect(rules(auditSlide({ ...OK_SLIDE, headline }))).toContain('subtitle-length');
  });

  it('flags a point that is really a paragraph', () => {
    const bullet = 'A single point that carries three separate claims, each with its own qualifier, and then finishes with a summary clause that repeats the first claim in different words entirely';
    const found = auditSlide({ ...OK_SLIDE, bullets: [bullet] });
    expect(rules(found)).toContain('body-length');
    expect(found.find((f) => f.rule === 'body-length')?.bulletIndex).toBe(0);
  });

  it('reports the point index so the editor can jump to it', () => {
    const found = auditSlide({ ...OK_SLIDE, bullets: ['Short', 'x'.repeat(400)] });
    const hit = found.find((f) => f.rule === 'body-length');
    expect(hit?.bulletIndex).toBe(1);
    expect(hit?.field).toBe('bullet');
  });

  it('warns when a line would run past the readable band in a wide container', () => {
    // The container, not the sentence, is the violation — so it only fires when
    // the caller lays the text out wider than the ruleset allows.
    const bullet = 'Segment untrusted traffic aggressively across every environment we operate today and tomorrow';
    expect(rules(auditSlide({ bullets: [bullet] }))).not.toContain('line-length');
    expect(rules(auditSlide({ bullets: [bullet] }, 0, { bodyWidth: CANVAS.width }))).toContain('line-length');
  });

  it('stays quiet about a widow the renderer can fix by pulling a word down', () => {
    const bullet = 'Rotate encryption keys frequently across environments';
    expect(rules(auditSlide({ bullets: [bullet] }, 0, { bodyWidth: 40 * 11.44 }))).not.toContain('widow');
  });

  it('reports a widow only when rephrasing is the only cure', () => {
    // Two words, the second too long to ever share the first's line.
    const bullet = 'aa bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const found = auditSlide({ bullets: [bullet] }, 0, { bodyWidth: 20 * 11.44 });
    const widow = found.find((f) => f.rule === 'widow');
    expect(widow?.severity).toBe('warning');
    expect(widow?.fix).toMatch(/rephrase/i);
  });

  it('audits a whole deck and keeps each finding attached to its slide', () => {
    const deck = [OK_SLIDE, { ...OK_SLIDE, title: 'One Two Three Four Five Six Seven Eight Nine Ten Eleven' }];
    const found = auditDeck(deck);
    expect(found).toHaveLength(1);
    expect(found[0].slideIndex).toBe(1);
  });

  it('summarises for the panel header', () => {
    const found = auditDeck([
      OK_SLIDE,
      { title: 'One Two Three Four Five Six Seven Eight Nine Ten Eleven', bullets: ['x'.repeat(400)] },
    ]);
    const s = summarize(found);
    expect(s.errors).toBeGreaterThan(0);
    expect(s.slides).toEqual([1]);
    expect(s.byRule['title-words']).toBe(1);
  });
});

describe('suggested fixes', () => {
  it('leaves a compliant title alone, so the editor knows not to offer a fix', () => {
    expect(suggestTitle(OK_SLIDE.title)).toBe(OK_SLIDE.title);
    expect(suggestFixes(OK_SLIDE)).toEqual({});
  });

  it('drops filler before it drops meaning', () => {
    const out = suggestTitle('Migrating The Renderer To A Derived Layout System That Scales Everywhere');
    expect(wordCount(out)).toBeLessThanOrEqual(caps.titleWords);
    expect(out).toContain('Migrating');
    expect(out).toContain('Renderer');
  });

  it('never ellipses or cuts mid-word', () => {
    const out = suggestTitle('Instrumentation Synchronisation Authentication Authorisation Orchestration Virtualisation Interoperability');
    expect(out).not.toContain('…');
    expect(out.split(' ').every((w) => w.length > 1)).toBe(true);
    expect(out.length).toBeLessThanOrEqual(caps.titleChars);
  });

  it('always leaves a title with at least two words', () => {
    const out = suggestTitle('Supercalifragilistic Expialidocious Antidisestablishmentarianism Pneumonoultramicroscopic Floccinaucinihilipilification');
    expect(out.split(' ').length).toBeGreaterThanOrEqual(2);
  });

  it('returns the patch the editor applies', () => {
    const patch = suggestFixes({ title: 'One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve' });
    expect(patch.title).toBeTruthy();
    expect(wordCount(patch.title!)).toBeLessThanOrEqual(caps.titleWords);
  });
});

describe('recording surface', () => {
  it('reads the pixel size out of a font shorthand', () => {
    expect(fontPx('700 58px Inter, sans-serif')).toBe(58);
    expect(fontPx('italic 300 13.5px serif')).toBe(13.5);
    expect(fontPx('sans-serif')).toBe(16);
  });

  it('records a left-aligned run as a box on its baseline', () => {
    const { surface, draws } = recordingSurface();
    (surface as { font: string }).font = '700 40px Inter';
    (surface.fillText as (t: string, x: number, y: number) => void)('Hello there', 100, 200);
    expect(draws).toHaveLength(1);
    const [d] = draws;
    expect(d.x).toBe(100);
    expect(d.h).toBe(40);
    expect(d.y).toBeCloseTo(200 - 40 * 0.75, 6); // ascender above the baseline
    expect(d.w).toBeCloseTo('Hello there'.length * 40 * 0.52, 6);
  });

  it('honours alignment, so a centred run extends both ways from its x', () => {
    const { surface, draws } = recordingSurface();
    const s = surface as unknown as { font: string; textAlign: string; fillText: (t: string, x: number, y: number) => void };
    s.font = '20px Inter';
    s.textAlign = 'center';
    s.fillText('Centred', 640, 300);
    const [d] = draws;
    expect(d.x + d.w / 2).toBeCloseTo(640, 6);
  });

  it('honours a middle baseline', () => {
    const { surface, draws } = recordingSurface();
    const s = surface as unknown as { font: string; textBaseline: string; fillText: (t: string, x: number, y: number) => void };
    s.font = '20px Inter';
    s.textBaseline = 'middle';
    s.fillText('Badge text', 100, 300);
    expect(draws[0].y).toBeCloseTo(300 - 10, 6);
  });

  it('ignores blank draws and swallows every other canvas call', () => {
    const { surface, draws } = recordingSurface();
    const s = surface as unknown as Record<string, (...a: unknown[]) => unknown>;
    s.fillText('   ', 10, 10);
    expect(() => {
      s.save();
      s.translate(1, 1);
      s.beginPath();
      s.arc(1, 1, 1, 0, 6);
      s.fill();
      s.drawImage({}, 0, 0);
      (s.createLinearGradient(0, 0, 1, 1) as { addColorStop: (a: number, b: string) => void }).addColorStop(0, '#fff');
      s.restore();
    }).not.toThrow();
    expect(draws).toEqual([]);
  });

  it('takes real metrics when they are offered', () => {
    const { surface, draws } = recordingSurface({ measure: (t) => t.length * 100 });
    const s = surface as unknown as { font: string; fillText: (t: string, x: number, y: number) => void };
    s.font = '20px Inter';
    s.fillText('abc', 0, 100);
    expect(draws[0].w).toBe(300);
  });
});

describe('geometry audit', () => {
  const inSafe = { text: 'Inside the frame', x: SAFE.x + 10, y: SAFE.y + 10, w: 400, h: 30, fontPx: 30 };

  it('passes text composed inside the safe zone', () => {
    expect(auditGeometry([inSafe])).toEqual([]);
  });

  it('names the side a breach happened on and by how much', () => {
    const found = auditGeometry([{ ...inSafe, x: SAFE.x - 40 }]);
    expect(found).toHaveLength(1);
    expect(found[0].rule).toBe('safe-margin');
    expect(found[0].severity).toBe('error');
    expect(found[0].message).toMatch(/left safe margin by 40px/);
    expect(found[0].overflowPx).toBe(40);
  });

  it('catches a breach on every side', () => {
    const sides = [
      { ...inSafe, y: SAFE.y - 30 },
      { ...inSafe, x: SAFE.x + SAFE.w - 100 },
      { ...inSafe, y: SAFE.y + SAFE.h - 10 },
    ];
    for (const box of sides) expect(auditGeometry([box])).toHaveLength(1);
  });

  it('reports two blocks of text that share pixels', () => {
    const found = auditGeometry([inSafe, { ...inSafe, y: inSafe.y + 5 }]);
    expect(rules(found)).toEqual(['collision']);
    expect(found[0].message).toMatch(/overlaps/);
  });

  it('lets stacked lines abut without calling them a collision', () => {
    expect(auditGeometry([inSafe, { ...inSafe, y: inSafe.y + inSafe.h }])).toEqual([]);
  });

  it('lets side-by-side columns share a horizontal band', () => {
    expect(auditGeometry([inSafe, { ...inSafe, x: inSafe.x + inSafe.w + 20 }])).toEqual([]);
  });

  it('ignores decorative single glyphs that sit beside text on purpose', () => {
    const dot = { text: '•', x: inSafe.x - 2, y: inSafe.y, w: 8, h: 20, fontPx: 20 };
    const arrow = { text: '→', x: inSafe.x + 100, y: inSafe.y, w: 20, h: 20, fontPx: 20 };
    expect(isBodyText(dot)).toBe(false);
    expect(auditGeometry([inSafe, dot, arrow])).toEqual([]);
  });

  it('audits against a custom frame, so a non-16:9 canvas is checkable', () => {
    // DERIVED, not typed: the frame is a uniform 8%-of-width margin now, so a
    // hand-computed "8% of each axis" portrait box (86.4 × 108) is a different
    // ruleset's answer — and this test passed for a while only because the 16:9
    // frame's top margin happened to be shallower than that stale number.
    const portrait = safeArea(1080, 1350);
    const inPortrait = { ...inSafe, x: portrait.x + 10, y: portrait.y + 10 };
    expect(auditGeometry([inPortrait], { safe: portrait })).toEqual([]);
    // A box that clears the 16:9 frame's right edge overruns this one's — the
    // portrait frame is 907px wide against the stage's 1075.
    expect(auditGeometry([{ ...inSafe, x: SAFE.x + SAFE.w - 400 }], { safe: portrait })).toHaveLength(1);
    expect(auditGeometry([{ ...inPortrait, x: 20 }], { safe: portrait })).toHaveLength(1);
  });
});

describe('render audit', () => {
  /** A "layout" that paints one line wherever it is told — the stand-in for a
   *  real renderer, so this module is testable without importing one. */
  const paint = (runs: { text: string; x: number; y: number; px?: number }[]) => (surface: Record<string, unknown>) => {
    const s = surface as unknown as { font: string; fillText: (t: string, x: number, y: number) => void };
    for (const r of runs) {
      s.font = `700 ${r.px ?? 24}px Inter`;
      s.fillText(r.text, r.x, r.y);
    }
  };

  it('finds nothing wrong with a frame composed inside the grid', () => {
    const { findings, draws } = auditRender(paint([
      { text: 'A compliant headline', x: SAFE.x, y: SAFE.y + 60 },
      { text: 'A compliant point of body copy', x: SAFE.x, y: SAFE.y + 140 },
    ]));
    expect(draws).toHaveLength(2);
    expect(findings).toEqual([]);
  });

  it('catches a layout that runs off the right edge', () => {
    const { findings } = auditRender(paint([{ text: 'A run of text that keeps going past the frame edge', x: 900, y: 300 }]));
    expect(rules(findings)).toEqual(['safe-margin']);
    expect(findings[0].message).toMatch(/right safe margin/);
  });

  it('catches a headline drawn on top of a title', () => {
    const { findings } = auditRender(paint([
      { text: 'The slide title', x: SAFE.x, y: 300, px: 40 },
      { text: 'The headline underneath', x: SAFE.x, y: 310, px: 24 },
    ]));
    expect(rules(findings)).toContain('collision');
  });

  it('combines both halves, geometry first', () => {
    const found = auditSlideFull(
      { title: 'One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve' },
      paint([{ text: 'A run of text that keeps going past the frame edge', x: 900, y: 300 }]),
      3,
    );
    expect(found[0].rule).toBe('safe-margin');
    expect(rules(found)).toContain('title-words');
    expect(found.every((f) => f.slideIndex === 3)).toBe(true);
  });

  it('skips the geometry half when there is nothing to render', () => {
    expect(auditSlideFull(OK_SLIDE, null)).toEqual([]);
  });
});

describe('the rule book the panel shows', () => {
  it('states every limit in the user’s units', () => {
    const book = ruleBook(caps);
    expect(book.join(' ')).toMatch(/8% safe margin/);
    expect(book.join(' ')).toMatch(new RegExp(`${TITLE_MAX_WORDS} words`));
    expect(book.join(' ')).toMatch(/75 characters per line/);
    // One line per tier the author fills, plus the frame and the measure. Six since
    // the subhead became its own slot — the panel has to state a limit for every
    // field the Content tab shows, or the field with no rule is the one people fill
    // with a paragraph.
    expect(book).toHaveLength(6);
    expect(book.join(' ')).toMatch(/Subhead/);
  });
});

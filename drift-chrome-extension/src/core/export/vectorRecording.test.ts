// Unit tests for the pieces the PDF is assembled from.
//
// The recorder is the one worth reading: it asserts that the SAME layout code the
// on-screen canvas runs produces sane vector nodes, because that shared-code
// property is the whole reason the exporter is maintainable.

import { describe, it, expect } from 'vitest';
import { apply, IDENTITY, multiply, scaled, translated, uniformScale, isAxisAligned } from './affine';
import { parseColor, toHexKey, withOpacity } from './color';
import { PathBuilder } from './pathBuilder';
import { alignOffset, baseFamilyFor, baselineOffsetEm, parseFontShorthand, isBold } from './fontSpec';
import { RecordingSurface, type TextMeasurer } from './recordingSurface';
import { collectSwatches } from './vectorScene';
import { toChapterVtt, toSrt, toWebVtt } from './subtitles';
import { buildDeckManifest } from './deckManifest';
import { stemName, buildDeckTimeline } from './audioStems';
import { blobBytes } from './bytes';
import { renderFrame, STAGE_HEIGHT, STAGE_WIDTH, type RenderAssets, type TimedSlide } from '../slideRender';
import { DEFAULT_THEME } from '../slideTheme';
import { parseIconSvg } from '../iconVector';
import type { TranscriptSegment, SectionAudio } from '../ttsBatch';

/** Monospace-ish measurer: predictable widths make placement assertions exact. */
const measurer: TextMeasurer = { widthOf: (text, size) => text.length * size * 0.5 };

describe('affine', () => {
  it('composes translate then scale the way a canvas nests them', () => {
    const m = scaled(translated(IDENTITY, 10, 20), 2, 2);
    expect(apply(m, 5, 5)).toEqual({ x: 20, y: 30 });
  });

  it('reports a uniform scale factor for scaling font sizes', () => {
    expect(uniformScale(scaled(IDENTITY, 3, 3))).toBeCloseTo(3);
    expect(uniformScale(IDENTITY)).toBe(1);
  });

  it('detects rotation, so a rectangle can degrade to a path', () => {
    expect(isAxisAligned(IDENTITY)).toBe(true);
    expect(isAxisAligned({ a: 0, b: 1, c: -1, d: 0, e: 0, f: 0 })).toBe(false);
  });

  it('multiplies in the outer-then-inner order', () => {
    const m = multiply({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 }, { a: 1, b: 0, c: 0, d: 1, e: 3, f: 4 });
    expect(apply(m, 0, 0)).toEqual({ x: 6, y: 8 });
  });
});

describe('color', () => {
  it('parses every form the renderer emits', () => {
    expect(parseColor('#ff0000')).toEqual({ r: 1, g: 0, b: 0, a: 1 });
    expect(parseColor('#f00')).toEqual({ r: 1, g: 0, b: 0, a: 1 });
    expect(parseColor('rgba(255, 0, 0, 0.5)')).toEqual({ r: 1, g: 0, b: 0, a: 0.5 });
    expect(parseColor('transparent')?.a).toBe(0);
  });

  it('returns null for colours we never write, so the paint is skipped', () => {
    expect(parseColor('not-a-colour')).toBeNull();
    expect(parseColor('')).toBeNull();
    expect(parseColor(undefined)).toBeNull();
  });

  it('folds globalAlpha into the colour', () => {
    expect(withOpacity({ r: 1, g: 1, b: 1, a: 0.8 }, 0.5).a).toBeCloseTo(0.4);
  });

  it('keys swatches by opaque hex', () => {
    expect(toHexKey({ r: 1, g: 0, b: 0, a: 0.3 })).toBe('#ff0000');
  });
});

describe('PathBuilder', () => {
  it('emits SVG commands for lines and curves', () => {
    const path = new PathBuilder();
    path.moveTo({ x: 0, y: 0 });
    path.lineTo({ x: 10, y: 0 });
    path.quadraticCurveTo({ x: 15, y: 5 }, { x: 10, y: 10 });
    path.close();
    expect(path.toSvgPath()).toBe('M 0 0 L 10 0 Q 15 5 10 10 Z');
  });

  it('splits a full circle into two arcs, which SVG requires', () => {
    const path = new PathBuilder();
    path.arc({ x: 50, y: 50 }, 10, 0, Math.PI * 2);
    const arcs = path.toSvgPath().match(/A /g) ?? [];
    expect(arcs).toHaveLength(2);
  });

  it('fillets a corner with arcTo and sweeps the right way', () => {
    const path = new PathBuilder();
    path.moveTo({ x: 0, y: 0 });
    // Rightwards then downwards: a clockwise turn in a y-down space, sweep flag 1.
    path.arcTo({ x: 100, y: 0 }, { x: 100, y: 100 }, 10);
    expect(path.toSvgPath()).toContain('A 10 10 0 0 1');
  });

  it('degrades a zero-radius corner to a plain line', () => {
    const path = new PathBuilder();
    path.moveTo({ x: 0, y: 0 });
    path.arcTo({ x: 10, y: 0 }, { x: 20, y: 0 }, 0);
    expect(path.toSvgPath()).toBe('M 0 0 L 10 0');
  });

  it('tracks bounds', () => {
    const path = new PathBuilder();
    path.rect({ x: 5, y: 5 }, 20, 10);
    expect(path.bounds()).toEqual({ minX: 5, minY: 5, maxX: 25, maxY: 15 });
  });
});

describe('fontSpec', () => {
  it('parses the canvas shorthand StyleKit produces', () => {
    expect(parseFontShorthand('700 54px system-ui, sans-serif')).toEqual({
      weight: 700,
      size: 54,
      stack: 'system-ui, sans-serif',
    });
  });

  it('never throws on an unexpected shorthand', () => {
    expect(parseFontShorthand('nonsense').size).toBe(16);
  });

  it('maps stacks onto base families, and is not fooled by sans-serif', () => {
    expect(baseFamilyFor('system-ui, -apple-system, sans-serif')).toBe('helvetica');
    expect(baseFamilyFor('Georgia, "Times New Roman", serif')).toBe('times');
    expect(baseFamilyFor('ui-monospace, Menlo, monospace')).toBe('courier');
  });

  it('treats 600+ as bold', () => {
    expect(isBold(500)).toBe(false);
    expect(isBold(700)).toBe(true);
  });

  it('converts canvas baselines into a baseline offset', () => {
    expect(baselineOffsetEm('alphabetic', 'helvetica')).toBe(0);
    expect(baselineOffsetEm('middle', 'helvetica')).toBeCloseTo((0.718 - 0.207) / 2, 3);
    expect(baselineOffsetEm('top', 'helvetica')).toBeCloseTo(0.718, 3);
  });

  it('shifts text left for centre and right alignment', () => {
    expect(alignOffset('left', 100)).toBe(0);
    expect(alignOffset('center', 100)).toBe(-50);
    expect(alignOffset('right', 100)).toBe(-100);
  });
});

describe('RecordingSurface', () => {
  const surface = () => new RecordingSurface({ width: 100, height: 100, title: 't', measurer });

  it('resolves centre alignment into a left origin', () => {
    const s = surface();
    s.font = '400 10px sans-serif';
    s.textAlign = 'center';
    s.fillStyle = '#000000';
    s.fillText('abcd', 50, 20); // width = 4 * 10 * 0.5 = 20
    const text = s.scene().layers.flatMap((l) => l.nodes).find((n) => n.kind === 'text');
    expect(text).toMatchObject({ x: 40, y: 20 });
  });

  it('applies the transform to geometry and to font size', () => {
    const s = surface();
    s.fillStyle = '#000000';
    s.translate(10, 10);
    s.scale(2, 2);
    s.font = '400 10px sans-serif';
    s.fillText('a', 5, 5);
    const text = s.scene().layers.flatMap((l) => l.nodes).find((n) => n.kind === 'text');
    expect(text).toMatchObject({ x: 20, y: 20, size: 20 });
  });

  it('restores paint state, including the matrix', () => {
    const s = surface();
    s.fillStyle = '#000000';
    s.save();
    s.translate(50, 50);
    s.restore();
    s.fillRect(0, 0, 10, 10);
    const rect = s.scene().layers.flatMap((l) => l.nodes).find((n) => n.kind === 'rect');
    expect(rect).toMatchObject({ x: 0, y: 0 });
  });

  it('ignores an unbalanced restore, as a real canvas does', () => {
    const s = surface();
    expect(() => s.restore()).not.toThrow();
  });

  it('skips fully transparent paint instead of writing invisible nodes', () => {
    const s = surface();
    s.fillStyle = 'rgba(0,0,0,0)';
    s.fillRect(0, 0, 10, 10);
    expect(s.scene().layers).toHaveLength(0);
  });

  it('collapses a gradient to its midpoint colour so the backdrop survives', () => {
    const s = surface();
    const gradient = s.createLinearGradient(0, 0, 100, 0);
    gradient.addColorStop(0, '#000000');
    gradient.addColorStop(1, '#ffffff');
    s.fillStyle = gradient;
    s.fillRect(0, 0, 100, 100);
    const rect = s.scene().layers.flatMap((l) => l.nodes).find((n) => n.kind === 'rect');
    expect(rect?.kind === 'rect' && rect.color.r).toBeCloseTo(0.5, 1);
  });

  it('measures with the injected font, not the browser', () => {
    const s = surface();
    s.font = '400 20px sans-serif';
    expect(s.measureText('abcd').width).toBe(40);
  });

  it('separates background from content once content starts', () => {
    const s = surface();
    s.fillStyle = '#ffffff';
    s.fillRect(0, 0, 100, 100); // backdrop
    s.font = '400 10px sans-serif';
    s.fillStyle = '#000000';
    s.fillText('hi', 0, 10); // content begins
    s.fillRect(0, 0, 5, 5); // now a shape
    const names = s.scene().layers.map((l) => l.name);
    expect(names).toEqual(['Background', 'Shapes', 'Text']);
  });
});

describe('RecordingSurface driving the real renderer', () => {
  function slide(over: Partial<TimedSlide> = {}): TimedSlide {
    return {
      index: 0,
      sectionIndex: 0,
      headingPath: [],
      sourceText: '',
      title: 'Recorded Title',
      headline: 'Recorded Headline',
      bullets: ['Alpha bullet', 'Beta bullet'],
      iconKeywords: [],
      layout: 'bullet-list',
      overrides: {},
      start: 0,
      end: 5,
      duration: 5,
      ...over,
    } as TimedSlide;
  }

  const assets: RenderAssets = { theme: DEFAULT_THEME, icons: new Map(), logo: null };

  it('captures the real layout as vector nodes without throwing', () => {
    const s = new RecordingSurface({ width: STAGE_WIDTH, height: STAGE_HEIGHT, title: 'slide', measurer });
    expect(() => renderFrame(s, [slide()], 4, assets)).not.toThrow();

    const scene = s.scene();
    const texts = scene.layers.flatMap((l) => l.nodes).filter((n) => n.kind === 'text');
    const strings = texts.map((n) => (n.kind === 'text' ? n.text : ''));
    expect(strings).toContain('Recorded Headline');
    expect(strings.some((t) => t.includes('Alpha bullet'))).toBe(true);
  });

  it('keeps every recorded coordinate finite', () => {
    const s = new RecordingSurface({ width: STAGE_WIDTH, height: STAGE_HEIGHT, title: 'slide', measurer });
    renderFrame(s, [slide()], 4, assets);
    for (const node of s.scene().layers.flatMap((l) => l.nodes)) {
      if (node.kind === 'path') continue;
      expect(Number.isFinite(node.x)).toBe(true);
      expect(Number.isFinite(node.y)).toBe(true);
    }
  });

  it('records every layout the deck can use', () => {
    const layouts = ['minimal-hero', 'bullet-list', 'quote', 'big-stat', 'timeline', 'comparison'] as const;
    for (const layout of layouts) {
      const s = new RecordingSurface({ width: STAGE_WIDTH, height: STAGE_HEIGHT, title: layout, measurer });
      expect(() => renderFrame(s, [slide({ layout })], 4, assets)).not.toThrow();
      expect(s.scene().layers.length).toBeGreaterThan(0);
    }
  });

  it('collects a swatch palette from the recorded colours', () => {
    const s = new RecordingSurface({ width: STAGE_WIDTH, height: STAGE_HEIGHT, title: 'slide', measurer });
    renderFrame(s, [slide()], 4, assets);
    expect(collectSwatches([s.scene()]).size).toBeGreaterThan(0);
  });
});

// The whole point of the icon change: an icon must reach the export as EDITABLE
// GEOMETRY, not as an embedded pixel image.
//
// This is the regression that motivated it. `drawImage` can only ever be recorded
// as a `SceneImage`, and the PDF writer embeds that as a PNG sized from the
// source's own intrinsic box — 24×24 for a lucide icon — then places it at 42–76pt.
// So every icon in a document advertised as "live editable text, colours and
// images" was a bitmap upscaled about three times. Nothing failed; it just looked
// soft and could not be selected.
describe('vector icons in the recorded scene', () => {
  const LUCIDE_SHIELD =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2">' +
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72' +
    'a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/></g></svg>';

  const art = parseIconSvg(LUCIDE_SHIELD);

  function iconSlide(layout: TimedSlide['layout']): TimedSlide {
    return {
      index: 0,
      sectionIndex: 0,
      headingPath: [],
      sourceText: '',
      title: 'Secure by default',
      headline: 'Secure by default',
      bullets: ['Encrypted at rest', 'Signed releases', 'Audited access'],
      iconKeywords: ['shield', 'lock', 'key', 'eye'],
      layout,
      overrides: {},
      fromBrain: false,
      start: 0,
      end: 5,
      duration: 5,
      segmentIndices: [0],
      narrated: true,
    } as TimedSlide;
  }

  /** Record one slide with vector icons and hand back its nodes. */
  function record(layout: TimedSlide['layout'], accent?: string) {
    const s = new RecordingSurface({ width: STAGE_WIDTH, height: STAGE_HEIGHT, title: layout, measurer });
    const slide = iconSlide(layout);
    if (accent) slide.overrides = { accent };
    renderFrame(s, [slide], 4, {
      theme: DEFAULT_THEME,
      icons: new Map(),
      iconVectors: new Map([['shield', art!], ['lock', art!], ['key', art!], ['eye', art!]]),
      logo: null,
    });
    return s.scene().layers.flatMap((l) => l.nodes);
  }

  it('parses the pinned artwork at all', () => {
    // Guards every assertion below: a null here would make them all vacuous.
    expect(art).not.toBeNull();
  });

  // Every layout that draws an icon, so a future layout cannot quietly regress.
  const ICON_LAYOUTS = [
    'minimal-hero',
    'icon-row',
    'feature-grid',
    'process-flow',
    'comparison',
    'split-columns',
    'data-focus',
  ] as const;

  it.each(ICON_LAYOUTS)('records %s icons as stroked paths and embeds no image', (layout) => {
    const nodes = record(layout);
    expect(nodes.filter((n) => n.kind === 'image'), `${layout} still embedded a bitmap`).toEqual([]);

    const strokes = nodes.filter((n) => n.kind === 'path' && n.stroke);
    expect(strokes.length, `${layout} recorded no stroked geometry`).toBeGreaterThan(0);
  });

  it('records the icon as cubics, which is what the artwork is drawn with', () => {
    const nodes = record('minimal-hero');
    // A lucide shield is one path of cubics and arcs; arcs become cubics too. If
    // the `C` never appears, the curves were dropped or flattened to lines.
    const cubic = nodes.filter((n) => n.kind === 'path' && n.d.includes('C'));
    expect(cubic.length).toBeGreaterThan(0);
  });

  it('carries round caps and joins through to the scene', () => {
    // Butt caps would square off every stroke end — a visibly different drawing.
    const nodes = record('minimal-hero');
    const icons = nodes.filter((n) => n.kind === 'path' && n.stroke && n.lineCap === 'round');
    expect(icons.length, 'no round-capped stroke recorded').toBeGreaterThan(0);
  });

  it('scales the stroke width by the icon transform, not by leaving it at 2', () => {
    // The artwork says stroke-width 2 in a 24-unit box. minimal-hero draws at
    // 76px, so the recorded width must be 2 × 76/24 ≈ 6.33 — this is the property
    // that let both backends share one code path: `stroke()` already multiplied
    // lineWidth by the matrix scale.
    const nodes = record('minimal-hero');
    const widths = nodes
      .filter((n) => n.kind === 'path' && n.stroke && n.lineCap === 'round')
      .map((n) => (n.kind === 'path' ? (n.lineWidth ?? 0) : 0));
    expect(widths.length).toBeGreaterThan(0);
    expect(Math.max(...widths)).toBeCloseTo((2 * 76) / 24, 1);
  });

  it('places the icon inside the stage, in the slot the layout chose', () => {
    const nodes = record('minimal-hero');
    const icon = nodes.find((n) => n.kind === 'path' && n.stroke && n.lineCap === 'round');
    expect(icon).toBeDefined();
    // Every coordinate in the recorded path data must be a finite on-stage number.
    // An un-transformed replay would leave them at 0–24 in the corner.
    const numbers = (icon!.kind === 'path' ? icon!.d : '').match(/-?\d+(?:\.\d+)?/g) ?? [];
    expect(numbers.length).toBeGreaterThan(4);
    for (const n of numbers.map(Number)) {
      expect(Number.isFinite(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(-10);
      expect(n).toBeLessThanOrEqual(Math.max(STAGE_WIDTH, STAGE_HEIGHT) + 10);
    }
    // And it must not be pinned to the origin, which is where a dropped transform
    // would put it.
    const xs = numbers.map(Number).filter((_, i) => i % 2 === 0);
    expect(Math.max(...xs)).toBeGreaterThan(24);
  });

  it("paints the icon in the SLIDE's accent, so a per-slide override reaches it", () => {
    // The bitmap route baked the deck accent in at rasterise time and could never
    // follow an override. This is the behaviour that route could not have.
    const nodes = record('minimal-hero', '#ff0088');
    const icon = nodes.find((n) => n.kind === 'path' && n.stroke && n.lineCap === 'round');
    expect(icon).toBeDefined();
    const stroke = icon!.kind === 'path' ? icon!.stroke : undefined;
    expect(stroke).toBeDefined();
    expect(stroke!.r).toBeCloseTo(1, 2);
    expect(stroke!.g).toBeCloseTo(0, 2);
    expect(stroke!.b).toBeCloseTo(0x88 / 255, 2);
  });

  it('still embeds a bitmap when the artwork will not parse', () => {
    // The fallback must stay intact: a future icon set with a transform or a
    // gradient has to degrade to the previous behaviour, not to a blank slot.
    const s = new RecordingSurface({ width: STAGE_WIDTH, height: STAGE_HEIGHT, title: 'fallback', measurer });
    renderFrame(s, [iconSlide('minimal-hero')], 4, {
      theme: DEFAULT_THEME,
      icons: new Map([['shield', {} as unknown as HTMLImageElement]]),
      iconVectors: new Map(), // nothing parsed
      logo: null,
    });
    const nodes = s.scene().layers.flatMap((l) => l.nodes);
    expect(nodes.filter((n) => n.kind === 'image').length).toBe(1);
  });

  it('collects the icon stroke colour into the swatch palette', () => {
    // A designer opening the PDF gets the icon's colour as a real swatch, which
    // an embedded PNG could never contribute.
    const s = new RecordingSurface({ width: STAGE_WIDTH, height: STAGE_HEIGHT, title: 'sw', measurer });
    renderFrame(s, [iconSlide('icon-row')], 4, {
      theme: DEFAULT_THEME,
      icons: new Map(),
      iconVectors: new Map([['shield', art!], ['lock', art!], ['key', art!], ['eye', art!]]),
      logo: null,
    });
    expect(collectSwatches([s.scene()]).size).toBeGreaterThan(0);
  });
});

describe('PathBuilder cubics', () => {
  it('emits a C command and bounds it by the control hull', () => {
    const p = new PathBuilder();
    p.moveTo({ x: 0, y: 0 });
    p.bezierCurveTo({ x: 0, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 0 });
    expect(p.toSvgPath()).toBe('M 0 0 C 0 10 10 10 10 0');
    // The curve itself only reaches y=7.5, but the hull bound may over-estimate
    // and must never clip.
    expect(p.bounds()).toEqual({ minX: 0, minY: 0, maxX: 10, maxY: 10 });
  });

  it('treats a cubic with no current point as starting at its first control', () => {
    const p = new PathBuilder();
    p.bezierCurveTo({ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 });
    expect(p.toSvgPath().startsWith('M 1 2')).toBe(true);
  });
});

describe('RecordingSurface cubics and caps', () => {
  it('applies the matrix to every control point of a cubic', () => {
    const s = new RecordingSurface({ width: 100, height: 100, title: 't', measurer });
    s.translate(10, 20);
    s.scale(2, 2);
    s.strokeStyle = '#000000';
    s.beginPath();
    s.moveTo(0, 0);
    s.bezierCurveTo(1, 1, 2, 2, 3, 3);
    s.stroke();
    const node = s.scene().layers.flatMap((l) => l.nodes)[0];
    expect(node.kind).toBe('path');
    // (1,1) → (10+2, 20+2); (3,3) → (16, 26).
    expect(node.kind === 'path' && node.d).toBe('M 10 20 C 12 22 14 24 16 26');
  });

  it('records the line cap in force at stroke time', () => {
    const s = new RecordingSurface({ width: 100, height: 100, title: 't', measurer });
    s.strokeStyle = '#000000';
    s.lineCap = 'round';
    s.beginPath();
    s.moveTo(0, 0);
    s.lineTo(5, 5);
    s.stroke();
    const node = s.scene().layers.flatMap((l) => l.nodes)[0];
    expect(node.kind === 'path' && node.lineCap).toBe('round');
  });

  it('restores the line cap with the paint state', () => {
    const s = new RecordingSurface({ width: 100, height: 100, title: 't', measurer });
    s.lineCap = 'butt';
    s.save();
    s.lineCap = 'round';
    s.restore();
    expect(s.lineCap).toBe('butt');
  });
});

describe('subtitles', () => {
  const transcript: TranscriptSegment[] = [
    { index: 1, start: 0, end: 1.5, text: 'first', raw: 'First.' },
    { index: 2, start: 1.5, end: 3.25, text: 'second', raw: 'Second.' },
  ];

  it('writes WebVTT with a header and dotted timestamps', () => {
    const vtt = toWebVtt(transcript);
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    expect(vtt).toContain('00:00:00.000 --> 00:00:01.500');
  });

  it('writes SRT with comma timestamps', () => {
    expect(toSrt(transcript)).toContain('00:00:01,500 --> 00:00:03,250');
  });

  it('writes one chapter cue per slide, named for the slide', () => {
    const chapters = toChapterVtt([
      { title: 'Intro', start: 0, end: 2 } as TimedSlide,
      { title: 'Body', start: 2, end: 4 } as TimedSlide,
    ]);
    expect(chapters).toContain('01 Intro');
    expect(chapters).toContain('02 Body');
  });

  it('drops empty cues rather than emitting blank captions', () => {
    expect(toWebVtt([{ index: 1, start: 0, end: 1, text: '  ', raw: '' }])).toBe('WEBVTT\n\n\n');
  });
});

describe('deckManifest', () => {
  it('records page mapping, ms timings and narration', () => {
    const manifest = buildDeckManifest({
      slides: [
        { title: 'One', headline: '', bullets: [], layout: 'quote', start: 0, end: 2, duration: 2, overrides: {} },
        { title: 'Two', headline: '', bullets: [], layout: 'quote', start: 2, end: 5, duration: 3, overrides: {} },
      ] as unknown as TimedSlide[],
      theme: DEFAULT_THEME,
      title: 'Deck',
      durationSeconds: 5,
      transcript: [{ index: 1, start: 0, end: 1.9, text: 'Hello there.', raw: '## Hello there.' }],
      stage: { width: 1280, height: 720 },
      attachments: [],
      createdAt: new Date(0),
    });
    expect(manifest.slides[0].page).toBe(1);
    expect(manifest.slides[1].startMs).toBe(2000);
    expect(manifest.slides[0].narration).toBe('Hello there.');
    expect(manifest.slides[1].narration).toBe('');
    expect(manifest.createdAt).toBe('1970-01-01T00:00:00.000Z');
  });

  // Regression: the narration layer printed the VERBATIM source, so a markdown deck
  // showed "## Heading" and "**bold**" on the artboard instead of the script.
  it('prints the spoken script, not the markdown source', () => {
    const manifest = buildDeckManifest({
      slides: [
        { title: 'x', bullets: [], layout: 'quote', start: 0, end: 2, duration: 2, overrides: {} },
      ] as unknown as TimedSlide[],
      theme: DEFAULT_THEME,
      title: 'Deck',
      durationSeconds: 2,
      transcript: [
        { index: 1, start: 0, end: 1, text: 'Next steps and the plan', raw: '## Next Steps\n1. **Freeze** the `app` prototype' },
      ],
      stage: { width: 1280, height: 720 },
      attachments: [],
      createdAt: new Date(0),
    });
    const narration = manifest.slides[0].narration;
    expect(narration).not.toContain('##');
    expect(narration).not.toContain('**');
    expect(narration).not.toContain('`');
    expect(narration).toBe('Next steps and the plan');
  });

  it('only records colours a slide actually overrode', () => {
    const manifest = buildDeckManifest({
      slides: [
        { title: 'x', bullets: [], layout: 'quote', start: 0, end: 1, duration: 1, overrides: { accent: '#ff0000' } },
      ] as unknown as TimedSlide[],
      theme: DEFAULT_THEME,
      title: 'Deck',
      durationSeconds: 1,
      stage: { width: 1280, height: 720 },
      attachments: [],
      createdAt: new Date(0),
    });
    expect(manifest.slides[0].colorOverrides).toEqual({ accent: '#ff0000' });
  });
});

describe('audio stem naming', () => {
  it('zero-pads so a listing sorts correctly', () => {
    expect(stemName(0, 9)).toBe('slide-01-narration.mp3');
    expect(stemName(9, 120)).toBe('slide-010-narration.mp3');
  });
});

describe('buildDeckTimeline', () => {
  const RATE = 1000;

  /** One section holding `samples` of a constant value, as a single batch. */
  function section(value: number, samples: number): SectionAudio {
    return {
      text: 't',
      pcm: Int16Array.from({ length: samples }, () => value),
      sampleRate: RATE,
      batches: [{ text: 't', raw: 't', samples }],
      silentRaw: '',
    };
  }

  it('lays each batch down at its deck-time offset', () => {
    const built = buildDeckTimeline(
      [section(100, 1000), section(200, 1000)],
      [
        { index: 1, start: 0, end: 1, text: 't', raw: 't' },
        { index: 2, start: 1, end: 2, text: 't', raw: 't' },
      ],
    );
    expect(built?.pcm.length).toBe(2000);
    expect(built?.pcm[0]).toBe(100);
    expect(built?.pcm[1500]).toBe(200);
  });

  // Regression: a "hold this slide" edit appends silence to the deck MP3 that the
  // retained PCM does not contain. Concatenating the PCM and slicing by deck time
  // put every stem after the hold progressively early; here the second section
  // must still start exactly where the transcript says it does.
  it('reconstructs the silence a hold inserted, so later stems stay in sync', () => {
    const built = buildDeckTimeline(
      [section(100, 1000), section(200, 1000)],
      [
        // A 0.5s hold rides the first segment's end.
        { index: 1, start: 0, end: 1.5, text: 't', raw: 't' },
        { index: 2, start: 1.5, end: 2.5, text: 't', raw: 't' },
      ],
    );
    expect(built?.pcm.length).toBe(2500);
    expect(built?.pcm[999]).toBe(100); // first section's audio
    expect(built?.pcm[1200]).toBe(0); // the hold is real silence
    expect(built?.pcm[1500]).toBe(200); // second section starts on the deck clock
    expect(built?.pcm[2499]).toBe(200);
  });

  it('returns null without a transcript, because the deck clock is unknowable', () => {
    expect(buildDeckTimeline([section(100, 10)], [])).toBeNull();
  });

  it('stops cleanly when the transcript is shorter than the batch list', () => {
    const built = buildDeckTimeline(
      [section(100, 1000), section(200, 1000)],
      [{ index: 1, start: 0, end: 1, text: 't', raw: 't' }],
    );
    expect(built?.pcm[0]).toBe(100);
  });
});

describe('blobBytes', () => {
  it('reads a blob at its true size', async () => {
    const bytes = await blobBytes(new Blob([new Uint8Array(64)]));
    expect(bytes.length).toBe(64);
  });

  // Regression: `new Response(foreignBlob)` silently yields the 13 bytes of
  // "[object Blob]" instead of the payload. Attaching that as a video would be
  // undetectable corruption, so the size check that prevents it is pinned here.
  it('never returns a stringified placeholder instead of the payload', async () => {
    const bytes = await blobBytes(new Blob([new Uint8Array(1024)]));
    expect(bytes.length).toBe(1024);
    expect(new TextDecoder().decode(bytes.slice(0, 13))).not.toBe('[object Blob]');
  });
});

import { describe, it, expect } from 'vitest';
import { renderFrame, STAGE_WIDTH, STAGE_HEIGHT, FPS, type TimedSlide, type RenderAssets, type DecodedSlideImage } from './slideRender';
import { SLIDE_LAYOUTS, TRANSITIONS, type SlideLayout, type SlideImage } from './presentation';
import { DEFAULT_THEME, THEME_PRESETS, applyPreset } from './slideTheme';

// jsdom has no canvas, so the drawing code was the one part of this feature with
// NO coverage at all — and canvas2d fails SILENTLY. `fillText(x, NaN)` throws
// nothing and draws nothing; a slide just comes out blank, in the preview and in
// the exported video alike. So we drive the real renderer against a recording
// fake context and assert the things that would otherwise only show up as "the
// video looks wrong": no exceptions, no non-finite coordinates, no unbalanced
// save/restore, and actual glyphs on every layout.

interface Call {
  method: string;
  args: unknown[];
}

function fakeContext() {
  const calls: Call[] = [];
  let depth = 0;
  let minDepth = 0;

  const noop = (method: string) => (...args: unknown[]) => {
    calls.push({ method, args });
    if (method === 'save') depth++;
    if (method === 'restore') {
      depth--;
      minDepth = Math.min(minDepth, depth);
    }
  };

  const ctx = {
    canvas: { width: STAGE_WIDTH, height: STAGE_HEIGHT },
    // Mutable state the renderer sets — plain properties.
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',

    measureText: (s: string) => {
      calls.push({ method: 'measureText', args: [s] });
      return { width: s.length * 8 };
    },
    createRadialGradient: (...args: unknown[]) => {
      calls.push({ method: 'createRadialGradient', args });
      return { addColorStop: () => {} };
    },
    // The reveal transitions (wipe/iris/blinds) clip rather than transform, and
    // page-turn shades with a linear gradient. Without these the fake context
    // throws on exactly the transitions that need the most care — so the sweep
    // below would be silently blind to them.
    createLinearGradient: (...args: unknown[]) => {
      calls.push({ method: 'createLinearGradient', args });
      return { addColorStop: () => {} };
    },
    rect: noop('rect'),
    clip: noop('clip'),
    drawImage: noop('drawImage'),
    fillText: noop('fillText'),
    fillRect: noop('fillRect'),
    fill: noop('fill'),
    stroke: noop('stroke'),
    beginPath: noop('beginPath'),
    closePath: noop('closePath'),
    moveTo: noop('moveTo'),
    lineTo: noop('lineTo'),
    arc: noop('arc'),
    arcTo: noop('arcTo'),
    quadraticCurveTo: noop('quadraticCurveTo'),
    save: noop('save'),
    restore: noop('restore'),
    translate: noop('translate'),
    scale: noop('scale'),
    rotate: noop('rotate'),
    setTransform: noop('setTransform'),
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    calls,
    depth: () => depth,
    minDepth: () => minDepth,
  };
}

function slide(over: Partial<TimedSlide> = {}): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title: 'Access Control And Key Rotation',
    headline: 'Every credential expires on a fixed schedule.',
    bullets: [
      'Rotate keys every 90 days without exception.',
      'Enforce MFA on all administrative accounts.',
      'Audit access logs weekly and archive them.',
      'Revoke departed staff within 24 hours.',
    ],
    iconKeywords: ['shield', 'key', 'users', 'clock', 'file'],
    layout: 'feature-grid',
    headingPath: ['SECTION 3', 'Access Control'],
    sourceText: '## Access Control\n',
    fromBrain: true,
    overrides: {},
    start: 0,
    end: 10,
    duration: 10,
    segmentIndices: [0],
    narrated: true,
    ...over,
  };
}

function assets(over: Partial<RenderAssets> = {}): RenderAssets {
  return { theme: DEFAULT_THEME, icons: new Map(), logo: null, ...over };
}

/** Every numeric argument the renderer passes must be finite — a NaN silently
 *  draws nothing, which is exactly the bug class this suite exists to catch. */
function expectAllFinite(calls: Call[]) {
  for (const c of calls) {
    for (const [i, a] of c.args.entries()) {
      if (typeof a === 'number') {
        expect(Number.isFinite(a), `${c.method}() arg ${i} was ${a}`).toBe(true);
      }
    }
  }
}

describe('renderFrame — every layout draws', () => {
  it.each(SLIDE_LAYOUTS)('%s renders text and finite geometry', (layout: SlideLayout) => {
    const { ctx, calls, depth, minDepth } = fakeContext();
    renderFrame(ctx, [slide({ layout })], 1, assets());

    // Something was actually painted.
    expect(calls.filter((c) => c.method === 'fillText').length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.method === 'fillRect').length).toBeGreaterThan(0);
    expectAllFinite(calls);
    // save/restore balanced, and never restored below the starting depth.
    expect(depth()).toBe(0);
    expect(minDepth()).toBe(0);
  });

  it('draws the title text of the active slide', () => {
    const { ctx, calls } = fakeContext();
    renderFrame(ctx, [slide({ layout: 'minimal-hero' })], 1, assets());
    const painted = calls.filter((c) => c.method === 'fillText').map((c) => String(c.args[0])).join(' ');
    expect(painted).toContain('Access Control');
  });
});

describe('renderFrame — transitions', () => {
  it.each(TRANSITIONS)('%s stays finite from the first frame onward', (transition) => {
    for (const t of [0, 0.001, 0.033, 0.5, 3, 9.99]) {
      const { ctx, calls, depth } = fakeContext();
      renderFrame(ctx, [slide()], t, { ...assets(), theme: { ...DEFAULT_THEME, transition } });
      expectAllFinite(calls);
      expect(depth()).toBe(0);
    }
  });

  it('never sets a non-finite or out-of-range globalAlpha', () => {
    for (const transition of TRANSITIONS) {
      for (let f = 0; f < 40; f++) {
        const { ctx } = fakeContext();
        renderFrame(ctx, [slide()], f / FPS, { ...assets(), theme: { ...DEFAULT_THEME, transition } });
        const alpha = (ctx as unknown as { globalAlpha: number }).globalAlpha;
        expect(Number.isFinite(alpha)).toBe(true);
        expect(alpha).toBeGreaterThanOrEqual(0);
        expect(alpha).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('renderFrame — robustness against real-world slide content', () => {
  const cases: [string, Partial<TimedSlide>][] = [
    ['a single bullet', { bullets: ['Only one point.'] }],
    ['an empty bullet list', { bullets: [] }],
    ['empty strings everywhere', { title: '', headline: '', bullets: [''] }],
    ['no icon keywords', { iconKeywords: [] }],
    ['a very long unbroken word', { title: 'x'.repeat(400), bullets: ['y'.repeat(400)] }],
    ['CJK and emoji', { title: '访问控制 🔐', bullets: ['密钥每 90 天轮换一次 ✅'] }],
    ['a zero-length slide', { start: 5, end: 5, duration: 0 }],
    ['an unnarrated slide', { narrated: false, segmentIndices: [] }],
  ];

  it.each(cases)('survives %s', (_name, over) => {
    for (const layout of SLIDE_LAYOUTS) {
      const { ctx, calls, depth } = fakeContext();
      expect(() => renderFrame(ctx, [slide({ ...over, layout })], 1, assets())).not.toThrow();
      expectAllFinite(calls);
      expect(depth()).toBe(0);
    }
  });

  it('handles an empty deck without drawing a slide', () => {
    const { ctx, calls } = fakeContext();
    expect(() => renderFrame(ctx, [], 0, assets())).not.toThrow();
    expect(calls.filter((c) => c.method === 'fillText')).toHaveLength(0);
  });

  it('holds the last slide past the end of the deck', () => {
    const { ctx, calls } = fakeContext();
    renderFrame(ctx, [slide({ title: 'Final Slide', end: 5 })], 9999, assets());
    const painted = calls.filter((c) => c.method === 'fillText').map((c) => String(c.args[0])).join(' ');
    expect(painted).toContain('Final Slide');
  });

  it('draws an icon when one is available for the keyword', () => {
    const img = { width: 24, height: 24 } as HTMLImageElement;
    const { ctx, calls } = fakeContext();
    renderFrame(ctx, [slide({ layout: 'minimal-hero' })], 1, assets({ icons: new Map([['shield', img]]) }));
    expect(calls.filter((c) => c.method === 'drawImage').length).toBeGreaterThan(0);
  });

  it('skips missing icons rather than drawing a broken one', () => {
    const { ctx, calls } = fakeContext();
    renderFrame(ctx, [slide()], 1, assets({ icons: new Map() }));
    expect(calls.filter((c) => c.method === 'drawImage')).toHaveLength(0);
  });
});

describe('renderFrame — theming', () => {
  it.each(THEME_PRESETS.map((p) => p.id))('renders cleanly under the %s preset', (presetId) => {
    const { ctx, calls, depth } = fakeContext();
    renderFrame(ctx, [slide()], 1, assets({ theme: applyPreset(DEFAULT_THEME, presetId) }));
    expectAllFinite(calls);
    expect(depth()).toBe(0);
  });

  it('paints a per-slide background override, not just the theme colour', () => {
    const { ctx, calls } = fakeContext();
    renderFrame(ctx, [slide({ overrides: { background: '#123456' } })], 1, assets());
    // The stage is cleared with the theme colour, then repainted with the slide's.
    const fills = calls.filter((c) => c.method === 'fillRect');
    expect(fills.length).toBeGreaterThanOrEqual(2);
  });

  it('draws a text logo when set', () => {
    const { ctx, calls } = fakeContext();
    renderFrame(ctx, [slide()], 1, assets({ theme: { ...DEFAULT_THEME, logoText: 'ACME INC' } }));
    const painted = calls.filter((c) => c.method === 'fillText').map((c) => String(c.args[0]));
    expect(painted).toContain('ACME INC');
  });

  it('draws an image logo in place of the text logo', () => {
    const logo = { width: 120, height: 40 } as HTMLImageElement;
    const { ctx, calls } = fakeContext();
    renderFrame(ctx, [slide()], 1, assets({ theme: { ...DEFAULT_THEME, logoText: 'ACME' }, logo }));
    expect(calls.filter((c) => c.method === 'drawImage').length).toBeGreaterThan(0);
    const painted = calls.filter((c) => c.method === 'fillText').map((c) => String(c.args[0]));
    expect(painted).not.toContain('ACME');
  });

  it('scales the image logo by logoScale', () => {
    const logo = { width: 120, height: 40 } as HTMLImageElement; // aspect 3:1
    const draw = (scale: number) => {
      const { ctx, calls } = fakeContext();
      renderFrame(ctx, [slide()], 1, assets({ theme: { ...DEFAULT_THEME, logoScale: scale }, logo }));
      const call = calls.find((c) => c.method === 'drawImage')!;
      // drawImage(img, x, y, w, h)
      return { w: call.args[3] as number, h: call.args[4] as number };
    };
    expect(draw(1)).toMatchObject({ h: 48, w: 144 });
    expect(draw(2)).toMatchObject({ h: 96, w: 288 });
  });

  it('draws the timecode ribbon only when enabled', () => {
    const off = fakeContext();
    renderFrame(off.ctx, [slide()], 1, assets());
    expect(off.calls.some((c) => /→/.test(String(c.args[0])))).toBe(false);

    const on = fakeContext();
    renderFrame(on.ctx, [slide()], 1, assets({ theme: { ...DEFAULT_THEME, showTimecode: true } }));
    expect(on.calls.some((c) => /→/.test(String(c.args[0])))).toBe(true);
  });
});

describe('renderFrame — a full deck sweep', () => {
  it('renders every frame of a multi-slide deck without a single defect', () => {
    const deck: TimedSlide[] = SLIDE_LAYOUTS.map((layout, i) =>
      slide({
        index: i,
        layout,
        start: i * 4,
        end: (i + 1) * 4,
        duration: 4,
        title: `Slide ${i + 1}`,
        bullets: ['One point.', 'Two points here.', 'A third, slightly longer point.'].slice(0, (i % 3) + 1),
      }),
    );
    const total = deck[deck.length - 1].end;

    // Sample at the real frame rate across the whole deck.
    for (let f = 0; f <= total * FPS; f += 3) {
      const { ctx, calls, depth } = fakeContext();
      renderFrame(ctx, deck, f / FPS, assets());
      expectAllFinite(calls);
      expect(depth()).toBe(0);
    }
  });
});

describe('renderFrame — user-placed slide images', () => {
  // A recognisable draw source: tagged with `mark` so a test can pick its own
  // draw out of the icons the layout also emits.
  const src = (mark: number) => ({ width: mark, height: mark, mark }) as unknown as CanvasImageSource;
  const still = (w: number, h: number, mark = w): DecodedSlideImage => ({
    animated: false,
    source: src(mark),
    width: w,
    height: h,
  });
  const marked = (c: Call) => (c.args[0] as { mark?: number } | undefined)?.mark;
  const placed = (over: Partial<SlideImage> = {}): SlideImage => ({
    id: 'im1',
    src: 'data:image/png;base64,AAAA',
    x: 0.25,
    y: 0.25,
    w: 0.5,
    h: 0.5,
    aspect: 1,
    ...over,
  });

  it('draws a placed image contain-fit inside its box, at finite coords', () => {
    const { ctx, calls, depth } = fakeContext();
    renderFrame(ctx, [slide({ images: [placed()] })], 1, assets({ slideImages: new Map([['im1', still(200, 200, 200)]]) }));
    const ours = calls.filter((c) => c.method === 'drawImage').find((c) => marked(c) === 200);
    expect(ours).toBeTruthy();
    // A square image in a 640×360 box contains to 360×360, centred: w === h.
    expect(ours!.args[3]).toBeCloseTo(360);
    expect(ours!.args[4]).toBeCloseTo(360);
    expectAllFinite(calls);
    expect(depth()).toBe(0);
  });

  it('lists an image but skips the draw when its bitmap has not decoded yet', () => {
    const { ctx, calls } = fakeContext();
    // images present on the slide, but the decode map is empty (still loading).
    renderFrame(ctx, [slide({ images: [placed()] })], 1, assets({ slideImages: new Map() }));
    expect(calls.filter((c) => c.method === 'drawImage').find((c) => marked(c) === 200)).toBeUndefined();
  });

  it('never lets a placed image abort the frame, even with no slideImages map', () => {
    const { ctx, depth } = fakeContext();
    expect(() => renderFrame(ctx, [slide({ images: [placed()] })], 1, assets())).not.toThrow();
    expect(depth()).toBe(0);
  });

  it('layers multiple images in array order (last drawn on top)', () => {
    const { ctx, calls } = fakeContext();
    renderFrame(
      ctx,
      [slide({ images: [placed({ id: 'a' }), placed({ id: 'b', x: 0.1, y: 0.1 })] })],
      1,
      assets({ slideImages: new Map([['a', still(50, 50, 50)], ['b', still(60, 60, 60)]]) }),
    );
    const order = calls.filter((c) => c.method === 'drawImage').map(marked).filter((m) => m === 50 || m === 60);
    expect(order).toEqual([50, 60]);
  });

  it('advances an animated GIF frame on the loop clock and wraps', () => {
    // Two frames, 100ms each → a 200ms loop. Frame 0 for [0,100), frame 1 for
    // [100,200), then it wraps.
    const animated: DecodedSlideImage = {
      animated: true,
      width: 100,
      height: 100,
      totalMs: 200,
      frames: [
        { bitmap: src(11), durationMs: 100 },
        { bitmap: src(22), durationMs: 100 },
      ],
    };
    const drawnMark = (nowMs: number) => {
      const { ctx, calls } = fakeContext();
      renderFrame(ctx, [slide({ images: [placed()] })], 1, assets({ slideImages: new Map([['im1', animated]]) }), nowMs);
      return calls.filter((c) => c.method === 'drawImage').map(marked).find((m) => m === 11 || m === 22);
    };
    expect(drawnMark(0)).toBe(11);
    expect(drawnMark(150)).toBe(22);
    expect(drawnMark(250)).toBe(11); // 250 % 200 = 50 → back to frame 0
  });
});

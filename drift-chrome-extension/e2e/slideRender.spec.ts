import { test, expect, type Page } from '@playwright/test';

// ── THE FOUR RENDERER DEFECTS, ASSERTED ON PAINT ─────────────────────────────
//
// Each block below is one reported defect, restated as the property that was
// violated and measured off the real canvas — real fonts, real wrap, real pixels.
// The vitest twins (slideRender.logo / .align / .sizeDial) assert the same rules
// through the fake context, which is faster and exact; these prove the fake was not
// flattering us.

const LONG = 'They deserve education, guidance, and genuine service from people who care about the outcome.';

interface Line { top: number; bottom: number; left: number; right: number; centre: number }

/** The harness API, as it is reachable from the page. */
declare global {
  interface Window {
    __slides: {
      renderSlide: (spec: unknown, caption?: string) => Promise<number>;
      reset: () => void;
      inkLines: (i: number, threshold?: number, fromY?: number) => Line[];
      markBottom: (i: number) => number;
      textTopBelow: (i: number, y: number) => number;
      inkBelow: (i: number, fromY: number, threshold?: number) => number;
      mount: (units: number, image: string | null, wordmark?: string) => boolean;
      mountCover: (cover: Record<string, unknown>, units?: number) => boolean;
      MARK: string;
      WIDE_MARK: string;
    };
  }
}

async function open(page: Page): Promise<void> {
  await page.goto('/slides.html');
  await page.waitForFunction(() => (window as unknown as { __slidesReady?: boolean }).__slidesReady === true);
  await page.evaluate(() => window.__slides.reset());
}

test.describe('the air under the brand mark', () => {
  // "Either it's too close or too far from the text elements." Both, because the gap
  // was a constant — and two different constants: §1's element pad (51px) on a named
  // anchor and the optical floor (20px) on a dragged one. Neither read the mark, so
  // 51px was a hole under a small mark and 20px a collision under a 192% one.
  //
  // The rule now is half the mark's own height, floored at the header's rhythm.

  /** The painted gap from the mark's bottom edge to the title's cap height. */
  async function gap(page: Page, opts: { scale: number; position: string; perSlide?: boolean }): Promise<number> {
    return page.evaluate(async ({ scale, position, perSlide }) => {
      const i = await window.__slides.renderSlide({
        slide: {
          layout: 'bullet-list',
          bullets: ['They deserve education, guidance, and genuine service from people who care.', 'A second point.'],
          overrides: perSlide ? { logoScale: scale, logoPosition: position } : {},
        },
        theme: perSlide
          ? { logoPosition: 'top-left', logoScale: 1, logoCustom: { x: 0.14, y: 0.16 } }
          : { logoPosition: position, logoScale: scale, logoCustom: { x: 0.14, y: 0.16 } },
        logo: 'round',
      });
      const bottom = window.__slides.markBottom(i);
      const cap = window.__slides.textTopBelow(i, bottom);
      return cap - bottom;
    }, opts);
  }

  test('grows with the mark instead of staying put', async ({ page }) => {
    await open(page);
    const air: number[] = [];
    for (const scale of [0.5, 1, 1.5, 2]) air.push(await gap(page, { scale, position: 'top-left' }));
    for (let i = 1; i < air.length; i++) {
      expect(air[i], `a larger mark got LESS air (${air.join(' ')})`).toBeGreaterThanOrEqual(air[i - 1]);
    }
    // Genuinely proportional, not creeping: a 4× mark gets several times the air.
    expect(air[3]).toBeGreaterThan(air[0] * 1.6);
  });

  test('holds a default-size mark in the header s own rhythm', async ({ page }) => {
    await open(page);
    // "It should be the same distance as the space between text": the air under the
    // mark is the air between the title and its headline, measured on the same frame.
    const both = await page.evaluate(async () => {
      const i = await window.__slides.renderSlide({
        slide: { layout: 'bullet-list', bullets: ['One point.'] },
        theme: { logoPosition: 'top-left', logoScale: 1 },
        logo: 'round',
      });
      const bottom = window.__slides.markBottom(i);
      const lines = window.__slides.inkLines(i, 420, bottom + 1);
      return { underMark: lines[0].top - bottom, betweenText: lines[1].top - lines[0].bottom };
    });
    // Within a couple of pixels: the scan reads antialiased edges, and a descender in
    // the title moves its measured bottom by a pixel either way.
    expect(Math.abs(both.underMark - both.betweenText)).toBeLessThanOrEqual(4);
  });

  test('gives a mark the same air however it was placed', async ({ page }) => {
    await open(page);
    // A dragged mark used to clear 20px and an anchored one 51px, so the composition
    // jumped when the user changed their mind about HOW to place a mark they had not
    // resized. And the case from the report: one slide pinned to its own 192% mark.
    const anchored = await gap(page, { scale: 1.92, position: 'top-left' });
    const dragged = await gap(page, { scale: 1.92, position: 'custom' });
    const pinned = await gap(page, { scale: 1.92, position: 'custom', perSlide: true });
    expect(Math.abs(dragged - anchored)).toBeLessThanOrEqual(2);
    expect(pinned).toBe(dragged);
  });

  test('leaves the composition more room than the flat pad did', async ({ page }) => {
    await open(page);
    // The other half of "it starts pushing the text down to illegible sizes": the band
    // the mark reserves is the band the points are fitted into. A 48px mark flush at
    // the frame plus the old 51px pad put the title's cap at 201.
    const capTop = await page.evaluate(async () => {
      const i = await window.__slides.renderSlide({
        slide: { layout: 'bullet-list', bullets: ['One point.'] },
        theme: { logoPosition: 'top-left', logoScale: 1 },
        logo: 'round',
      });
      return window.__slides.textTopBelow(i, window.__slides.markBottom(i));
    });
    expect(capTop).toBeLessThan(200);
  });
});

test.describe('alignment survives the size dial', () => {
  // "The sizing adjustment on the headline causes it to break alignment, forcing it to
  // be left justified when you reduce the size down." Exactly right: the block was
  // anchored on the centre of its NARROWED readable measure rather than of its box, so
  // the axis walked left as the type shrank — 640 at ×1.3, 628.9 at ×1.0, 472.9 at ×0.7.
  test('every centred element shares one axis at every size', async ({ page }) => {
    await open(page);
    for (const mult of [1.3, 1, 0.85, 0.7]) {
      const centres = await page.evaluate(async (m) => {
        const i = await window.__slides.renderSlide({
          slide: {
            layout: 'bullet-list',
            bullets: ['One point', 'Another point'],
            overrides: {
              tierAlign: { title: 'center', headline: 'center', subhead: 'center', body: 'center' },
              typeSizing: { headline: m },
            },
          },
        });
        return window.__slides.inkLines(i).map((l) => l.centre);
      }, mult);
      expect(centres.length, `headline ×${mult} painted nothing`).toBeGreaterThan(3);
      for (const c of centres) {
        expect(Math.abs(c - 640), `headline ×${mult}: a line sits at ${c}, off the 640 axis`).toBeLessThanOrEqual(2);
      }
    }
  });

  test('a right-aligned tier ends on the frame s right edge at every size', async ({ page }) => {
    await open(page);
    for (const mult of [1.3, 1, 0.7]) {
      const right = await page.evaluate(async (m) => {
        const i = await window.__slides.renderSlide({
          slide: {
            layout: 'bullet-list',
            subhead: 'The quieter third line beneath it',
            bullets: ['One point'],
            overrides: { tierAlign: { subhead: 'right' }, typeSizing: { subhead: m } },
          },
        });
        return Math.max(...window.__slides.inkLines(i).map((l) => l.right));
      }, mult);
      // SAFE_RIGHT is 1177.6; the glyph's last inked column sits a hair inside it.
      expect(right, `subhead ×${mult} fell short of the right edge`).toBeGreaterThan(1160);
      expect(right).toBeLessThanOrEqual(1179);
    }
  });
});

test.describe('the Bullets dial', () => {
  /** Bright ink below the header — a size-independent proxy for how big the points
   *  are, which is the thing the dial is supposed to change. */
  async function ink(page: Page, layout: string, bullets: string[], mult: number, fromY: number): Promise<number> {
    return page.evaluate(
      async ({ layout, bullets, mult, fromY }) => {
        const i = await window.__slides.renderSlide({
          slide: { layout, bullets, overrides: { typeSizing: { body: mult } } },
        });
        return window.__slides.inkBelow(i, fromY);
      },
      { layout, bullets, mult, fromY },
    );
  }

  test('never runs backwards on the layout where it did', async ({ page }) => {
    await open(page);
    // process-flow at six long points measured 12 / 14 / 15 / 14 / 14 / 14 / 14 px
    // across 0.7 → 1.3: turning the dial DOWN from 1.0 to 0.9 made the bullets BIGGER.
    // A feedback loop, not a layout bug — §3 measures the header→content gap in the
    // points' own rhythm, so the dial was resizing the box it was being fitted into.
    const six = Array.from({ length: 6 }, (_, i) => `${LONG} ${i + 1}`);
    const series: number[] = [];
    for (const m of [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3]) series.push(await ink(page, 'process-flow', six, m, 250));
    for (let i = 1; i < series.length; i++) {
      expect(series[i], `turning the dial up made the points smaller (${series.join(' ')})`).toBeGreaterThanOrEqual(series[i - 1]);
    }
    expect(series[series.length - 1]).toBeGreaterThan(series[0]);
  });

  test('moves the two layouts where it moved nothing', async ({ page }) => {
    await open(page);
    // stat-trio set its captions off `tiers.subhead.px` and spotlight its points off
    // `tiers.title.px` — the right intent (those are not bullets) read from a tier the
    // dial does not move, so both measured flat across the whole range.
    const trio = ['82% repeat business', '4.8 average rating', '12 min average visit'];
    expect(await ink(page, 'stat-trio', trio, 1.3, 200)).toBeGreaterThan(await ink(page, 'stat-trio', trio, 0.7, 200));
    const spot = ['Every conversation shapes how customers see us.'];
    expect(await ink(page, 'spotlight', spot, 1.3, 200)).toBeGreaterThan(await ink(page, 'spotlight', spot, 0.7, 200));
  });
});

test.describe('nothing else moved', () => {
  // The regression net for everything above: with REAL metrics (the fake context's
  // 0.52em mean is an approximation, and the wrap it produces is not always the wrap
  // Chromium produces), every layout must still keep its ink inside the 8% frame at
  // every density — including with a mark taking a band off the top.
  const LAYOUTS = [
    'minimal-hero', 'bullet-list', 'icon-row', 'stat-trio', 'split-columns', 'data-focus',
    'feature-grid', 'process-flow', 'comparison', 'big-stat', 'quote', 'section-break',
    'timeline', 'spotlight',
  ];

  for (const layout of LAYOUTS) {
    test(`${layout} paints inside the frame`, async ({ page }) => {
      await open(page);
      for (const count of [1, 3, 8]) {
        for (const logo of [null, 'round'] as const) {
          const bounds = await page.evaluate(
            async ({ layout, count, logo }) => {
              const i = await window.__slides.renderSlide({
                slide: {
                  layout,
                  subhead: 'A quieter second line of context.',
                  bullets: Array.from({ length: count }, (_, n) => `They deserve education, guidance, and genuine service ${n + 1}.`),
                },
                theme: logo ? { logoPosition: 'top-left', logoScale: 1.5 } : {},
                logo,
              });
              const lines = window.__slides.inkLines(i, 420);
              if (!lines.length) return null;
              return {
                left: Math.min(...lines.map((l) => l.left)),
                right: Math.max(...lines.map((l) => l.right)),
                top: Math.min(...lines.map((l) => l.top)),
                bottom: Math.max(...lines.map((l) => l.bottom)),
              };
            },
            { layout, count, logo },
          );
          if (!bounds) continue;
          const where = `${layout} · ${count} points · ${logo ? 'with' : 'no'} logo`;
          // The 8% frame is 102.4 … 1177.6 across and 102.4 … 617.6 down. A 2px
          // tolerance absorbs glyph antialiasing and the panels' soft edges.
          expect(bounds.left, `${where} broke the left frame`).toBeGreaterThanOrEqual(100);
          expect(bounds.right, `${where} broke the right frame`).toBeLessThanOrEqual(1180);
          expect(bounds.top, `${where} broke the top frame`).toBeGreaterThanOrEqual(100);
          expect(bounds.bottom, `${where} broke the bottom frame`).toBeLessThanOrEqual(620);
        }
      }
    });
  }
});

import { test, expect, type Page } from '@playwright/test';

// ── THE COURSE HEADER, IN A REAL BROWSER ─────────────────────────────────────
//
// jsdom computes no layout and resolves no stylesheet, so the two defects here were
// both invisible to it: whether a colour is painted BEHIND the mark, and whether the
// mark is CROPPED, are questions about rendering. The harness note in
// vite.harness.config.ts says it outright — every course bug that reached a user was
// invisible to jsdom.

async function open(page: Page): Promise<void> {
  await page.goto('/slides.html');
  await page.waitForFunction(() => (window as unknown as { __slidesReady?: boolean }).__slidesReady === true);
}

const mount = (page: Page, units: number, image: 'wide' | 'round' | null, wordmark = 'Flamingo+') =>
  page.evaluate(
    ({ units, image, wordmark }) => {
      const src = image === 'wide' ? window.__slides.WIDE_MARK : image === 'round' ? window.__slides.MARK : null;
      return window.__slides.mount(units, src, wordmark);
    },
    { units, image, wordmark },
  );

test.describe('the brand mark', () => {
  // "There's a colour blocking thing happening with the logo where you have to select
  // a brand colour that sets itself as the background for the logo — it should just be
  // transparent." The slot was an unconditional brand-coloured disc with the artwork
  // cropped to fill it: two decisions the course had no business making about supplied
  // art, and the reason a transparent PNG came out as a knockout on magenta.
  test('paints nothing behind the artwork', async ({ page }) => {
    await open(page);
    await mount(page, 2, 'wide');
    const slot = page.locator('.qz-topbar .qz-logo');
    await expect(slot).toBeVisible();
    const bg = await slot.evaluate((el) => getComputedStyle(el).backgroundColor);
    // Transparent, or nothing at all — never a colour.
    expect(['rgba(0, 0, 0, 0)', 'transparent']).toContain(bg);
  });

  test('shows the whole mark rather than a crop of it', async ({ page }) => {
    await open(page);
    await mount(page, 2, 'wide');
    const fit = await page.locator('.qz-topbar .qz-logo img').evaluate((el) => {
      const img = el as HTMLImageElement;
      const r = img.getBoundingClientRect();
      return {
        rendered: r.width / r.height,
        natural: img.naturalWidth / img.naturalHeight,
        objectFit: getComputedStyle(img).objectFit,
      };
    });
    // A 4:1 wordmark must render 4:1. The old rule was a 34×34 box with `cover`,
    // which showed the middle 25% of it.
    expect(fit.objectFit).toBe('contain');
    expect(Math.abs(fit.rendered - fit.natural)).toBeLessThan(0.05);
    expect(fit.rendered).toBeGreaterThan(3);
  });

  test('draws no slot at all when the course has no mark', async ({ page }) => {
    await open(page);
    await mount(page, 2, null);
    // The empty coloured circle is gone; the wordmark still identifies the course.
    await expect(page.locator('.qz-logo')).toHaveCount(0);
    await expect(page.locator('.qz-wordmark')).toHaveText('Flamingo+');
  });
});

test.describe('the unit rail', () => {
  // "That pink circle is adding nothing and can get removed entirely." It was the rail
  // at one unit: a progress strip with a denominator of 1 — nothing to show, nothing to
  // point at, and a brand-coloured dot the eye reads as a control.
  test('is absent for a single-unit course', async ({ page }) => {
    await open(page);
    await mount(page, 1, 'round');
    await expect(page.locator('.qz-rail')).toHaveCount(0);
    await expect(page.locator('.qz-rail-item')).toHaveCount(0);
    await expect(page.locator('.qz-rail-compact')).toHaveCount(0);
    // The quiz's OWN progress bar is a different indicator and stays.
    await expect(page.locator('.qz-progress')).toHaveCount(1);
  });

  test('returns as soon as there are two units to move between', async ({ page }) => {
    await open(page);
    await mount(page, 3, 'round');
    await expect(page.locator('.qz-rail-item')).toHaveCount(3);
  });

  test('leaves no stray brand-coloured dot under the mark', async ({ page }) => {
    await open(page);
    await mount(page, 1, 'round');
    // The defect as the user met it: a small filled circle below the logo. Assert the
    // absence structurally — any round, brand-filled element in the header band.
    const dots = await page.locator('.qz-header *').evaluateAll((els) =>
      els.filter((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return (
          r.width > 0 && r.width < 24 && Math.abs(r.width - r.height) < 3 &&
          s.borderRadius.includes('50%') &&
          s.backgroundColor !== 'rgba(0, 0, 0, 0)'
        );
      }).length,
    );
    expect(dots).toBe(0);
  });
});

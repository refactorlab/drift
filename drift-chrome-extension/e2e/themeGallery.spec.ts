import { test, expect, type Page } from '@playwright/test';

// ── THE PICKER, AS PIXELS ────────────────────────────────────────────────────
//
// `ThemeGallery.test.tsx` proves the tiles set the right custom properties. It cannot
// prove they LOOK like anything: jsdom resolves no gradient, composites no translucent
// card and drops no invalid declaration. Three things went wrong here that only a browser
// reports —
//
//   • the selection ring is `box-shadow: 0 0 0 2px var(--drift-accent)`, and with the
//     token missing the whole declaration is invalid, so the ring silently did not paint
//     while every unit test still saw `aria-checked="true"`;
//   • the family headings sat on the previous row's tile names at the original gap, so
//     "Deep" read as a caption for the Bright tiles;
//   • whether twenty-five swatches are actually distinguishable from each other is a
//     question about rendered colour, and there is no other way to ask it.

async function open(page: Page, width = 760): Promise<void> {
  await page.setViewportSize({ width, height: 1200 });
  await page.goto('/gallery.html');
  await page.waitForFunction(() => (window as unknown as { __galleryReady?: boolean }).__galleryReady === true);
  await expect(page.locator('.cq-theme').first()).toBeVisible();
}

test.describe('the theme gallery', () => {
  test('paints a distinguishable picture for every theme', async ({ page }) => {
    await open(page);
    const painted = await page.locator('.cq-theme-art').evaluateAll((nodes) =>
      nodes.map((n) => {
        const s = getComputedStyle(n);
        const card = n.querySelector('.cq-theme-card')!;
        const cta = n.querySelector('.cq-theme-cta')!;
        return {
          // `backgroundImage` is where a gradient lands once the browser has resolved it.
          backdrop: s.backgroundImage,
          card: getComputedStyle(card).backgroundColor,
          brand: getComputedStyle(cta).backgroundColor,
          radius: getComputedStyle(card).borderRadius,
          font: s.fontFamily,
        };
      }),
    );
    expect(painted.length).toBeGreaterThanOrEqual(24);
    // Every tile resolved a real gradient — not `none`, which is what an unset or
    // malformed `--qz-backdrop` would leave behind.
    for (const p of painted) expect(p.backdrop).toContain('gradient');
    // And no two tiles are the same picture.
    expect(new Set(painted.map((p) => p.backdrop)).size).toBe(painted.length);
    expect(new Set(painted.map((p) => p.brand)).size).toBeGreaterThanOrEqual(18);
    // Shape and type vary too — a theme here is a whole look, not a colourway.
    expect(new Set(painted.map((p) => p.radius)).size).toBeGreaterThanOrEqual(6);
    expect(new Set(painted.map((p) => p.font)).size).toBeGreaterThanOrEqual(5);
  });

  test('the dark tiles really are dark and the light ones light', async ({ page }) => {
    await open(page);
    const lum = async (preset: string) =>
      page.locator(`[data-preset="${preset}"] .cq-theme-card`).evaluate((el) => {
        const m = getComputedStyle(el).backgroundColor.match(/[\d.]+/g)!.map(Number);
        // The card is translucent over the tile's backdrop; composite it the way the
        // compositor does before judging.
        const bg = getComputedStyle(el.parentElement!).backgroundColor.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 1];
        const a = m[3] ?? 1;
        const mix = [0, 1, 2].map((i) => m[i] * a + (bg[i] ?? 0) * (1 - a));
        return (0.2126 * mix[0] + 0.7152 * mix[1] + 0.0722 * mix[2]) / 255;
      });
    // The card alone is not the whole story (the tile's gradient shows through), so this
    // is a coarse check that the two families are on opposite sides of the middle.
    expect(await lum('obsidian')).toBeLessThan(await lum('flamingo'));
    expect(await lum('high-contrast-dark')).toBeLessThan(await lum('high-contrast-light'));
  });

  test('shows which one is chosen, on a light tile and a dark one', async ({ page }) => {
    await open(page);
    const ring = (preset: string) =>
      page.locator(`[data-preset="${preset}"] .cq-theme-art`).evaluate((el) => getComputedStyle(el).boxShadow);

    const unselected = await ring('obsidian');
    await page.locator('[data-preset="obsidian"]').click();
    const selected = await ring('obsidian');
    expect(selected).not.toBe(unselected);
    // A real ring: a resolved colour and a spread, not a dropped declaration.
    expect(selected).toMatch(/rgb/);
    expect(selected).not.toBe('none');

    await page.locator('[data-preset="lagoon"]').click();
    expect(await ring('lagoon')).toMatch(/rgb/);
    expect(await ring('obsidian')).toBe(unselected);
  });

  test('does not resize the grid when a tile is chosen', async ({ page }) => {
    // The ring is drawn outside the art as a shadow precisely so that clicking cannot
    // reflow the grid under the pointer.
    await open(page);
    const box = () => page.locator('[data-preset="harbour"]').boundingBox();
    const before = await box();
    await page.locator('[data-preset="harbour"]').click();
    const after = await box();
    expect(after!.width).toBe(before!.width);
    expect(after!.height).toBe(before!.height);
  });

  test('keeps the family headings clear of the tiles above them', async ({ page }) => {
    await open(page);
    const headings = page.locator('.cq-theme-familyname');
    const count = await headings.count();
    expect(count).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < count; i++) {
      const heading = await headings.nth(i).boundingBox();
      // The last tile label of the previous family.
      const previousNames = page.locator('.cq-theme-family').nth(i - 1).locator('.cq-theme-name');
      const last = await previousNames.nth((await previousNames.count()) - 1).boundingBox();
      expect(heading!.y - (last!.y + last!.height), `family heading ${i} is too close to the row above`).toBeGreaterThan(8);
    }
  });

  test('reflows to the width a side panel actually gives it', async ({ page }) => {
    await open(page, 380);
    const first = await page.locator('.cq-theme').first().boundingBox();
    expect(first!.width).toBeGreaterThan(90); // still a picture, not a sliver
    // No horizontal overflow at panel width.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

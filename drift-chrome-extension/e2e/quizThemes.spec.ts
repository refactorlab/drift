import { test, expect, type Page } from '@playwright/test';

// ── TWENTY-FIVE THEMES, MEASURED WHERE IT COUNTS ─────────────────────────────
//
// The unit suite computes what each palette's contrast SHOULD come to, from the same
// arithmetic the tokens use. That is necessary and it is not sufficient, because the
// screen is not made of hex codes: the card is `rgba(surface, .66)` over a two-stop
// gradient, a chip is a `color-mix()` of its own colour, and the option border is another
// translucent layer on top of both. Only a browser composites those, and only a browser
// resolves `color-mix()` at all.
//
// So this walks the real runtime through every preset and reads back what Chromium
// actually computed — then converts those computed values to real ratios by compositing
// the alphas exactly as the compositor does. A palette that passes here is readable on a
// screen, not just in a spreadsheet.
//
//   npm run test:browser -- quizThemes.spec.ts

const AA_TEXT = 4.5;
const AA_LARGE = 3;

async function open(page: Page): Promise<void> {
  await page.goto('/index.html');
  await page.waitForFunction(() => typeof (window as unknown as { __mount?: unknown }).__mount === 'function');
  await page.evaluate(() => (window as unknown as { __mount: (s: string, f: boolean) => boolean }).__mount('/section-1.mp4', false));
  await expect(page.locator('.qz-prompt')).toBeVisible();
}

const presetIds = (page: Page) => page.evaluate(() => (window as unknown as { __presetIds: () => Promise<string[]> }).__presetIds());
const applyPreset = (page: Page, id: string) =>
  page.evaluate((preset) => (window as unknown as { __preset: (p: string) => Promise<boolean> }).__preset(preset), id);

/**
 * What the learner's eye receives, read out of the live document.
 *
 * `getComputedStyle` hands back the DECLARED colour of each element — including its
 * alpha — so the compositing is done here, in the same order the compositor does it:
 * backdrop, then card over backdrop, then text over card. Reading `.color` alone and
 * calling it a ratio is the mistake that makes an automated contrast check useless.
 */
async function measure(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector('.qz-root') as HTMLElement;
    const cs = (el: Element | null, prop: string) => (el ? getComputedStyle(el).getPropertyValue(prop).trim() : '');

    const parse = (colour: string): [number, number, number, number] => {
      const m = colour.match(/rgba?\(([^)]+)\)/);
      if (!m) return [255, 255, 255, 1];
      const parts = m[1].split(/[,/]/).map((s) => parseFloat(s.trim()));
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const over = (fg: [number, number, number, number], bg: [number, number, number, number]): [number, number, number, number] => [
      fg[0] * fg[3] + bg[0] * (1 - fg[3]),
      fg[1] * fg[3] + bg[1] * (1 - fg[3]),
      fg[2] * fg[3] + bg[2] * (1 - fg[3]),
      1,
    ];
    const lum = (c: [number, number, number, number]) => {
      const [r, g, b] = [c[0], c[1], c[2]].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: [number, number, number, number], b: [number, number, number, number]) => {
      const [hi, lo] = lum(a) > lum(b) ? [lum(a), lum(b)] : [lum(b), lum(a)];
      return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
    };

    // The page's own base: the first gradient stop, which the tokens expose directly.
    const backdrop = parse(cs(root, '--qz-backdrop').match(/#[0-9a-fA-F]{6}|rgba?\([^)]+\)/)?.[0] ?? '#ffffff');
    const hexToRgba = (h: string): [number, number, number, number] =>
      h.startsWith('#')
        ? [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 1]
        : parse(h);
    const base = cs(root, '--qz-backdrop').match(/#[0-9a-fA-F]{6}/)
      ? hexToRgba(cs(root, '--qz-backdrop').match(/#[0-9a-fA-F]{6}/)![0])
      : backdrop;

    const panel = document.querySelector('.qz-panel');
    const prompt = document.querySelector('.qz-prompt');
    const option = document.querySelector('.qz-option label, .qz-option');
    const button = document.querySelector('[data-action="submit"]');

    const cardOnBackdrop = over(parse(cs(panel, 'background-color')), base);
    const optionBg = over(parse(cs(option, 'background-color')), cardOnBackdrop);

    return {
      // Backdrop → panel → text, composited in that order.
      prompt: ratio(over(parse(cs(prompt, 'color')), cardOnBackdrop), cardOnBackdrop),
      option: ratio(over(parse(cs(option, 'color')), optionBg), optionBg),
      button: ratio(over(parse(cs(button, 'color')), parse(cs(button, 'background-color'))), parse(cs(button, 'background-color'))),
      // The button's own fill against the panel it sits on — a large-text/UI target.
      buttonOnPanel: ratio(parse(cs(button, 'background-color')), cardOnBackdrop),
      // Reported so a failure can be read without re-running by hand.
      values: {
        backdrop: cs(root, '--qz-backdrop').slice(0, 60),
        panel: cs(panel, 'background-color'),
        promptColour: cs(prompt, 'color'),
        font: cs(prompt, 'font-family').slice(0, 40),
        radius: cs(panel, 'border-radius'),
      },
    };
  });
}

async function measureResults(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector('.qz-root') as HTMLElement;
    const cs = (el: Element | null, prop: string) => (el ? getComputedStyle(el).getPropertyValue(prop).trim() : '');
    const parse = (colour: string): [number, number, number, number] => {
      const m = colour.match(/rgba?\(([^)]+)\)/);
      if (!m) return [255, 255, 255, 1];
      const parts = m[1].split(/[,/]/).map((s) => parseFloat(s.trim()));
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const over = (fg: [number, number, number, number], bg: [number, number, number, number]): [number, number, number, number] => [
      fg[0] * fg[3] + bg[0] * (1 - fg[3]),
      fg[1] * fg[3] + bg[1] * (1 - fg[3]),
      fg[2] * fg[3] + bg[2] * (1 - fg[3]),
      1,
    ];
    const lum = (c: [number, number, number, number]) => {
      const [r, g, b] = [c[0], c[1], c[2]].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: [number, number, number, number], b: [number, number, number, number]) => {
      const [hi, lo] = lum(a) > lum(b) ? [lum(a), lum(b)] : [lum(b), lum(a)];
      return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
    };
    const hex = (h: string): [number, number, number, number] => [
      parseInt(h.slice(1, 3), 16),
      parseInt(h.slice(3, 5), 16),
      parseInt(h.slice(5, 7), 16),
      1,
    ];
    const base = hex(cs(root, '--qz-backdrop').match(/#[0-9a-fA-F]{6}/)?.[0] ?? '#ffffff');
    const panel = over(parse(cs(document.querySelector('.qz-panel'), 'background-color')), base);

    // Every chip on the screen, whatever its state — this is where the hardcoded amber
    // used to be, and it is invisible on a dark palette.
    return Array.from(document.querySelectorAll('.qz-brow .qz-chip')).map((chip) => ({
      text: chip.textContent ?? '',
      tone: (chip.className.match(/qz-chip (\w)/) ?? [])[1] ?? '',
      ratio: ratio(over(parse(cs(chip, 'color')), over(parse(cs(chip, 'background-color')), panel)), over(parse(cs(chip, 'background-color')), panel)),
    }));
  });
}

test.describe('every theme, as Chromium paints it', () => {
  test('question, answers and the primary button clear AA in all of them', async ({ page }) => {
    await open(page);
    const ids = await presetIds(page);
    expect(ids.length).toBeGreaterThanOrEqual(24);

    const failures: string[] = [];
    for (const id of ids) {
      await applyPreset(page, id);
      // The runtime coalesces its redraw into a frame; wait for it rather than sleeping.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const m = await measure(page);
      const check = (label: string, ratio: number, min: number) => {
        if (ratio < min) failures.push(`${id} ${label} ${ratio}:1 < ${min}:1 (${JSON.stringify(m.values)})`);
      };
      check('question text', m.prompt, AA_TEXT);
      check('answer text', m.option, AA_TEXT);
      check('button label', m.button, AA_TEXT);
      check('button fill', m.buttonOnPanel, AA_LARGE);
    }
    expect(failures, `${failures.length} of ${ids.length} themes are unreadable somewhere`).toEqual([]);
  });

  test('the results chips stay readable, including the amber one', async ({ page }) => {
    // THE ONE THE UNIT SUITE CANNOT DO. The retry chip's background is a `color-mix()`,
    // which jsdom does not resolve — and its colour was a hardcoded `#B45309` on a
    // hardcoded amber wash until the dark themes arrived, at which point it became brown
    // text on a dark panel.
    await open(page);
    // Two questions in one section: one right first time, one on the second attempt, so
    // the report shows a green chip and an amber one.
    await page.locator('.qz-option input').nth(1).check();
    await page.locator('[data-action="submit"]').click();
    await page.locator('[data-action="next"]').click();
    await page.locator('.qz-option input').nth(0).check();
    await page.locator('[data-action="submit"]').click();
    await page.locator('.qz-option input').nth(1).check();
    await page.locator('[data-action="submit"]').click();
    await page.locator('[data-action="next"]').click();
    await page.locator('[data-action="next-unit"]').click();
    await expect(page.locator('.qz-prompt')).toBeVisible({ timeout: 15_000 });
    await page.locator('.qz-option input').nth(1).check();
    await page.locator('[data-action="submit"]').click();
    await page.locator('[data-action="next"]').click();
    await page.locator('.qz-option input').nth(1).check();
    await page.locator('[data-action="submit"]').click();
    await page.locator('[data-action="next"]').click();
    await expect(page.locator('.qz-results')).toBeVisible();

    const tones = (await measureResults(page)).map((c) => c.tone);
    expect(tones).toContain('g');
    expect(tones).toContain('a'); // the amber one is on screen

    const failures: string[] = [];
    for (const id of await presetIds(page)) {
      await applyPreset(page, id);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      for (const chip of await measureResults(page)) {
        if (chip.ratio < AA_TEXT) failures.push(`${id} “${chip.text}” chip ${chip.ratio}:1`);
      }
    }
    expect(failures, `${failures.length} unreadable chips`).toEqual([]);
  });

  test('the measurement would catch an unreadable palette', async ({ page }) => {
    // THE NEGATIVE CONTROL. A contrast check that passes everything is worse than no
    // check, because it is believed. Push a near-white ink onto the light default through
    // the same token the theme sets, and the same measurement has to report a failure.
    await open(page);
    const before = await measure(page);
    expect(before.prompt).toBeGreaterThan(AA_TEXT);

    await page.evaluate(() => (document.querySelector('.qz-root') as HTMLElement).style.setProperty('--qz-ink', '#F6F6F6'));
    const after = await measure(page);
    expect(after.prompt).toBeLessThan(AA_TEXT);
  });

  test('a dark theme is actually dark, and keeps its panel off the background', async ({ page }) => {
    await open(page);
    await applyPreset(page, 'obsidian');
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    const seen = await page.evaluate(() => {
      const root = document.querySelector('.qz-root') as HTMLElement;
      const panel = document.querySelector('.qz-panel') as HTMLElement;
      const lum = (c: string) => {
        const m = c.match(/rgba?\(([^)]+)\)/);
        const p = (m?.[1] ?? '255,255,255').split(/[,/]/).map((s) => parseFloat(s));
        return (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) / 255;
      };
      return {
        promptLum: lum(getComputedStyle(document.querySelector('.qz-prompt')!).color),
        // The panel's own declared alpha lifts it OFF the backdrop; a dark theme that
        // kept the light 66% would flood the screen with near-white.
        panelAlpha: parseFloat((getComputedStyle(panel).backgroundColor.match(/[\d.]+\)$/) ?? ['1)'])[0]),
        shadow: getComputedStyle(panel).boxShadow || getComputedStyle(root).boxShadow,
      };
    });
    expect(seen.promptLum).toBeGreaterThan(0.6); // light text
    expect(seen.panelAlpha).toBeLessThan(0.3); // the dark card alpha, not the light one
  });

  test('the type and shape of a theme actually reach the page', async ({ page }) => {
    // A preset is a whole look, not a palette. If `fontStack` and `radius` were not
    // plumbed through, twenty-five themes would be twenty-five colourways — which is what
    // the deck's three-colour presets are, and deliberately not what these are.
    await open(page);
    const looks: Record<string, { font: string; radius: string }> = {};
    for (const id of ['broadsheet', 'terminal', 'bauhaus', 'bubble']) {
      await applyPreset(page, id);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      looks[id] = await page.evaluate(() => ({
        font: getComputedStyle(document.querySelector('.qz-prompt')!).fontFamily,
        radius: getComputedStyle(document.querySelector('.qz-panel')!).borderRadius,
      }));
    }
    expect(looks.broadsheet.font).toMatch(/Georgia|serif/i);
    expect(looks.terminal.font).toMatch(/mono/i);
    expect(parseFloat(looks.bauhaus.radius)).toBeLessThan(parseFloat(looks.bubble.radius));
    expect(new Set(Object.values(looks).map((l) => l.font)).size).toBeGreaterThan(1);
  });
});

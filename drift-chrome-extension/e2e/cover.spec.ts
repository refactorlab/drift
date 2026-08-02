import { test, expect, type Page } from '@playwright/test';

// ── THE WELCOME SCREEN, IN A REAL BROWSER ────────────────────────────────────
//
// The screen before the first video is the one a learner meets before they have
// decided to pay attention, and until now it was also the one screen whose copy no
// control could change: `CoverSpec` existed in the model and nothing rendered an
// editor for it. The unit suites prove the editor writes to the course and the
// runtime reads from it; these prove the last link — that the words land on a real
// page, laid out, at a real width.
//
// Layout is the part jsdom cannot answer, and it is the part that matters here: a
// cover whose button has been pushed below the fold by six info cards is a cover
// that does not get pressed.

async function open(page: Page): Promise<void> {
  await page.goto('/slides.html');
  await page.waitForFunction(() => (window as unknown as { __slidesReady?: boolean }).__slidesReady === true);
}

/** The fields of `CoverSpec` a spec here patches. Indexed, because it crosses into
 *  the page through `evaluate` — which types its argument structurally. */
interface CoverPatch {
  [key: string]: unknown;
  eyebrow?: string;
  body?: string;
  ctaLabel?: string;
  bullets?: Array<{ title: string; detail: string }>;
  showMeta?: boolean;
}

const mountCover = (page: Page, cover: CoverPatch, units = 1) =>
  page.evaluate(({ cover, units }) => window.__slides.mountCover(cover, units), { cover, units });

test.describe('the author’s copy reaches the learner', () => {
  test('renders every field the editor writes', async ({ page }) => {
    await open(page);
    await mountCover(page, {
      eyebrow: 'Read this first',
      body: 'Ten minutes of video, then two questions.',
      ctaLabel: 'Begin the training',
      bullets: [
        { title: 'Watch it through', detail: 'The gate needs the whole video' },
        { title: 'Two questions', detail: 'Both must be right' },
      ],
    });

    await expect(page.locator('.qz-cover .qz-eyebrow')).toHaveText('Read this first');
    await expect(page.locator('.qz-cover .lede')).toHaveText('Ten minutes of video, then two questions.');
    await expect(page.locator('[data-action="start"]')).toContainText('Begin the training');
    const cards = page.locator('.qz-infocard');
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toContainText('Watch it through');
    await expect(cards.first()).toContainText('The gate needs the whole video');
  });

  test('falls back to the l10n label when the button is cleared', async ({ page }) => {
    await open(page);
    await mountCover(page, { ctaLabel: '' });
    // Not an empty button — the runtime's own default. The editor shows this same
    // string as the field's placeholder, which is why the placeholder is not decoration.
    await expect(page.locator('[data-action="start"]')).toContainText('Start training');
  });

  test('drops the cards cleanly when the author removes them all', async ({ page }) => {
    await open(page);
    await mountCover(page, { bullets: [] });
    await expect(page.locator('.qz-infocard')).toHaveCount(0);
    // The screen still works: heading, intro and the button that starts the course.
    await expect(page.locator('.qz-cover h1')).toBeVisible();
    await expect(page.locator('[data-action="start"]')).toBeVisible();
  });
});

test.describe('the summary line', () => {
  test('counts and pluralises what is actually there', async ({ page }) => {
    await open(page);
    await mountCover(page, {}, 1);
    // The defect it shipped with, on the first screen of every one-section course:
    // `${n} ${label}s` glued a plural onto a count of one.
    await expect(page.locator('.qz-cover .meta')).toHaveText(/^1 section · 1 question · ~\d+ min$/);
    await mountCover(page, {}, 3);
    await expect(page.locator('.qz-cover .meta')).toHaveText(/^3 sections · 3 questions · ~\d+ min$/);
  });

  test('disappears when the author switches it off', async ({ page }) => {
    await open(page);
    await mountCover(page, { showMeta: false });
    await expect(page.locator('.qz-cover .meta')).toHaveCount(0);
    await expect(page.locator('[data-action="start"]')).toBeVisible();
  });
});

test.describe('the screen still holds together', () => {
  // The reason this suite is in a browser at all. Every assertion above would pass in
  // jsdom; none of these can be asked there, because they are about layout.
  test('keeps the button reachable at the phone width, even at the card limit', async ({ page }) => {
    await open(page);
    await page.setViewportSize({ width: 390, height: 780 });
    await mountCover(page, {
      bullets: Array.from({ length: 6 }, (_, i) => ({ title: `Card ${i + 1}`, detail: 'A supporting line that runs on a little' })),
    });
    const start = page.locator('[data-action="start"]');
    await expect(start).toBeVisible();
    // The cards stack UNDER the copy on a narrow screen rather than beside it, so the
    // button must still be above them — that ordering is the whole reason the editor
    // caps the list at six.
    const btn = (await start.boundingBox())!;
    const lastCard = (await page.locator('.qz-infocard').last().boundingBox())!;
    expect(btn.y).toBeLessThan(lastCard.y);
  });

  test('long copy wraps instead of overflowing the frame', async ({ page }) => {
    await open(page);
    await page.setViewportSize({ width: 390, height: 780 });
    await mountCover(page, {
      eyebrow: 'A deliberately long eyebrow that no designer would ever write',
      body: 'A very long intro paragraph. '.repeat(12),
      ctaLabel: 'A button label nobody should type but somebody will',
    });
    const overflow = await page.evaluate(() => {
      const root = document.querySelector('.qz-cover') as HTMLElement;
      const bounds = root.getBoundingClientRect();
      return [...root.querySelectorAll<HTMLElement>('.qz-eyebrow, .lede, [data-action="start"], .qz-infocard')]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.right > bounds.right + 1 || r.left < bounds.left - 1).length;
    });
    expect(overflow, 'something on the cover ran outside its own column').toBe(0);
    // …and the COURSE does not scroll sideways, which is the symptom a learner would
    // actually report. Scoped to the mount root rather than the document on purpose:
    // the document belongs to the harness page, and asserting on it measures the
    // scaffolding instead of the product.
    const sideways = await page.evaluate(() => {
      const host = document.getElementById('course')!;
      return host.scrollWidth > host.clientWidth + 1;
    });
    expect(sideways, 'the cover overflows its own container sideways').toBe(false);
  });
});

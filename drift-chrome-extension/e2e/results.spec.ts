import { test, expect, type Page } from '@playwright/test';

// ── THE RESULTS SCREEN, RUN FOR REAL ─────────────────────────────────────────
//
// The report was wrong in a way the jsdom suite could not have caught, because the suite
// never ran a course and then READ the screen: it asserted the score objects the runtime
// emitted, and those were fine. What was broken sat between the score and the panel — a
// tile labelled "Correct" showing completion, a sentence that congratulated the learner
// regardless of the numbers beside it, and a green chip on a question nobody answered.
//
// So this spec does what the person who reported it did: play the course through in a
// real browser, with a real <video> and the real gate, and then read every number off
// the panel and check it against what was actually done. Two units, two questions each;
// one of them answered wrongly first, so the run is not uniformly perfect and the tiles
// have to differ from one another.
//
//   npm run test:browser -- results.spec.ts

async function open(page: Page): Promise<void> {
  await page.goto('/index.html');
  await page.waitForFunction(() => typeof (window as unknown as { __mount?: unknown }).__mount === 'function');
  await page.evaluate(() => (window as unknown as { __mount: (s: string, f: boolean) => boolean }).__mount('/section-1.mp4', false));
  await expect(page.locator('.qz-prompt')).toBeVisible();
}

/** Answer the visible question with option `index`, then close it. */
async function answer(page: Page, index: number): Promise<void> {
  await page.locator('.qz-option input').nth(index).check();
  await page.locator('[data-action="submit"]').click();
}
const advance = (page: Page) => page.locator('[data-action="next"]').click();

/** The three tiles: value, label and the count behind the percentage. */
async function tiles(page: Page) {
  return page.locator('.qz-stat').evaluateAll((nodes) =>
    nodes.map((n) => ({
      value: n.querySelector('b')?.textContent ?? '',
      label: n.querySelector('small')?.textContent ?? '',
      detail: n.querySelector('.qz-stat-detail')?.textContent ?? '',
    })),
  );
}

async function rows(page: Page) {
  return page.locator('.qz-brow').evaluateAll((nodes) =>
    nodes.map((n) => ({
      number: n.querySelector('.qn')?.textContent ?? '',
      chip: n.querySelector('.qz-chip')?.textContent ?? '',
      tone: (n.querySelector('.qz-chip')?.className ?? '').replace('qz-chip ', ''),
    })),
  );
}

// ── THE GATE, WHERE THE JSDOM SUITE COULD NOT SEE IT ─────────────────────────
//
// `hidden` is a property in jsdom and a rendering question in a browser, and the two
// disagreed: `.qz-btn { display: inline-flex }` is an author rule and beats the UA's
// `[hidden] { display: none }`, so the "Next question" button sat on screen from the
// moment a question appeared. Clicking it skipped the question — unanswered, unscored,
// straight past a mastery gate. Sixty unit tests asserting `.hidden === true` all passed
// throughout; it took looking at a screenshot.
test.describe('a question cannot be skipped', () => {
  test('the Next control is not on screen until the question is answered', async ({ page }) => {
    await open(page);
    const next = page.locator('[data-action="next"]');
    await expect(next).toBeHidden();
    await expect(page.locator('[data-action="submit"]')).toBeVisible();

    await answer(page, 1);
    await expect(next).toBeVisible();
  });

  test('and clicking it anyway does nothing', async ({ page }) => {
    // Belt and braces, and the braces are the point: the runtime refuses in JS, so a
    // future stylesheet cannot re-open the gate. Dispatched directly, past the pointer
    // checks Playwright would otherwise apply to a hidden element.
    await open(page);
    const before = await page.locator('.qz-prompt').textContent();
    await page.locator('[data-action="next"]').dispatchEvent('click');
    await page.waitForTimeout(250);
    expect(await page.locator('.qz-prompt').textContent()).toBe(before);
    await expect(page.locator('.qz-results')).toHaveCount(0);
  });
});

test.describe('a real run, read off the panel', () => {
  test('every number on the report matches what the learner did', async ({ page }) => {
    await open(page);

    // ── unit 1: one right first time, one right on the second try ──
    await answer(page, 1);
    await expect(page.locator('.qz-hint.ok')).toHaveText('Correct — first try!');
    await advance(page);
    await answer(page, 0); // wrong
    await expect(page.locator('.qz-hint.err')).toBeVisible();
    await answer(page, 1); // right
    await advance(page);

    // The between-units beat reports the same first-try count the report will.
    await expect(page.locator('.qz-done')).toBeVisible();
    await expect(page.locator('.qz-done .upnext').first()).toHaveText('1 of 2 first try');
    await page.locator('[data-action="next-unit"]').click();

    // ── unit 2: the REAL video, and the real gate in front of the quiz ──
    await expect(page.locator('.qz-video-frame video')).toBeVisible();
    await expect(page.locator('.qz-prompt')).toHaveCount(0);
    // The clip is three seconds; the quiz appears when it ends, not before.
    await expect(page.locator('.qz-prompt')).toBeVisible({ timeout: 15_000 });

    await answer(page, 1);
    await advance(page);
    await answer(page, 1);
    await advance(page);

    // ── the report ──
    await expect(page.locator('.qz-results')).toBeVisible();
    // 4 questions, all eventually correct, 3 of them first try, 5 attempts in total.
    expect(await tiles(page)).toEqual([
      { value: '100%', label: 'Correct', detail: '4 of 4' },
      { value: '75%', label: 'First try', detail: '3 of 4' },
      { value: '5', label: 'Total attempts', detail: '' },
    ]);
    await expect(page.locator('.qz-sub')).toHaveText('You answered all 4 questions correctly. Here is how it went.');
    expect(await rows(page)).toEqual([
      { number: '1.1', chip: '1 try', tone: 'g' },
      { number: '1.2', chip: '2 tries', tone: 'a' },
      { number: '2.1', chip: '1 try', tone: 'g' },
      { number: '2.2', chip: '1 try', tone: 'g' },
    ]);
    // Exactly the one they had to retry, and the reason why.
    await expect(page.locator('.qz-rev')).toHaveCount(1);
    await expect(page.locator('.qz-rev .why')).toHaveText('You got this one on try 2.');
    await expect(page.locator('.qz-perfect')).toHaveCount(0);

    // The panel is one derivation, so it cannot contradict itself: the chips must sum
    // to the attempts tile. Checked in the browser because that is where the numbers
    // are being read from.
    const consistent = await page.evaluate(() => {
      const chips = Array.from(document.querySelectorAll('.qz-brow .qz-chip')).map((c) => c.textContent ?? '');
      const sum = chips.reduce((n, c) => n + (c === '1 try' ? 1 : Number(/^(\d+) tries$/.exec(c)?.[1] ?? 0)), 0);
      const tile = Number(document.querySelectorAll('.qz-stat b')[2]?.textContent ?? '-1');
      return { sum, tile };
    });
    expect(consistent.sum).toBe(consistent.tile);
  });

  // A REPORT WITH GAPS IN IT MUST LOOK LIKE ONE. This is the state in the bug report —
  // zeros on the panel — and the half of it jsdom cannot check: the chip on a question
  // nobody answered was painted with the success colour, because its class came from
  // `attempts <= 1`. Green is a pass at a glance whatever the words next to it say.
  test('an unanswered question is not dressed as a pass', async ({ page }) => {
    await open(page);
    await answer(page, 1); // one of the four
    await page.evaluate(() => (window as unknown as { __goTo: (s: string) => boolean }).__goTo('results'));
    await expect(page.locator('.qz-results')).toBeVisible();

    expect(await tiles(page)).toEqual([
      { value: '25%', label: 'Correct', detail: '1 of 4' },
      { value: '25%', label: 'First try', detail: '1 of 4' },
      { value: '1', label: 'Total attempts', detail: '' },
    ]);
    await expect(page.locator('.qz-sub')).toHaveText('You answered 1 of 4 questions correctly. Here is how it went.');
    expect(await rows(page)).toEqual([
      { number: '1.1', chip: '1 try', tone: 'g' },
      { number: '1.2', chip: 'Not attempted', tone: 'r' },
      { number: '2.1', chip: 'Not attempted', tone: 'r' },
      { number: '2.2', chip: 'Not attempted', tone: 'r' },
    ]);

    // The colours, resolved by the browser: the answered chip and the unanswered ones
    // must not be the same colour, and the unanswered ones must not be the success one.
    const colours = await page.locator('.qz-brow .qz-chip').evaluateAll((nodes) =>
      nodes.map((n) => getComputedStyle(n).color),
    );
    expect(colours[1]).not.toBe(colours[0]);
    expect(new Set(colours.slice(1)).size).toBe(1);
    await expect(page.locator('.qz-perfect')).toHaveCount(0);
    await expect(page.locator('.qz-rev')).toHaveCount(3);
  });

  test('a flawless run says so, and only then', async ({ page }) => {
    await open(page);
    await answer(page, 1);
    await advance(page);
    await answer(page, 1);
    await advance(page);
    await page.locator('[data-action="next-unit"]').click();
    await expect(page.locator('.qz-prompt')).toBeVisible({ timeout: 15_000 });
    await answer(page, 1);
    await advance(page);
    await answer(page, 1);
    await advance(page);

    expect(await tiles(page)).toEqual([
      { value: '100%', label: 'Correct', detail: '4 of 4' },
      { value: '100%', label: 'First try', detail: '4 of 4' },
      { value: '4', label: 'Total attempts', detail: '' },
    ]);
    await expect(page.locator('.qz-sub')).toHaveText('Flawless run — you answered every question correctly on the first try.');
    await expect(page.locator('.qz-perfect')).toHaveText('Perfect run — nothing to review.');
  });
});

import { defineConfig, devices } from '@playwright/test';

// ── THE BROWSER SUITE, AND WHY IT IS NOT IN CI ───────────────────────────────
//
// These specs answer the questions vitest structurally cannot. The unit suites drive
// the renderer through `src/test/measuringCanvas`, a fake 2D context whose
// `measureText` is a flat 0.52em per character. That fake is the right tool for
// geometry — it makes every gap countable by hand and it runs 3,600 tests in eleven
// seconds — and it can never tell you:
//
//   • what REAL font metrics do to the wrap, and so to the fit that follows it; or
//   • what was actually PAINTED, which is the only evidence for "the mark is glued to
//     the title" or "that centred line drifted off its axis".
//
// So these read pixels out of a real canvas in a real browser.
//
// NOT IN CI, on purpose and with a cost in mind. `npm test` is the gate: it is
// hermetic, it needs no browser download, and it already runs the full render battery
// (`DRIFT_E2E_FULL=1`). Adding a ~95MB chromium fetch to every extension build to
// re-check a handful of properties would slow the merge path for a class of bug that
// only appears when someone is looking at the deck anyway. These are the check you run
// WHEN YOU HAVE CHANGED THE RENDERER — which is exactly when you should be looking at
// it — not the check that guards every commit.
//
//   npm run test:browser            all of it
//   npm run test:browser -- --ui    watch it happen
//
// The dev server is the same harness `npm run harness` serves, started and stopped by
// Playwright; nothing here is part of the extension bundle.
export default defineConfig({
  testDir: '.',
  // The suite is small and every spec is independent, so full parallelism is free.
  fullyParallel: true,
  // A pixel assertion that needs a retry is a pixel assertion that is lying. If one of
  // these is flaky the harness is wrong, not the browser.
  retries: 0,
  reporter: process.env.CI ? 'list' : [['list']],
  use: {
    baseURL: 'http://localhost:8901',
    // Only on failure: these produce nothing to look at when they pass.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // `vite`, not a build: the harness exists to give readable stack traces against
    // the real source, exactly as vite.harness.config.ts says.
    command: 'npm run harness',
    url: 'http://localhost:8901/slides.html',
    cwd: '..',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});

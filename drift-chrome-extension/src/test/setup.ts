// Global test setup — runs before every test file.
//
// WHY THIS EXISTS: the suite silently depended on the test POOL for isolation.
// The default `forks` pool hands every file a fresh jsdom, so nothing ever had
// to tidy up. Run the suite in a shared context instead — `vitest
// --pool=threads --poolOptions.threads.singleThread`, which is how it gets run
// serially to avoid worker thrashing — and every DOM node from every earlier
// file is still sitting in `document.body`.
//
// That cost a real failure: parse.integration.test.ts drops a whole rendered
// Andy PR comment into the body (`document.body.innerHTML = marked.parse(md)`)
// and never clears it, so ScanReportView.test.tsx — several files later — saw
// two "Complexity & Risk Report" headings and getByText threw "found multiple
// elements". The component was fine; the document was dirty.
//
// Two sources of leftovers, so two lines of cleanup:
//   1. cleanup()  — unmounts React trees. @testing-library/react only registers
//      this itself when Vitest runs with `globals: true`; this project keeps
//      globals off and imports describe/it/expect explicitly, so it never did.
//   2. body reset — catches everything mounted OUTSIDE testing-library: the
//      direct `document.body.innerHTML = …` parser tests, the appendChild
//      fixtures in prNavigate, and the Shadow-DOM lens the content script
//      mounts itself.
//
// Net effect: isolation is a property of the tests, not of the pool flags.
// Setup files run for EVERY test file, including the ones that opt out of jsdom
// with `// @vitest-environment node` (prDiff, wasi, scanWorker, cli/scan …).
// There is no `document` there, so both steps are guarded rather than assumed.
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => {
  if (typeof document === 'undefined') return;
  cleanup();
  document.body.innerHTML = '';
});

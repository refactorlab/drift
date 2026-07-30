import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { driftAlias } from './build/alias';

export default defineConfig({
  // The React plugin gives JSX/TSX transform so component tests can render.
  plugins: [react()],
  // Same renderer/fixture/fs aliases as the build so tests exercise the real
  // action renderer (single source of truth), not a fork.
  resolve: { alias: driftAlias },
  // Tests run as a non-store build so the remote-download path is present +
  // exercisable (see scannerDownload.test). Mirrors vite.config's define.
  define: {
    __DRIFT_STORE_BUILD__: 'false',
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // Unmounts React trees between tests. Required because `globals` is off, so
    // @testing-library never registers its own cleanup — see src/test/setup.ts.
    setupFiles: ['src/test/setup.ts'],

    // ── The pool settings are DELIBERATELY the defaults: forks, isolated. ─────
    //
    // Both of the obvious "make it faster" knobs were measured on the full suite
    // (2,600+ tests) and both are worse, so they are written down here rather
    // than rediscovered:
    //
    //   • `--pool=threads`      — 33s vs 21s. Slower, not faster.
    //   • `--isolate=false`     — 36s AND 201 failures across 38 files.
    //
    // The second one is the trap. src/test/setup.ts makes isolation a property of
    // the TESTS (it clears the DOM between files), which is what lets the suite
    // survive a shared jsdom — but `isolate: false` also shares the MODULE
    // REGISTRY, and this suite leans heavily on `vi.mock`. Every file that mocks
    // a module then races the files that import it for real. No amount of DOM
    // cleanup fixes that; the mocks are the problem.
    //
    // The real wins were never in this file. They were redundant work inside the
    // slow suites: the presentation e2e files rebuilt byte-identical decks per
    // layout and per style, when a build depends only on the document (layout and
    // style are render-time inputs). Building once per document took the suite
    // from 21s to ~11s. If it needs to get faster again, look for that shape —
    // recomputed fixtures — not for a pool flag.
  },
});

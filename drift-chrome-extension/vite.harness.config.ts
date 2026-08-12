import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { driftAlias, fsStubAlias } from './build/alias';

// Serves src/__harness for real-browser verification of the course runtime. NOT part of the
// extension: no CRX plugin, never referenced by the manifest, and `__harness` is excluded from
// the coverage inventory (src/test/coverageInventory.test.ts) for that reason.
//
//   npm run harness          → http://localhost:8901
//
// Then drive it from the console or from Playwright via the globals the page exposes:
// `__mount(videoUrl, manageFocus)`, `__mountVideo(videoUrl)`, `__update(title)`,
// `__roundTrip(videoUrl)`. See src/__harness/main.ts for why this exists and how to make the
// test video — every course bug that reached a user was invisible to jsdom.
//
// A dev server rather than a build: `build.outDir` is resolved against `root`, so a build here
// wants to write inside `src/`, and the whole point of this page is readable stack traces
// anyway. `src/__harness/public/` is served at `/`, which is where the video fixture goes.
export default defineConfig({
  root: 'src/__harness',
  // React, for `gallery.html` — the theme picker is a component, and the questions worth
  // asking about a grid of twenty-five composited swatches are all about pixels.
  plugins: [react()],
  resolve: { alias: [...driftAlias, ...fsStubAlias] },
  define: { __DRIFT_STORE_BUILD__: 'false' },
  server: { port: 8901, strictPort: true },
});

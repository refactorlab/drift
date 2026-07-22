#!/usr/bin/env node
// Build-time generator: CHANGELOG.md → src/core/changelog.generated.ts.
//
// The "What's new" panel ships its notes BUNDLED (no runtime GitHub fetch — the
// unauthenticated API is rate-limited 60/hr/IP and a client can't hold a token,
// so a runtime fetch is not bulletproof). This mirrors scripts/fetch-release-wasm.sh:
// source the truth from the repo at build time, bake it into the distributable.
//
// FAILS THE BUILD (exit 1) when the changelog isn't release-ready — most importantly
// when its top version doesn't match package.json — so we can never publish a version
// without matching notes. Run via `bun run gen:changelog` (wired into `build`).

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseChangelog, validateChangelog } from './parseChangelog.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const CHANGELOG = join(ROOT, 'CHANGELOG.md');
const PKG = join(ROOT, 'package.json');
const OUT = join(ROOT, 'src', 'core', 'changelog.generated.ts');

const md = readFileSync(CHANGELOG, 'utf8');
const pkgVersion = JSON.parse(readFileSync(PKG, 'utf8')).version;

const entries = parseChangelog(md);
const problems = validateChangelog(entries, pkgVersion);
if (problems.length) {
  console.error('✗ CHANGELOG.md is not release-ready:\n');
  for (const p of problems) console.error(`  • ${p}`);
  console.error(`\nFix ${CHANGELOG} and re-run \`bun run gen:changelog\`.`);
  process.exit(1);
}

const body = entries
  .map((e) => {
    const date = e.date ? `\n    date: ${JSON.stringify(e.date)},` : '';
    const highlights = e.highlights.map((h) => `      ${JSON.stringify(h)},`).join('\n');
    return `  {
    version: ${JSON.stringify(e.version)},${date}
    title: ${JSON.stringify(e.title)},
    highlights: [
${highlights}
    ],
  },`;
  })
  .join('\n');

const out = `// AUTO-GENERATED from CHANGELOG.md by scripts/gen-changelog.mjs — DO NOT EDIT.
// Regenerate with \`bun run gen:changelog\` (runs automatically in \`bun run build\`).
// Edit CHANGELOG.md instead; it is the single source of truth.
import type { ReleaseNote } from './changelog';

/** Release notes, newest-first, baked in at build time. */
export const GENERATED_CHANGELOG: ReleaseNote[] = [
${body}
];
`;

writeFileSync(OUT, out);
console.log(`✓ generated ${entries.length} release note(s) → src/core/changelog.generated.ts (v${pkgVersion})`);

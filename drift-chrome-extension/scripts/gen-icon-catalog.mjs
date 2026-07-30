#!/usr/bin/env node
// Build-time generator: the lucide icon INDEX → src/core/iconCatalog.generated.ts.
//
// WHY BUNDLE THE INDEX (but not the artwork).
// The icon picker has to answer "what icons exist?" the instant it opens, with no
// spinner and no network — a browser that can't list its own contents is exactly
// the "type a keyword and hope" experience this replaces. The full name list is
// ~25 KB of plain strings, so it ships. The ARTWORK (~1700 SVGs) does not: it is
// fetched in bulk on demand and cached, because bundling it would add most of a
// megabyte for icons a given deck will never use.
//
// WHY WE DON'T ASK THE SEARCH API INSTEAD.
// Iconify's /search matches icon NAMES, not concepts, and it is scoped per set:
//   /search?query=security&prefix=lucide  →  { icons: [], total: 0 }
// lucide has no icon called "security", so every synonym came back empty and the
// old resolver fell through to a generic circle. Searching a local index (see
// core/iconSearch.ts) is both better and instant — see that module's synonyms.
//
// Run manually with `bun run gen:icon-catalog`. Deliberately NOT wired into
// `build`: the output is committed, so a release never depends on a third-party
// host being up. Offline with a catalog already present is a no-op, not a failure.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'src', 'core', 'iconCatalog.generated.ts');
const SOURCE = 'https://api.iconify.design/collection?prefix=lucide';

/** Keep a soft failure soft: a committed catalog means offline is fine. */
function bail(message) {
  if (existsSync(OUT)) {
    console.warn(`[icon-catalog] ${message} — keeping the committed catalog.`);
    process.exit(0);
  }
  console.error(`[icon-catalog] ${message} — and no catalog is committed.`);
  process.exit(1);
}

let data;
try {
  const res = await fetch(SOURCE);
  if (!res.ok) bail(`${SOURCE} answered ${res.status}`);
  data = await res.json();
} catch (err) {
  bail(`could not reach ${SOURCE} (${err instanceof Error ? err.message : err})`);
}

// lucide publishes no categories, so every icon lands in `uncategorized`. Read
// both anyway: if the set ever gains categories, this keeps working instead of
// silently shipping an empty list.
const categorised = Object.values(data.categories ?? {}).flat();
const names = [...new Set([...categorised, ...(data.uncategorized ?? [])])].sort();
// `hidden` holds deprecated icons the set still serves. They resolve fine, so
// existing decks keep rendering — but they must not be offered as new choices.
const hidden = new Set(data.hidden ?? []);
const visible = names.filter((n) => !hidden.has(n));

// alias → canonical name. Two jobs: the old name a deck was saved with still
// resolves, and the picker's search can match on it ("home" finds "house").
// An alias is only useful if its PARENT survived the hidden filter — lucide has
// a few (`indent` → `indent-increase`) whose target is itself deprecated, and
// keeping those would let the picker offer a name that resolves to nothing.
const visibleSet = new Set(visible);
const aliases = Object.fromEntries(
  Object.entries(data.aliases ?? {})
    .map(([alias, info]) => [alias, typeof info === 'string' ? info : info?.parent])
    .filter(([alias, parent]) => parent && visibleSet.has(parent) && !hidden.has(alias) && !visibleSet.has(alias))
    .sort(([a], [b]) => a.localeCompare(b)),
);

if (visible.length < 500) bail(`only ${visible.length} icons came back — that response looks wrong`);

const stamp = new Date(typeof data.lastModified === 'number' ? data.lastModified * 1000 : Date.now())
  .toISOString()
  .slice(0, 10);

const lines = [
  `// AUTO-GENERATED from ${SOURCE} by scripts/gen-icon-catalog.mjs — DO NOT EDIT.`,
  '// Regenerate with `bun run gen:icon-catalog`.',
  '//',
  `// lucide ${data.total ?? visible.length} icons, set last modified ${stamp}.`,
  '// Names only — the artwork is fetched in bulk on demand (see core/slideIcons.ts).',
  '',
  '/** Every pickable lucide icon name, sorted. Deprecated ones are excluded. */',
  `export const LUCIDE_ICON_NAMES: readonly string[] = ${JSON.stringify(visible, null, 0).replace(/","/g, '",\n  "').replace(/^\["/, '[\n  "').replace(/"\]$/, '",\n]')};`,
  '',
  '/** Older/alternative name → the icon it now points at. Keeps decks saved with',
  " *  a retired name rendering, and lets search match what people actually type. */",
  `export const LUCIDE_ALIASES: Readonly<Record<string, string>> = ${JSON.stringify(aliases, null, 2)};`,
  '',
];

writeFileSync(OUT, lines.join('\n'), 'utf8');
console.log(`[icon-catalog] wrote ${visible.length} icons + ${Object.keys(aliases).length} aliases → ${OUT}`);

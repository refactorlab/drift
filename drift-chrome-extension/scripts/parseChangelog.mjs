// Pure CHANGELOG.md parser + validators — no fs, no side effects, so it is unit
// tested directly (src/core/parseChangelog.test.ts) and reused by the build-time
// generator (scripts/gen-changelog.mjs). Kept as plain ESM (not TS) so `node
// scripts/gen-changelog.mjs` runs it without a loader, and vitest imports it too.

// A release header: "## [0.1.0] - 2026-07-22", "## 0.1.0", "## [v0.2.0]", etc.
// The version MUST contain digits (so "## [Unreleased]" never matches and its
// bullets are ignored). Brackets and a leading "v" are optional; anything after a
// dash/en-dash is treated as the date.
const VERSION_HEADER = /^##\s+\[?v?(\d+\.\d+(?:\.\d+)?(?:[-.][0-9A-Za-z.-]+)?)\]?\s*(?:[-–—]\s*(.+?))?\s*$/;
const TITLE = /^###\s+(.+?)\s*$/;
const BULLET = /^[-*]\s+(.+?)\s*$/;
const ANY_H2 = /^##\s+/;

/**
 * Parse CHANGELOG.md text into release entries, in the order they appear.
 * @param {string} md
 * @returns {{version:string,date?:string,title:string,highlights:string[]}[]}
 */
export function parseChangelog(md) {
  const lines = String(md).split(/\r?\n/);
  const entries = [];
  let cur = null;

  for (const line of lines) {
    const vh = line.match(VERSION_HEADER);
    if (vh) {
      cur = { version: vh[1], date: vh[2]?.trim() || undefined, title: '', highlights: [] };
      entries.push(cur);
      continue;
    }
    // A non-version "## " header (e.g. "## [Unreleased]") closes the current
    // entry so stray bullets underneath it don't attach to the wrong release.
    if (ANY_H2.test(line)) {
      cur = null;
      continue;
    }
    if (!cur) continue; // preamble before the first release header — ignore

    const t = line.match(TITLE);
    if (t) {
      if (!cur.title) cur.title = t[1];
      continue;
    }
    const b = line.match(BULLET);
    if (b) cur.highlights.push(b[1]);
  }

  // A headline is nice-to-have; default it so a bullets-only entry still renders.
  for (const e of entries) if (!e.title) e.title = `Version ${e.version}`;
  return entries;
}

/** Numeric-segment version compare (mirrors core/changelog.ts). */
export function compareVersions(a, b) {
  const parse = (v) => String(v).split('.').map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** major.minor of a version string ("0.1.14" → "0.1"). */
export const majorMinor = (v) => String(v).split('.').slice(0, 2).join('.');

/**
 * Validate parsed entries against the shipping version. Returns two buckets:
 *
 *   - `fatal`    — the changelog is structurally broken (no entries, an entry
 *                  with no highlights, out-of-order versions, a bad date). These
 *                  are authoring bugs; a normal build hard-fails on them.
 *   - `warnings` — non-blocking drift, chiefly a top-entry version that doesn't
 *                  match package.json on major.minor. NEVER fatal: the release
 *                  falls back to shipping the latest authored notes.
 *
 * Both empty ⇒ the changelog is clean. The store/publish build additionally
 * downgrades `fatal` to warnings (see gen-changelog.mjs) so an auto-publish can
 * never be blocked by the notes — the version that ships must always advance.
 * @param {ReturnType<typeof parseChangelog>} entries
 * @param {string} pkgVersion
 * @returns {{ fatal: string[], warnings: string[] }}
 */
export function validateChangelog(entries, pkgVersion) {
  const fatal = [];
  const warnings = [];
  if (entries.length === 0) {
    fatal.push('CHANGELOG.md has no release entries (expected "## [x.y.z] - date").');
    return { fatal, warnings };
  }

  // Newest-first + strictly decreasing + unique.
  for (let i = 1; i < entries.length; i++) {
    const cmp = compareVersions(entries[i - 1].version, entries[i].version);
    if (cmp === 0) fatal.push(`Duplicate version "${entries[i].version}".`);
    else if (cmp < 0)
      fatal.push(
        `Versions must be newest-first: "${entries[i - 1].version}" precedes the newer "${entries[i].version}".`,
      );
  }

  for (const e of entries) {
    if (e.highlights.length === 0) fatal.push(`Version "${e.version}" has no "-" highlights.`);
    if (e.date && !/^\d{4}-\d{2}-\d{2}/.test(e.date))
      fatal.push(`Version "${e.version}" date "${e.date}" is not YYYY-MM-DD.`);
  }

  // Version sync — a WARNING, never fatal. The publish workflow stamps the PATCH
  // from the monotonic GitHub run number (version = <major>.<minor>.<run_number>)
  // so every push ships a unique, ever-increasing version the Web Store accepts;
  // that patch is a build counter, never authored into the changelog. So we
  // compare only major.minor (a patch-only diff is the normal case and stays
  // silent). If even major.minor drifts, we DON'T block the release — we ship the
  // latest authored notes and flag it, because a broken auto-publish (users stop
  // getting updates) is far worse than slightly stale "What's new" copy.
  if (majorMinor(entries[0].version) !== majorMinor(pkgVersion)) {
    warnings.push(
      `Top CHANGELOG version "${entries[0].version}" does not match package.json "${pkgVersion}" on major.minor. ` +
        `Shipping the latest authored notes ("${entries[0].version}") anyway — ` +
        `add a "## [${majorMinor(pkgVersion)}.0] - <date>" entry to sync them.`,
    );
  }

  return { fatal, warnings };
}

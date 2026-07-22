// Types for the plain-ESM parser (parseChangelog.mjs) so TS callers — the vitest
// suite and any tooling — get full checking without compiling the script itself.

export interface ChangelogEntry {
  version: string;
  date?: string;
  title: string;
  highlights: string[];
}

/** Parse CHANGELOG.md text into release entries, in document order (newest-first). */
export function parseChangelog(md: string): ChangelogEntry[];

/** Numeric-segment version comparator (<0, 0, >0). */
export function compareVersions(a: string, b: string): number;

/** Return human-readable release-readiness problems; empty means OK. */
export function validateChangelog(entries: ChangelogEntry[], pkgVersion: string): string[];

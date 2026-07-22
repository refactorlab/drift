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

/** major.minor of a version string ("0.1.14" → "0.1"). */
export function majorMinor(v: string): string;

/**
 * Release-readiness check. `fatal` = structural authoring bugs (empty for a
 * clean changelog; a normal build hard-fails on any). `warnings` = non-blocking
 * drift (chiefly a top-entry version that mismatches package.json on major.minor).
 */
export function validateChangelog(
  entries: ChangelogEntry[],
  pkgVersion: string,
): { fatal: string[]; warnings: string[] };

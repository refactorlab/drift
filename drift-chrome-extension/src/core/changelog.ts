// Release notes for the "What's new" panel.
//
// SOURCE OF TRUTH: CHANGELOG.md (repo root). At build time, scripts/gen-changelog.mjs
// parses it into changelog.generated.ts, which we re-export below. This mirrors how
// scripts/fetch-release-wasm.sh sources the WASM from GitHub AT BUILD TIME and bakes
// it into the distributable — the notes ship BUNDLED, so the panel works offline and
// can never be broken by GitHub being down or rate-limited (the unauthenticated API
// caps at 60/hr/IP and a client extension can't ship a token, so a runtime fetch is
// not bulletproof). The build fails if CHANGELOG.md's top version ≠ package.json, so
// a release can never ship without matching notes.
//
// TO RELEASE: bump `version` in package.json (the manifest reads it) and add a
// matching top entry in CHANGELOG.md. `notesSince()` then shows a user every release
// newer than the one they were on, so someone who skipped versions sees the whole gap.

import { GENERATED_CHANGELOG } from './changelog.generated';

export interface ReleaseNote {
  /** Semantic version, matching package.json / the manifest (e.g. "0.2.0"). */
  version: string;
  /** ISO date the version was published, for display. Optional. */
  date?: string;
  /** One-line headline for the release. */
  title: string;
  /** User-facing highlights — what changed, in plain language. */
  highlights: string[];
}

/** Release notes, NEWEST FIRST — generated from CHANGELOG.md at build time. */
export const CHANGELOG: ReleaseNote[] = GENERATED_CHANGELOG;

/** The version currently installed, read from the MV3 manifest. */
export function currentVersion(): string {
  return chrome.runtime.getManifest().version;
}

/**
 * Compare two dotted numeric versions. Returns a value <0, 0, or >0 — usable as an
 * Array.sort comparator. Missing segments count as 0 ("1.2" === "1.2.0"). Ignores
 * anything after the numeric core (a "-beta" suffix won't crash it).
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.split('.').map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Release notes strictly newer than `previousVersion` and no newer than `upTo`
 * (the running build), newest first — i.e. everything the user gained by updating.
 *
 * When `previousVersion` is undefined (a fresh install, or an update from a build
 * that predates the update-tracking), fall back to just the current release so the
 * panel always has something meaningful to show rather than the entire history.
 */
export function notesSince(
  previousVersion: string | undefined,
  upTo: string = currentVersion(),
): ReleaseNote[] {
  const shipped = CHANGELOG.filter((r) => compareVersions(r.version, upTo) <= 0);
  if (!previousVersion) {
    const cur = shipped.find((r) => r.version === upTo) ?? shipped[0];
    return cur ? [cur] : [];
  }
  return shipped.filter((r) => compareVersions(r.version, previousVersion) > 0);
}

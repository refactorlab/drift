import { describe, expect, it } from 'vitest';
// The build-time parser is plain ESM so `node` and vitest can both load it.
import { parseChangelog, validateChangelog } from '../../scripts/parseChangelog.mjs';

const SAMPLE = `# Changelog

Intro text that must be ignored.

## [Unreleased]
- this bullet belongs to no release and must be dropped

## [0.2.0] - 2026-08-01
### Second release
- Feature two-a
- Feature two-b

## [0.1.0] - 2026-07-22
### First release
- Feature one-a
`;

describe('parseChangelog', () => {
  it('extracts version, date, title and highlights newest-first', () => {
    const e = parseChangelog(SAMPLE);
    expect(e.map((x) => x.version)).toEqual(['0.2.0', '0.1.0']);
    expect(e[0]).toEqual({
      version: '0.2.0',
      date: '2026-08-01',
      title: 'Second release',
      highlights: ['Feature two-a', 'Feature two-b'],
    });
  });

  it('ignores preamble and the Unreleased section (no numeric version)', () => {
    const e = parseChangelog(SAMPLE);
    expect(e).toHaveLength(2);
    expect(e.flatMap((x) => x.highlights)).not.toContain('this bullet belongs to no release and must be dropped');
  });

  it('accepts bracket-less and v-prefixed headers', () => {
    const e = parseChangelog('## v1.4 - 2026-01-01\n- a\n## 1.3\n- b\n');
    expect(e.map((x) => x.version)).toEqual(['1.4', '1.3']);
    expect(e[1].date).toBeUndefined();
  });

  it('defaults a missing headline so a bullets-only entry still renders', () => {
    const e = parseChangelog('## [0.1.0] - 2026-07-22\n- only a bullet\n');
    expect(e[0].title).toBe('Version 0.1.0');
  });
});

describe('validateChangelog (the build guard)', () => {
  const ok = parseChangelog(SAMPLE);

  it('passes when the top version matches package.json', () => {
    expect(validateChangelog(ok, '0.2.0')).toEqual([]);
  });

  it('fails when the top version does not match the shipping version', () => {
    const problems = validateChangelog(ok, '0.3.0');
    expect(problems.join(' ')).toMatch(/must equal package\.json version "0\.3\.0"/);
  });

  it('fails on out-of-order (not newest-first) versions', () => {
    const bad = parseChangelog('## [0.1.0]\n- a\n## [0.2.0]\n- b\n');
    expect(validateChangelog(bad, '0.1.0').join(' ')).toMatch(/newest-first/);
  });

  it('fails on a release with no highlights', () => {
    const bad = parseChangelog('## [0.1.0] - 2026-07-22\n### Title only\n');
    expect(validateChangelog(bad, '0.1.0').join(' ')).toMatch(/no "-" highlights/);
  });

  it('fails on an empty changelog', () => {
    expect(validateChangelog(parseChangelog('# Changelog\n'), '0.1.0').join(' ')).toMatch(/no release entries/);
  });
});

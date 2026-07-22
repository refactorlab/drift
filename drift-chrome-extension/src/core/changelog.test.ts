import { describe, expect, it } from 'vitest';
import { CHANGELOG, compareVersions, notesSince } from './changelog';

describe('compareVersions', () => {
  it('orders by numeric segment, not lexically', () => {
    expect(compareVersions('0.9.0', '0.10.0')).toBeLessThan(0); // 9 < 10, not "9" > "1"
    expect(compareVersions('1.2.0', '1.2.0')).toBe(0);
    expect(compareVersions('2.0.0', '1.9.9')).toBeGreaterThan(0);
  });

  it('treats missing trailing segments as zero', () => {
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(compareVersions('1.2', '1.2.1')).toBeLessThan(0);
  });

  it('ignores non-numeric suffixes without throwing', () => {
    expect(compareVersions('1.0.0-beta', '1.0.0')).toBe(0);
  });
});

describe('CHANGELOG data integrity', () => {
  it('is ordered newest-first', () => {
    for (let i = 1; i < CHANGELOG.length; i++) {
      expect(compareVersions(CHANGELOG[i - 1].version, CHANGELOG[i].version)).toBeGreaterThan(0);
    }
  });

  it('every release has a title and at least one highlight', () => {
    for (const r of CHANGELOG) {
      expect(r.title.length).toBeGreaterThan(0);
      expect(r.highlights.length).toBeGreaterThan(0);
    }
  });
});

describe('notesSince', () => {
  const latest = CHANGELOG[0].version;

  it('returns only releases newer than the previous version', () => {
    const notes = notesSince('0.0.1', latest);
    expect(notes.every((n) => compareVersions(n.version, '0.0.1') > 0)).toBe(true);
    expect(notes.map((n) => n.version)).toContain(latest);
  });

  it('returns nothing when the previous version is already current', () => {
    expect(notesSince(latest, latest)).toEqual([]);
  });

  it('falls back to the current release when the previous version is unknown', () => {
    const notes = notesSince(undefined, latest);
    expect(notes).toHaveLength(1);
    expect(notes[0].version).toBe(latest);
  });

  it('never shows notes for unreleased (future) versions', () => {
    // upTo caps the window at the running build.
    expect(notesSince('0.0.1', '0.0.5')).toEqual([]);
  });
});

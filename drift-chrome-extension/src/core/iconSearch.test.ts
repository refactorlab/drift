import { describe, it, expect } from 'vitest';
import {
  ICON_CONCEPTS,
  searchIcons,
  suggestIcons,
  isIconName,
  canonicalIconName,
  allIcons,
} from './iconSearch';
import { LUCIDE_ICON_NAMES, LUCIDE_ALIASES } from './iconCatalog.generated';

describe('icon catalogue', () => {
  it('ships the whole lucide set, not a sample', () => {
    expect(LUCIDE_ICON_NAMES.length).toBeGreaterThan(1500);
    expect(allIcons()).toBe(LUCIDE_ICON_NAMES);
  });

  it('resolves a retired name through its alias', () => {
    // lucide renamed these; decks saved with the old name must still draw.
    expect(canonicalIconName('alert-triangle')).toBe('triangle-alert');
    expect(canonicalIconName('shield')).toBe('shield');
    expect(isIconName('alert-triangle')).toBe(true);
    expect(isIconName('definitely-not-an-icon')).toBe(false);
  });
});

describe('ICON_CONCEPTS', () => {
  // The guard that keeps the synonym table from rotting: a concept pointing at
  // artwork that doesn't exist is exactly the silent dead end (→ generic circle)
  // this whole feature removes, and it would be invisible without this test.
  it('only points at icons that exist', () => {
    const dead: string[] = [];
    for (const [concept, names] of Object.entries(ICON_CONCEPTS)) {
      for (const name of names) if (!isIconName(name)) dead.push(`${concept} → ${name}`);
    }
    expect(dead).toEqual([]);
  });

  it('never lists the same icon twice for one concept', () => {
    for (const [concept, names] of Object.entries(ICON_CONCEPTS)) {
      expect(new Set(names).size, concept).toBe(names.length);
    }
  });
});

describe('searchIcons', () => {
  it('answers the concepts the remote search returned nothing for', () => {
    // These are the real, verified failures of /search?prefix=lucide — each one
    // came back { icons: [], total: 0 } and fell through to a generic circle.
    expect(searchIcons('security')[0]).toBe('shield');
    expect(searchIcons('encryption')).toContain('lock');
    expect(searchIcons('performance')[0]).toBe('gauge');
  });

  it('puts an exact icon name first', () => {
    expect(searchIcons('lock')[0]).toBe('lock');
    expect(searchIcons('database')[0]).toBe('database');
  });

  it('ranks prefix matches above buried substrings', () => {
    const hits = searchIcons('chart');
    expect(hits[0].startsWith('chart')).toBe(true);
    expect(hits.indexOf('chart-line')).toBeLessThan(hits.indexOf('file-chart-line'));
  });

  it('treats a multi-word query as a filter, not a union', () => {
    for (const name of searchIcons('arrow up')) expect(name).toMatch(/arrow/);
    expect(searchIcons('arrow up')).toContain('arrow-up');
  });

  it('finds artwork through an alias', () => {
    expect(searchIcons('home')).toContain('house');
  });

  it('returns canonical names only, with no duplicates', () => {
    const hits = searchIcons('circle');
    expect(new Set(hits).size).toBe(hits.length);
    for (const name of hits) expect(LUCIDE_ICON_NAMES).toContain(name);
  });

  it('is empty for a blank query and for nonsense', () => {
    expect(searchIcons('   ')).toEqual([]);
    expect(searchIcons('zzzqqq')).toEqual([]);
  });

  it('honours the limit', () => {
    expect(searchIcons('a', 12)).toHaveLength(12);
  });
});

describe('suggestIcons', () => {
  it('reads a slide and proposes icons for what it is about', () => {
    const hits = suggestIcons('Pillar 2: Sales Excellence. Upsell ethically. Build customer loyalty.');
    expect(hits).toContain('heart-handshake'); // loyalty
    expect(hits.some((n) => n === 'dollar-sign' || n === 'shopping-cart')).toBe(true); // sales
  });

  it('weights the words that come first', () => {
    // Title-first is how the caller feeds it, so the title has to win ties.
    const hits = suggestIcons('Security review. We also touched on pricing.');
    expect(hits.indexOf('shield')).toBeLessThan(hits.indexOf('tag'));
  });

  it('ignores prose that names no icon', () => {
    expect(suggestIcons('and then we were also going to have their very own')).toEqual([]);
  });

  it('never proposes something unrenderable', () => {
    const hits = suggestIcons('deployment pipeline reliability latency analytics onboarding');
    expect(hits.length).toBeGreaterThan(3);
    for (const name of hits) expect(isIconName(name)).toBe(true);
  });
});

describe('alias table', () => {
  it('maps every alias onto a real icon', () => {
    for (const [alias, parent] of Object.entries(LUCIDE_ALIASES)) {
      expect(LUCIDE_ICON_NAMES.includes(parent), `${alias} → ${parent}`).toBe(true);
    }
  });
});

import { describe, it, expect } from 'vitest';
import {
  clearIconAt,
  effectiveIconAt,
  iconSlotCount,
  inheritsLead,
  setIconAt,
  usedIcons,
} from './slideIconSlots';

describe('icon slots', () => {
  it('gives a slide one slot per point, plus the lead', () => {
    expect(iconSlotCount(0)).toBe(1);
    expect(iconSlotCount(5)).toBe(6);
  });

  it('reads a slot the way the renderer does — an unset point shows the lead', () => {
    // slideRender: `iconKeywords[i + 1] ?? iconKeywords[0]`.
    const kws = ['shield', 'database'];
    expect(effectiveIconAt(kws, 0)).toBe('shield');
    expect(effectiveIconAt(kws, 1)).toBe('database');
    expect(effectiveIconAt(kws, 2)).toBe('shield');
    expect(effectiveIconAt(kws, 5)).toBe('shield');
  });

  it('treats an EMPTY entry as "draw nothing", not as "inherit"', () => {
    // drawIcon returns early on a falsy keyword — that is a real choice, and it
    // has to survive a round-trip through the editor.
    expect(effectiveIconAt(['shield', ''], 1)).toBe('');
    expect(inheritsLead(['shield', ''], 1)).toBe(false);
    expect(inheritsLead(['shield'], 1)).toBe(true);
  });

  it('never claims the lead inherits from itself', () => {
    expect(effectiveIconAt([], 0)).toBe('');
    expect(inheritsLead(['shield'], 0)).toBe(false);
  });
});

describe('setIconAt', () => {
  it('sets the slot asked for', () => {
    expect(setIconAt(['shield'], 0, 'lock')).toEqual(['lock']);
    expect(setIconAt(['shield', 'database'], 1, 'clock')).toEqual(['shield', 'clock']);
  });

  it('fills a gap with what that gap ALREADY DRAWS', () => {
    // The rule that keeps direct manipulation honest: setting point 4's icon on a
    // slide whose points 2 and 3 inherit the lead must not blank points 2 and 3.
    expect(setIconAt(['shield'], 4, 'clock')).toEqual(['shield', 'shield', 'shield', 'shield', 'clock']);
  });

  it('leaves the rendering identical for every slot it did not touch', () => {
    const before = ['shield', 'database'];
    const after = setIconAt(before, 4, 'clock');
    for (let slot = 0; slot < 4; slot++) expect(effectiveIconAt(after, slot)).toBe(effectiveIconAt(before, slot));
  });

  it('never mutates the array it was given', () => {
    const before = ['shield'];
    setIconAt(before, 3, 'lock');
    expect(before).toEqual(['shield']);
  });

  it('trims what it stores', () => {
    expect(setIconAt([], 0, '  lock  ')).toEqual(['lock']);
  });

  it('clears a slot to "draw nothing" without disturbing the rest', () => {
    const cleared = clearIconAt(['shield', 'database', 'clock'], 1);
    expect(cleared).toEqual(['shield', '', 'clock']);
    expect(effectiveIconAt(cleared, 1)).toBe('');
    expect(effectiveIconAt(cleared, 2)).toBe('clock');
  });
});

describe('usedIcons', () => {
  it('lists every icon the slide will draw, deduped', () => {
    expect(usedIcons(['shield', 'database'], 3).sort()).toEqual(['database', 'shield']);
  });

  it('skips the slots set to draw nothing', () => {
    expect(usedIcons(['shield', '', ''], 2)).toEqual(['shield']);
  });

  it('is empty for a slide with no icons at all', () => {
    expect(usedIcons([], 3)).toEqual([]);
  });
});

import { describe, it, expect } from 'vitest';
import {
  planRebuild,
  matchSections,
  similarity,
  describePlan,
  spreadNewLayouts,
  MATCH_FLOOR,
  type PriorSection,
} from './rebuildPlan';
import type { SlideLayout } from './presentation';

const sec = (text: string): PriorSection & { text: string } => ({ text });

/** Four sections, distinct enough that no two fuzzy-match each other. */
const A = 'Scope of the audit covers retail storage and transport logs.';
const B = 'Security controls include badge access, cameras and nightly reconciliation.';
const C = 'Reporting cadence is weekly for inventory and monthly for compliance.';
const D = 'Training requires every new hire to finish the handbook in week one.';

describe('similarity', () => {
  it('is 1 for identical text and 0 for disjoint text', () => {
    expect(similarity(A, A)).toBe(1);
    expect(similarity('alpha beta gamma', 'delta epsilon zeta')).toBe(0);
  });

  it('stays high when a sentence is edited and low when the material is replaced', () => {
    const edited = 'Scope of the audit covers retail storage, transport logs and returns.';
    expect(similarity(A, edited)).toBeGreaterThan(MATCH_FLOOR);
    expect(similarity(A, D)).toBeLessThan(MATCH_FLOOR);
  });

  it('is symmetric', () => {
    expect(similarity(A, B)).toBeCloseTo(similarity(B, A), 10);
  });
});

describe('matchSections', () => {
  it('matches byte-identical sections in place', () => {
    const m = matchSections([sec(A), sec(B)], [sec(A), sec(B)]);
    expect(m.map((x) => x.from)).toEqual([0, 1]);
    expect(m.every((x) => x.score === 1)).toBe(true);
  });

  it('follows a section that MOVED, so a reorder costs nothing', () => {
    const m = matchSections([sec(A), sec(B), sec(C)], [sec(C), sec(A), sec(B)]);
    expect(m.map((x) => x.from)).toEqual([2, 0, 1]);
  });

  it('does not cascade when a section is INSERTED', () => {
    // The new section lands at index 1; matching in order would pair it with the
    // prior section at index 1 and shift every match after it.
    const m = matchSections([sec(A), sec(B), sec(C)], [sec(A), sec(D), sec(B), sec(C)]);
    expect(m.map((x) => x.from)).toEqual([0, -1, 1, 2]);
  });

  it('fuzzy-matches an edited section and leaves an unrelated one unmatched', () => {
    const edited = `${A} One extra clause was added by legal.`;
    const m = matchSections([sec(A), sec(B)], [sec(edited), sec('Entirely different subject: fleet maintenance.')]);
    expect(m[0].from).toBe(0);
    expect(m[0].score).toBeGreaterThan(MATCH_FLOOR);
    expect(m[0].score).toBeLessThan(1);
    expect(m[1].from).toBe(-1);
  });

  it('never claims the same prior section twice', () => {
    const m = matchSections([sec(A)], [sec(A), sec(A)]);
    const used = m.map((x) => x.from).filter((f) => f >= 0);
    expect(new Set(used).size).toBe(used.length);
  });
});

describe('planRebuild — the default "only my changes" policy', () => {
  it('is a no-op for an unchanged document', () => {
    const plan = planRebuild([sec(A), sec(B)], [sec(A), sec(B)]);
    expect(plan.noop).toBe(true);
    expect(plan.counts).toMatchObject({ reused: 2, rewritten: 0, resynthesized: 0, added: 0, removed: 0 });
    expect(describePlan(plan)).toMatch(/nothing has changed/i);
  });

  it('re-voices ONE edited section and re-writes nothing', () => {
    const edited = `${B} Cameras are now checked twice a shift.`;
    const plan = planRebuild([sec(A), sec(B), sec(C)], [sec(A), sec(edited), sec(C)]);
    expect(plan.counts).toMatchObject({ total: 3, reused: 3, rewritten: 0, resynthesized: 1, added: 0 });
    expect(plan.entries.map((e) => e.reason)).toEqual(['unchanged', 'text-edited', 'unchanged']);
    expect(plan.entries[1]).toMatchObject({ from: 1, textChanged: true, rewrite: false, resynth: true });
    expect(plan.noop).toBe(false);
  });

  it('writes a brand-new section and keeps the rest', () => {
    const plan = planRebuild([sec(A), sec(B)], [sec(A), sec(D), sec(B)]);
    expect(plan.entries.map((e) => e.reason)).toEqual(['unchanged', 'new', 'moved']);
    expect(plan.counts).toMatchObject({ rewritten: 1, added: 1, resynthesized: 1, removed: 0, moved: 1 });
    // The moved section keeps its audio: identical text, new position.
    expect(plan.entries[2]).toMatchObject({ from: 1, resynth: false, rewrite: false });
  });

  it('reports removed sections', () => {
    const plan = planRebuild([sec(A), sec(B), sec(C)], [sec(A), sec(C)]);
    expect(plan.dropped).toEqual([1]);
    expect(plan.counts.removed).toBe(1);
  });

  it('marks EVERY section for synthesis when the retained PCM is gone', () => {
    const plan = planRebuild([sec(A), sec(B)], [sec(A), sec(B)], { audioReusable: false });
    expect(plan.counts).toMatchObject({ reused: 2, rewritten: 0, resynthesized: 2 });
    expect(plan.noop).toBe(false);
    expect(describePlan(plan)).toMatch(/cached voice data was released/);
  });

  it('re-records every section when the VOICE settings changed, without blaming an eviction', () => {
    const plan = planRebuild([sec(A), sec(B)], [sec(A), sec(B)], { renarrate: true });
    expect(plan.audioReusable).toBe(true);
    expect(plan.counts).toMatchObject({ reused: 2, rewritten: 0, resynthesized: 2 });
    expect(describePlan(plan)).not.toMatch(/released/);
    expect(plan.noop).toBe(false);
  });
});

describe('planRebuild — the other policies', () => {
  it("'redraw' re-writes edited sections too", () => {
    const edited = `${B} Cameras are now checked twice a shift.`;
    const plan = planRebuild([sec(A), sec(B)], [sec(A), sec(edited)], { policy: 'redraw' });
    expect(plan.entries.map((e) => e.reason)).toEqual(['unchanged', 'redrawn']);
    expect(plan.counts).toMatchObject({ rewritten: 1, reused: 1, resynthesized: 1 });
  });

  it("'redraw' still preserves a slide the user hand-edited", () => {
    const edited = `${B} Cameras are now checked twice a shift.`;
    const plan = planRebuild([sec(A), sec(B)], [sec(A), sec(edited)], {
      policy: 'redraw',
      locked: new Set([1]), // prior index 1 — the slide carrying the edit
    });
    expect(plan.entries[1]).toMatchObject({ rewrite: false, reason: 'kept-locked', resynth: true });
  });

  it("'full' re-authors everything and ignores locks", () => {
    const plan = planRebuild([sec(A), sec(B)], [sec(A), sec(B)], { policy: 'full', locked: new Set([0, 1]) });
    expect(plan.counts).toMatchObject({ rewritten: 2, reused: 0 });
    expect(plan.entries.every((e) => e.reason === 'rebuilt')).toBe(true);
    // Text is unchanged, so even a full rebuild reuses the recordings.
    expect(plan.counts.resynthesized).toBe(0);
  });
});

describe('planRebuild — shape guarantees', () => {
  it('always returns exactly one ordered entry per new section', () => {
    const plan = planRebuild([sec(A)], [sec(B), sec(C), sec(D)]);
    expect(plan.entries.map((e) => e.index)).toEqual([0, 1, 2]);
  });

  it('handles both empty sides', () => {
    expect(planRebuild([], [sec(A)]).counts).toMatchObject({ added: 1, rewritten: 1 });
    expect(planRebuild([sec(A)], []).counts).toMatchObject({ total: 0, removed: 1 });
  });

  it('treats whitespace as a change, because the audio partition is byte-exact', () => {
    const plan = planRebuild([sec(A)], [sec(`${A} `)]);
    expect(plan.entries[0]).toMatchObject({ from: 0, textChanged: true, resynth: true, rewrite: false });
  });
});

describe('spreadNewLayouts', () => {
  it('leaves kept slides exactly as they were', () => {
    const layouts: SlideLayout[] = ['feature-grid', 'feature-grid', 'feature-grid'];
    const out = spreadNewLayouts(layouts, new Set([2]));
    expect(out[0]).toBe('feature-grid');
    expect(out[1]).toBe('feature-grid'); // kept, even though it repeats
    expect(out[2]).not.toBe('feature-grid'); // written — spread away from the run
  });

  it('is a no-op when nothing was rewritten', () => {
    const layouts: SlideLayout[] = ['quote', 'quote', 'quote', 'quote'];
    expect(spreadNewLayouts(layouts, new Set())).toEqual(layouts);
  });
});

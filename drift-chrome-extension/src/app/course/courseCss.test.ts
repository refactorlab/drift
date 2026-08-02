// The Training Course studio's CSS lives in the same stylesheet as the presentation
// studio's, so a shared class name is a shared LOOK — silently, and usually wrongly.
//
// THE BUG THAT EARNED THIS TEST: the course preview was written with `pv-preview-*`
// classes. The Design Studio already had a `.pv-preview-stage` (its logo-placement
// thumbnail) pinned at `width: 280px`, so the course preview rendered at 280px inside
// a 1000px panel — a third of the space, with no error anywhere. Reviewing the diff
// could not catch it: both blocks were individually correct.
//
// So the invariant is mechanical: a class DEFINED in the course block may not be
// defined anywhere else in the file. Reusing a shared class from the component (as the
// course tool does with `pg-*`, `pv-step`, `pv-note`, `btn`, …) is fine and expected —
// what is forbidden is DEFINING one twice, in two places, for two purposes.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const CSS = readFileSync(join(process.cwd(), 'src/app/app.css'), 'utf8');
const MARKER = 'TRAINING COURSE (the quiz studio)';

/** The course block, starting after the banner comment the marker sits inside.
 *  Slicing AT the marker would start mid-comment, leaving its tail with no opening
 *  `/*` to strip — and the scanner would read the prose as selectors. */
function courseBlock(): string {
  const at = CSS.indexOf(MARKER);
  const commentEnd = CSS.indexOf('*/', at);
  return CSS.slice(commentEnd + 2);
}

/**
 * The BASE class each rule targets.
 *
 * Not every class token in the selector — that over-reports badly and would make this
 * test noise rather than a guard:
 *
 *  • `.cq-chip.ok` targets `cq-chip`; `ok` is a modifier that only ever exists on a
 *    namespaced parent, and half the file legitimately uses `.ok` / `.err` / `.current`
 *    that way.
 *  • `.pg .cq-unit` targets `cq-unit`; `pg` is the ancestor the whole panel lives under
 *    and is SUPPOSED to be shared.
 *
 * So: take the last compound of each comma-separated selector (the element the rule
 * actually styles) and read its first class. That is the name being defined, and the
 * one a collision would silently hijack — which is exactly what happened to
 * `.pv-preview-stage`.
 */
function definedClasses(slice: string): Set<string> {
  const names = new Set<string>();
  // Comments mention class names in prose (including this file's own explanation of
  // the bug), and a scan that reads them reports its own documentation as a collision.
  const code = slice.replace(/\/\*[\s\S]*?\*\//g, '');

  for (const match of code.matchAll(/(^|\}|;)([^{}@;]+)\{/g)) {
    for (const selector of match[2].split(',')) {
      const compounds = selector.trim().split(/\s*[>+~]\s*|\s+/).filter(Boolean);
      const target = compounds[compounds.length - 1];
      const base = target?.match(/^\.([a-zA-Z][\w-]*)/)?.[1] ?? target?.match(/\.([a-zA-Z][\w-]*)/)?.[1];
      if (base) names.add(base);
    }
  }
  return names;
}

/** Classes the course tool deliberately REUSES from the shared design system. It
 *  consumes them; it does not define them. */
const SHARED = new Set(['pg', 'pv-note', 'pv-input', 'pv-step', 'pv-step-title', 'pv-step-hint', 'pv-disclosure', 'pv-check', 'btn', 'iconbtn', 'model-select', 'pg-seg', 'pg-textarea', 'pg-ctl']);

describe('the course studio owns its class names', () => {
  it('has its own marked block in app.css', () => {
    expect(CSS).toContain(MARKER);
  });

  it('defines no class that is also defined elsewhere in the stylesheet', () => {
    const before = CSS.slice(0, CSS.indexOf(MARKER));
    const mine = definedClasses(courseBlock());
    const theirs = definedClasses(before);
    const collisions = [...mine].filter((cls) => theirs.has(cls) && !SHARED.has(cls)).sort();

    expect(
      collisions,
      `These classes are defined BOTH in the course block and earlier in app.css, so one silently ` +
        `restyles the other:\n  ${collisions.join('\n  ')}\n` +
        `Rename the course-side ones into the cq-/qz- namespaces.`,
    ).toEqual([]);
  });

  it('anchors every rule to a cq-/qz- class, so none of it can apply anywhere else', () => {
    // The stronger and simpler invariant than "every class is prefixed": a rule may use
    // a bare modifier (`li.blocker`, `.cq-chip.ok`) as long as the SELECTOR is anchored
    // to the course namespace. That is what makes it impossible for these rules to
    // reach the presentation studio, whatever they are called.
    const code = courseBlock().replace(/\/\*[\s\S]*?\*\//g, '');
    const unanchored: string[] = [];
    for (const match of code.matchAll(/(^|\}|;)([^{}@;]+)\{/g)) {
      for (const selector of match[2].split(',')) {
        const s = selector.trim();
        if (!s || s.startsWith('@') || /^(from|to|\d+%)$/.test(s)) continue;
        if (!/\.(cq|qz)-/.test(s)) unanchored.push(s);
      }
    }
    expect(unanchored, `These course rules are not anchored to a cq-/qz- class:\n  ${unanchored.join('\n  ')}`).toEqual([]);
  });

  it('declares the preview stage’s width explicitly', () => {
    // Not left to inheritance — that is precisely how it ended up at 280px.
    const stage = CSS.slice(CSS.indexOf('.pg .cq-preview-stage'));
    expect(stage.slice(0, stage.indexOf('}'))).toContain('width: 100%');
  });
});

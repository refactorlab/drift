// The costs jsdom cannot see.
//
// The typing stall in the question editor survived two rounds of JS optimisation, and a
// probe of the real React path showed why: 10 keystrokes cost 1.3 ms of JavaScript, zero
// new DOM nodes and zero forced style reads. The JS was already fast. The expense was in
// the browser's layout and compositing — which a jsdom test measures as exactly zero,
// because jsdom does not lay out or composite anything.
//
// So the two culprits could not be caught by a behavioural test, and they were:
//
//  1. `backdrop-filter` on a `position: fixed; inset: 0` modal scrim. Every paint inside
//     the modal makes the compositor re-render a VIEWPORT-SIZED blur. One character typed
//     into a question paid for a full-screen GPU pass.
//  2. An auto-growing textarea implemented in JS: set `height: auto`, read `scrollHeight`,
//     call `getComputedStyle`, write a height. Two forced synchronous layouts per
//     keystroke — and, with nothing containing them, layouts of the whole modal.
//
// Neither is a bug in any single line. Both are properties of the stylesheet, so the guard
// belongs here: assertions ABOUT THE CSS, in the one place a reviewer would not otherwise
// think to look.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const CSS = readFileSync(join(process.cwd(), 'src/app/app.css'), 'utf8');

/**
 * The DECLARATIONS of one rule, comments removed.
 *
 * Stripping comments is not tidiness: the rules here are documented with the very words
 * being asserted against ("no backdrop-filter", and then a paragraph explaining why), so a
 * scan that reads prose fails on its own explanation. The earlier namespace test learned
 * the same thing the same way.
 */
function ruleBody(selector: string): string {
  const at = CSS.indexOf(selector);
  if (at < 0) throw new Error(`no rule for ${selector}`);
  const open = CSS.indexOf('{', at);
  const close = CSS.indexOf('}', open);
  return CSS.slice(open + 1, close).replace(/\/\*[\s\S]*?\*\//g, '');
}

describe('the modal scrim does not blur the viewport', () => {
  it('has no backdrop-filter', () => {
    // A full-viewport blur re-composites on every paint inside the modal, which is every
    // keystroke. Behind a 62% black scrim it is nearly invisible, so it cost a frame and
    // bought nothing.
    const body = ruleBody('.pg .cq-modal {');
    expect(body).not.toContain('backdrop-filter');
  });

  it('still darkens enough to read as a modal', () => {
    // The blur was carrying some of the depth; the scrim has to carry it instead.
    const body = ruleBody('.pg .cq-modal {');
    const pct = Number(/#000 (\d+)%/.exec(body)?.[1] ?? 0);
    expect(pct).toBeGreaterThanOrEqual(60);
  });

  it('is fixed and full-bleed, which is exactly why the blur was expensive', () => {
    const body = ruleBody('.pg .cq-modal {');
    expect(body).toContain('position: fixed');
    expect(body).toContain('inset: 0');
  });
});

describe('the reflow is contained', () => {
  it('the modal body contains layout and paint', () => {
    // Without this, one textarea measuring itself relayouts the modal and the studio
    // behind it.
    expect(ruleBody('.pg .cq-modal-body {')).toContain('contain: layout paint');
  });

  it('the question editor panel contains layout', () => {
    expect(ruleBody('.pg .cq-qe-panel {')).toContain('contain: layout');
  });

  it('the preview stage contains layout and paint', () => {
    // The preview rebuilds ~40 nodes when it redraws; containment stops that dirtying
    // anything around it.
    expect(ruleBody('.pg .cq-preview-stage {')).toContain('contain: layout paint');
  });
});

describe('no frosted glass inside a preview', () => {
  it('turns the runtime panel’s backdrop-filter off in the studio', () => {
    // Kept for the EXPORTED course, where it is part of the look and paints once. In a
    // studio preview it sits on an opaque surface, so it is invisible and costs a
    // compositing pass on every redraw.
    const rule = CSS.slice(CSS.indexOf('.pg .cq-preview .qz-panel'));
    const body = rule.slice(rule.indexOf('{') + 1, rule.indexOf('}'));
    expect(body).toContain('backdrop-filter: none');
  });
});

describe('text fields grow in CSS, not in JavaScript', () => {
  it('uses field-sizing rather than a measured height', () => {
    // `field-sizing: content` is the whole point: no scrollHeight read, no
    // getComputedStyle, no forced layout, on the most typed-into field in the tool.
    expect(ruleBody('.pg .cq-grow {')).toContain('field-sizing: content');
  });

  it('bounds the growth, so a pasted essay cannot swallow the editor', () => {
    const body = ruleBody('.pg .cq-grow {');
    expect(body).toContain('max-height');
    expect(body).toContain('min-height');
  });

  it('degrades to a fixed height rather than breaking where field-sizing is missing', () => {
    // `rows` on the element plus min-height here means an older engine gets a normal
    // textarea that scrolls — a lost nicety, not a broken control.
    expect(ruleBody('.pg .cq-grow {')).toMatch(/min-height:\s*[\d.]+em/);
  });
});

describe('the editor does not use the JS-measuring textarea', () => {
  it('QuestionEditor has no AutoTextarea import', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/course/QuestionEditor.tsx'), 'utf8');
    expect(src).not.toContain('AutoTextarea');
    // …and it does use the CSS-grown one.
    expect(src).toContain('cq-grow');
  });
});

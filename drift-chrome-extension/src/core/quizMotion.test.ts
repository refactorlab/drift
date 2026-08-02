import { describe, expect, it } from 'vitest';
import {
  AUTO_BY_SCREEN,
  FEEDBACK_MS,
  QUIZ_TRANSITIONS,
  REVEAL_MAX_MS,
  SCREEN_MAX_MS,
  TRANSITION_MS,
  feedbackCss,
  reducedMotionCss,
  resolveScreenTransition,
  revealCss,
  screenTransitionCss,
  springMs,
  springToBezier,
  staggerPlan,
  type QuizTransition,
} from './quizMotion';
import { TRANSITION_SETTLE } from './slideTransitions';
import { DEFAULT_THEME } from './quizCourse';

describe('the vocabulary cannot drift from the deck’s', () => {
  it('every quiz transition name exists in the deck’s table', () => {
    // The names are re-declared rather than imported (so the runtime stays small
    // enough to inline), and this is the test that keeps the two honest.
    for (const name of QUIZ_TRANSITIONS) {
      expect(Object.keys(TRANSITION_SETTLE)).toContain(name);
    }
  });

  it('excludes the paper-fold family, which squashes content through near-zero', () => {
    for (const banned of ['page-turn', 'fold-down', 'rotate-flip', 'card-flip']) {
      expect(QUIZ_TRANSITIONS as readonly string[]).not.toContain(banned);
    }
  });
});

describe('the ceilings — the rule that replaces the deck’s time budget', () => {
  it('no screen transition exceeds SCREEN_MAX_MS', () => {
    for (const name of QUIZ_TRANSITIONS) {
      expect(TRANSITION_MS[name]).toBeLessThanOrEqual(SCREEN_MAX_MS);
    }
  });

  it('the whole option stagger fits REVEAL_MAX_MS, however many options there are', () => {
    for (const count of [2, 3, 4, 6, 12]) {
      expect(staggerPlan('stagger', 160, count).total).toBeLessThanOrEqual(REVEAL_MAX_MS);
    }
  });

  it('COMPRESSES the step rather than truncating a long list', () => {
    // Six options at a 90ms step would overrun; the whole set animates faster instead
    // of the last ones popping in inconsistently.
    const four = staggerPlan('stagger', 90, 4);
    const twelve = staggerPlan('stagger', 90, 12);
    expect(twelve.step).toBeLessThan(four.step);
    expect(twelve.total).toBeLessThanOrEqual(REVEAL_MAX_MS);
  });

  it('instant is a real answer, not a degraded one', () => {
    const plan = staggerPlan('instant', 90, 6);
    expect(plan.step).toBe(0);
    expect(plan.lead).toBe(0);
  });

  it('a spring can never break the screen budget', () => {
    for (const stiffness of [1, 100, 5000]) {
      expect(springMs({ stiffness, damping: 14, mass: 0.6 })).toBeLessThanOrEqual(SCREEN_MAX_MS);
    }
  });
});

describe("'auto' resolves by SCREEN KIND", () => {
  it('gives the video screen no entrance at all', () => {
    // Motion over the first video frame is indistinguishable from a dropped frame or
    // a buffering stutter.
    expect(resolveScreenTransition('auto', 'video')).toBe('none');
    expect(AUTO_BY_SCREEN.video).toBe('none');
  });

  it('is deterministic — the same screen always resolves the same way', () => {
    expect(resolveScreenTransition('auto', 'quiz')).toBe(resolveScreenTransition('auto', 'quiz'));
  });

  it('passes an explicit choice through', () => {
    expect(resolveScreenTransition('slide-left', 'quiz')).toBe('slide-left');
  });

  it('degrades a deck transition we do not implement to a camera move, not to none', () => {
    // The author asked for motion; giving them nothing would read as a bug.
    expect(resolveScreenTransition('page-turn', 'quiz')).toBe('fade-zoom');
  });
});

describe('CSS emission', () => {
  const scope = '.qz-root';

  it('scopes every rule, so nothing leaks into the studio around the preview', () => {
    const css = [
      screenTransitionCss('slide-up', scope, 'ease'),
      revealCss(staggerPlan('stagger', 90, 4), scope, 'ease'),
      feedbackCss('flash+ring', scope),
      reducedMotionCss(scope),
    ].join('\n');
    for (const line of css.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('@') || trimmed.startsWith('}') || !trimmed.includes('{')) continue;
      expect(trimmed.startsWith(scope) || trimmed.startsWith('from') || trimmed.startsWith('0%')).toBe(true);
    }
  });

  it('emits keyframes and a duration for a real transition', () => {
    const css = screenTransitionCss('slide-up', scope, 'ease');
    expect(css).toContain('@keyframes qz-in-slide-up');
    expect(css).toContain(`${TRANSITION_MS['slide-up']}ms`);
  });

  it("emits `animation: none` for 'none' rather than an empty rule", () => {
    expect(screenTransitionCss('none', scope, 'ease')).toContain('animation: none');
  });

  it('hides overflow for a clip-path reveal, which would otherwise freeze mid-scroll', () => {
    expect(screenTransitionCss('wipe-right', scope, 'ease')).toContain('overflow: hidden');
    expect(screenTransitionCss('slide-up', scope, 'ease')).not.toContain('overflow: hidden');
  });

  it('keeps entering options interactive — the never-block-input rule, in CSS', () => {
    expect(revealCss(staggerPlan('stagger', 90, 4), scope, 'ease')).toContain('pointer-events: auto');
  });

  it('drives the per-option delay from a custom property, not per-element shorthand', () => {
    expect(revealCss(staggerPlan('stagger', 90, 4), scope, 'ease')).toContain('var(--i, 0)');
  });
});

describe('feedback is one shot', () => {
  it('runs for FEEDBACK_MS with no iteration count', () => {
    const css = feedbackCss('flash+ring', '.qz-root');
    expect(css).toContain(`${FEEDBACK_MS}ms`);
    // WCAG 2.3.1 forbids more than three flashes a second, so there is deliberately
    // no repeat to expose.
    expect(css).not.toContain('infinite');
    expect(css).not.toMatch(/animation-iteration-count:\s*[2-9]/);
  });

  it('emits nothing at all for none', () => {
    expect(feedbackCss('none', '.qz-root')).toBe('');
  });

  it('shake only reacts to a wrong answer', () => {
    const css = feedbackCss('shake', '.qz-root');
    expect(css).toContain('pulse-no');
    expect(css).not.toContain('pulse-ok');
  });
});

describe('reduced motion is a floor', () => {
  it('is wrapped in the media query by default', () => {
    expect(reducedMotionCss('.qz-root')).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('applies unconditionally when the author asks for it', () => {
    expect(reducedMotionCss('.qz-root', true)).not.toContain('@media');
  });

  it('REMOVES the flash rather than shortening it', () => {
    // A 1ms full-screen colour wash is still a flash.
    const css = reducedMotionCss('.qz-root');
    expect(css).toContain('.qz-flash.on { animation: none !important; opacity: 0 !important; }');
  });

  it('covers everything under the scope, so a new animated element is covered by default', () => {
    expect(reducedMotionCss('.qz-root')).toContain('.qz-root *, .qz-root *::before, .qz-root *::after');
  });
});

describe('springs', () => {
  it('produces a valid cubic-bezier', () => {
    const bezier = springToBezier(DEFAULT_THEME.motion.spring);
    expect(bezier).toMatch(/^cubic-bezier\((-?[\d.]+, ){3}-?[\d.]+\)$/);
  });

  it('gives an underdamped spring overshoot and a damped one none', () => {
    const bouncy = springToBezier({ stiffness: 200, damping: 6, mass: 0.5 });
    const damped = springToBezier({ stiffness: 200, damping: 40, mass: 0.5 });
    const lastOf = (b: string) => Number(b.match(/([\d.]+)\)$/)![1]);
    expect(lastOf(bouncy)).toBeGreaterThan(1);
    expect(lastOf(damped)).toBeLessThanOrEqual(1.05);
  });

  it('clamps overshoot so an option cannot be thrown off its own row', () => {
    const wild = springToBezier({ stiffness: 4000, damping: 0.5, mass: 0.1 });
    expect(Number(wild.match(/([\d.]+)\)$/)![1])).toBeLessThanOrEqual(1.35);
  });

  it('never returns NaN for a degenerate spring', () => {
    expect(springToBezier({ stiffness: 0, damping: 0, mass: 0 })).not.toContain('NaN');
    expect(Number.isFinite(springMs({ stiffness: 0, damping: 0, mass: 0 }))).toBe(true);
  });
});

describe('TRANSITION_MS ordering', () => {
  it('ranks by how big a visual event each one is', () => {
    const order: QuizTransition[] = ['fade-zoom', 'wipe-right', 'slide-up', 'push-left', 'iris', 'slide-left', 'zoom-in'];
    const values = order.map((t) => TRANSITION_MS[t]);
    expect([...values].sort((a, b) => a - b)).toEqual(values);
  });
});

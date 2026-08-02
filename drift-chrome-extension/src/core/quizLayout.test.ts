import { describe, expect, it } from 'vitest';
import {
  MIN_FIT_SCALE,
  PHRASE_MAX,
  QUESTION_LAYOUTS,
  QUIZ_TIER_MIN_PX,
  SHAPE_LAYOUT,
  TERSE_MAX,
  autoLayout,
  bindWidow,
  fitPlan,
  fitPlanFor,
  isColumnar,
  questionShape,
  resolveQuestionLayout,
  tierPx,
  type QuestionShape,
} from './quizLayout';
import { newQuestion, type MultiSelect, type Question, type SingleChoice } from './quizCourse';

function q(options: string[], extra: Partial<SingleChoice> = {}): SingleChoice {
  return { id: 'q', kind: 'single', prompt: 'Prompt?', options, correct: 0, ...extra };
}

describe('content shape is measured, not guessed', () => {
  it('short proper-noun answers are terse', () => {
    // The real content: "Regina, Saskatchewan" is 20 characters.
    expect(questionShape(q(['Regina, Saskatchewan', 'Calgary, Alberta', 'Winnipeg, Manitoba']))).toBe('terse');
  });

  it('a clause that still fits one line is a phrase', () => {
    expect(questionShape(q(['By sales volume alone', 'By the total number of transactions processed', 'x'.repeat(60)]))).toBe('phrase');
  });

  it('sentence-length answers are a sentence — which is why stack is the default', () => {
    // The longest option in the supplied Flamingo bank is 178 characters.
    const long = 'To treat every customer with respect, provide accurate information, deliver exceptional service, operate with integrity, and create memorable customer experiences';
    expect(questionShape(q(['short', long, 'other']))).toBe('sentence');
  });

  it('two short answers are boolean-shaped', () => {
    expect(questionShape(q(['Yes', 'No']))).toBe('boolean');
  });

  it('true-false is boolean whatever else is going on', () => {
    expect(questionShape({ id: 'q', kind: 'true-false', prompt: 'x', correct: true })).toBe('boolean');
  });

  it('five or more answers are "many"', () => {
    expect(questionShape(q(['a', 'b', 'c', 'd', 'e']))).toBe('many');
  });

  it('a picture in the prompt wins over everything else', () => {
    expect(questionShape(q(['a', 'b'], { media: { kind: 'image', src: 'x', alt: 'y' } }))).toBe('media');
  });

  it('the thresholds are exactly at the boundary', () => {
    expect(questionShape(q(['x'.repeat(TERSE_MAX), 'a', 'b']))).toBe('terse');
    expect(questionShape(q(['x'.repeat(TERSE_MAX + 1), 'a', 'b']))).toBe('phrase');
    expect(questionShape(q(['x'.repeat(PHRASE_MAX), 'a', 'b']))).toBe('phrase');
    expect(questionShape(q(['x'.repeat(PHRASE_MAX + 1), 'a', 'b']))).toBe('sentence');
  });
});

describe('layout selection', () => {
  it('every shape maps to a real layout', () => {
    for (const shape of Object.keys(SHAPE_LAYOUT) as QuestionShape[]) {
      expect(QUESTION_LAYOUTS).toContain(SHAPE_LAYOUT[shape]);
    }
  });

  it('IS DELIBERATELY NOT DIVERSIFIED — the same shape always gets the same layout', () => {
    // The opposite of the deck's diversifier, on purpose: moving the answer targets
    // between questions makes the learner re-locate them mid-assessment.
    const a = q(['Winnipeg', 'Regina', 'Calgary']);
    const b = q(['Monday', 'Tuesday', 'Friday']);
    expect(autoLayout(a)).toBe(autoLayout(b));
  });

  it('is index-free, so it cannot drift between preview and export', () => {
    const question = q(['a', 'b', 'c']);
    expect(autoLayout(question)).toBe(autoLayout({ ...question, id: 'other' }));
  });

  it('a question’s pin beats the course pin', () => {
    expect(resolveQuestionLayout(q(['a', 'b'], { layout: 'hero' }), { layoutMode: 'compact' })).toBe('hero');
  });

  it('the course pin beats the shape', () => {
    expect(resolveQuestionLayout(q(['a', 'b', 'c']), { layoutMode: 'compact' })).toBe('compact');
  });

  it('falls back to the shape when nothing is pinned', () => {
    expect(resolveQuestionLayout(q(['a', 'b', 'c']), { layoutMode: 'auto' })).toBe('grid');
  });

  it('sentence-length options land on stack, never on a grid', () => {
    const long = 'x'.repeat(120);
    expect(autoLayout(q([long, long, long]))).toBe('stack');
  });
});

describe('the fit plan: nothing is ever dropped', () => {
  it('uses columns for short options', () => {
    expect(fitPlan('grid', 4, 20).columns).toBe(2);
  });

  it('collapses a grid to one column when an option is too long for half the panel', () => {
    // Unequal cell heights read as one answer mattering more than the others.
    expect(fitPlan('grid', 4, PHRASE_MAX + 1).columns).toBe(1);
  });

  it('duo always keeps two columns for short content', () => {
    expect(fitPlan('duo', 2, 10).columns).toBe(2);
  });

  it('tightens the gap and shrinks type as rows grow', () => {
    const four = fitPlan('stack', 4, 30);
    const six = fitPlan('stack', 6, 30);
    expect(six.gap).toBeLessThan(four.gap);
    expect(six.optionScale).toBeLessThan(four.optionScale);
  });

  it('never shrinks type below the accessibility floor', () => {
    expect(fitPlan('stack', 12, 30).optionScale).toBeGreaterThanOrEqual(MIN_FIT_SCALE);
  });

  it('scrolls rather than shrinking past the floor', () => {
    // Escalation step 4: the list scrolls in its own box so the submit button can
    // never be pushed off-screen.
    expect(fitPlan('stack', 6, 30).scrolls).toBe(true);
    expect(fitPlan('stack', 5, PHRASE_MAX + 20).scrolls).toBe(true);
    expect(fitPlan('stack', 3, 30).scrolls).toBe(false);
  });

  it('works from a real question, including true-false', () => {
    const plan = fitPlanFor({ id: 'q', kind: 'true-false', prompt: 'x', correct: true });
    expect(plan.columns).toBe(2);
  });

  it('a fresh question fits without scrolling or shrinking', () => {
    const plan = fitPlanFor(newQuestion('New question?'));
    expect(plan.scrolls).toBe(false);
    expect(plan.optionScale).toBe(1);
  });
});

describe('isColumnar', () => {
  it('marks the layouts that place options side by side', () => {
    expect(isColumnar('grid')).toBe(true);
    expect(isColumnar('duo')).toBe(true);
    expect(isColumnar('hero')).toBe(true);
    expect(isColumnar('stack')).toBe(false);
    expect(isColumnar('compact')).toBe(false);
  });
});

describe('type tiers', () => {
  it('respects the legibility floor at every scale', () => {
    for (const scale of [0.7, 1, 1.3]) {
      expect(tierPx('option', scale).min).toBeGreaterThanOrEqual(QUIZ_TIER_MIN_PX.option * 0.7);
    }
  });

  it('keeps the tier order — a prompt is never smaller than an option', () => {
    expect(tierPx('prompt').ideal).toBeGreaterThan(tierPx('option').ideal);
    expect(tierPx('option').ideal).toBeGreaterThan(tierPx('meta').ideal);
  });

  it('clamps a wild scale rather than trusting it', () => {
    expect(tierPx('prompt', 99).max).toBe(tierPx('prompt', 1.3).max);
    expect(tierPx('prompt', 0).min).toBe(tierPx('prompt', 0.7).min);
  });
});

describe('widow control', () => {
  it('binds the last two words with a non-breaking space', () => {
    expect(bindWidow('What is the capital of Manitoba')).toBe('What is the capital of Manitoba');
  });

  it('leaves a short prompt alone — binding it would force an early break instead', () => {
    expect(bindWidow('Where is it?')).toBe('Where is it?');
  });

  it('trims but does not otherwise rewrite', () => {
    expect(bindWidow('  one two three four  ')).toBe('one two three four');
  });
});

describe('multi-select shapes', () => {
  it('measures a multi-select like any other option list', () => {
    const multi: MultiSelect = { id: 'm', kind: 'multi', prompt: 'Pick two', options: ['Alpha', 'Beta', 'Gamma'], correct: [0, 1] };
    expect(questionShape(multi as Question)).toBe('terse');
    expect(autoLayout(multi as Question)).toBe('grid');
  });
});

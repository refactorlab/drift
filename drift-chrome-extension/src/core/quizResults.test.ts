// @vitest-environment jsdom
//
// THE RESULTS SCREEN HAS TO BE TRUE.
//
// It was not. A run in which the learner answered the only question correctly, first
// try, reported:
//
//     0% CORRECT   0% FIRST TRY   0 TOTAL ATTEMPTS
//     "You answered all 1 questions correctly. Here is how it went."
//     1.1  When Flamingo Plus was created…                        [0 tries]
//     "Perfect run — nothing to review."
//
// Four numbers, one sentence, one chip and one green banner, and not one of them was
// the truth. Three separate defects lined up to produce it:
//
//  1. IDENTITY. Answer state is keyed by question id. A studio edit that rebuilds a
//     question object gives the same question a new id, so every lookup missed and the
//     whole run scored as unanswered (`carryAnswersOver`).
//  2. SEMANTICS. The tile labelled "Correct" was showing `completionScore` — the share
//     of questions CLOSED, which counts one the learner gave up on and had revealed.
//     Nothing on the screen was reading correctness at all (`QuestionScore.correct`).
//  3. COPY THAT DOES NOT READ ITS OWN NUMBERS. "You answered all N questions correctly"
//     was the fallback for every run that was not flawless — including one with nothing
//     answered — and the chip for an unattempted question was GREEN, because its class
//     came from `attempts <= 1` (`summaryLine`, `chipClass`).
//
// So these tests assert the SCREEN, not the internals: what a learner reads, checked
// against what the test just did. Anything that can be read off the results panel has
// an assertion here, and `expectConsistent` re-checks after every run that the panel
// cannot contradict itself.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mountCourse, normaliseScore, rollUpScores, scoreFromStates, type CourseProgress, type PlaybackAdapter, type QuizScore } from './quizRuntime';
import { newCourse, newUnit, type CourseUnit, type QuizCourse, type VideoRef } from './quizCourse';

const video: VideoRef = {
  kind: 'stored',
  mediaId: 'm1',
  name: 'a.mp4',
  mime: 'video/mp4',
  bytes: 10,
  duration: 60,
  width: 1280,
  height: 720,
  hasAudio: true,
};

function fakeAdapter() {
  const handlers = new Map<string, Set<() => void>>();
  const adapter: PlaybackAdapter & { end: () => void } = {
    hasNativeControls: true,
    attach: () => Promise.resolve(),
    play: () => Promise.resolve(),
    pause: () => {},
    seek: () => {},
    currentTime: () => 0,
    duration: () => 60,
    on: (event, fn) => {
      const set = handlers.get(event) ?? new Set();
      set.add(fn);
      handlers.set(event, set);
      return () => set.delete(fn);
    },
    destroy: () => handlers.clear(),
    end: () => {
      for (const fn of handlers.get('ended') ?? []) fn();
    },
  };
  return adapter;
}

/** Option 1 is always the right one; 0 and 2 are always wrong. */
function makeUnit(n: number, questionCount: number): CourseUnit {
  const unit = newUnit(`Section ${n}`, video);
  unit.id = `u${n}`;
  unit.quiz.id = `qz${n}`;
  unit.quiz.questions = Array.from({ length: questionCount }, (_, i) => ({
    id: `u${n}q${i}`,
    kind: 'single' as const,
    prompt: `Unit ${n} question ${i + 1}?`,
    options: ['wrong', 'right', 'also wrong'],
    correct: 1,
  }));
  return unit;
}

function makeCourse(unitCount = 1, questionsPerUnit = 1): QuizCourse {
  const course = newCourse('Onboarding', 0);
  return { ...course, units: Array.from({ length: unitCount }, (_, i) => makeUnit(i + 1, questionsPerUnit)) };
}

let root: HTMLElement;
let adapter: ReturnType<typeof fakeAdapter>;

beforeEach(() => {
  document.body.replaceChildren();
  root = document.createElement('div');
  document.body.append(root);
  adapter = fakeAdapter();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
});

function mount(course: QuizCourse, opts: Partial<Parameters<typeof mountCourse>[1]> = {}) {
  return mountCourse(root, { course, createAdapter: () => adapter, now: () => 1000, ...opts });
}

const $ = (sel: string) => root.querySelector(sel) as HTMLElement | null;
const $$ = (sel: string) => Array.from(root.querySelectorAll(sel)) as HTMLElement[];
const click = (el: Element | null) => (el as HTMLElement)?.click();
const inputs = () => $$('.qz-option input') as unknown as HTMLInputElement[];

function answer(index: number) {
  const input = inputs()[index];
  input.checked = true;
  click($('[data-action="submit"]'));
}
const next = () => click($('[data-action="next"]'));

/** Straight through a course, answering every question correctly first time. */
function runPerfect(units: number, perUnit: number) {
  click($('[data-action="start"]'));
  for (let u = 1; u <= units; u++) {
    adapter.end();
    for (let q = 0; q < perUnit; q++) {
      answer(1);
      next();
    }
    if (u < units) click($('[data-action="next-unit"]'));
  }
}

// ── reading the panel ────────────────────────────────────────────────────────

/** The three tiles, as {value, label, detail}. */
function tiles() {
  return $$('.qz-stat').map((s) => ({
    value: s.querySelector('b')?.textContent ?? '',
    label: s.querySelector('small')?.textContent ?? '',
    detail: s.querySelector('.qz-stat-detail')?.textContent ?? '',
  }));
}
const summary = () => $('.qz-sub')?.textContent ?? '';
/** Each breakdown row as "1.1|2 tries", plus the chip's colour class. */
const rows = () =>
  $$('.qz-brow').map((r) => ({
    number: r.querySelector('.qn')?.textContent ?? '',
    prompt: r.querySelector('.qt')?.textContent ?? '',
    chip: r.querySelector('.qz-chip')?.textContent ?? '',
    tone: (r.querySelector('.qz-chip')?.className ?? '').replace('qz-chip ', ''),
  }));
const reviewCards = () => $$('.qz-rev').map((c) => c.textContent ?? '');
/** The prompt, with `bindWidow`'s non-breaking space normalised back to a plain one. */
const promptText = () => ($('h2.qz-prompt')?.textContent ?? '').replace(/\u00a0/g, ' ');
const reviewIsEmpty = () => Boolean($('.qz-perfect'));

/**
 * THE INVARIANT, checked after every scenario below.
 *
 * The panel is one derivation rendered four ways, so the four have to agree: the
 * percentages must match their own "n of total" counts, every question in the course
 * must appear exactly once in the breakdown, the attempts tile must equal the attempts
 * the chips describe, and a question may not be both "nothing to review" and not-right.
 */
function expectConsistent(totalQuestions: number) {
  const [correct, firstTry, attempts] = tiles();
  const parse = (detail: string) => detail.split(' of ').map(Number);

  const [nCorrect, nTotal] = parse(correct.detail);
  const [nFirst, nFirstTotal] = parse(firstTry.detail);
  expect(nTotal).toBe(totalQuestions);
  expect(nFirstTotal).toBe(totalQuestions);
  expect(correct.value).toBe(`${Math.round((nCorrect / nTotal) * 100)}%`);
  expect(firstTry.value).toBe(`${Math.round((nFirst / nFirstTotal) * 100)}%`);
  // You cannot be right on the first try more often than you are right.
  expect(nFirst).toBeLessThanOrEqual(nCorrect);

  const breakdown = rows();
  expect(breakdown).toHaveLength(totalQuestions);
  expect(new Set(breakdown.map((r) => r.number)).size).toBe(totalQuestions);

  // The attempts tile is the sum of what the chips say.
  const fromChips = breakdown.reduce((n, r) => {
    if (r.chip === '1 try') return n + 1;
    const m = /^(\d+) tries$/.exec(r.chip);
    return m ? n + Number(m[1]) : n;
  }, 0);
  const unattributed = breakdown.filter((r) => !/tr(y|ies)$/.test(r.chip) && r.chip !== 'Not attempted');
  // Only chips that name a count are summed; a "Answer shown"/"Not answered correctly"
  // chip has attempts behind it that the row does not print, so those runs check the
  // tile directly instead.
  if (!unattributed.length) expect(Number(attempts.value)).toBe(fromChips);

  // Green means right first time, and nothing else.
  for (const r of breakdown) if (r.tone === 'g') expect(r.chip).toBe('1 try');

  // "Nothing to review" only when every question was right first time.
  const perfect = breakdown.every((r) => r.tone === 'g');
  expect(reviewIsEmpty()).toBe(perfect);
  if (!perfect) expect(reviewCards()).toHaveLength(breakdown.filter((r) => r.tone !== 'g').length);
}

describe('a flawless run', () => {
  it('reports 100% correct, 100% first try, and one attempt per question', () => {
    mount(makeCourse(1, 1));
    runPerfect(1, 1);

    expect($('.qz-results')).toBeTruthy();
    expect(tiles()).toEqual([
      { value: '100%', label: 'Correct', detail: '1 of 1' },
      { value: '100%', label: 'First try', detail: '1 of 1' },
      { value: '1', label: 'Total attempts', detail: '' },
    ]);
    expect(summary()).toBe('Flawless run — you answered every question correctly on the first try.');
    expect(rows()).toEqual([{ number: '1.1', prompt: 'Unit 1 question 1?', chip: '1 try', tone: 'g' }]);
    expect(reviewIsEmpty()).toBe(true);
    expectConsistent(1);
  });

  it('scales to a multi-unit course', () => {
    mount(makeCourse(3, 2));
    runPerfect(3, 2);
    expect(tiles().map((s) => s.value)).toEqual(['100%', '100%', '6']);
    expect(tiles()[0].detail).toBe('6 of 6');
    expect(rows().map((r) => r.number)).toEqual(['1.1', '1.2', '2.1', '2.2', '3.1', '3.2']);
    expectConsistent(6);
  });
});

describe('sections of different sizes', () => {
  // The percentage has to be the arithmetic of the rows the learner can see. Averaging
  // the two sections' percentages instead gives 63%, printed above five rows of which
  // two are marked right — see rollUpScores.
  it('scores over questions, not over sections', () => {
    const course = makeCourse(2, 1);
    course.units[1] = makeUnit(2, 4);
    mount(course);

    click($('[data-action="start"]'));
    adapter.end();
    answer(1); // unit 1: its only question, right
    next();
    click($('[data-action="next-unit"]'));
    adapter.end();
    answer(1); // unit 2 q1 right
    next();
    for (let i = 0; i < 3; i++) {
      // …and the remaining three wrong, then revealed by giving up is not possible
      // under the mastery gate, so answer them right after two wrong tries.
      answer(0);
      answer(2);
      answer(1);
      next();
    }

    expect(tiles()[1]).toEqual({ value: '40%', label: 'First try', detail: '2 of 5' });
    expect(tiles()[0]).toEqual({ value: '100%', label: 'Correct', detail: '5 of 5' });
    expectConsistent(5);
  });
});

describe('a run with retries', () => {
  it('counts the question as correct but not as a first try, and reviews it', () => {
    mount(makeCourse(1, 2));
    click($('[data-action="start"]'));
    adapter.end();
    answer(1); // q1: right away
    next();
    answer(0); // q2: wrong…
    answer(2); // …wrong again…
    answer(1); // …right on the third
    next();

    expect(tiles()).toEqual([
      { value: '100%', label: 'Correct', detail: '2 of 2' },
      { value: '50%', label: 'First try', detail: '1 of 2' },
      { value: '4', label: 'Total attempts', detail: '' },
    ]);
    expect(summary()).toBe('You answered all 2 questions correctly. Here is how it went.');
    expect(rows()).toEqual([
      { number: '1.1', prompt: 'Unit 1 question 1?', chip: '1 try', tone: 'g' },
      { number: '1.2', prompt: 'Unit 1 question 2?', chip: '3 tries', tone: 'r' },
    ]);
    // The review says WHICH one and WHY, not just that something went wrong.
    expect(reviewCards()).toHaveLength(1);
    expect(reviewCards()[0]).toContain('1.2 Unit 1 question 2?');
    expect(reviewCards()[0]).toContain('You got this one on try 3.');
    expectConsistent(2);
  });

  it('chips a two-attempt question amber and a three-attempt one red', () => {
    mount(makeCourse(1, 2));
    click($('[data-action="start"]'));
    adapter.end();
    answer(0);
    answer(1);
    next();
    answer(0);
    answer(2);
    answer(1);
    next();
    expect(rows().map((r) => r.tone)).toEqual(['a', 'r']);
    expectConsistent(2);
  });
});

describe('a question the learner never got right', () => {
  it('is not counted as correct, and says so', () => {
    const base = makeCourse(1, 1);
    mount({ ...base, gating: { ...base.gating, revealAfterAttempts: 1 } });
    click($('[data-action="start"]'));
    adapter.end();
    answer(0); // wrong — and the gate reveals the answer
    next();

    // The old screen said 100% here: the question CLOSED, and closing was what the
    // "Correct" tile was counting.
    expect(tiles()).toEqual([
      { value: '0%', label: 'Correct', detail: '0 of 1' },
      { value: '0%', label: 'First try', detail: '0 of 1' },
      { value: '1', label: 'Total attempts', detail: '' },
    ]);
    expect(summary()).toBe('You answered 0 of 1 questions correctly. Here is how it went.');
    expect(rows()[0].chip).toBe('Answer shown');
    expect(rows()[0].tone).toBe('r');
    expect(reviewCards()[0]).toContain('The answer was shown to you after your attempts ran out.');
    expectConsistent(1);
  });

  it('reports a wrong answer that closed the question without a reveal', () => {
    const base = makeCourse(1, 1);
    // No mastery gate: one answer closes the question, right or wrong.
    mount({ ...base, gating: { ...base.gating, requireCorrect: false } });
    click($('[data-action="start"]'));
    adapter.end();
    answer(2);
    next();
    expect(tiles()[0]).toEqual({ value: '0%', label: 'Correct', detail: '0 of 1' });
    expectConsistent(1);
  });
});

describe('questions nobody answered', () => {
  it('says so instead of congratulating the learner', () => {
    mount(makeCourse(1, 1), { mode: 'preview', startAt: { unitIndex: 0, screen: 'results' } });

    expect(summary()).toBe('No answers recorded yet — none of the 1 questions has been answered.');
    expect(tiles().map((s) => s.value)).toEqual(['0%', '0%', '0']);
    // NOT green, and not "0 tries" — which read as a pass at a glance.
    expect(rows()).toEqual([{ number: '1.1', prompt: 'Unit 1 question 1?', chip: 'Not attempted', tone: 'r' }]);
    expect(reviewIsEmpty()).toBe(false);
    expect(reviewCards()[0]).toContain('This question was not answered.');
    // …and the answer to it is NOT given away. They may yet take the run (`allowReplay`),
    // and they have never seen this question marked.
    expect(reviewCards()[0]).not.toContain('Correct answer');
    expectConsistent(1);
  });

  it('reports the unit the learner did finish and the one they did not', () => {
    // Unit 1 answered, then the preview jumps to the end with unit 2 untouched. The
    // report has to carry both halves: a real score for one unit, an honest gap for the
    // other — a screen that showed only what it had scored is how a half-finished run
    // came to look like a finished one.
    const handle = mount(makeCourse(2, 1), { mode: 'preview' });
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);
    next();
    handle.goTo({ unitIndex: 1, screen: 'results' });

    expect(rows()).toEqual([
      { number: '1.1', prompt: 'Unit 1 question 1?', chip: '1 try', tone: 'g' },
      { number: '2.1', prompt: 'Unit 2 question 1?', chip: 'Not attempted', tone: 'r' },
    ]);
    // Averaged over units: one at 100%, one at 0%.
    expect(tiles()[0]).toEqual({ value: '50%', label: 'Correct', detail: '1 of 2' });
    expect(summary()).toBe('You answered 1 of 2 questions correctly. Here is how it went.');
    expectConsistent(2);
  });
});

describe('the question that changed identity mid-run', () => {
  // THE REPORTED BUG. A studio edit rebuilds the question object — same prompt, same
  // options, new id — while the preview is sitting on the answer the learner just gave.
  it('keeps the answer when the question is the same question', () => {
    const course = makeCourse(1, 1);
    const handle = mount(course, { mode: 'preview' });
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);

    const q = course.units[0].quiz.questions[0];
    handle.update({
      ...course,
      units: [{ ...course.units[0], quiz: { ...course.units[0].quiz, questions: [{ ...q, id: 'rebuilt' }] } }],
    });
    next();

    expect(tiles()).toEqual([
      { value: '100%', label: 'Correct', detail: '1 of 1' },
      { value: '100%', label: 'First try', detail: '1 of 1' },
      { value: '1', label: 'Total attempts', detail: '' },
    ]);
    expect(rows()[0].chip).toBe('1 try');
    expect($('.qz-warn')).toBeNull();
    expectConsistent(1);
  });

  it('does NOT carry the answer to a question whose substance changed', () => {
    const course = makeCourse(1, 1);
    const handle = mount(course, { mode: 'preview' });
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);

    const q = course.units[0].quiz.questions[0];
    handle.update({
      ...course,
      units: [
        {
          ...course.units[0],
          quiz: { ...course.units[0].quiz, questions: [{ ...q, id: 'different', prompt: 'An entirely different question?' }] },
        },
      ],
    });

    // The answer does not transfer, and — because the gate asks the state rather than
    // trusting a hidden button — neither does the learner. They are on a question they
    // have not answered, so they answer it.
    next();
    expect($('.qz-screen')?.dataset.screen).toBe('quiz');
    expect(promptText()).toBe('An entirely different question?');

    answer(1);
    next();
    expect(rows()[0]).toEqual({ number: '1.1', prompt: 'An entirely different question?', chip: '1 try', tone: 'g' });
    // The stranded answer to the question that no longer exists is not counted — and the
    // preview says why, rather than leaving the author to wonder where their attempt went.
    expect(tiles()[2].value).toBe('1');
    expect($('.qz-warn')?.textContent).toContain('The quiz was edited while this run was in progress');
    expectConsistent(1);
  });

  it('leaves the warning off a learner run, where a course cannot change underneath one', () => {
    const course = makeCourse(1, 1);
    const handle = mount(course);
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);
    const q = course.units[0].quiz.questions[0];
    handle.update({
      ...course,
      units: [{ ...course.units[0], quiz: { ...course.units[0].quiz, questions: [{ ...q, id: 'x', prompt: 'other?' }] } }],
    });
    next();
    expect($('.qz-warn')).toBeNull();
  });
});

describe('a resumed run', () => {
  function memoryStore() {
    let saved: CourseProgress | null = null;
    return {
      load: () => saved,
      save: (p: CourseProgress) => {
        saved = JSON.parse(JSON.stringify(p)) as CourseProgress;
      },
      clear: () => {
        saved = null;
      },
      peek: () => saved,
    };
  }

  it('keeps the answers given before the reload', () => {
    // Three questions, two answered, then the tab closes.
    const store = memoryStore();
    mount(makeCourse(1, 3), { progress: store });
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);
    next();
    answer(0);
    answer(1);
    next();

    document.body.replaceChildren();
    root = document.createElement('div');
    document.body.append(root);
    mount(makeCourse(1, 3), { progress: store });

    // Back on question 3, with the first two still counted.
    answer(1);
    next();

    expect(tiles()).toEqual([
      { value: '100%', label: 'Correct', detail: '3 of 3' },
      // The retry survives the reload too — it used to vanish, taking the honest
      // first-try score with it.
      { value: '67%', label: 'First try', detail: '2 of 3' },
      { value: '4', label: 'Total attempts', detail: '' },
    ]);
    expectConsistent(3);
  });

  it('writes the in-progress answers into the snapshot, not just completed units', () => {
    const store = memoryStore();
    mount(makeCourse(1, 3), { progress: store });
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);
    next();

    const snap = store.peek();
    expect(snap?.units[0].score).toBeNull(); // the unit is not finished…
    expect(snap?.units[0].partial).toEqual([
      expect.objectContaining({ id: 'u1q0', attempts: 1, correct: true, firstTry: true }),
    ]); // …but the answer is recorded
  });
});

describe('the screen and the record', () => {
  // They are produced by different code — the panel from the live state, the record from
  // the snapshot the player page rolls up — and the whole point of `rollUpScores` being
  // exported is that they cannot drift apart. So: run a course, then check that the
  // record's arithmetic lands on the same three numbers the learner is looking at.
  it('report the same score', () => {
    const handle = mount(makeCourse(2, 2));
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);
    next();
    answer(0); // one retry, so the two percentages differ
    answer(1);
    next();
    click($('[data-action="next-unit"]'));
    adapter.end();
    answer(1);
    next();
    answer(1);
    next();

    const fromRecord = rollUpScores(handle.getProgress().units.map((u) => u.score));
    const onScreen = tiles();
    expect(`${fromRecord.correctScore}%`).toBe(onScreen[0].value);
    expect(`${fromRecord.firstTryScore}%`).toBe(onScreen[1].value);
    expect(String(fromRecord.attempts.reduce((n, a) => n + a, 0))).toBe(onScreen[2].value);
    expect(fromRecord.perQuestion.filter((p) => p.correct)).toHaveLength(4);
    expectConsistent(4);
  });

  it('counts answers from a unit the learner has not finished', () => {
    // The record used to see only completed units, so a run recorded mid-unit reported
    // no answers at all for it.
    const handle = mount(makeCourse(1, 3));
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);
    next();

    const snap = handle.getProgress();
    expect(snap.units[0].score).toBeNull();
    const fromRecord = rollUpScores(snap.units.map((u) => (u.score ?? (u.partial?.length ? scoreFromStates(u.partial) : null))));
    expect(fromRecord.perQuestion).toHaveLength(1);
    expect(fromRecord.correctScore).toBe(100);
  });
});

describe('scores stored by an older build', () => {
  it('recovers correctness rather than reporting a completed unit as 0%', () => {
    // What a pre-`correct` build wrote: no `correct` flag, no `correctScore`.
    const legacy = {
      firstTryScore: 50,
      completionScore: 100,
      attempts: [1, 2],
      durationMs: 400,
      perQuestion: [
        { id: 'a', attempts: 1, firstTry: true, msToAnswer: 100, chosen: [1], rewatched: false, revealed: false },
        { id: 'b', attempts: 2, firstTry: false, msToAnswer: 300, chosen: [1], rewatched: false, revealed: false },
      ],
    } as unknown as QuizScore;

    const fixed = normaliseScore(legacy);
    expect(fixed.correctScore).toBe(100);
    expect(fixed.perQuestion.map((p) => p.correct)).toEqual([true, true]);
    expect(fixed.firstTryScore).toBe(50);
    expect(fixed.durationMs).toBe(400);
  });

  it('does not credit a revealed question', () => {
    const legacy = {
      firstTryScore: 0,
      completionScore: 100,
      attempts: [2],
      durationMs: 100,
      perQuestion: [{ id: 'a', attempts: 2, firstTry: false, msToAnswer: 100, chosen: [0], rewatched: false, revealed: true }],
    } as unknown as QuizScore;
    expect(normaliseScore(legacy).correctScore).toBe(0);
  });
});

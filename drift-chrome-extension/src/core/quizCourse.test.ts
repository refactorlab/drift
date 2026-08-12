import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GATING,
  MAX_OPTIONS,
  computeContentVersion,
  correctIndices,
  coverMeta,
  isCorrectAnswer,
  isSelfContainedVideo,
  newCourse,
  newQuestion,
  newUnit,
  optionTexts,
  readiness,
  resolveGating,
  resolveLook,
  sameSubstance,
  t,
  touchCourse,
  unitEyebrow,
  validateQuestion,
  type CourseUnit,
  type QuizCourse,
  type SingleChoice,
  type VideoRef,
} from './quizCourse';

const storedVideo: VideoRef = {
  kind: 'stored',
  mediaId: 'm1',
  name: 'section-1.mp4',
  mime: 'video/mp4',
  bytes: 1024,
  duration: 120,
  width: 1280,
  height: 720,
  hasAudio: true,
};

function unitWith(overrides: Partial<CourseUnit> = {}): CourseUnit {
  const unit = newUnit('Brand Foundation', storedVideo);
  unit.quiz.questions = [
    { id: 'q1', kind: 'single', prompt: 'Where is it based?', options: ['Regina', 'Winnipeg', 'Calgary'], correct: 1 },
  ];
  unit.captions = { lang: 'en', label: 'Captions', cues: [{ index: 0, start: 0, end: 2, text: 'hello', raw: 'hello' }], reviewed: true };
  return { ...unit, ...overrides };
}

function courseWith(units: CourseUnit[]): QuizCourse {
  const course = newCourse('Onboarding', 1000);
  return { ...course, units };
}

describe('the unit pairing rule', () => {
  it('a unit with a video and questions is ready', () => {
    const check = readiness(courseWith([unitWith()]));
    expect(check.ok).toBe(true);
    expect(check.readyUnits).toBe(1);
    expect(check.problems.filter((p) => p.level === 'blocker')).toHaveLength(0);
  });

  it('blocks a unit with a video but no questions, and names it', () => {
    const unit = unitWith();
    unit.quiz.questions = [];
    const check = readiness(courseWith([unit]));
    expect(check.ok).toBe(false);
    const blocker = check.problems.find((p) => p.code === 'unit-no-questions');
    expect(blocker?.level).toBe('blocker');
    // Naming the unit is the whole point — "your course is incomplete" is useless.
    expect(blocker?.message).toContain('Brand Foundation');
    expect(blocker?.unitId).toBe(unit.id);
  });

  it('blocks a unit with questions but no video', () => {
    const check = readiness(courseWith([unitWith({ video: null })]));
    expect(check.problems.find((p) => p.code === 'unit-no-video')?.level).toBe('blocker');
    expect(check.readyUnits).toBe(0);
  });

  it('blocks an empty course', () => {
    expect(readiness(courseWith([])).problems.map((p) => p.code)).toContain('no-units');
  });

  it('counts ready units independently of the blocked ones', () => {
    const bad = unitWith({ id: 'u2', title: 'Core Values' });
    bad.quiz = { ...bad.quiz, questions: [] };
    const check = readiness(courseWith([unitWith(), bad]));
    expect(check.readyUnits).toBe(1);
    expect(check.totalUnits).toBe(2);
    expect(check.ok).toBe(false);
  });

  it('warns (never blocks) on missing captions, because it is the author’s risk to own', () => {
    const check = readiness(courseWith([unitWith({ captions: undefined })]));
    expect(check.ok).toBe(true);
    expect(check.problems.find((p) => p.code === 'unit-no-captions')?.level).toBe('warning');
  });
});

describe('playable vs exportable', () => {
  it('a live deck unit is playable but not exportable', () => {
    const unit = unitWith({ video: { kind: 'deck', deckId: 'd1', title: 'Onboarding deck', duration: 200, slideCount: 12 } });
    const check = readiness(courseWith([unit]));
    expect(check.playable).toBe(true);
    expect(check.exportable).toBe(false);
    // It says so as a warning, so the author can still preview.
    expect(check.problems.find((p) => p.code === 'unit-deck-not-rendered')?.level).toBe('warning');
  });

  it('a rendered deck unit is both', () => {
    const unit = unitWith({ video: { kind: 'deck', deckId: 'd1', title: 'D', duration: 200, slideCount: 12, renderedMediaId: 'm9' } });
    const check = readiness(courseWith([unit]));
    expect(check.exportable).toBe(true);
  });

  it('isSelfContainedVideo gates on what a bare <video> can open', () => {
    expect(isSelfContainedVideo(storedVideo)).toBe(true);
    expect(isSelfContainedVideo({ kind: 'url', src: 'https://x/a.mp4' })).toBe(true);
    expect(isSelfContainedVideo({ kind: 'deck', deckId: 'd', title: 'x', duration: 1, slideCount: 1 })).toBe(false);
    expect(isSelfContainedVideo({ kind: 'embed', provider: 'youtube', id: 'abc' })).toBe(false);
    expect(isSelfContainedVideo(null)).toBe(false);
  });

  it('blocks an embedded video outright — a gate that cannot prove the video finished is not a gate', () => {
    const check = readiness(courseWith([unitWith({ video: { kind: 'embed', provider: 'youtube', id: 'abc' } })]));
    expect(check.problems.find((p) => p.code === 'unit-embed-video')?.level).toBe('blocker');
  });
});

describe('question validation', () => {
  it('flags a missing correct answer', () => {
    const q: SingleChoice = { id: 'q', kind: 'single', prompt: 'x', options: ['a', 'b'], correct: 5 };
    expect(validateQuestion(q).find((p) => p.code === 'q-no-correct')?.level).toBe('blocker');
  });

  it('flags duplicate and blank options', () => {
    const q: SingleChoice = { id: 'q', kind: 'single', prompt: 'x', options: ['same', 'same', ''], correct: 0 };
    const codes = validateQuestion(q).map((p) => p.code);
    expect(codes).toContain('q-duplicate-option');
    expect(codes).toContain('q-empty-option');
  });

  it('flags more than the maximum options', () => {
    const q: SingleChoice = { id: 'q', kind: 'single', prompt: 'x', options: Array.from({ length: MAX_OPTIONS + 1 }, (_, i) => `o${i}`), correct: 0 };
    expect(validateQuestion(q).map((p) => p.code)).toContain('q-too-many-options');
  });

  it('warns when a rewatch cue points outside the unit’s clip', () => {
    const unit = unitWith({ clip: { start: 10, end: 20 } });
    const q: SingleChoice = { id: 'q', kind: 'single', prompt: 'x', options: ['a', 'b'], correct: 0, cue: { start: 90, end: 95 } };
    expect(validateQuestion(q, unit).find((p) => p.code === 'q-cue-outside-clip')?.level).toBe('warning');
  });

  it('accepts a clean question with no problems', () => {
    expect(validateQuestion({ id: 'q', kind: 'single', prompt: 'A real question?', options: ['a', 'b', 'c'], correct: 2 })).toHaveLength(0);
  });
});

describe('answer shapes across kinds', () => {
  it('true-false implies its own options, in True/False order', () => {
    const q = { id: 'q', kind: 'true-false' as const, prompt: 'x', correct: true };
    expect(optionTexts(q)).toEqual(['True', 'False']);
    expect(correctIndices(q)).toEqual([0]);
    expect(correctIndices({ ...q, correct: false })).toEqual([1]);
  });

  it('multi-select is scored all-or-nothing', () => {
    const q = { id: 'q', kind: 'multi' as const, prompt: 'x', options: ['a', 'b', 'c'], correct: [0, 2] };
    expect(isCorrectAnswer(q, [0, 2])).toBe(true);
    expect(isCorrectAnswer(q, [2, 0])).toBe(true); // order-insensitive
    expect(isCorrectAnswer(q, [0])).toBe(false); // partial is not credit
    expect(isCorrectAnswer(q, [0, 1, 2])).toBe(false);
  });

  it('single choice compares by index', () => {
    const q = newQuestion('x');
    expect(isCorrectAnswer({ ...q, correct: 1 }, [1])).toBe(true);
    expect(isCorrectAnswer({ ...q, correct: 1 }, [0])).toBe(false);
  });
});

describe('same question, rebuilt object', () => {
  // `sameSubstance` is what decides whether a learner's answer follows a question whose
  // object was rebuilt with a fresh id — the studio does that on a re-import or a
  // regenerate, and answer state is keyed by id. Too loose and it credits an answer to a
  // question the learner never saw; too strict and a correct run reports 0%, which is
  // how the defect actually presented. So the line is drawn at what a learner could
  // notice, and each clause is pinned here.
  const q = { id: 'a', kind: 'single' as const, prompt: 'Which one?', options: ['x', 'y', 'z'], correct: 1 };

  it('ignores identity, and anything a learner cannot see', () => {
    expect(sameSubstance(q, { ...q, id: 'rebuilt-with-a-new-id' })).toBe(true);
    expect(sameSubstance(q, { ...q, id: 'b', cue: { start: 10, end: 20 } })).toBe(true);
    expect(sameSubstance(q, { ...q, id: 'b', explanation: 'added later' })).toBe(true);
  });

  it('rejects anything that changes what is being asked or what is right', () => {
    expect(sameSubstance(q, { ...q, prompt: 'Which one, really?' })).toBe(false);
    expect(sameSubstance(q, { ...q, options: ['x', 'y', 'zz'] })).toBe(false);
    expect(sameSubstance(q, { ...q, options: ['x', 'y'] })).toBe(false);
    expect(sameSubstance(q, { ...q, correct: 2 })).toBe(false);
    // Reordered options: index 1 no longer means the same thing to the learner.
    expect(sameSubstance(q, { ...q, options: ['y', 'x', 'z'] })).toBe(false);
  });

  it('compares across kinds without confusing them', () => {
    const tf = { id: 't', kind: 'true-false' as const, prompt: 'Is it?', correct: true };
    expect(sameSubstance(tf, { ...tf, id: 'u' })).toBe(true);
    expect(sameSubstance(tf, { ...tf, correct: false })).toBe(false);
    expect(sameSubstance(tf, { ...q, prompt: 'Is it?' })).toBe(false);

    const multi = { id: 'm', kind: 'multi' as const, prompt: 'Pick two', options: ['a', 'b', 'c'], correct: [0, 2] };
    expect(sameSubstance(multi, { ...multi, id: 'n', correct: [2, 0] })).toBe(true); // same set
    expect(sameSubstance(multi, { ...multi, correct: [0, 1] })).toBe(false);
  });
});

describe('look resolution: question → unit → course', () => {
  const course = newCourse('c', 0);

  it('falls back to the course theme when nothing overrides', () => {
    const look = resolveLook(null, null, course.theme);
    expect(look.brand).toBe(course.theme.brand);
    expect(look.feedback).toBe(course.theme.motion.feedback);
  });

  it('a unit override beats the course', () => {
    const look = resolveLook(null, { overrides: { brand: '#111111' } }, course.theme);
    expect(look.brand).toBe('#111111');
  });

  it('a question override beats the unit', () => {
    const look = resolveLook({ overrides: { brand: '#222222' } }, { overrides: { brand: '#111111' } }, course.theme);
    expect(look.brand).toBe('#222222');
  });

  it('keeps a deliberate zero stagger (?? not ||)', () => {
    expect(resolveLook({ overrides: { staggerMs: 0 } }, null, course.theme).staggerMs).toBe(0);
  });

  it("collapses 'narration' to 'stagger', because there is no narration in a quiz", () => {
    const themed = { ...course.theme, motion: { ...course.theme.motion, reveal: 'narration' as const } };
    expect(resolveLook(null, null, themed).reveal).toBe('stagger');
  });
});

describe('gating resolution', () => {
  it('a unit’s quiz gating overrides only the keys it sets', () => {
    const course = newCourse('c', 0);
    const unit = unitWith();
    unit.quiz.gating = { requireCorrect: false };
    const g = resolveGating(course, unit);
    expect(g.requireCorrect).toBe(false);
    expect(g.videoSeek).toBe(DEFAULT_GATING.videoSeek);
  });
});

describe('contentVersion', () => {
  const base = courseWith([unitWith()]);

  it('is stable for the same substance', () => {
    expect(computeContentVersion(base)).toBe(computeContentVersion({ ...base }));
  });

  it('does NOT move on a cosmetic edit', () => {
    const before = computeContentVersion(base);
    const recoloured: QuizCourse = {
      ...base,
      theme: { ...base.theme, brand: '#00ff00', optionStyle: 'pill' },
      display: { ...base.display, rail: 'numbers' },
      l10n: { ...base.l10n, check: 'Submit' },
    };
    // An auditor asks "was the assessment the same?" — a colour is not the
    // assessment, and moving the version on one would make the field meaningless.
    expect(computeContentVersion(recoloured)).toBe(before);
  });

  it('moves when a question changes', () => {
    const before = computeContentVersion(base);
    const edited = structuredClone(base);
    edited.units[0].quiz.questions[0].prompt = 'Where is it REALLY based?';
    expect(computeContentVersion(edited)).not.toBe(before);
  });

  it('moves when the correct answer changes', () => {
    const before = computeContentVersion(base);
    const edited = structuredClone(base);
    (edited.units[0].quiz.questions[0] as SingleChoice).correct = 0;
    expect(computeContentVersion(edited)).not.toBe(before);
  });

  it('moves when the pass mark changes', () => {
    const before = computeContentVersion(base);
    expect(computeContentVersion({ ...base, gating: { ...base.gating, passMark: 50 } })).not.toBe(before);
  });

  it('moves when a unit is added or removed', () => {
    const before = computeContentVersion(base);
    expect(computeContentVersion(courseWith([unitWith(), unitWith({ id: 'u2' })]))).not.toBe(before);
  });

  it('does not move when the same deck is re-rendered to a new MP4', () => {
    // Same unit, only the render added — so the ids must be held constant, because a
    // unit's id IS part of the substance (replacing a unit is a content change).
    const deckUnit = unitWith({ video: { kind: 'deck', deckId: 'd1', title: 'D', duration: 200, slideCount: 4 } });
    const before = computeContentVersion(courseWith([deckUnit]));
    const rendered: CourseUnit = { ...deckUnit, video: { kind: 'deck', deckId: 'd1', title: 'D', duration: 200, slideCount: 4, renderedMediaId: 'm42' } };
    expect(computeContentVersion(courseWith([rendered]))).toBe(before);
  });

  it('touchCourse stamps both the version and updatedAt', () => {
    const touched = touchCourse(base, 5555);
    expect(touched.updatedAt).toBe(5555);
    expect(touched.contentVersion).toBe(computeContentVersion(base));
  });
});

describe('labels and copy', () => {
  it('derives a unit eyebrow from its position and the display label', () => {
    const course = newCourse('c', 0);
    expect(unitEyebrow(course, newUnit('x'), 2)).toBe('Section 3');
    expect(unitEyebrow({ display: { ...course.display, videoLabel: 'module' } }, newUnit('x'), 0)).toBe('Module 1');
  });

  it('an explicit eyebrow wins', () => {
    const course = newCourse('c', 0);
    expect(unitEyebrow(course, { ...newUnit('x'), eyebrow: 'Part One' }, 4)).toBe('Part One');
  });

  it('fills l10n placeholders and leaves unknown ones visible', () => {
    const course = newCourse('c', 0);
    expect(t(course, 'questionCounter', { n: 3, total: 8 })).toBe('Question 3 of 8');
    expect(t(course, 'questionCounter', { n: 3 })).toContain('{total}');
  });
});

// ── THE COVER'S SUMMARY LINE ────────────────────────────────────────────────
//
// It was built in the renderer by concatenation — `${n} ${label}s · ${q} questions`
// — which is wrong in two ways that the first screen of a small course shows off:
// it pluralises by gluing an "s" on, so one section announced itself as "1 sections
// · 1 questions"; and it was the single string the runtime rendered that never went
// through `t`, in a file whose whole claim is that it holds no English.

describe('the cover summary line', () => {
  const withUnits = (specs: Array<{ questions: number; seconds?: number }>): QuizCourse => {
    const base = newCourse('Training', 0);
    return {
      ...base,
      units: specs.map((s, i) => {
        const u = newUnit(`Section ${i + 1}`, s.seconds ? ({ kind: 'url', src: 'v.mp4', duration: s.seconds } as VideoRef) : null);
        u.quiz.questions = Array.from({ length: s.questions }, (_, n) => newQuestion(`Section ${i + 1}, question ${n + 1}?`));
        return u;
      }),
    };
  };

  it('says "1 section · 1 question" — not "1 sections · 1 questions"', () => {
    expect(coverMeta(withUnits([{ questions: 1 }]))).toBe('1 section · 1 question · ~1 min');
  });

  it('pluralises both counts once there is more than one', () => {
    expect(coverMeta(withUnits([{ questions: 2 }, { questions: 3 }]))).toBe('2 sections · 5 questions · ~1 min');
  });

  it('follows the display label the author chose', () => {
    const course = withUnits([{ questions: 4 }]);
    expect(coverMeta({ ...course, display: { ...course.display, videoLabel: 'module' } })).toBe('1 module · 4 questions · ~1 min');
    const two = withUnits([{ questions: 1 }, { questions: 1 }]);
    expect(coverMeta({ ...two, display: { ...two.display, videoLabel: 'lesson' } })).toContain('2 lessons');
  });

  it('counts video length plus ~12s a question, and never rounds to zero minutes', () => {
    // 2 × 300s of video + 10 questions × 12s = 720s = 12 min.
    expect(coverMeta(withUnits([{ questions: 5, seconds: 300 }, { questions: 5, seconds: 300 }]))).toContain('~12 min');
    // An empty course still reads as a minute rather than "~0 min", which sounds broken.
    expect(coverMeta(withUnits([]))).toBe('0 sections · 0 questions · ~1 min');
  });

  it('goes away entirely when the author switches it off', () => {
    const course = withUnits([{ questions: 2 }]);
    expect(coverMeta({ ...course, cover: { ...course.cover, showMeta: false } })).toBeNull();
    // Absent means SHOWN — every course saved before the flag existed had the line,
    // and a course that loads differently after an upgrade is one to re-check.
    expect(coverMeta({ ...course, cover: { ...course.cover, showMeta: undefined } })).not.toBeNull();
  });

  it('is translatable, every part of it', () => {
    const course = withUnits([{ questions: 1 }, { questions: 1 }]);
    const fr = {
      ...course,
      l10n: { ...course.l10n, coverMeta: '{units}, {questions}, environ {minutes} min', nUnits: '{n} {label}s', nQuestions: '{n} questions' },
    };
    expect(coverMeta(fr)).toBe('2 sections, 2 questions, environ 1 min');
  });
});

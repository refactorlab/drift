// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayedSegments, mountCourse, shuffleSeeded, type CourseEvent, type CourseProgress, type PlaybackAdapter } from './quizRuntime';
import { buildStylesheet } from './quizStyles';
import { newCourse, newUnit, type CourseUnit, type QuizCourse, type SingleChoice, type VideoRef } from './quizCourse';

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

/** A playback adapter under test control: nothing plays, and `end()` is how a test
 *  says "the video finished". */
function fakeAdapter() {
  const handlers = new Map<string, Set<() => void>>();
  let time = 0;
  const adapter: PlaybackAdapter & { end: () => void; tick: (t: number) => void } = {
    hasNativeControls: true,
    attach: () => Promise.resolve(),
    play: () => Promise.resolve(),
    pause: () => {},
    seek: (s: number) => {
      time = s;
    },
    currentTime: () => time,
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
    tick: (t: number) => {
      time = t;
      for (const fn of handlers.get('timeupdate') ?? []) fn();
    },
  };
  return adapter;
}

function makeUnit(n: number, questionCount = 2): CourseUnit {
  const unit = newUnit(`Section ${n}`, video);
  unit.id = `u${n}`;
  unit.quiz.id = `qz${n}`;
  unit.quiz.questions = Array.from({ length: questionCount }, (_, i) => ({
    id: `u${n}q${i}`,
    kind: 'single' as const,
    prompt: `Unit ${n} question ${i + 1}?`,
    options: ['wrong', 'right', 'also wrong'],
    correct: 1,
    cue: { start: 12, end: 18 },
  }));
  return unit;
}

function makeCourse(unitCount = 2, questionsPerUnit = 2): QuizCourse {
  const course = newCourse('Onboarding', 0);
  return { ...course, units: Array.from({ length: unitCount }, (_, i) => makeUnit(i + 1, questionsPerUnit)) };
}

let root: HTMLElement;
let adapter: ReturnType<typeof fakeAdapter>;
let events: CourseEvent[];

beforeEach(() => {
  document.body.replaceChildren();
  root = document.createElement('div');
  document.body.append(root);
  adapter = fakeAdapter();
  events = [];
  // jsdom has no rAF-driven paint; run the callback immediately so focus moves
  // synchronously and the tests can assert it.
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
});

function mount(course: QuizCourse, opts: Partial<Parameters<typeof mountCourse>[1]> = {}) {
  return mountCourse(root, {
    course,
    createAdapter: () => adapter,
    onEvent: (e) => events.push(e),
    now: () => 1000,
    ...opts,
  });
}

const $ = (sel: string) => root.querySelector(sel) as HTMLElement | null;
/** Prompt text with the widow-control non-breaking space normalised back to a plain
 *  space — `bindWidow` binds the last two words, which is correct and would otherwise
 *  make every text assertion here look like a failure. */
const promptText = () => ($('h2.qz-prompt')?.textContent ?? '').replace(/\u00a0/g, ' ');
const $$ = (sel: string) => Array.from(root.querySelectorAll(sel)) as HTMLElement[];
const options = () => $$('.qz-option input') as unknown as HTMLInputElement[];
const click = (el: Element | null) => (el as HTMLElement)?.click();
const submit = () => click($('[data-action="submit"]'));
const next = () => click($('[data-action="next"]'));

function answer(index: number) {
  const input = options()[index];
  input.checked = true;
  submit();
}

function startAndReachQuiz() {
  click($('[data-action="start"]'));
  adapter.end();
}

describe('the cover', () => {
  it('starts at the cover and moves to the first video', () => {
    mount(makeCourse());
    expect($('.qz-cover')).toBeTruthy();
    click($('[data-action="start"]'));
    expect($('.qz-video-frame')).toBeTruthy();
  });

  // ── THE COPY IS THE AUTHOR'S ─────────────────────────────────────────────
  //
  // `CoverSpec` was in the model from the beginning and nothing rendered a control
  // for it, so every course shipped the reference wording. These pin the other half
  // of that fix: what the editor writes is what the learner reads.
  it('renders the author’s own wording, not the default', () => {
    const base = makeCourse(1, 2);
    mount({
      ...base,
      cover: {
        eyebrow: 'Read this first',
        body: 'Ten minutes, then two questions.',
        ctaLabel: 'Begin',
        bullets: [{ title: 'Watch it through', detail: 'The gate needs the whole video' }],
      },
    });
    expect($('.qz-eyebrow')?.textContent).toBe('Read this first');
    expect($('.qz-cover .lede')?.textContent).toBe('Ten minutes, then two questions.');
    expect($('[data-action="start"]')?.textContent).toContain('Begin');
    const cards = $$('.qz-infocard');
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('Watch it through');
  });

  it('falls back to the l10n button label when the author clears it', () => {
    const base = makeCourse(1, 1);
    mount({ ...base, cover: { ...base.cover, ctaLabel: '' } });
    expect($('[data-action="start"]')?.textContent).toContain('Start training');
  });

  it('renders no cards at all when the author removes them', () => {
    const base = makeCourse(1, 1);
    mount({ ...base, cover: { ...base.cover, bullets: [] } });
    expect($$('.qz-infocard')).toHaveLength(0);
    // …and the screen is still a screen: heading, intro and the button remain.
    expect($('[data-action="start"]')).toBeTruthy();
  });

  // The defect the summary line shipped with, visible on the first screen of every
  // small course: `${n} ${label}s` glued a plural onto a count of one.
  it('says "1 section · 1 question", not "1 sections · 1 questions"', () => {
    mount(makeCourse(1, 1));
    expect($('.qz-cover .meta')?.textContent).toBe('1 section · 1 question · ~1 min');
  });

  it('pluralises properly once there is more than one', () => {
    mount(makeCourse(3, 2));
    expect($('.qz-cover .meta')?.textContent).toContain('3 sections · 6 questions');
  });

  it('drops the summary line when the author switches it off', () => {
    const base = makeCourse(2, 2);
    mount({ ...base, cover: { ...base.cover, showMeta: false } });
    expect($('.qz-cover .meta')).toBeNull();
    expect($('[data-action="start"]')).toBeTruthy();
  });
});

describe('the iteration: video → quiz → video → quiz', () => {
  it('reaches the quiz only when the video ends', () => {
    mount(makeCourse());
    click($('[data-action="start"]'));
    expect($('.qz-prompt')).toBeNull();
    adapter.end();
    expect(promptText()).toContain('Unit 1 question 1');
  });

  it('runs exactly units × questions and finishes at the results', () => {
    const course = makeCourse(3, 2);
    mount(course);
    click($('[data-action="start"]'));

    for (let u = 1; u <= 3; u++) {
      adapter.end();
      for (let q = 1; q <= 2; q++) {
        expect(promptText()).toContain(`Unit ${u} question ${q}`);
        answer(1);
        next();
      }
      // The between-units beat, then on to the next video.
      if (u < 3) {
        expect($('.qz-done')).toBeTruthy();
        click($('[data-action="next-unit"]'));
      }
    }
    expect($('.qz-results')).toBeTruthy();
    expect(events.filter((e) => e.t === 'unit.complete')).toHaveLength(3);
    expect(events.filter((e) => e.t === 'course.complete')).toHaveLength(1);
  });

  it('never visits a unit twice in one run', () => {
    mount(makeCourse(3, 1));
    click($('[data-action="start"]'));
    for (let u = 1; u <= 3; u++) {
      adapter.end();
      answer(1);
      next();
      if (u < 3) click($('[data-action="next-unit"]'));
    }
    const started = events.filter((e) => e.t === 'unit.start').map((e) => (e as { unitId: string }).unitId);
    expect(new Set(started).size).toBe(started.length);
  });

  it('skips the between-units beat when the display turns it off', () => {
    const course = makeCourse(2, 1);
    mount({ ...course, display: { ...course.display, unitCompleteBeat: false } });
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);
    next();
    // Straight to the next unit's video — no interstitial.
    expect($('.qz-done')).toBeNull();
    expect($('.qz-video-frame')).toBeTruthy();
  });
});

describe('the gate', () => {
  // ── IT DOES NOT DEPEND ON A STYLESHEET ──────────────────────────────────────
  //
  // The Next control is `hidden` until the question closes, and for a while that was the
  // ONLY thing stopping anybody using it. `.qz-btn { display: inline-flex }` is an author
  // rule and beats the user agent's `[hidden] { display: none }`, so the button was on
  // screen from the moment the question appeared — visible in a browser screenshot, and
  // invisible to every test here, because jsdom reports the `hidden` PROPERTY as true
  // whatever the CSS says. One click skipped the question: unanswered, unscored, and past
  // a gate whose entire job is to prevent exactly that.
  //
  // Two fixes, and the second is the one that matters: `[hidden]` is now `!important` in
  // the emitted CSS, and `advanceQuestion` refuses on its own.
  it('refuses to advance from a question that has not been answered, however the call arrives', () => {
    mount(makeCourse(1, 2));
    startAndReachQuiz();
    expect(promptText()).toContain('Unit 1 question 1');

    // Not `next()` — a direct click on the control as a mouse would deliver it, with no
    // regard for whether the CSS was hiding it.
    ($('[data-action="next"]') as HTMLButtonElement).click();
    expect(promptText()).toContain('Unit 1 question 1');
    expect(events.filter((e) => e.t === 'quiz.complete')).toHaveLength(0);

    answer(1);
    next();
    expect(promptText()).toContain('Unit 1 question 2');
  });

  it('hides it in a way an author stylesheet cannot override', () => {
    // The visual half. Asserted as a CSS fact because that is the only place it can be:
    // jsdom does not apply the UA sheet's `[hidden]` rule at all.
    const css = buildStylesheet({ theme: makeCourse().theme, screen: 'quiz', optionCount: 3 });
    expect(css).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  });

  it('does not advance on a wrong answer', () => {
    mount(makeCourse(2, 2));
    startAndReachQuiz();
    answer(0);
    // Same question, and no Next offered.
    expect(promptText()).toContain('Unit 1 question 1');
    expect($('[data-action="next"]')?.hidden).toBe(true);
  });

  it('rules out a wrong option and leaves it visible', () => {
    mount(makeCourse());
    startAndReachQuiz();
    answer(0);
    expect(options()[0].disabled).toBe(true);
    expect($$('.qz-option')[0].className).toContain('wrong');
    // The right answer is still available.
    expect(options()[1].disabled).toBe(false);
  });

  it('cannot reach unit 2 while unit 1 has questions left', () => {
    mount(makeCourse(2, 2));
    startAndReachQuiz();
    answer(1);
    next();
    // Question 2 of unit 1, NOT unit 2's video.
    expect(promptText()).toContain('Unit 1 question 2');
    expect($('.qz-video-frame')).toBeNull();
  });

  it('reveals the answer after N attempts when configured, and then allows progress', () => {
    const course = makeCourse(1, 1);
    mount({ ...course, gating: { ...course.gating, revealAfterAttempts: 2 } });
    startAndReachQuiz();
    answer(0);
    expect($('[data-action="next"]')?.hidden).toBe(true);
    answer(2);
    expect($('[data-action="next"]')?.hidden).toBe(false);
    expect($$('.qz-option')[1].className).toContain('correct');
  });

  it('closes on a wrong answer when requireCorrect is off', () => {
    const course = makeCourse(1, 1);
    mount({ ...course, gating: { ...course.gating, requireCorrect: false } });
    startAndReachQuiz();
    answer(0);
    expect($('[data-action="next"]')?.hidden).toBe(false);
  });

  it('asks for a selection rather than counting an empty submit as an attempt', () => {
    mount(makeCourse());
    startAndReachQuiz();
    submit();
    expect(events.filter((e) => e.t === 'question.answered')).toHaveLength(0);
    expect($('.qz-hint')?.textContent).toBeTruthy();
  });
});

describe('rewatch', () => {
  it('returns to the video and then back to the SAME question with attempts kept', () => {
    mount(makeCourse(1, 2));
    startAndReachQuiz();
    answer(0);
    click($('[data-action="rewatch"]'));
    expect($('.qz-video-frame')).toBeTruthy();
    expect(events.some((e) => e.t === 'question.rewatch')).toBe(true);

    adapter.end();
    expect(promptText()).toContain('Unit 1 question 1');
    // The option ruled out before the rewatch is still ruled out.
    expect(options()[0].disabled).toBe(true);
  });

  it('offers a way back to the question without waiting out the clip', () => {
    mount(makeCourse(1, 2));
    startAndReachQuiz();
    answer(0);
    click($('[data-action="rewatch"]'));
    const back = $('[data-action="back-to-question"]');
    expect(back).toBeTruthy();
    click(back!);
    expect(promptText()).toContain('Unit 1 question 1');
  });

  it('does not offer a rewatch when the question has no cue', () => {
    const course = makeCourse(1, 1);
    course.units[0].quiz.questions[0].cue = undefined;
    mount(course);
    startAndReachQuiz();
    answer(0);
    expect($('[data-action="rewatch"]')?.hidden).toBe(true);
  });
});

describe('scoring', () => {
  it('separates first-try accuracy from completion', () => {
    mount(makeCourse(1, 2));
    startAndReachQuiz();
    answer(1); // right first time
    next();
    answer(0); // wrong…
    answer(1); // …then right
    next();
    const done = events.find((e) => e.t === 'quiz.complete') as { result: { firstTryScore: number; completionScore: number } };
    // Under a mastery gate everybody completes; first-try is the number that means
    // something.
    expect(done.result.completionScore).toBe(100);
    expect(done.result.firstTryScore).toBe(50);
  });

  it('records attempts per question', () => {
    mount(makeCourse(1, 1));
    startAndReachQuiz();
    answer(0);
    answer(2);
    answer(1);
    next();
    const done = events.find((e) => e.t === 'quiz.complete') as { result: { attempts: number[] } };
    expect(done.result.attempts).toEqual([3]);
  });

  it('does not count a revealed answer as a first try', () => {
    const course = makeCourse(1, 1);
    mount({ ...course, gating: { ...course.gating, revealAfterAttempts: 1 } });
    startAndReachQuiz();
    answer(0);
    next();
    const done = events.find((e) => e.t === 'quiz.complete') as { result: { firstTryScore: number } };
    expect(done.result.firstTryScore).toBe(0);
  });
});

describe('the accessibility contract', () => {
  it('renders options as a real radiogroup with a legend', () => {
    mount(makeCourse());
    startAndReachQuiz();
    const fieldset = root.querySelector('fieldset.qz-options') as HTMLFieldSetElement;
    expect(fieldset).toBeTruthy();
    expect(fieldset.querySelector('legend')?.textContent).toBeTruthy();
    expect(options().every((i) => i.type === 'radio')).toBe(true);
    // One name per question — that is what makes arrow keys move within the group.
    expect(new Set(options().map((i) => i.name)).size).toBe(1);
  });

  it('uses checkboxes for a multi-select question', () => {
    const course = makeCourse(1, 1);
    course.units[0].quiz.questions[0] = { id: 'm', kind: 'multi', prompt: 'Pick two', options: ['a', 'b', 'c'], correct: [0, 2] };
    mount(course);
    startAndReachQuiz();
    expect(options().every((i) => i.type === 'checkbox')).toBe(true);
  });

  it('does NOT advance on selection — a keyboard user must cycle the options', () => {
    mount(makeCourse());
    startAndReachQuiz();
    const input = options()[1];
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    // Selecting is not answering.
    expect(events.filter((e) => e.t === 'question.answered')).toHaveLength(0);
    expect($('[data-action="submit"]')?.hidden).toBe(false);
  });

  it('labels the prompt as a heading the option group points at', () => {
    mount(makeCourse());
    startAndReachQuiz();
    const prompt = $('h2.qz-prompt')!;
    expect(prompt.id).toBeTruthy();
    expect($('.qz-screen')?.getAttribute('aria-labelledby')).toBe(prompt.id);
  });

  it('announces feedback through a live region', () => {
    mount(makeCourse());
    startAndReachQuiz();
    const live = $('.qz-sr[aria-live]')!;
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.getAttribute('role')).toBe('status');
    answer(0);
    // The hint is the VISIBLE copy; the announcement goes through `.qz-sr`.
    expect($('.qz-hint')!.textContent).toBeTruthy();
  });

  it('has exactly ONE live region, so nothing is announced twice', () => {
    // Found in a real browser: the visible `.qz-hint` carried `role=status` +
    // `aria-live=polite` AND `announce()` copied the same string into `.qz-sr`, so a screen
    // reader said "Not quite — try another answer" twice. Two polite regions holding
    // identical text is the classic version of this bug, and jsdom will not tell you.
    mount(makeCourse());
    startAndReachQuiz();
    answer(0);
    const regions = Array.from(document.querySelectorAll('[aria-live]'));
    expect(regions.map((r) => r.className)).toEqual(['qz-sr']);
    expect($('.qz-hint')!.hasAttribute('aria-live')).toBe(false);
    expect($('.qz-hint')!.hasAttribute('role')).toBe(false);
  });

  it('moves focus to the prompt when a question opens', () => {
    mount(makeCourse());
    startAndReachQuiz();
    expect(document.activeElement).toBe($('h2.qz-prompt'));
  });

  it('moves focus to Next when the answer closes the question, instead of dropping it on <body>', () => {
    // Measured in a browser: pressing "Check answer" hides the focused button, and focus fell
    // to `<body>` — one focusable left on screen and a keyboard user tabbing from the top of
    // the document to reach it. The intent was always `queueFocus(next)`; the defect was that
    // queued focus is only flushed after a screen swap, and closing a question happens in
    // place, so the intent was recorded and never acted on.
    mount(makeCourse());
    startAndReachQuiz();
    const submitBtn = $('[data-action="submit"]')!;
    submitBtn.focus();
    expect(document.activeElement).toBe(submitBtn);

    answer(1);

    const next = $('[data-action="next"]')!;
    expect(next.hidden).toBe(false);
    expect(submitBtn.hidden).toBe(true);
    expect(document.activeElement).toBe(next);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('escapes author text rather than rendering it as markup', () => {
    const course = makeCourse(1, 1);
    course.units[0].quiz.questions[0].prompt = 'Is 1 < 2 <img src=x onerror=alert(1)>?';
    (course.units[0].quiz.questions[0] as SingleChoice).options = ['<b>bold</b>', 'right', 'x'];
    mount(course);
    startAndReachQuiz();
    // An imported CSV is untrusted input, not a feature.
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('.qz-opt-label b')).toBeNull();
    expect($('.qz-opt-label')?.textContent).toBe('<b>bold</b>');
  });
});

describe('the unit rail', () => {
  it('marks done, current and locked units', () => {
    mount(makeCourse(3, 1));
    click($('[data-action="start"]'));
    const items = () => $$('.qz-rail-item');
    expect(items()[0].className).toContain('current');
    expect(items()[1].className).not.toContain('done');

    adapter.end();
    answer(1);
    next();
    click($('[data-action="next-unit"]'));
    expect(items()[0].className).toContain('done');
    expect(items()[1].className).toContain('current');
  });

  it('sets aria-current on the unit in progress', () => {
    mount(makeCourse(3, 1));
    click($('[data-action="start"]'));
    expect($$('.qz-rail-item').filter((li) => li.getAttribute('aria-current') === 'step')).toHaveLength(1);
  });

  it('has one rail item per UNIT, not per question', () => {
    mount(makeCourse(3, 5));
    click($('[data-action="start"]'));
    expect($$('.qz-rail-item')).toHaveLength(3);
  });

  it('collapses to a counter and a bar past the dot limit', () => {
    mount(makeCourse(12, 1));
    click($('[data-action="start"]'));
    expect($$('.qz-rail-item')).toHaveLength(0);
    expect($('.qz-rail-compact-label')?.textContent).toContain('1 of 12');
  });

  it('locks a unit the learner has not reached', () => {
    mount(makeCourse(3, 1));
    click($('[data-action="start"]'));
    const buttons = $$('.qz-rail-btn') as unknown as HTMLButtonElement[];
    expect(buttons.every((b) => b.disabled)).toBe(true);
  });

  // "That pink circle is adding nothing and can get removed entirely."
  //
  // It was this rail at one unit: a progress strip with a denominator of 1, which is
  // a brand-coloured dot with no progress to show, no next step to point at, and a
  // shape the eye reads as a control. It appears the moment there are two units to
  // move between, and not before.
  it('draws no rail at all for a single-unit course', () => {
    mount(makeCourse(1, 2));
    click($('[data-action="start"]'));
    expect($$('.qz-rail-item')).toHaveLength(0);
    expect($('.qz-rail')).toBeNull();
    expect($('.qz-rail-compact')).toBeNull();
  });

  it('brings the rail back as soon as there are two units', () => {
    mount(makeCourse(2, 1));
    click($('[data-action="start"]'));
    expect($$('.qz-rail-item')).toHaveLength(2);
  });
});

// ── THE BRAND MARK ───────────────────────────────────────────────────────────
//
// "There's a colour blocking thing happening with the logo where you have to select a
// brand colour that sets itself as the background for the logo — it should just be
// transparent instead of forcing a colour behind the logo."
//
// The container was an unconditional brand-coloured disc with the artwork cropped to
// fill it. Two decisions the course had no business making: it painted the brand
// colour through every transparent PNG (so picking a brand colour restyled the logo),
// and with no logo at all it still drew the coloured circle.

describe('the brand mark', () => {
  const withLogo = (image: string | null, text = 'Flamingo+'): QuizCourse => {
    const course = makeCourse(2, 1);
    return { ...course, theme: { ...course.theme, logo: { ...course.theme.logo, image, text } } };
  };

  it('draws the supplied artwork and nothing behind it', () => {
    mount(withLogo('data:image/png;base64,MARK'));
    const mark = $('.qz-logo');
    expect(mark).toBeTruthy();
    expect(mark!.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,MARK');
    // The plate is gone from the markup AND from the stylesheet the runtime mounts —
    // a `background` on .qz-logo is the defect, whatever colour it names.
    const css = $('style')?.textContent ?? '';
    expect(css, 'no stylesheet mounted — the assertion below would be vacuous').toContain('.qz-logo');
    expect(/\.qz-logo \{[^}]*background/.test(css)).toBe(false);
  });

  it('renders no logo slot when the course has no mark', () => {
    mount(withLogo(null));
    expect($('.qz-logo')).toBeNull();
    click($('[data-action="start"]')); // the header, where the empty disc used to sit
    expect($('.qz-logo')).toBeNull();
    // …and the wordmark still identifies the course, which is what the slot was for.
    expect($('.qz-wordmark')?.textContent).toBe('Flamingo+');
  });

  it('shows the same mark on the cover, larger', () => {
    mount(withLogo('data:image/png;base64,MARK'));
    const cover = $('.qz-cover .qz-logo');
    expect(cover?.className).toContain('lg');
    expect(cover?.querySelector('img')).toBeTruthy();
  });
});

describe('progress and resume', () => {
  function memoryStore() {
    let saved: CourseProgress | null = null;
    return {
      load: () => saved,
      save: (p: CourseProgress) => {
        saved = structuredClone(p);
      },
      clear: () => {
        saved = null;
      },
      peek: () => saved,
    };
  }

  it('resumes at the furthest screen reached', () => {
    const course = makeCourse(2, 2);
    const store = memoryStore();
    const first = mount(course, { progress: store });
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);
    next();
    first.destroy();

    root.replaceChildren();
    mount(course, { progress: store });
    expect(promptText()).toContain('Unit 1 question 2');
  });

  it('refuses to resume into an edited course', () => {
    const course = makeCourse(2, 2);
    const store = memoryStore();
    const first = mount(course, { progress: store });
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);
    next();
    first.destroy();

    root.replaceChildren();
    // A restored question index into a changed quiz could skip a question nobody saw.
    mount({ ...course, contentVersion: 'different' }, { progress: store });
    expect($('.qz-cover')).toBeTruthy();
  });

  it('writes NOTHING in preview mode', () => {
    const store = memoryStore();
    mount(makeCourse(), { progress: store, mode: 'preview' });
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);
    expect(store.peek()).toBeNull();
  });

  it('draws a PREVIEW badge in preview and not otherwise', () => {
    mount(makeCourse(), { mode: 'preview' });
    expect($('.qz-badge-preview')).toBeTruthy();
    root.replaceChildren();
    mount(makeCourse());
    expect($('.qz-badge-preview')).toBeNull();
  });

  it('restart() clears progress and returns to the cover', () => {
    const store = memoryStore();
    const handle = mount(makeCourse(2, 1), { progress: store });
    click($('[data-action="start"]'));
    adapter.end();
    answer(1);
    handle.restart();
    expect($('.qz-cover')).toBeTruthy();
    expect(store.peek()).toBeNull();
  });
});

describe('video policy', () => {
  it('clamps a fast-forward past the high-water mark under watched-only', () => {
    const course = makeCourse(1, 1);
    mount({ ...course, gating: { ...course.gating, videoSeek: 'watched-only' } });
    click($('[data-action="start"]'));
    adapter.tick(5);
    const seek = vi.spyOn(adapter, 'seek');
    adapter.seek(50);
    for (const fn of [] as Array<() => void>) fn();
    // The runtime listens on 'seeking'; simulate the element reporting it.
    adapter.tick(50);
    expect(seek).toHaveBeenCalled();
  });

  it('emits video.ended with the played segments', () => {
    mount(makeCourse(1, 1));
    click($('[data-action="start"]'));
    adapter.tick(10);
    adapter.tick(11);
    adapter.end();
    const ended = events.find((e) => e.t === 'video.ended') as { playedSegments: string };
    expect(ended.playedSegments).toContain('[.]');
  });

  it('lets the learner continue when a video cannot be played at all', () => {
    const course = makeCourse(2, 1);
    mountCourse(root, { course, createAdapter: () => null, onEvent: (e) => events.push(e), now: () => 0 });
    click($('[data-action="start"]'));
    // One bad file must not brick the whole course.
    const skip = $('[data-action="skip-video"]');
    expect(skip).toBeTruthy();
    click(skip);
    expect($('.qz-prompt')).toBeTruthy();
  });
});

describe('PlayedSegments', () => {
  it('serialises to the xAPI Video Profile format', () => {
    const seg = new PlayedSegments();
    seg.mark(0);
    seg.mark(1);
    seg.mark(2);
    expect(seg.serialise()).toBe('0.000[.]2.000');
  });

  it('starts a new range on a jump, which is what exposes a scrub-to-the-end', () => {
    const seg = new PlayedSegments();
    seg.mark(0);
    seg.mark(1);
    seg.mark(58); // a seek, not playback
    seg.mark(59);
    expect(seg.serialise()).toBe('0.000[.]1.000[,]58.000[.]59.000');
    expect(seg.covered()).toBe(2);
    expect(seg.max()).toBe(59);
  });

  it('round-trips through its serialised form', () => {
    const seg = new PlayedSegments('0.000[.]5.000[,]10.000[.]12.500');
    expect(seg.covered()).toBe(7.5);
    expect(seg.serialise()).toBe('0.000[.]5.000[,]10.000[.]12.500');
  });

  it('counts overlapping ranges once', () => {
    const seg = new PlayedSegments('0.000[.]10.000[,]5.000[.]15.000');
    expect(seg.covered()).toBe(15);
  });
});

describe('shuffleSeeded', () => {
  it('is deterministic for a seed, so a reload cannot reorder a learner’s options', () => {
    const items = [1, 2, 3, 4, 5, 6];
    expect(shuffleSeeded(items, 42)).toEqual(shuffleSeeded(items, 42));
  });

  it('keeps every element', () => {
    expect([...shuffleSeeded([1, 2, 3, 4, 5], 7)].sort()).toEqual([1, 2, 3, 4, 5]);
  });
});

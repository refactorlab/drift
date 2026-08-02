// @vitest-environment jsdom
//
// THE BUG THIS FILE EXISTS FOR: typing in a question's prompt stalled, visibly, per
// character.
//
// The cause was one entry in a `useMemo` signature. `CoursePreview` remounted whenever a
// "structural" key changed, and that key included `q.prompt` — so every keystroke ran
// `handle.destroy()` and a fresh `mountCourse()`. Per character that meant:
//
//   • the whole preview DOM torn down and rebuilt,
//   • a ~30 KB stylesheet assigned to a <style> element, forcing a re-parse,
//   • a playback adapter constructed — and for a section backed by a presentation, an
//     IndexedDB read plus re-rasterising every icon in the deck.
//
// None of it was visible in a profile as "slow code"; it was correct code doing an
// expensive thing far too often. So the fix is a contract, and a contract needs a test:
//
//   1. Editing CONTENT must not remount. It must call `update()`.
//   2. Only genuinely structural change — which units exist, in what order, what they
//      play — may remount.
//   3. The runtime must not rewrite its stylesheet when the CSS has not changed.
//
// Asserted by counting mounts, which is the only measurement that stays true when the
// machine running the test is fast.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { newCourse, newUnit, type CourseUnit, type QuizCourse, type SingleChoice, type VideoRef } from '../../core/quizCourse';

// Count mounts and updates instead of timing anything.
const mounts = vi.fn();
const updates = vi.fn();
const destroys = vi.fn();

vi.mock('../../core/quizRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core/quizRuntime')>();
  return {
    ...actual,
    mountCourse: (root: HTMLElement, opts: unknown) => {
      mounts();
      const handle = actual.mountCourse(root, opts as Parameters<typeof actual.mountCourse>[1]);
      return {
        ...handle,
        update: (c: QuizCourse) => {
          updates();
          handle.update(c);
        },
        destroy: () => {
          destroys();
          handle.destroy();
        },
      };
    },
  };
});

const { CoursePreview } = await import('./CoursePreview');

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

function unitWith(id: string, questions = 2): CourseUnit {
  const unit = newUnit(`Section ${id}`, video);
  unit.id = id;
  unit.quiz.questions = Array.from({ length: questions }, (_, i) => ({
    id: `${id}q${i}`,
    kind: 'single' as const,
    prompt: `Prompt ${i}`,
    options: ['a', 'b', 'c'],
    correct: 0,
  }));
  return unit;
}

function courseWith(units: CourseUnit[]): QuizCourse {
  return { ...newCourse('Training', 1), units };
}

/** An ASYNC rAF the test flushes by hand. A synchronous stub would model a browser that
 *  does not exist — and would hide the runtime's per-frame coalescing entirely. */
let frameQueue: FrameRequestCallback[] = [];
function flushFrames(): void {
  const q = frameQueue;
  frameQueue = [];
  for (const cb of q) cb(0);
}

beforeEach(() => {
  mounts.mockClear();
  updates.mockClear();
  destroys.mockClear();
  frameQueue = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frameQueue.push(cb);
    return frameQueue.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

describe('editing content updates in place', () => {
  it('does NOT remount when a prompt changes — the bug, pinned', () => {
    const course = courseWith([unitWith('u1')]);
    const { rerender } = render(<CoursePreview course={course} startAt={{ unitIndex: 0, screen: 'quiz', questionIndex: 0 }} />);
    expect(mounts).toHaveBeenCalledTimes(1);

    // Ten characters typed.
    let current = course;
    for (let i = 1; i <= 10; i++) {
      const units = current.units.map((u) => ({
        ...u,
        quiz: { ...u.quiz, questions: u.quiz.questions.map((q, qi) => (qi === 0 ? { ...q, prompt: 'x'.repeat(i) } : q)) },
      }));
      current = { ...current, units };
      rerender(<CoursePreview course={current} startAt={{ unitIndex: 0, screen: 'quiz', questionIndex: 0 }} />);
    }

    // One mount, zero teardowns. Before the fix this was eleven mounts and ten destroys.
    expect(mounts).toHaveBeenCalledTimes(1);
    expect(destroys).not.toHaveBeenCalled();

    // And the redraw is DEBOUNCED: ten characters produce no redraw while typing, then
    // exactly one once the burst settles. Not ten.
    expect(updates).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(updates).toHaveBeenCalledTimes(1);
  });

  it('does not remount for an option edit, a colour, a layout or gating', () => {
    const course = courseWith([unitWith('u1')]);
    const { rerender } = render(<CoursePreview course={course} />);
    mounts.mockClear();

    const withOption: QuizCourse = {
      ...course,
      units: course.units.map((u) => ({
        ...u,
        quiz: { ...u.quiz, questions: u.quiz.questions.map((q, i) => (i === 0 ? ({ ...q, options: ['A!', 'b', 'c'] } as SingleChoice) : q)) },
      })),
    };
    rerender(<CoursePreview course={withOption} />);
    rerender(<CoursePreview course={{ ...withOption, theme: { ...withOption.theme, brand: '#00ff00' } }} />);
    rerender(<CoursePreview course={{ ...withOption, theme: { ...withOption.theme, layoutMode: 'compact' } }} />);
    rerender(<CoursePreview course={{ ...withOption, gating: { ...withOption.gating, passMark: 50 } }} />);
    rerender(<CoursePreview course={{ ...withOption, display: { ...withOption.display, rail: 'numbers' } }} />);

    // All of it is a re-render of one screen. None of it is a new runtime.
    expect(mounts).not.toHaveBeenCalled();
  });

  it('does not remount when a background image is added — the heaviest possible payload', () => {
    const course = courseWith([unitWith('u1')]);
    const { rerender } = render(<CoursePreview course={course} />);
    mounts.mockClear();
    const big = `data:image/png;base64,${'A'.repeat(20_000)}`;
    rerender(<CoursePreview course={{ ...course, theme: { ...course.theme, backgroundImage: big } }} />);
    expect(mounts).not.toHaveBeenCalled();
  });
});

describe('what DOES remount, because the state machine is built on it', () => {
  it('remounts when a unit is added', () => {
    const course = courseWith([unitWith('u1')]);
    const { rerender } = render(<CoursePreview course={course} />);
    mounts.mockClear();
    rerender(<CoursePreview course={courseWith([unitWith('u1'), unitWith('u2')])} />);
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it('remounts when units are reordered', () => {
    const a = unitWith('u1');
    const b = unitWith('u2');
    const { rerender } = render(<CoursePreview course={courseWith([a, b])} />);
    mounts.mockClear();
    rerender(<CoursePreview course={courseWith([b, a])} />);
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it('remounts when a question is added or removed — the machine counts them', () => {
    const { rerender } = render(<CoursePreview course={courseWith([unitWith('u1', 2)])} />);
    mounts.mockClear();
    rerender(<CoursePreview course={courseWith([unitWith('u1', 3)])} />);
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it('remounts when the previewed question changes, because that is a different screen', () => {
    const course = courseWith([unitWith('u1', 3)]);
    const { rerender } = render(<CoursePreview course={course} startAt={{ unitIndex: 0, screen: 'quiz', questionIndex: 0 }} />);
    mounts.mockClear();
    rerender(<CoursePreview course={course} startAt={{ unitIndex: 0, screen: 'quiz', questionIndex: 2 }} />);
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it('remounts when a unit’s video KIND changes, since the adapter differs', () => {
    const course = courseWith([unitWith('u1')]);
    const { rerender } = render(<CoursePreview course={course} />);
    mounts.mockClear();
    const asDeck: QuizCourse = {
      ...course,
      units: course.units.map((u) => ({ ...u, video: { kind: 'deck', deckId: 'd1', title: 'D', duration: 10, slideCount: 2 } })),
    };
    rerender(<CoursePreview course={asDeck} />);
    expect(mounts).toHaveBeenCalledTimes(1);
  });
});

describe('the runtime does not rewrite CSS it has already written', () => {
  it('leaves the <style> element alone when only text changed', async () => {
    const actual = await import('../../core/quizRuntime');
    const root = document.createElement('div');
    document.body.append(root);
    const course = courseWith([unitWith('u1')]);
    const handle = actual.mountCourse(root, {
      course,
      createAdapter: () => null,
      mode: 'preview',
      startAt: { unitIndex: 0, screen: 'quiz', questionIndex: 0 },
      now: () => 0,
    });

    const style = root.querySelector('style')!;
    const before = style.textContent;
    // Watch for a write rather than comparing content: assigning identical text is still
    // a re-parse, which is the cost being avoided.
    let writes = 0;
    const observer = new MutationObserver(() => writes++);
    observer.observe(style, { childList: true, characterData: true, subtree: true });

    handle.update({
      ...course,
      units: course.units.map((u) => ({ ...u, quiz: { ...u.quiz, questions: u.quiz.questions.map((q) => ({ ...q, prompt: 'changed' })) } })),
    });
    flushFrames(); // the redraw is coalesced into a frame; run it

    expect(style.textContent).toBe(before);
    observer.disconnect();
    expect(writes).toBe(0);
    handle.destroy();
  });

  it('DOES rewrite it when the look actually changes', async () => {
    const actual = await import('../../core/quizRuntime');
    const root = document.createElement('div');
    document.body.append(root);
    const course = courseWith([unitWith('u1')]);
    const handle = actual.mountCourse(root, { course, createAdapter: () => null, mode: 'preview', now: () => 0 });
    const style = root.querySelector('style')!;
    flushFrames();
    const before = style.textContent;
    handle.update({ ...course, theme: { ...course.theme, motion: { ...course.theme.motion, feedback: 'shake' } } });
    flushFrames();
    expect(style.textContent).not.toBe(before);
    handle.destroy();
  });
});

// ── the cost of a redraw, and how often it is paid ──────────────────────────

describe('the redraw is coalesced and debounced', () => {
  it('collapses many updates in one frame into ONE redraw', async () => {
    const actual = await import('../../core/quizRuntime');
    const root = document.createElement('div');
    document.body.append(root);
    const course = courseWith([unitWith('u1', 8)]);
    const handle = actual.mountCourse(root, {
      course,
      createAdapter: () => null,
      mode: 'preview',
      startAt: { unitIndex: 0, screen: 'quiz', questionIndex: 0 },
      now: () => 0,
    });
    flushFrames();

    const created = vi.spyOn(document, 'createElement');
    let current = course;
    for (let i = 0; i < 20; i++) {
      current = {
        ...current,
        units: current.units.map((u) => ({
          ...u,
          quiz: { ...u.quiz, questions: u.quiz.questions.map((q, qi) => (qi === 0 ? { ...q, prompt: 'x'.repeat(i) } : q)) },
        })),
      };
      handle.update(current);
    }
    // Nothing has been rebuilt yet — the redraw is queued, not run.
    expect(created).not.toHaveBeenCalled();

    flushFrames();
    const onceRebuilt = created.mock.calls.length;
    expect(onceRebuilt).toBeGreaterThan(0);

    // Twenty more updates in the next frame cost exactly one more redraw, not twenty.
    created.mockClear();
    for (let i = 0; i < 20; i++) handle.update({ ...current, title: `t${i}` });
    flushFrames();
    expect(created.mock.calls.length).toBeLessThanOrEqual(onceRebuilt);

    created.mockRestore();
    handle.destroy();
  });

  it('the coalescing FLAG cannot latch — the bug that stopped redrawing after the first update', async () => {
    // The first cut stored the frame id in the guard variable. With a synchronous rAF the
    // callback cleared it and the id was then written back over it, leaving it truthy
    // forever, so every later update silently early-returned.
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 99;
    });
    const actual = await import('../../core/quizRuntime');
    const root = document.createElement('div');
    document.body.append(root);
    const course = courseWith([unitWith('u1', 2)]);
    const handle = actual.mountCourse(root, { course, createAdapter: () => null, mode: 'preview', now: () => 0 });

    for (const title of ['one', 'two', 'three']) handle.update({ ...course, title });
    // Still redrawing on the third update, not stuck on the first.
    handle.update({ ...course, cover: { ...course.cover, ctaLabel: 'Begin now' } });
    expect(root.textContent).toContain('Begin now');
    handle.destroy();
  });

  it('applyTheme touches NO dom, so a colour drag stays frame-accurate', async () => {
    const actual = await import('../../core/quizRuntime');
    const root = document.createElement('div');
    document.body.append(root);
    const course = courseWith([unitWith('u1', 4)]);
    const handle = actual.mountCourse(root, { course, createAdapter: () => null, mode: 'preview', now: () => 0 });
    flushFrames();

    const created = vi.spyOn(document, 'createElement');
    for (let i = 0; i < 30; i++) handle.applyTheme({ ...course.theme, brand: `#0000${i.toString(16).padStart(2, '0')}` });
    expect(created).not.toHaveBeenCalled();
    // …and it did land: the token is on the root.
    expect(root.style.getPropertyValue('--qz-brand')).toBe('#00001d');
    created.mockRestore();
    handle.destroy();
  });

  it('does not rebuild the stylesheet at all when only text changed', async () => {
    const actual = await import('../../core/quizRuntime');
    const styles = await import('../../core/quizStyles');
    const root = document.createElement('div');
    document.body.append(root);
    const course = courseWith([unitWith('u1', 3)]);
    const handle = actual.mountCourse(root, { course, createAdapter: () => null, mode: 'preview', now: () => 0 });
    flushFrames();

    // Not just "not written" — not BUILT. It is ~200 template strings producing ~30 KB,
    // and none of its inputs change when a prompt does.
    const build = vi.spyOn(styles, 'buildStylesheet');
    handle.update({
      ...course,
      units: course.units.map((u) => ({ ...u, quiz: { ...u.quiz, questions: u.quiz.questions.map((q) => ({ ...q, prompt: 'new' })) } })),
    });
    flushFrames();
    expect(build).not.toHaveBeenCalled();
    build.mockRestore();
    handle.destroy();
  });
});

// ── THE ACTUAL BUG ──────────────────────────────────────────────────────────

describe('an embedded preview never takes focus', () => {
  it('does not move focus when it mounts', async () => {
    // Reported as "typing pauses and stops". It was not slow — the preview was calling
    // `.focus()` on its own heading every time it drew, pulling the caret out of the field
    // being typed into. Three rounds of performance work could not fix a focus bug, and the
    // measurements saying "the JS is fast" were the clue.
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();
    expect(document.activeElement).toBe(field);

    const course = courseWith([unitWith('u1', 3)]);
    render(<CoursePreview course={course} startAt={{ unitIndex: 0, screen: 'quiz', questionIndex: 0 }} />);
    flushFrames();

    expect(document.activeElement).toBe(field);
  });

  it('does not move focus when it REDRAWS — the keystroke case', () => {
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();

    const course = courseWith([unitWith('u1', 3)]);
    const { rerender } = render(<CoursePreview course={course} startAt={{ unitIndex: 0, screen: 'quiz', questionIndex: 0 }} />);
    flushFrames();

    // Type five characters and let the debounced redraw land after each.
    let current = course;
    for (let i = 1; i <= 5; i++) {
      current = {
        ...current,
        units: current.units.map((u) => ({
          ...u,
          quiz: { ...u.quiz, questions: u.quiz.questions.map((q, qi) => (qi === 0 ? { ...q, prompt: 'x'.repeat(i) } : q)) },
        })),
      };
      rerender(<CoursePreview course={current} startAt={{ unitIndex: 0, screen: 'quiz', questionIndex: 0 }} />);
      vi.advanceTimersByTime(200);
      flushFrames();
      // The caret must still be in the author's field after EVERY redraw. Before the fix it
      // survived roughly three characters — the debounce window — and then jumped.
      expect(document.activeElement, `focus was stolen on keystroke ${i}`).toBe(field);
    }
  });

  it('does not move focus when the previewed question changes, which remounts it', () => {
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();
    const course = courseWith([unitWith('u1', 3)]);
    const { rerender } = render(<CoursePreview course={course} startAt={{ unitIndex: 0, screen: 'quiz', questionIndex: 0 }} />);
    flushFrames();
    rerender(<CoursePreview course={course} startAt={{ unitIndex: 0, screen: 'quiz', questionIndex: 2 }} />);
    flushFrames();
    expect(document.activeElement).toBe(field);
  });

  it('the REAL player still manages focus, because there the runtime is the page', async () => {
    // The distinction is not `mode` — the full-tab run is also mode 'preview' (it records
    // nothing) and must absolutely move focus for keyboard and screen-reader users.
    const actual = await import('../../core/quizRuntime');
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();

    const root = document.createElement('div');
    document.body.append(root);
    actual.mountCourse(root, {
      course: courseWith([unitWith('u1', 2)]),
      createAdapter: () => null,
      mode: 'preview',
      startAt: { unitIndex: 0, screen: 'quiz', questionIndex: 0 },
      now: () => 0,
    });
    flushFrames();

    expect(document.activeElement).toBe(root.querySelector('h2.qz-prompt'));
  });
});

// @vitest-environment jsdom
//
// THE WELCOME SCREEN'S EDITOR.
//
// The screen before the first video was the only one in the course whose copy could
// not be changed: `CoverSpec` was in the model from the start, and nothing rendered a
// control for it, so every course ever built shipped the reference prototype's
// wording verbatim — including "Each section has a short quiz" on a one-section
// course with no quiz written yet.
//
// The assertions below are grouped by what would actually go wrong. Two of them are
// invariants rather than features, and both are silent when broken: an edit that does
// not reach the course looks exactly like an edit that did until you reload, and a
// card that moves without taking its detail line reads as a typo rather than a bug.

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { CoverEditor, MAX_COVER_CARDS, isDefaultCover } from './CoverEditor';
import { DEFAULT_COVER, newCourse, newUnit, type QuizCourse } from '../../core/quizCourse';

function setup(over: Partial<QuizCourse> = {}) {
  const base = newCourse('Onboarding', 0);
  const unit = newUnit('Welcome', null);
  unit.quiz.questions = [
    { id: 'q1', kind: 'single', prompt: 'One?', options: ['a', 'b'], correct: 1 },
    { id: 'q2', kind: 'single', prompt: 'Two?', options: ['a', 'b'], correct: 0 },
  ];
  let course: QuizCourse = { ...base, units: [unit], ...over };
  const onChange = vi.fn((next: QuizCourse) => {
    course = next;
  });
  const onPreview = vi.fn();
  const utils = render(<CoverEditor course={course} onChange={onChange} onPreview={onPreview} />);
  /** Re-render with whatever the last onChange produced — the parent's job, done here
   *  so a test can make two edits in a row and see them accumulate.
   *
   *  Spread FIRST and overridden after: `...utils` last would put RTL's own `rerender`
   *  (which takes an element) back on top of this one, and calling it with no argument
   *  unmounts the tree — every query after the first edit then fails with a message
   *  about the field, not about the helper. */
  const rerender = () => utils.rerender(<CoverEditor course={course} onChange={onChange} onPreview={onPreview} />);
  return { ...utils, get course() { return course; }, onChange, onPreview, rerender };
}

const cards = () => screen.getAllByRole('listitem');

describe('the copy fields', () => {
  it('shows the wording that is actually shipping', () => {
    setup();
    expect((screen.getByLabelText('Eyebrow') as HTMLInputElement).value).toBe(DEFAULT_COVER.eyebrow);
    expect((screen.getByLabelText('Intro') as HTMLTextAreaElement).value).toBe(DEFAULT_COVER.body);
    expect((screen.getByLabelText('Button label') as HTMLInputElement).value).toBe(DEFAULT_COVER.ctaLabel);
  });

  it('writes every field through to the course', () => {
    const s = setup();
    for (const [label, value, read] of [
      ['Eyebrow', 'Before you begin', (c: QuizCourse) => c.cover.eyebrow],
      ['Intro', 'Two minutes, then a quiz.', (c: QuizCourse) => c.cover.body],
      ['Button label', 'Begin', (c: QuizCourse) => c.cover.ctaLabel],
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
      s.rerender();
      expect(read(s.course), `${label} did not reach the course`).toBe(value);
    }
  });

  // The heading IS the course name — the same string the field at the top of the tool
  // edits. Bound rather than duplicated: one value, two places to reach it, which is
  // what stops the cover editor from being the one screen you cannot retitle.
  it('edits the heading as the course name', () => {
    const s = setup();
    fireEvent.change(screen.getByLabelText('Heading'), { target: { value: 'Something cool' } });
    expect(s.course.title).toBe('Something cool');
    expect(s.course.cover).toEqual(DEFAULT_COVER);
  });

  // The runtime falls back to the l10n `start` string for an empty button, so the
  // placeholder is not decoration — it is what the learner will actually read.
  it('shows the runtime fallback as the button placeholder', () => {
    setup();
    expect(screen.getByLabelText('Button label').getAttribute('placeholder')).toBe('Start training');
  });
});

describe('the summary line', () => {
  it('previews the exact string the learner gets, counted from the sections', () => {
    setup();
    // One unit and two questions — and the singular that the runtime used to get
    // wrong by gluing an "s" on ("1 sections · 2 questions").
    expect(screen.getByText(/1 section · 2 questions · ~1 min/)).toBeTruthy();
  });

  it('switches off, and says so rather than going blank', () => {
    const s = setup();
    fireEvent.click(screen.getByRole('checkbox', { name: /summary line/i }));
    expect(s.course.cover.showMeta).toBe(false);
    s.rerender();
    expect(screen.queryByText(/1 section · 2 questions/)).toBeNull();
    expect(screen.getByText(/Hidden\./)).toBeTruthy();
  });

  it('treats an absent flag as shown, so an older course loads unchanged', () => {
    const course = newCourse('Old', 0);
    expect('showMeta' in course.cover).toBe(false);
    expect(isDefaultCover(course.cover)).toBe(true);
  });
});

describe('the info cards', () => {
  it('lists the three the design ships with', () => {
    setup();
    expect(cards()).toHaveLength(3);
    expect((within(cards()[0]).getByLabelText('Card 1 title') as HTMLInputElement).value).toBe('Video + quiz');
  });

  it('edits a card in place', () => {
    const s = setup();
    fireEvent.change(screen.getByLabelText('Card 2 detail'), { target: { value: 'Pick one' } });
    expect(s.course.cover.bullets[1].detail).toBe('Pick one');
    // …and leaves its neighbours alone, which a spread over the wrong index would not.
    expect(s.course.cover.bullets[0]).toEqual(DEFAULT_COVER.bullets[0]);
    expect(s.course.cover.bullets[2]).toEqual(DEFAULT_COVER.bullets[2]);
  });

  it('adds an empty card and stops at the layout limit', () => {
    const s = setup();
    for (let i = 3; i < MAX_COVER_CARDS; i++) {
      fireEvent.click(screen.getByRole('button', { name: /add card/i }));
      s.rerender();
    }
    expect(s.course.cover.bullets).toHaveLength(MAX_COVER_CARDS);
    // Past the limit the control is disabled rather than absent: a button that
    // vanishes reads as a bug, one that is disabled reads as a rule.
    expect((screen.getByRole('button', { name: /add card/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('deletes the card you asked for', () => {
    const s = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Delete card 2' }));
    expect(s.course.cover.bullets.map((b) => b.title)).toEqual(['Video + quiz', 'Answer all to advance']);
  });

  // THE INVARIANT. A move must carry the whole card. Swapping titles while the detail
  // lines stay put produces a screen that is wrong in a way that reads as a typo.
  it('moves a card WITH its detail line', () => {
    const s = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Move card 1 down' }));
    expect(s.course.cover.bullets.slice(0, 2)).toEqual([DEFAULT_COVER.bullets[1], DEFAULT_COVER.bullets[0]]);
  });

  it('moves with alt+arrow, so a reorder never needs the mouse', () => {
    const s = setup();
    fireEvent.keyDown(screen.getByLabelText('Card 3 title'), { key: 'ArrowUp', altKey: true });
    expect(s.course.cover.bullets.map((b) => b.title)).toEqual(['Video + quiz', 'Answer all to advance', 'One correct answer']);
  });

  it('cannot move a card off either end', () => {
    setup();
    expect((screen.getByRole('button', { name: 'Move card 1 up' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Move card 3 down' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('survives having no cards at all', () => {
    const s = setup({ cover: { ...DEFAULT_COVER, bullets: [] } });
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.getByText(/No cards/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /add card/i }));
    expect(s.course.cover.bullets).toHaveLength(1);
  });
});

describe('getting back to the default wording', () => {
  it('offers no reset while nothing has been changed', () => {
    setup();
    expect(screen.queryByRole('button', { name: /reset wording/i })).toBeNull();
    expect(screen.getByText('Default wording')).toBeTruthy();
  });

  it('offers one the moment it has, and restores every field', () => {
    const s = setup();
    fireEvent.change(screen.getByLabelText('Eyebrow'), { target: { value: 'Read this first' } });
    s.rerender();
    expect(screen.getByText('Edited')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /reset wording/i }));
    expect(s.course.cover).toEqual(DEFAULT_COVER);
    // A DEEP copy: the restored bullets must not alias the module constant, or an
    // edit to this course would rewrite the defaults for every course after it.
    s.rerender();
    fireEvent.change(screen.getByLabelText('Card 1 title'), { target: { value: 'Mutated' } });
    expect(DEFAULT_COVER.bullets[0].title).toBe('Video + quiz');
  });

  it('counts a hidden summary line as an edit', () => {
    // Otherwise the reset button disappears while a setting is still off the default,
    // and "reset" silently means "reset most of it".
    expect(isDefaultCover({ ...DEFAULT_COVER, showMeta: false })).toBe(false);
    expect(isDefaultCover({ ...DEFAULT_COVER, showMeta: true })).toBe(true);
  });
});

describe('the preview follows what you are editing', () => {
  it('points the preview at the cover as soon as a field is touched', () => {
    const s = setup();
    fireEvent.focus(screen.getByLabelText('Eyebrow'));
    expect(s.onPreview).toHaveBeenCalled();
  });

  it('offers an explicit button too, for when focus is already inside', () => {
    const s = setup();
    s.onPreview.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^preview$/i }));
    expect(s.onPreview).toHaveBeenCalled();
  });
});

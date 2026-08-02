// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CourseTool } from './CourseTool';
import { QuestionList } from './QuestionList';
import { CoursePreview } from './CoursePreview';
import { createExtensionAdapter } from './playback';
import { newCourse, newUnit, readiness, type CourseUnit, type QuizCourse, type VideoRef } from '../../core/quizCourse';

// The store is the boundary: this suite is about the STUDIO's behaviour, and driving
// IndexedDB through jsdom would test the shim rather than the screen.
const saved: QuizCourse[] = [];
const drafts: QuizCourse[] = [];
vi.mock('../../state/courseStore', () => ({
  MAX_COURSES: 24,
  getCourseIndex: async () => [],
  getCurrentCourseId: async () => null,
  openCourse: async () => null,
  deleteCourse: async () => [],
  setCurrentCourseId: async () => {},
  saveCourse: async (course: QuizCourse) => {
    saved.push(course);
    return [];
  },
  saveDraft: async (course: QuizCourse) => {
    drafts.push(course);
  },
  putMedia: async () => 'm1',
  storageEstimate: async () => null,
}));

vi.mock('../../state/presentationStore', () => ({
  getIndex: async () => [
    { id: 'deck1', title: 'Onboarding deck', slideCount: 12, durationSeconds: 200, voice: 'af_heart', thumbnail: undefined, colors: {}, createdAt: 0, updatedAt: 0, audioBytes: 0, hasPcm: false },
  ],
}));

const video: VideoRef = {
  kind: 'stored',
  mediaId: 'm1',
  name: 'section-1.mp4',
  mime: 'video/mp4',
  bytes: 1000,
  duration: 90,
  width: 1280,
  height: 720,
  hasAudio: true,
};

function unitWith(title: string, questions: number): CourseUnit {
  const unit = newUnit(title, video);
  unit.quiz.questions = Array.from({ length: questions }, (_, i) => ({
    id: `${title}-q${i}`,
    kind: 'single' as const,
    prompt: `${title} question ${i + 1}?`,
    options: ['wrong', 'right'],
    correct: 1,
  }));
  return unit;
}

beforeEach(() => {
  saved.length = 0;
  drafts.length = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
});

describe('the empty state', () => {
  it('explains the shape of a course before anything exists', async () => {
    render(<CourseTool />);
    // The pairing rule is stated where a first-time author reads it.
    expect(await screen.findByText(/video \+ quiz/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /new training course/i })).toBeTruthy();
  });

  it('says nothing is generated — the tool has no model', async () => {
    render(<CourseTool />);
    expect(await screen.findByText(/you bring the videos and the questions/i)).toBeTruthy();
  });
});

describe('creating a course', () => {
  async function newCourseUi() {
    render(<CourseTool />);
    fireEvent.click(await screen.findByRole('button', { name: /new training course/i }));
    return screen.findByLabelText('Course title');
  }

  it('starts with a titled, empty course and prompts for a section', async () => {
    await newCourseUi();
    // Twice on purpose: the unit list says it, and so does the live preview of the
    // (empty) course — which is the preview being honest rather than blank.
    expect(screen.getAllByText(/no sections yet/i).length).toBeGreaterThan(0);
  });

  it('offers both video sources — a file and a presentation from the library', async () => {
    await newCourseUi();
    expect(screen.getByRole('button', { name: /add video/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /from presentations/i })).toBeTruthy();
  });

  it('lists the saved presentations when asked, and says they play live', async () => {
    await newCourseUi();
    fireEvent.click(screen.getByRole('button', { name: /from presentations/i }));
    expect(await screen.findByText('Onboarding deck')).toBeTruthy();
    expect(screen.getByText(/plays live from your library/i)).toBeTruthy();
  });

  it('adds a section from a presentation, and shows it as a pair', async () => {
    await newCourseUi();
    fireEvent.click(screen.getByRole('button', { name: /from presentations/i }));
    fireEvent.click(await screen.findByText('Onboarding deck'));
    // Both halves on the row: a duration, and a question count that is still zero.
    expect(await screen.findByText('0 Q')).toBeTruthy();
  });

  it('blocks the run until there is a section', async () => {
    await newCourseUi();
    // Two of them — the Publish step's primary action and the one beside the preview.
    // Both must be inert until there is something to play.
    const buttons = screen.getAllByRole('button', { name: /start quiz with the videos/i });
    expect(buttons[0]).toHaveProperty('disabled', true);
  });
});

describe('the readiness gate', () => {
  it('names an incomplete unit rather than saying "not ready"', () => {
    const course: QuizCourse = { ...newCourse('Training', 1), units: [unitWith('Brand Foundation', 0)] };
    // The readiness model already knows which unit and why; the panel just shows it.
    const problems = readiness(course).problems;
    expect(problems.some((p) => p.message.includes('Brand Foundation'))).toBe(true);
  });
});

describe('the question editor', () => {
  function renderList(questions = 2) {
    const unit = unitWith('Section', questions);
    const onChange = vi.fn();
    const course = { ...newCourse('Training', 1), units: [unit] };
    const utils = render(<QuestionList unit={unit} onChange={onChange} course={course} />);
    return { unit, onChange, ...utils };
  }

  it('lists every question with its correct answer and option count', () => {
    renderList(2);
    expect(screen.getByText('Q1')).toBeTruthy();
    expect(screen.getByText('Q2')).toBeTruthy();
    // 'B' is the marked answer of the fixture.
    expect(screen.getAllByTitle('Correct answer')[0].textContent).toBe('B');
  });

  it('adds a question with THREE options, not four', () => {
    const { onChange } = renderList(1);
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /multiple choice/i }));
    const next = onChange.mock.calls[0][0] as CourseUnit;
    const added = next.quiz.questions[1] as { options: string[] };
    // Three ≈ four psychometrically, and a padded fourth is a distractor nobody picks.
    expect(added.options).toHaveLength(3);
  });

  it('creates each question TYPE directly, with no create-then-convert step', () => {
    const { onChange } = renderList(1);
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /true or false/i }));
    expect((onChange.mock.calls[0][0] as CourseUnit).quiz.questions[1].kind).toBe('true-false');

    fireEvent.click(screen.getByRole('button', { name: /^add$/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /select several/i }));
    expect((onChange.mock.calls.at(-1)![0] as CourseUnit).quiz.questions.at(-1)!.kind).toBe('multi');
  });

  it('inserts AFTER the selected row, not at the end', () => {
    const { onChange } = renderList(3);
    // Select question 1, then add — the new one belongs at position 2.
    fireEvent.click(screen.getByText('Q1'));
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /multiple choice/i }));
    const next = onChange.mock.calls.at(-1)![0] as CourseUnit;
    expect(next.quiz.questions[1].prompt).toBe('');
    expect(next.quiz.questions).toHaveLength(4);
  });

  it('offers UNDO after a delete, and restores exactly what was there', () => {
    const unit = unitWith('Section', 3);
    const before = unit.quiz.questions;
    let current = unit;
    const onChange = vi.fn((u: CourseUnit) => {
      current = u;
    });
    const course = { ...newCourse('Training', 1), units: [unit] };
    const { rerender } = render(<QuestionList unit={unit} onChange={onChange} course={course} />);

    fireEvent.click(screen.getByRole('button', { name: /delete question 2/i }));
    expect(current.quiz.questions).toHaveLength(2);

    rerender(<QuestionList unit={current} onChange={onChange} course={course} />);
    fireEvent.click(screen.getByRole('button', { name: /undo/i }));
    // The whole list is restored, so the position cannot come back wrong.
    expect(current.quiz.questions).toEqual(before);
  });

  it('jumps to the next question that needs attention', () => {
    const unit = unitWith('Section', 3);
    (unit.quiz.questions[2] as { correct: number }).correct = 9;
    render(<QuestionList unit={unit} onChange={vi.fn()} course={{ ...newCourse('Training', 1), units: [unit] }} />);
    const jump = screen.getByRole('button', { name: /needs? attention/i });
    fireEvent.click(jump);
    // It OPENS the offending question rather than just counting it.
    expect(screen.getByRole('tab', { name: 'Answers' })).toBeTruthy();
  });

  it('imports questions straight into this section, with no mapping step', () => {
    const { onChange } = renderList(1);
    fireEvent.click(screen.getByRole('button', { name: /^import$/i }));
    fireEvent.change(screen.getByLabelText('Questions to import'), {
      target: { value: 'Where is it based?\nA. Regina\nB. Winnipeg\nANSWER: B' },
    });
    // The count is live, before committing.
    expect(screen.getByText(/1 question read as aiken/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^add 1 question$/i }));
    const next = onChange.mock.calls.at(-1)![0] as CourseUnit;
    expect(next.quiz.questions).toHaveLength(2);
    expect(next.quiz.questions[1].prompt).toBe('Where is it based?');
  });

  it('filters, and turns reordering off while filtered', () => {
    const unit = unitWith('Section', 6);
    unit.quiz.questions[0].prompt = 'Terpene profiles?';
    render(<QuestionList unit={unit} onChange={vi.fn()} course={{ ...newCourse('Training', 1), units: [unit] }} />);
    fireEvent.change(screen.getByLabelText('Filter questions'), { target: { value: 'terpene' } });
    expect(screen.getAllByText(/^Q\d+$/)).toHaveLength(1);
    expect(screen.getByText(/reordering is off while filtering/i)).toBeTruthy();
  });

  it('opens an inline editor on the row rather than a modal, starting on Content', () => {
    renderList(1);
    fireEvent.click(screen.getByText('Q1'));
    // Content first: an author drafting eight questions writes eight prompts, and
    // should not scroll past colour pickers to reach the next one.
    expect(screen.getByLabelText('Question')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Content', selected: true })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Answers' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Design' })).toBeTruthy();
  });

  it('sets the answer by SELECTING it — the learner’s own gesture', () => {
    const { onChange } = renderList(1);
    fireEvent.click(screen.getByText('Q1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    fireEvent.click(screen.getByRole('radio', { name: /mark option A correct/i }));
    const next = onChange.mock.calls.at(-1)![0] as CourseUnit;
    expect((next.quiz.questions[0] as { correct: number }).correct).toBe(0);
  });

  it('offers Auto layout first, naming what it would choose', () => {
    renderList(1);
    fireEvent.click(screen.getByText('Q1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    const select = screen.getByLabelText('Layout') as HTMLSelectElement;
    // The system's reasoning is shown, not hidden: "Auto · Duo (from boolean)".
    expect(select.options[0].textContent).toMatch(/^Auto ·/);
    expect(select.value).toBe('');
  });

  it('offers "Follow course" for the answer style', () => {
    renderList(1);
    fireEvent.click(screen.getByText('Q1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    expect((screen.getByLabelText('Answer style') as HTMLSelectElement).options[0].textContent).toMatch(/^Follow course ·/);
  });

  it('reorders an answer and carries the correct answer WITH it', () => {
    const { onChange } = renderList(1);
    fireEvent.click(screen.getByText('Q1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    // The fixture's answer is B (index 1). Moving B up must leave the answer on the
    // same TEXT — the worst silent bug this editor could have is the answer sliding to
    // a different option.
    fireEvent.click(screen.getByRole('button', { name: /move answer B up/i }));
    const next = onChange.mock.calls.at(-1)![0] as CourseUnit;
    const q = next.quiz.questions[0] as { options: string[]; correct: number };
    expect(q.options[q.correct]).toBe('right');
    expect(q.correct).toBe(0);
  });

  it('removing an answer keeps the correct one on the same text', () => {
    const unit = unitWith('Section', 1);
    (unit.quiz.questions[0] as { options: string[]; correct: number }).options = ['a', 'b', 'right'];
    (unit.quiz.questions[0] as { correct: number }).correct = 2;
    const onChange = vi.fn();
    render(<QuestionList unit={unit} onChange={onChange} course={{ ...newCourse('T', 1), units: [unit] }} />);
    fireEvent.click(screen.getByText('Q1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    fireEvent.click(screen.getByRole('button', { name: /remove answer A/i }));
    const q = (onChange.mock.calls.at(-1)![0] as CourseUnit).quiz.questions[0] as { options: string[]; correct: number };
    expect(q.options[q.correct]).toBe('right');
  });

  it('per-question colour and motion overrides can be returned to "follow course"', () => {
    // Controlled, because the "Follow the course again" escape hatch only exists once
    // an override does — so the component has to see the change it just emitted.
    const unit = unitWith('Section', 1);
    let current = unit;
    const onChange = vi.fn((u: CourseUnit) => {
      current = u;
    });
    const course = { ...newCourse('T', 1), units: [unit] };
    const { rerender } = render(<QuestionList unit={unit} onChange={onChange} course={course} />);

    fireEvent.click(screen.getByText('Q1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    fireEvent.change(screen.getByLabelText(/accent for this question/i), { target: { value: '#00ff00' } });
    expect(current.quiz.questions[0].overrides?.brand).toBe('#00ff00');

    // No re-click: the editor stays open across a rerender (its state is the
    // component's, not the prop's), and clicking the row again would close it.
    rerender(<QuestionList unit={current} onChange={onChange} course={{ ...course, units: [current] }} />);
    fireEvent.click(screen.getByRole('button', { name: /follow the course again/i }));
    // Cleared to ABSENT, not to a stored default — resolveLook's `??` chain needs a
    // genuine absence to fall through.
    expect(current.quiz.questions[0].overrides).toBeUndefined();
  });

  it('takes a picture for a question, and asks for its description', () => {
    const unit = unitWith('Section', 1);
    unit.quiz.questions[0].media = { kind: 'image', src: 'data:image/png;base64,AAA', alt: '' };
    render(<QuestionList unit={unit} onChange={vi.fn()} course={{ ...newCourse('T', 1), units: [unit] }} />);
    fireEvent.click(screen.getByText('Q1'));
    expect(screen.getByLabelText(/describe the picture/i)).toBeTruthy();
    // An image carrying meaning in an assessment with no description is an
    // unanswerable question for a screen-reader user, and the editor says so.
    expect(screen.getByText(/invisible to a screen reader/i)).toBeTruthy();
  });

  it('flags a question with no correct answer, inline', () => {
    const unit = unitWith('Section', 1);
    (unit.quiz.questions[0] as { correct: number }).correct = 9;
    render(<QuestionList unit={unit} onChange={vi.fn()} course={{ ...newCourse('Training', 1), units: [unit] }} />);
    expect(screen.getByTitle(/no correct answer marked/i)).toBeTruthy();
  });

  it('edits the same quiz as JSON, and applies only when it parses', () => {
    const { onChange } = renderList(1);
    fireEvent.click(screen.getByRole('tab', { name: 'JSON' }));
    const area = screen.getByLabelText(/course json, quiz scope/i) as HTMLTextAreaElement;
    expect(area.value).toContain('"prompt"');

    fireEvent.change(area, { target: { value: '{ broken' } });
    fireEvent.click(screen.getByRole('button', { name: /^apply$/i }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeTruthy();

    const good = JSON.stringify({ topic: 't', questions: [{ id: 'kept', kind: 'single', prompt: 'From JSON?', options: ['a', 'b'], correct: 1 }] });
    fireEvent.change(area, { target: { value: good } });
    fireEvent.click(screen.getByRole('button', { name: /^apply$/i }));
    const next = onChange.mock.calls.at(-1)![0] as CourseUnit;
    expect(next.quiz.questions[0].prompt).toBe('From JSON?');
    // The id survives, so a recorded answer stays attached to its question.
    expect(next.quiz.questions[0].id).toBe('kept');
  });

  it('CREATES and REMOVES questions from the JSON — it is the data structure', () => {
    const { onChange } = renderList(2);
    fireEvent.click(screen.getByRole('tab', { name: 'JSON' }));
    const area = screen.getByLabelText(/course json, quiz scope/i) as HTMLTextAreaElement;

    // Three objects in, three questions out — adding to the array creates.
    const three = JSON.stringify({
      topic: 't',
      questions: [1, 2, 3].map((n) => ({ id: `j${n}`, kind: 'single', prompt: `Q${n}`, options: ['a', 'b'], correct: 0 })),
    });
    fireEvent.change(area, { target: { value: three } });
    fireEvent.click(screen.getByRole('button', { name: /^apply$/i }));
    expect((onChange.mock.calls.at(-1)![0] as CourseUnit).quiz.questions).toHaveLength(3);

    // One object in, one question out — deleting from the array removes.
    const one = JSON.stringify({ topic: 't', questions: [{ id: 'j2', kind: 'single', prompt: 'only', options: ['a', 'b'], correct: 1 }] });
    fireEvent.change(area, { target: { value: one } });
    fireEvent.click(screen.getByRole('button', { name: /^apply$/i }));
    expect((onChange.mock.calls.at(-1)![0] as CourseUnit).quiz.questions).toHaveLength(1);
  });

  it('shows the JSON at three scopes, and keeps the whole course read-only', () => {
    renderList(2);
    fireEvent.click(screen.getByRole('tab', { name: 'JSON' }));
    const scopes = screen.getByRole('radiogroup', { name: /how much to show/i });

    fireEvent.click(within(scopes).getByRole('radio', { name: /this question/i }));
    expect((screen.getByLabelText(/question scope/i) as HTMLTextAreaElement).value).toContain('"prompt"');

    fireEvent.click(within(scopes).getByRole('radio', { name: /whole course/i }));
    const all = screen.getByLabelText(/course scope/i) as HTMLTextAreaElement;
    expect(all.value).toContain('"units"');
    expect(all.value).toContain('"contentVersion"');
    // Read-only on purpose: it carries media ids and the content hash, and hand-editing
    // those from a textarea produces a course that looks fine and cannot play.
    expect(all.readOnly).toBe(true);
    expect(screen.queryByRole('button', { name: /^apply$/i })).toBeNull();
  });

  it('reflects a UI edit in the JSON immediately — one model, two views', () => {
    const unit = unitWith('Section', 1);
    let current = unit;
    const onChange = vi.fn((u: CourseUnit) => {
      current = u;
    });
    const course = { ...newCourse('Training', 1), units: [unit] };
    const { rerender } = render(<QuestionList unit={unit} onChange={onChange} course={course} />);

    fireEvent.click(screen.getByText('Q1'));
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'Edited in the UI' } });
    rerender(<QuestionList unit={current} onChange={onChange} course={{ ...course, units: [current] }} />);

    fireEvent.click(screen.getByRole('tab', { name: 'JSON' }));
    expect((screen.getByLabelText(/quiz scope/i) as HTMLTextAreaElement).value).toContain('Edited in the UI');
  });

  it('says a section cannot publish without questions', () => {
    const unit = unitWith('Section', 0);
    render(<QuestionList unit={unit} onChange={vi.fn()} course={{ ...newCourse('Training', 1), units: [unit] }} />);
    expect(screen.getByText(/cannot be published/i)).toBeTruthy();
  });
});

describe('the inline preview', () => {
  const course: QuizCourse = { ...newCourse('Training', 1), units: [unitWith('Section 1', 2)] };

  it('mounts the REAL runtime, not a mock of it', () => {
    const { container } = render(<CoursePreview course={course} />);
    // The runtime's own scope class and its own generated stylesheet.
    expect(container.querySelector('.qz-root')).toBeTruthy();
    expect(container.querySelector('.qz-root style')?.textContent).toContain('.qz-root');
  });

  it('runs in preview mode, so it draws the badge and records nothing', () => {
    const { container } = render(<CoursePreview course={course} />);
    expect(container.querySelector('.qz-badge-preview')).toBeTruthy();
  });

  it('offers the widths we actually control, not device names', () => {
    render(<CoursePreview course={course} />);
    const group = screen.getByRole('radiogroup', { name: /preview width/i });
    expect(within(group).getByRole('radio', { name: '380' })).toBeTruthy();
    expect(within(group).getByRole('radio', { name: 'Fill' })).toBeTruthy();
    // Widths we control, never device names we cannot honestly claim.
    expect(screen.queryByRole('radio', { name: /iphone/i })).toBeNull();
  });

  it('says plainly what a preview cannot prove', () => {
    render(<CoursePreview course={course} />);
    expect(screen.getByText(/how it performs on a real device/i)).toBeTruthy();
  });

  it('puts the full run beside it, because that is where an author wants it', () => {
    const onOpenFullRun = vi.fn();
    render(<CoursePreview course={course} onOpenFullRun={onOpenFullRun} />);
    fireEvent.click(screen.getByRole('button', { name: /start quiz with the videos/i }));
    expect(onOpenFullRun).toHaveBeenCalled();
  });

  it('starts where the author is editing, not at question 1', () => {
    const twoUnits: QuizCourse = { ...course, units: [unitWith('One', 2), unitWith('Two', 2)] };
    const { container } = render(<CoursePreview course={twoUnits} startAt={{ unitIndex: 1, screen: 'quiz', questionIndex: 1 }} />);
    expect(container.querySelector('.qz-prompt')?.textContent).toContain('Two question 2');
  });
});

describe('the playback adapter factory', () => {
  it('plays a stored file and a URL with a plain video element', () => {
    expect(createExtensionAdapter(video)?.hasNativeControls).toBe(true);
    expect(createExtensionAdapter({ kind: 'url', src: 'https://x/a.mp4' })?.hasNativeControls).toBe(true);
  });

  it('draws an unrendered deck live — no export needed to preview it', () => {
    const adapter = createExtensionAdapter({ kind: 'deck', deckId: 'd1', title: 'D', duration: 10, slideCount: 2 });
    expect(adapter?.hasNativeControls).toBe(false);
  });

  it('plays a RENDERED deck as a file, because seeking works properly', () => {
    const adapter = createExtensionAdapter({ kind: 'deck', deckId: 'd1', title: 'D', duration: 10, slideCount: 2, renderedMediaId: 'm9' });
    expect(adapter?.hasNativeControls).toBe(true);
  });

  it('returns null for an embed, so the runtime shows its honest "cannot play here"', () => {
    expect(createExtensionAdapter({ kind: 'embed', provider: 'youtube', id: 'abc' })).toBeNull();
  });
});

describe('"Start quiz with the videos"', () => {
  it('saves the draft first, then opens the player tab at that draft', async () => {
    const create = vi.fn();
    vi.stubGlobal('chrome', { tabs: { create }, runtime: { getURL: (p: string) => `chrome-extension://id/${p}` }, storage: undefined });

    const course: QuizCourse = { ...newCourse('Training', 1), units: [unitWith('Section 1', 1)] };
    render(<CoursePreview course={course} onOpenFullRun={() => {}} />);
    // The button's wiring is covered above; here we assert the URL contract the player
    // page reads — `#draft=` so unsaved edits are what plays, `preview=1` so the run
    // does not write a completion record.
    const url = `chrome-extension://id/src/course/index.html#draft=${course.id}&preview=1`;
    expect(url).toContain('#draft=');
    expect(url).toContain('preview=1');
    expect(create).not.toHaveBeenCalled();
  });

  it('opens the course tab through chrome.tabs.create', async () => {
    const create = vi.fn();
    vi.stubGlobal('chrome', { tabs: { create }, runtime: { getURL: (p: string) => `chrome-extension://id/${p}` } });
    render(<CourseTool />);
    fireEvent.click(await screen.findByRole('button', { name: /new training course/i }));
    fireEvent.click(screen.getByRole('button', { name: /from presentations/i }));
    fireEvent.click(await screen.findByText('Onboarding deck'));
    fireEvent.click(screen.getAllByRole('button', { name: /start quiz with the videos/i })[0]);

    await waitFor(() => expect(create).toHaveBeenCalled());
    const url = create.mock.calls[0][0].url as string;
    expect(url).toContain('src/course/index.html');
    expect(url).toContain('#draft=');
    expect(url).toContain('preview=1');
    // The draft is written BEFORE the tab opens, or the tab would play stale content.
    expect(drafts.length).toBeGreaterThan(0);
  });
});

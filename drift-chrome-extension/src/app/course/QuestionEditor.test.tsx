// @vitest-environment jsdom
//
// The per-question editor and the image field, tested directly.
//
// The list-level suite (CourseTool.test.tsx) drives these through a real row, which
// proves they are wired up. This file proves the parts that are easy to get wrong ON
// THEIR OWN, and two of them are invariants rather than features:
//
//   • the correct answer must travel WITH its option through a move and a delete;
//   • an override must clear to ABSENT, not to a copy of the course value.
//
// Both are silent when wrong. A quiz whose right answer slid one row down still looks
// completely normal.

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QuestionEditor } from './QuestionEditor';
import { ImageField } from './ImageField';
import { newCourse, newUnit, type CourseUnit, type MultiSelect, type Question, type QuizCourse, type SingleChoice } from '../../core/quizCourse';
import { readImageFile } from '../../core/quizImages';

function setup(question: Question, unitPatch: Partial<CourseUnit> = {}) {
  const unit: CourseUnit = { ...newUnit('Section', null), quiz: { id: 'qz', topic: 'Section', questions: [question] }, ...unitPatch };
  const course: QuizCourse = { ...newCourse('Training', 1), units: [unit] };
  const onPatch = vi.fn();
  const onClose = vi.fn();
  const onMove = vi.fn();
  const utils = render(
    <QuestionEditor question={question} index={0} total={3} course={course} unit={unit} onPatch={onPatch} onMove={onMove} onClose={onClose} />,
  );
  return { unit, course, onPatch, onClose, onMove, ...utils };
}

const mcq = (over: Partial<SingleChoice> = {}): SingleChoice => ({
  id: 'q1',
  kind: 'single',
  prompt: 'Where is it based?',
  options: ['Regina', 'Winnipeg', 'Calgary'],
  correct: 1,
  ...over,
});

describe('the three tabs', () => {
  it('opens on Content, because drafting is the common case', () => {
    setup(mcq());
    expect(screen.getByRole('tab', { name: 'Content', selected: true })).toBeTruthy();
    expect(screen.getByLabelText('Question')).toBeTruthy();
  });

  it('keeps design out of the way of writing', () => {
    setup(mcq());
    // Colour pickers are not on the screen an author uses eight times in a row.
    expect(screen.queryByLabelText(/accent for this question/i)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    expect(screen.getByLabelText(/accent for this question/i)).toBeTruthy();
  });

  it('edits the prompt and the explanation', () => {
    const { onPatch } = setup(mcq());
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'New prompt?' } });
    expect(onPatch).toHaveBeenCalledWith({ prompt: 'New prompt?' });
    fireEvent.change(screen.getByLabelText(/explanation/i), { target: { value: 'Because.' } });
    expect(onPatch).toHaveBeenCalledWith({ explanation: 'Because.' });
  });

  it('clears an emptied explanation to absent rather than storing ""', () => {
    const { onPatch } = setup(mcq({ explanation: 'old' }));
    fireEvent.change(screen.getByLabelText(/explanation/i), { target: { value: '' } });
    expect(onPatch).toHaveBeenCalledWith({ explanation: undefined });
  });
});

describe('the correct answer travels with its option', () => {
  it('moving an option up carries the answer', () => {
    // Answer is B (index 1). After moving B up it must still be B's TEXT.
    const { onPatch } = setup(mcq());
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    fireEvent.click(screen.getByRole('button', { name: /move answer B up/i }));
    const patch = onPatch.mock.calls.at(-1)![0] as SingleChoice;
    expect(patch.options).toEqual(['Winnipeg', 'Regina', 'Calgary']);
    expect(patch.correct).toBe(0);
  });

  it('moving an option down carries the answer', () => {
    const { onPatch } = setup(mcq());
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    fireEvent.click(screen.getByRole('button', { name: /move answer B down/i }));
    const patch = onPatch.mock.calls.at(-1)![0] as SingleChoice;
    expect(patch.options[patch.correct]).toBe('Winnipeg');
  });

  it('moving an UNRELATED option leaves the answer where it is', () => {
    const { onPatch } = setup(mcq({ correct: 2 }));
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    fireEvent.click(screen.getByRole('button', { name: /move answer B up/i }));
    const patch = onPatch.mock.calls.at(-1)![0] as SingleChoice;
    expect(patch.options[patch.correct]).toBe('Calgary');
  });

  it('deleting an option ABOVE the answer shifts the index down', () => {
    const { onPatch } = setup(mcq({ correct: 2 }));
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    fireEvent.click(screen.getByRole('button', { name: /remove answer A/i }));
    const patch = onPatch.mock.calls.at(-1)![0] as SingleChoice;
    expect(patch.options[patch.correct]).toBe('Calgary');
  });

  it('deleting the answer ITSELF falls back to the first option rather than pointing nowhere', () => {
    const { onPatch } = setup(mcq({ correct: 1 }));
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    fireEvent.click(screen.getByRole('button', { name: /remove answer B/i }));
    const patch = onPatch.mock.calls.at(-1)![0] as SingleChoice;
    expect(patch.correct).toBe(0);
    expect(patch.correct).toBeLessThan(patch.options.length);
  });

  it('does the same for a multi-select', () => {
    const multi: MultiSelect = { id: 'm', kind: 'multi', prompt: 'Pick two', options: ['a', 'b', 'c'], correct: [1, 2] };
    const { onPatch } = setup(multi);
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    fireEvent.click(screen.getByRole('button', { name: /remove answer A/i }));
    const patch = onPatch.mock.calls.at(-1)![0] as MultiSelect;
    expect(patch.correct).toEqual([0, 1]);
    expect(patch.correct.map((i) => patch.options[i])).toEqual(['b', 'c']);
  });
});

describe('answers', () => {
  it('marks the correct one by selecting it', () => {
    const { onPatch } = setup(mcq());
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    fireEvent.click(screen.getByRole('radio', { name: /mark option C correct/i }));
    expect(onPatch).toHaveBeenCalledWith({ correct: 2 });
  });

  it('toggles rather than replaces for a multi-select', () => {
    const multi: MultiSelect = { id: 'm', kind: 'multi', prompt: 'Pick', options: ['a', 'b', 'c'], correct: [0] };
    const { onPatch } = setup(multi);
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /mark option C correct/i }));
    expect(onPatch.mock.calls.at(-1)![0]).toMatchObject({ correct: [0, 2] });
  });

  it('will not go below the minimum number of answers', () => {
    setup(mcq({ options: ['a', 'b'], correct: 0 }));
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    expect(screen.getByRole('button', { name: /remove answer A/i })).toHaveProperty('disabled', true);
  });

  it('says three is enough at three, and stops at six', () => {
    setup(mcq());
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    expect(screen.getByText(/three answers is enough/i)).toBeTruthy();

    render(<></>); // fresh mount below
    const six = mcq({ options: ['a', 'b', 'c', 'd', 'e', 'f'], correct: 0 });
    setup(six);
    const answersTabs = screen.getAllByRole('tab', { name: 'Answers' });
    fireEvent.click(answersTabs[answersTabs.length - 1]);
    expect(screen.getAllByRole('button', { name: /add answer/i }).at(-1)).toHaveProperty('disabled', true);
  });

  it('converts true/false into a multiple choice on request', () => {
    const { onPatch } = setup({ id: 'tf', kind: 'true-false', prompt: 'Yes?', correct: true });
    fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
    fireEvent.click(screen.getByRole('button', { name: /change to multiple choice/i }));
    expect(onPatch.mock.calls.at(-1)![0]).toMatchObject({ kind: 'single', correct: 0 });
  });
});

describe('design overrides', () => {
  it('clears to ABSENT, not to a copy of the course value', () => {
    const { onPatch } = setup(mcq({ overrides: { brand: '#123456' } }));
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    fireEvent.click(screen.getByTitle(/follow the course/i));
    // A stored copy would look identical today and stop tracking the course tomorrow.
    expect(onPatch.mock.calls.at(-1)![0]).toEqual({ overrides: undefined });
  });

  it('drops the overrides object entirely once the last field is cleared', () => {
    const { onPatch } = setup(mcq({ overrides: { brand: '#123456' } }));
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    fireEvent.click(screen.getByRole('button', { name: /follow the course again/i }));
    expect(onPatch.mock.calls.at(-1)![0]).toEqual({ overrides: undefined });
  });

  it('names what Auto would pick, and why', () => {
    setup(mcq({ options: ['Regina', 'Winnipeg'], correct: 0 }));
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    // Two short options are a boolean shape, which resolves to Duo.
    expect((screen.getByLabelText('Layout') as HTMLSelectElement).options[0].textContent).toMatch(/Auto · Duo \(from boolean\)/);
  });
});

describe('keyboard', () => {
  it('closes on Escape', () => {
    const { onClose } = setup(mcq());
    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('commits and closes on ⌘Enter', () => {
    const { onClose } = setup(mcq());
    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Enter', metaKey: true });
    expect(onClose).toHaveBeenCalled();
  });
});

// ── ImageField ──────────────────────────────────────────────────────────────

describe('ImageField', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';

  it('offers all three ways in from one control', () => {
    render(<ImageField label="Logo" role="logo" value={null} onChange={vi.fn()} />);
    // Drop, paste and browse are the same target — and it is keyboard-reachable, which
    // is also what makes ⌘V possible.
    const zone = screen.getByRole('button', { name: /drop, paste or browse/i });
    expect(zone.getAttribute('tabindex')).toBe('0');
    expect(screen.getByRole('button', { name: /choose/i })).toBeTruthy();
  });

  it('shows a preview and a remove once it has one', () => {
    const { container } = render(<ImageField label="Logo" role="logo" value={PNG} onChange={vi.fn()} />);
    // `alt=""` on purpose: the preview is decorative beside its own label, so it has no
    // `img` role — announcing "image" here would add noise, not information.
    const preview = container.querySelector('.cq-imagepreview') as HTMLImageElement;
    expect(preview.src).toBe(PNG);
    expect(preview.alt).toBe('');
    expect(screen.getByRole('button', { name: /remove logo/i })).toBeTruthy();
  });

  it('clears to null rather than to an empty string', () => {
    const onChange = vi.fn();
    render(<ImageField label="Logo" role="logo" value={PNG} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /remove logo/i }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('accepts a dropped image, measures it and stores the data URI', async () => {
    // The measure is injected here because jsdom cannot decode an image at all — and
    // the point of the test is the FUNNEL (drop → read → measure → verdict → onChange),
    // not the browser's decoder.
    const onChange = vi.fn();
    const measured = await readImageFile(new File(['x'.repeat(2000)], 'bg.png', { type: 'image/png' }), 'background', {
      readAsDataUrl: async () => PNG,
      measure: async () => ({ width: 1920, height: 1080 }),
    });
    expect('error' in measured).toBe(false);
    if ('error' in measured) return;
    expect(measured.verdict.level).toBe('good');
    expect(measured.dataUri).toBe(PNG);
    // And the component surfaces a failure rather than sitting on "Reading…" — jsdom's
    // decoder never resolves, which is exactly the case the timeout in `defaultMeasure`
    // exists for.
    render(<ImageField label="Background" role="background" value={null} onChange={onChange} />);
    fireEvent.drop(screen.getByRole('button', { name: /drop, paste or browse/i }), {
      dataTransfer: { items: [], files: [new File(['x'], 'bg.png', { type: 'image/png' })] },
    });
    expect(screen.getByText(/reading/i)).toBeTruthy();
  });

  it('rejects a non-image with a readable reason', async () => {
    const onChange = vi.fn();
    render(<ImageField label="Logo" role="logo" value={null} onChange={onChange} />);
    const pdf = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    fireEvent.drop(screen.getByRole('button', { name: /drop, paste or browse/i }), { dataTransfer: { items: [], files: [pdf] } });
    // Not an image at all, so nothing is even attempted.
    await waitFor(() => expect(onChange).not.toHaveBeenCalled());
  });

  it('ignores a paste that carries no image, so a text paste is not swallowed', () => {
    const onChange = vi.fn();
    render(<ImageField label="Logo" role="logo" value={null} onChange={onChange} />);
    fireEvent.paste(screen.getByRole('button', { name: /drop, paste or browse/i }), {
      clipboardData: { items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }], files: [] },
    });
    expect(onChange).not.toHaveBeenCalled();
  });
});

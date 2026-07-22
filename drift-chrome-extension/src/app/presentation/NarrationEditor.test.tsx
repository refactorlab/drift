import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { NarrationEditor } from './NarrationEditor';
import type { TimedSlide } from '../../core/slideRender';
import type { TranscriptSegment } from '../../core/ttsBatch';

// The editor's contract: the timed spoken lines ARE the editor. It lists this
// slide's lines with their timings, lets you edit ONE line in place (double-click,
// the pencil, Enter/Esc) and rebuilds the spoken script from the lines LOSSLESSLY
// — every untouched line stays byte-identical so it never re-voices — then arms
// Apply only on a REAL change (by value). A click on the timecode is a seek. A
// wholesale rewrite (Rewrite / Refine) is the escape hatch. All behaviour, pinned.

const transcript: TranscriptSegment[] = [
  { index: 1, start: 0, end: 2, text: 'Alpha one.', raw: 'Alpha one. ' },
  { index: 2, start: 2, end: 4, text: 'Alpha two.', raw: 'Alpha two.' },
  { index: 3, start: 4, end: 6, text: 'Beta one.', raw: ' Beta one.' }, // another slide's line
];

const slide: TimedSlide = {
  index: 0,
  sectionIndex: 0,
  title: 'Alpha',
  headline: 'The first slide.',
  bullets: ['Alpha one.', 'Alpha two.'],
  iconKeywords: ['a'],
  layout: 'bullet-list',
  headingPath: ['Intro', 'Alpha'],
  sourceText: 'Alpha one. Alpha two.',
  fromBrain: true,
  overrides: {},
  start: 0,
  end: 4,
  duration: 4,
  segmentIndices: [0, 1],
  narrated: true,
};

function mount(over: Partial<React.ComponentProps<typeof NarrationEditor>> = {}) {
  const props = {
    slide,
    transcript,
    playheadSeconds: 0,
    brainReady: true,
    applying: false,
    progress: null,
    governorSnap: null,
    canReapply: true,
    onSeek: vi.fn(),
    onApply: vi.fn(),
    onCancel: vi.fn(),
    onPauseToggle: vi.fn(),
    onRefine: vi.fn().mockResolvedValue(null),
    ...over,
  };
  render(<NarrationEditor {...props} />);
  return props;
}

const applyBtn = () => screen.getByRole('button', { name: /Apply narration/i }) as HTMLButtonElement;
const lineRows = () => screen.getAllByRole('listitem');
// Enter inline edit on line `n` (0-based) via double-click, and return the editor.
const editLine = (n: number) => {
  fireEvent.dblClick(screen.getAllByRole('button', { name: /Play from/i })[n]);
  return screen.getByLabelText(`Spoken line ${n + 1}`) as HTMLTextAreaElement;
};

describe('NarrationEditor', () => {
  afterEach(() => cleanup());

  it('lists this slide’s spoken lines and shows no free-text box by default', () => {
    mount();
    const rows = lineRows();
    expect(rows).toHaveLength(2); // only this slide's two segments, not the third
    expect(rows[0].textContent).toContain('Alpha one.');
    expect(rows[1].textContent).toContain('Alpha two.');
    // The wholesale-rewrite textarea is opt-in, not shown up front.
    expect(screen.queryByLabelText('Spoken script')).toBeNull();
    expect(applyBtn().disabled).toBe(true);
  });

  it('double-click edits ONE line and rebuilds the script losslessly on Apply', () => {
    const { onApply } = mount();
    const input = editLine(0);
    expect(input.value).toBe('Alpha one.'); // seeded with what the line says
    fireEvent.change(input, { target: { value: 'Alpha uno.' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(applyBtn().disabled).toBe(false);
    fireEvent.click(applyBtn());
    // Line 0 changed; line 1 kept its verbatim raw → whitespace preserved exactly.
    expect(onApply).toHaveBeenCalledWith({ text: 'Alpha uno. Alpha two.', holdSeconds: undefined });
  });

  it('the pencil button opens the same inline editor', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Edit spoken line 2' }));
    const input = screen.getByLabelText('Spoken line 2') as HTMLTextAreaElement;
    expect(input.value).toBe('Alpha two.');
  });

  it('F2 on a focused line opens the same inline editor', () => {
    mount();
    fireEvent.keyDown(screen.getAllByRole('button', { name: /Play from/i })[0], { key: 'F2' });
    expect((screen.getByLabelText('Spoken line 1') as HTMLTextAreaElement).value).toBe('Alpha one.');
  });

  it('editing a line back to the same words does NOT arm Apply', () => {
    mount();
    const input = editLine(0);
    fireEvent.change(input, { target: { value: 'Alpha one.' } }); // unchanged
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(applyBtn().disabled).toBe(true);
    expect(screen.queryByText('edited')).toBeNull();
  });

  it('Escape cancels an edit, leaving the line and Apply untouched', () => {
    mount();
    const input = editLine(0);
    fireEvent.change(input, { target: { value: 'Throwaway.' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByLabelText('Spoken line 1')).toBeNull();
    expect(lineRows()[0].textContent).toContain('Alpha one.');
    expect(applyBtn().disabled).toBe(true);
  });

  it('flags an edited line and can revert it', () => {
    mount();
    const input = editLine(0);
    fireEvent.change(input, { target: { value: 'Alpha uno.' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(lineRows()[0].textContent).toContain('Alpha uno.');
    const badge = screen.getByRole('button', { name: 'Revert spoken line 1' });
    fireEvent.click(badge);
    expect(lineRows()[0].textContent).toContain('Alpha one.');
    expect(applyBtn().disabled).toBe(true); // reverting clears the pending edit
  });

  it('clicking a line’s timecode seeks to its start', () => {
    const { onSeek } = mount();
    fireEvent.click(screen.getAllByRole('button', { name: /Play from/i })[1]);
    expect(onSeek).toHaveBeenCalledWith(2); // segment 1 starts at 2s
  });

  it('highlights the line under the playhead', () => {
    mount({ playheadSeconds: 2.5 }); // inside segment 1 [2,4)
    const rows = lineRows();
    expect(rows[0].className).not.toContain('active');
    expect(rows[1].className).toContain('active');
  });

  it('a hold arms Apply and applies as silence (no text change)', () => {
    const { onApply } = mount();
    fireEvent.change(screen.getByLabelText('Hold this slide longer, in seconds'), { target: { value: '2' } });
    expect(applyBtn().disabled).toBe(false);
    fireEvent.click(applyBtn());
    expect(onApply).toHaveBeenCalledWith({ text: undefined, holdSeconds: 2 });
  });

  it('Rewrite entire script opens a seeded box; a real rewrite arms Apply', () => {
    const { onApply } = mount();
    fireEvent.click(screen.getByRole('button', { name: /Rewrite entire script/i }));
    const box = screen.getByLabelText('Spoken script') as HTMLTextAreaElement;
    expect(box.value).toBe('Alpha one. Alpha two.'); // seeded from the current lines
    expect(applyBtn().disabled).toBe(true); // seeding is not a change
    fireEvent.change(box, { target: { value: 'A brand new opening line.' } });
    expect(applyBtn().disabled).toBe(false);
    fireEvent.click(applyBtn());
    expect(onApply).toHaveBeenCalledWith({ text: 'A brand new opening line.', holdSeconds: undefined });
  });

  it('carries a line edit into Rewrite mode and keeps Apply armed', () => {
    const { onApply } = mount();
    const input = editLine(0);
    fireEvent.change(input, { target: { value: 'Alpha uno.' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: /Rewrite entire script/i }));
    const box = screen.getByLabelText('Spoken script') as HTMLTextAreaElement;
    expect(box.value).toBe('Alpha uno. Alpha two.'); // the edit came along
    expect(applyBtn().disabled).toBe(false); // …and it's still a pending change
    fireEvent.click(applyBtn());
    expect(onApply).toHaveBeenCalledWith({ text: 'Alpha uno. Alpha two.', holdSeconds: undefined });
  });

  it('Back to line editing leaves rewrite mode', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: /Rewrite entire script/i }));
    expect(screen.getByLabelText('Spoken script')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Back to line editing/i }));
    expect(screen.queryByLabelText('Spoken script')).toBeNull();
    expect(lineRows()).toHaveLength(2);
  });

  it('Refine calls the brain and lands the result in the rewrite box', async () => {
    const onRefine = vi.fn().mockResolvedValue('A warmer, refined narration.');
    mount({ onRefine });
    fireEvent.change(screen.getByLabelText('Refine instruction'), { target: { value: 'make it warmer' } });
    fireEvent.click(screen.getByRole('button', { name: /Refine/i }));
    expect(onRefine).toHaveBeenCalledWith('make it warmer');
    await waitFor(() => expect((screen.getByLabelText('Spoken script') as HTMLTextAreaElement).value).toBe('A warmer, refined narration.'));
    expect(applyBtn().disabled).toBe(false); // the refined script is now a pending edit
  });

  it('disables Refine when no brain is available', () => {
    mount({ brainReady: false });
    expect((screen.getByLabelText('Refine instruction') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /Refine/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('disables editing + Apply and explains when the deck cannot be re-voiced', () => {
    mount({ canReapply: false });
    expect((screen.getByRole('button', { name: 'Edit spoken line 1' }) as HTMLButtonElement).disabled).toBe(true);
    expect(applyBtn().disabled).toBe(true);
    expect(screen.getByText(/no cached audio/i)).toBeTruthy();
  });

  it('shows Cancel + Pause while an Apply is running', () => {
    const { onCancel, onPauseToggle } = mount({ applying: true, progress: { phase: 'synthesizing', message: 'Re-synthesising…', fraction: 0.5 } });
    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    expect(onCancel).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Pause/i }));
    expect(onPauseToggle).toHaveBeenCalled();
  });
});

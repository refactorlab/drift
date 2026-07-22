import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { RawTextSplitter } from './RawTextSplitter';

describe('RawTextSplitter', () => {
  afterEach(() => cleanup());

  const src = 'AAAA BBBB CCCC';

  it('marks selections and generates one span per highlight', () => {
    const onSplit = vi.fn();
    render(<RawTextSplitter sourceText={src} onSplit={onSplit} />);
    const ta = screen.getByLabelText(/source text/i) as HTMLTextAreaElement;

    ta.setSelectionRange(0, 4); // "AAAA"
    fireEvent.click(screen.getByRole('button', { name: /Mark selection/i }));
    ta.setSelectionRange(5, 9); // "BBBB"
    fireEvent.click(screen.getByRole('button', { name: /Mark selection/i }));

    fireEvent.click(screen.getByRole('button', { name: /Generate 2 slides/i }));
    expect(onSplit).toHaveBeenCalledTimes(1);
    expect(onSplit.mock.calls[0][0]).toEqual([
      { start: 0, end: 4 },
      { start: 5, end: 9 },
    ]);
  });

  it('ignores an empty (caret-only) selection', () => {
    const onSplit = vi.fn();
    render(<RawTextSplitter sourceText={src} onSplit={onSplit} />);
    const ta = screen.getByLabelText(/source text/i) as HTMLTextAreaElement;
    ta.setSelectionRange(3, 3);
    fireEvent.click(screen.getByRole('button', { name: /Mark selection/i }));
    expect(screen.queryByRole('button', { name: /Generate/i })).toBeNull();
  });

  it('removes a highlight when its mark is clicked, and normalises overlaps', () => {
    const onSplit = vi.fn();
    render(<RawTextSplitter sourceText={src} onSplit={onSplit} />);
    const ta = screen.getByLabelText(/source text/i) as HTMLTextAreaElement;

    // Two overlapping selections collapse to one clean, ordered set.
    ta.setSelectionRange(0, 6);
    fireEvent.click(screen.getByRole('button', { name: /Mark selection/i }));
    ta.setSelectionRange(4, 9);
    fireEvent.click(screen.getByRole('button', { name: /Mark selection/i }));
    expect(screen.getByRole('button', { name: /Generate 2 slides/i })).toBeTruthy();

    // Remove the first mark.
    fireEvent.click(screen.getAllByTitle(/Remove this highlight/i)[0]);
    fireEvent.click(screen.getByRole('button', { name: /Generate 1 slide/i }));
    // Overlap was trimmed: [0,6] then [6,9] → after removing the first, [6,9] remains.
    expect(onSplit.mock.calls[0][0]).toEqual([{ start: 6, end: 9 }]);
  });
});

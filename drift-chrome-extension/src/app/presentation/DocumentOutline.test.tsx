import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { DocumentOutline } from './DocumentOutline';
import type { TimedSlide } from '../../core/slideRender';

// The outline is how you reach any slide in a long deck. Its contract: one
// selectable row per slide, the active one marked, and a click reports the index
// so the studio can select + seek to it.

// jsdom has no scrollIntoView; the component calls it on the active row.
beforeAll(() => {
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

const mk = (i: number, over: Partial<TimedSlide> = {}): TimedSlide => ({
  index: i,
  sectionIndex: i,
  title: `Slide ${i + 1}`,
  headline: '',
  bullets: [],
  iconKeywords: [],
  layout: 'bullet-list',
  headingPath: [`Section ${i + 1}`],
  sourceText: '',
  fromBrain: false,
  overrides: {},
  start: i * 10,
  end: i * 10 + 10,
  duration: 10,
  segmentIndices: [i],
  narrated: true,
  ...over,
});

const slides = [mk(0), mk(1), mk(2, { narrated: false, title: 'Divider' })];

describe('DocumentOutline', () => {
  afterEach(() => cleanup());

  it('renders one option per slide, with the active one selected', () => {
    render(<DocumentOutline slides={slides} activeIndex={1} onSelect={vi.fn()} />);
    const rows = screen.getAllByRole('option');
    expect(rows).toHaveLength(3);
    expect(rows[1].getAttribute('aria-selected')).toBe('true');
    expect(rows[0].getAttribute('aria-selected')).toBe('false');
  });

  it('reports the clicked slide index', () => {
    const onSelect = vi.fn();
    render(<DocumentOutline slides={slides} activeIndex={0} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('option', { name: /Slide 3|Divider/i }));
    expect(onSelect).toHaveBeenCalledWith(2);
  });

  it('marks a silent slide', () => {
    render(<DocumentOutline slides={slides} activeIndex={0} onSelect={vi.fn()} />);
    const rows = screen.getAllByRole('option');
    expect(rows[2].className).toContain('silent');
    expect(rows[0].className).not.toContain('silent');
  });
});

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { SlideIconFields } from './SlideIconFields';
import { IconLibrary, type FetchLike } from '../../core/slideIcons';

afterEach(() => cleanup());

function fakeLibrary(): IconLibrary {
  const fetchImpl: FetchLike = async (url) => {
    const asked = (new URL(url).searchParams.get('icons') ?? '').split(',').filter(Boolean);
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        prefix: 'lucide',
        width: 24,
        height: 24,
        icons: Object.fromEntries(asked.map((n) => [n, { body: `<path id="${n}" stroke="currentColor"/>` }])),
      }),
    };
  };
  return new IconLibrary({ fetchImpl });
}

const BULLETS = ['Show the options clearly', 'Upsell ethically', 'Highlight value'];

describe('SlideIconFields', () => {
  it('shows one slot per place the slide draws an icon', () => {
    // The comma-separated keyword box hid this entirely: position 0 is the lead,
    // position n+1 belongs to point n, and nothing on screen said so.
    render(
      <SlideIconFields
        iconKeywords={['shield', 'database']}
        bullets={BULLETS}
        onChange={() => {}}
        library={fakeLibrary()}
      />,
    );
    expect(screen.getByRole('button', { name: /Lead icon: shield/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Point 1: database/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Point 2: shield/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Point 3: shield/ })).toBeTruthy();
  });

  it('says out loud which points are only borrowing the lead icon', () => {
    render(
      <SlideIconFields iconKeywords={['shield']} bullets={BULLETS} onChange={() => {}} library={fakeLibrary()} />,
    );
    expect(screen.getAllByText('Same as lead icon')).toHaveLength(3);
  });

  it('offers a choice for a slide that has no icons at all', () => {
    render(<SlideIconFields iconKeywords={[]} bullets={['One']} onChange={() => {}} library={fakeLibrary()} />);
    expect(screen.getByRole('button', { name: 'Lead icon: choose an icon' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Point 1: choose an icon' })).toBeTruthy();
  });

  it('opens the picker for the slot that was clicked, and only that one', () => {
    render(
      <SlideIconFields
        iconKeywords={['shield', 'database']}
        bullets={BULLETS}
        onChange={() => {}}
        library={fakeLibrary()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Point 1: database/ }));

    expect(screen.getByRole('searchbox', { name: 'Search icons' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Point 1: database/ }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: /Lead icon: shield/ }).getAttribute('aria-expanded')).toBe('false');
  });

  it('writes the pick to that slot AND carries the artwork out', async () => {
    const onChange = vi.fn();
    render(
      <SlideIconFields
        iconKeywords={['shield', 'database']}
        bullets={BULLETS}
        onChange={onChange}
        library={fakeLibrary()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Point 1: database/ }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'lock' } });
    await waitFor(() => expect(document.querySelector('.pv-icon-picker .pv-icon-glyph svg')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'lock' }));

    const [keywords, learned] = onChange.mock.calls[0];
    expect(keywords).toEqual(['shield', 'lock']);
    // The artwork rides along so the slide can redraw immediately — the whole
    // point of the change. Without it the icon waits for the next build.
    expect(learned.name).toBe('lock');
    expect(learned.svg).toContain('<svg');
  });

  it('pads a gap with what it already draws, so untouched points do not blank', async () => {
    const onChange = vi.fn();
    render(
      <SlideIconFields iconKeywords={['shield']} bullets={BULLETS} onChange={onChange} library={fakeLibrary()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Point 3: shield/ }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'clock' } });
    fireEvent.click(screen.getByRole('button', { name: 'clock' }));

    expect(onChange.mock.calls[0][0]).toEqual(['shield', 'shield', 'shield', 'clock']);
  });

  it('closes the picker once a pick is made', () => {
    render(
      <SlideIconFields iconKeywords={['shield']} bullets={BULLETS} onChange={() => {}} library={fakeLibrary()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Lead icon: shield/ }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'clock' } });
    fireEvent.click(screen.getByRole('button', { name: 'clock' }));
    expect(screen.queryByRole('searchbox', { name: 'Search icons' })).toBeNull();
  });

  it('removes an icon as an explicit "draw nothing", not as "inherit again"', () => {
    const onChange = vi.fn();
    render(
      <SlideIconFields
        iconKeywords={['shield', 'database']}
        bullets={BULLETS}
        onChange={onChange}
        library={fakeLibrary()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove icon from Point 1' }));
    expect(onChange.mock.calls[0][0]).toEqual(['shield', '']);
  });

  it('has nothing to remove on an empty slot', () => {
    render(<SlideIconFields iconKeywords={[]} bullets={['One']} onChange={() => {}} library={fakeLibrary()} />);
    expect(screen.queryByRole('button', { name: /Remove icon/ })).toBeNull();
  });

  it('draws the artwork for every icon the slide uses', async () => {
    render(
      <SlideIconFields
        iconKeywords={['shield', 'database', 'clock']}
        bullets={BULLETS}
        onChange={() => {}}
        library={fakeLibrary()}
      />,
    );
    // Four slots (lead + 3 points), three distinct icons — all real markup.
    await waitFor(() => expect(document.querySelectorAll('.pv-icon-slot .pv-icon-glyph svg')).toHaveLength(4));
  });
});

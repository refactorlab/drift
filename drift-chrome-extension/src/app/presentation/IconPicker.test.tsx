import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { IconPicker } from './IconPicker';
import { IconLibrary, type FetchLike } from '../../core/slideIcons';

afterEach(() => cleanup());

/** A library that serves any requested name, with no network. */
function fakeLibrary(): { library: IconLibrary; requested: string[]; requests: string[] } {
  const requested: string[] = [];
  const requests: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    const asked = (new URL(url).searchParams.get('icons') ?? '').split(',').filter(Boolean);
    requested.push(...asked);
    requests.push(url);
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
  return { library: new IconLibrary({ fetchImpl }), requested, requests };
}

describe('IconPicker', () => {
  it('opens on the whole set, browsable without typing anything', () => {
    // The old flow gave you a blank text box and no way to see what existed.
    const { library } = fakeLibrary();
    render(<IconPicker onPick={() => {}} onClose={() => {}} library={library} />);

    const all = screen.getByRole('group', { name: 'Everything, A–Z' });
    expect(within(all).getAllByRole('button').length).toBeGreaterThan(50);
    expect(within(all).getByRole('button', { name: 'accessibility' })).toBeTruthy();
  });

  it('leads with icons worth using, not with the alphabet', () => {
    // Opening straight onto the catalogue put `a-arrow-down`, `a-arrow-up`,
    // `a-large-small` and thirty alignment glyphs on the first screen — the
    // worst possible answer to "show me the icons". Common comes first now.
    const { library } = fakeLibrary();
    render(<IconPicker onPick={() => {}} onClose={() => {}} library={library} />);

    const common = screen.getByRole('group', { name: 'Common icons' });
    for (const name of ['shield', 'dollar-sign', 'users', 'rocket', 'database']) {
      expect(within(common).getByRole('button', { name }), name).toBeTruthy();
    }
    // …and it is genuinely ahead of the A–Z block in the document.
    const az = screen.getByRole('group', { name: 'Everything, A–Z' });
    expect(common.compareDocumentPosition(az) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('drops the browse blocks once you search, so results stand alone', () => {
    const { library } = fakeLibrary();
    render(<IconPicker onPick={() => {}} onClose={() => {}} library={library} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'lock' } });

    expect(screen.queryByRole('group', { name: 'Common icons' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Everything, A–Z' })).toBeNull();
    expect(screen.getByRole('group', { name: /result/ })).toBeTruthy();
  });

  it('searches by CONCEPT, which is what the old keyword flow could not do', () => {
    const { library } = fakeLibrary();
    render(<IconPicker onPick={() => {}} onClose={() => {}} library={library} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'security' } });

    const results = screen.getByRole('group', { name: /result/ });
    expect(within(results).getByRole('button', { name: 'shield' })).toBeTruthy();
    expect(within(results).getByRole('button', { name: 'lock' })).toBeTruthy();
  });

  it('proposes icons from the slide it was opened on', () => {
    const { library } = fakeLibrary();
    render(
      <IconPicker
        suggestFrom="Pillar 2: Sales Excellence — build customer loyalty"
        onPick={() => {}}
        onClose={() => {}}
        library={library}
      />,
    );
    const suggested = screen.getByRole('group', { name: 'Suggested for this slide' });
    expect(within(suggested).getByRole('button', { name: 'heart-handshake' })).toBeTruthy();
  });

  it('hands back the ARTWORK with the name, so nothing has to be rebuilt', async () => {
    const onPick = vi.fn();
    const { library } = fakeLibrary();
    render(<IconPicker onPick={onPick} onClose={() => {}} library={library} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'shield' } });

    // Wait for the grid's artwork to arrive, then pick.
    await waitFor(() => expect(document.querySelector('.pv-icon-glyph svg')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'shield' }));

    expect(onPick).toHaveBeenCalledTimes(1);
    const [name, svg] = onPick.mock.calls[0];
    expect(name).toBe('shield');
    expect(svg).toContain('<svg');
  });

  it('still records the choice when the artwork has not loaded (offline)', () => {
    const onPick = vi.fn();
    const library = new IconLibrary({
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    render(<IconPicker onPick={onPick} onClose={() => {}} library={library} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'shield' } });
    fireEvent.click(screen.getByRole('button', { name: 'shield' }));

    // The name is the durable part; the artwork is filled in when the network
    // returns (PresentationTool's unresolved-icons pass).
    expect(onPick).toHaveBeenCalledWith('shield', null);
  });

  it('takes the best match on Enter, without reaching for the mouse', () => {
    const onPick = vi.fn();
    const { library } = fakeLibrary();
    render(<IconPicker onPick={onPick} onClose={() => {}} library={library} />);
    const box = screen.getByRole('searchbox', { name: 'Search icons' });
    fireEvent.change(box, { target: { value: 'performance' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(onPick.mock.calls[0][0]).toBe('gauge');
  });

  it('marks the icon this slot already uses', () => {
    const { library } = fakeLibrary();
    render(<IconPicker value="lock" onPick={() => {}} onClose={() => {}} library={library} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'lock' } });
    expect(screen.getByRole('button', { name: 'lock' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('offers "no icon" only when there is one to remove', () => {
    const onClear = vi.fn();
    const { library } = fakeLibrary();
    const { rerender } = render(<IconPicker onPick={() => {}} onClose={() => {}} library={library} />);
    expect(screen.queryByRole('button', { name: /Use no icon/ })).toBeNull();

    rerender(<IconPicker value="lock" onPick={() => {}} onClear={onClear} onClose={() => {}} library={library} />);
    fireEvent.click(screen.getByRole('button', { name: /Use no icon/ }));
    expect(onClear).toHaveBeenCalled();
  });

  it('says so, in words, when a query matches nothing', () => {
    const { library } = fakeLibrary();
    render(<IconPicker onPick={() => {}} onClose={() => {}} library={library} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'zzzqqq' } });
    expect(screen.getByText(/No icon matches/)).toBeTruthy();
  });

  it('closes on Escape and on the close button', () => {
    const onClose = vi.fn();
    const { library } = fakeLibrary();
    render(<IconPicker onPick={() => {}} onClose={onClose} library={library} />);
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Search icons' }), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Close icon picker' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('pages the catalogue instead of rendering 1,700 cells at once', () => {
    const { library, requested, requests } = fakeLibrary();
    render(<IconPicker onPick={() => {}} onClose={() => {}} library={library} />);
    const before = within(screen.getByRole('group', { name: 'Everything, A–Z' })).getAllByRole('button').length;
    expect(before).toBeLessThan(200);
    // …and artwork arrives in BULK: a couple of requests for a hundred-odd
    // icons, not one request per cell (which is what 1,700 <img> tags would be).
    expect(requested.length).toBeGreaterThanOrEqual(before);
    expect(requests.length).toBeLessThanOrEqual(3);

    fireEvent.click(screen.getByRole('button', { name: /Show more/ }));
    expect(within(screen.getByRole('group', { name: 'Everything, A–Z' })).getAllByRole('button').length).toBeGreaterThan(
      before,
    );
  });
});

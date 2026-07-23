import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { PresentationLibrary } from './PresentationLibrary';
import type { DeckIndexEntry } from '../../state/presentationStore';

function deck(id: string, title: string, extra: Partial<DeckIndexEntry> = {}): DeckIndexEntry {
  return {
    id,
    title,
    createdAt: Date.now() - 1000,
    updatedAt: Date.now() - 1000,
    slideCount: 4,
    durationSeconds: 95,
    audioBytes: 2000,
    voice: 'af_heart',
    colors: { background: '#111', accent: '#0af', foreground: '#fff' },
    hasPcm: true,
    ...extra,
  };
}

function setup(props: Partial<React.ComponentProps<typeof PresentationLibrary>> = {}) {
  const handlers = {
    onNew: vi.fn(),
    onOpen: vi.fn(),
    onPlay: vi.fn(),
    onRename: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
  };
  render(
    <PresentationLibrary
      decks={[deck('a', 'Q3 Roadmap'), deck('b', 'Onboarding')]}
      currentId={null}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

describe('PresentationLibrary', () => {
  it('renders a New card and one card per saved deck', () => {
    setup();
    expect(screen.getByRole('button', { name: /New presentation/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open Q3 Roadmap' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open Onboarding' })).toBeTruthy();
  });

  it('New starts a fresh build', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('button', { name: /New presentation/ }));
    expect(h.onNew).toHaveBeenCalledTimes(1);
  });

  it('clicking a deck opens it; the play button plays it', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Open Q3 Roadmap' }));
    expect(h.onOpen).toHaveBeenCalledWith('a');
    fireEvent.click(screen.getByRole('button', { name: 'Play Onboarding' }));
    expect(h.onPlay).toHaveBeenCalledWith('b');
  });

  it('rename flow commits the new title on Enter', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Rename Q3 Roadmap' }));
    const input = screen.getByRole('textbox', { name: 'Presentation title' });
    fireEvent.change(input, { target: { value: 'Q3 Plan' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(h.onRename).toHaveBeenCalledWith('a', 'Q3 Plan');
  });

  it('rename is abandoned on Escape', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Rename Q3 Roadmap' }));
    const input = screen.getByRole('textbox', { name: 'Presentation title' });
    fireEvent.change(input, { target: { value: 'nope' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(h.onRename).not.toHaveBeenCalled();
  });

  it('delete requires an explicit confirm', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Q3 Roadmap' }));
    expect(h.onDelete).not.toHaveBeenCalled();
    // The confirm strip appears; only "Delete" fires it.
    const group = screen.getByRole('group', { name: 'Confirm delete' });
    fireEvent.click(within(group).getByRole('button', { name: 'Delete' }));
    expect(h.onDelete).toHaveBeenCalledWith('a');
  });

  it('duplicate branches the deck', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate Onboarding' }));
    expect(h.onDuplicate).toHaveBeenCalledWith('b');
  });

  it('marks the currently-open deck', () => {
    setup({ currentId: 'a' });
    // The open badge appears on the current card.
    expect(screen.getByText('Open')).toBeTruthy();
  });
});

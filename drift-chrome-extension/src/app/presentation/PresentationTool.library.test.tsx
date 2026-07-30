import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { installChromeMock } from '../../test/chromeMock';
import type { TimedSlide } from '../../core/slideRender';

// Proves the LIBRARY wiring: the gallery is the landing view when saved decks
// exist, "New" opens the builder, a built deck exposes its name field + the
// Library link, and that link returns to the gallery — plus the SAVE MODEL: a
// built deck is clean, an edit goes to "Unsaved changes" with Save/Discard, and
// Save takes it back to clean. The build itself is faked (the real one needs the
// Kokoro model); IndexedDB is fake-indexeddb, so the persistence is real.

const slide = (index: number): TimedSlide => ({
  index,
  sectionIndex: index,
  title: `Slide ${index + 1}`,
  headline: 'A headline.',
  bullets: ['One point.'],
  iconKeywords: [],
  layout: 'feature-grid',
  headingPath: ['Section'],
  sourceText: '## Section\n',
  fromBrain: false,
  overrides: {},
  start: index * 10,
  end: (index + 1) * 10,
  duration: 10,
  segmentIndices: [index],
  narrated: true,
});

const fakeBuild = {
  slides: [slide(0), slide(1)],
  sections: [],
  audio: new Blob(['x'], { type: 'audio/mpeg' }),
  audioBytes: 1024,
  durationSeconds: 20,
  transcript: [{ index: 1, start: 0, end: 10, text: 'one', raw: '## Section\n' }],
  voice: 'af_heart',
  icons: new Map(),
  speechSource: 'text',
  alignment: { exact: true, driftChars: 0, divergesAt: -1, silentSections: [], issues: [] },
  perSection: [],
};

vi.mock('../../core/buildPresentation', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  buildPresentation: vi.fn(async () => fakeBuild),
}));
vi.mock('../../core/ttsStore', () => ({ isTtsAvailable: async () => true, downloadTts: async () => {} }));
vi.mock('../../core/ttsEngine', () => ({ getSharedTtsProvider: () => ({ id: 'fake', label: 'fake' }) }));
vi.mock('../../core/brainStore', () => ({ isBrainAvailable: async () => false }));
vi.mock('../../core/brainEngine', () => ({ getSharedBrain: async () => null }));

const INDEX_KEY = 'drift:presentations:index';

function entry(id: string, title: string, updatedAt: number) {
  return {
    id,
    title,
    createdAt: updatedAt,
    updatedAt,
    slideCount: 3,
    durationSeconds: 30,
    audioBytes: 1000,
    voice: 'af_heart',
    colors: { background: '#111', accent: '#0af', foreground: '#fff' },
    hasPcm: true,
  };
}

async function seed(entries: ReturnType<typeof entry>[]) {
  await chrome.storage.local.set({ [INDEX_KEY]: entries });
}

/** The title on the deck's gallery card, i.e. what is actually SAVED. Waits for
 *  the post-build index write, which lands just after "Deck ready". */
async function savedTitle(): Promise<string | undefined> {
  let title: string | undefined;
  await waitFor(async () => {
    const idx = (await chrome.storage.local.get(INDEX_KEY))[INDEX_KEY] as { title: string }[] | undefined;
    expect(idx?.length).toBeTruthy();
    title = idx![0].title;
  });
  return title;
}

async function build() {
  fireEvent.change(await screen.findByPlaceholderText(/headings become slides/i), {
    target: { value: '# Title\n\nSome body text here.' },
  });
  fireEvent.click(await screen.findByRole('button', { name: /Build presentation/i }));
  await screen.findByText(/Deck ready/i, undefined, { timeout: 5000 });
}

describe('PresentationTool — library integration', () => {
  beforeEach(() => {
    installChromeMock();
    globalThis.indexedDB = new IDBFactory(); // a fresh library per test
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:fake');
    globalThis.URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => cleanup());

  it('lands on the gallery when saved decks exist and none is current', async () => {
    await seed([entry('a', 'Q3 Roadmap', 2), entry('b', 'Onboarding', 1)]);
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    expect(await screen.findByRole('button', { name: 'Open Q3 Roadmap' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open Onboarding' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /New presentation/ })).toBeTruthy();
  });

  it('shows the builder for a first-time user with no saved decks', async () => {
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    expect(await screen.findByPlaceholderText(/headings become slides/i)).toBeTruthy();
  });

  it('"New presentation" opens the builder from the gallery', async () => {
    await seed([entry('a', 'Q3 Roadmap', 2)]);
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    fireEvent.click(await screen.findByRole('button', { name: /New presentation/ }));
    expect(await screen.findByPlaceholderText(/headings become slides/i)).toBeTruthy();
  });

  it('a built deck exposes its name field and a Library link', async () => {
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    await build();
    // The deck is named (the handle it lives under in the library)…
    expect(screen.getByRole('textbox', { name: 'Presentation name' })).toBeTruthy();
    // …and the library is reachable from the studio.
    expect(screen.getByRole('button', { name: /Library/ })).toBeTruthy();
  });

  it('the Library link returns from the studio to the gallery', async () => {
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    await build();
    fireEvent.click(screen.getByRole('button', { name: /Library/ }));
    expect(await screen.findByRole('button', { name: /New presentation/ })).toBeTruthy();
  });

  // ── The save model ────────────────────────────────────────────────────────
  // A build is what the user ASKED for, so it lands saved; everything they
  // change afterwards is theirs to commit. These pin the promise that made the
  // model necessary: looking at a deck, or trying an edit, is never a write.

  it('a freshly built deck is clean — no Save to press', async () => {
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    await build();
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Discard/ })).toBeNull();
  });

  it('an edit goes to "Unsaved changes" and offers Save / Discard', async () => {
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    await build();
    fireEvent.change(screen.getByRole('textbox', { name: 'Presentation name' }), {
      target: { value: 'A better name' },
    });
    expect(await screen.findByText(/Unsaved changes/i, undefined, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Save$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Discard/ })).toBeTruthy();
  });

  it('Save commits the edit and the studio goes clean again', async () => {
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    await build();
    fireEvent.change(screen.getByRole('textbox', { name: 'Presentation name' }), {
      target: { value: 'Committed name' },
    });
    fireEvent.click(await screen.findByRole('button', { name: /^Save$/ }, { timeout: 3000 }));
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());
    expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull();
    // …and the gallery card is the committed name, not the pre-edit one.
    expect(await savedTitle()).toBe('Committed name');
  });

  it('an unsaved edit does NOT reach the gallery card', async () => {
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    await build();
    const before = (await savedTitle())!;
    fireEvent.change(screen.getByRole('textbox', { name: 'Presentation name' }), {
      target: { value: 'Only in the draft' },
    });
    await screen.findByText(/Unsaved changes/i, undefined, { timeout: 3000 });
    const after = await savedTitle();
    expect(after).toBe(before);
    expect(after).not.toBe('Only in the draft');
  });

  it('Discard throws the edit away and reloads the saved deck', async () => {
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    await build();
    const saved = (screen.getByRole('textbox', { name: 'Presentation name' }) as HTMLInputElement).value;
    fireEvent.change(screen.getByRole('textbox', { name: 'Presentation name' }), {
      target: { value: 'Regrettable name' },
    });
    fireEvent.click(await screen.findByRole('button', { name: /Discard/ }, { timeout: 3000 }));
    await waitFor(() =>
      expect((screen.getByRole('textbox', { name: 'Presentation name' }) as HTMLInputElement).value).toBe(saved),
    );
    expect(screen.getByText('Saved')).toBeTruthy();
  });
});

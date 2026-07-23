import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { installChromeMock } from '../../test/chromeMock';
import type { TimedSlide } from '../../core/slideRender';

// Proves the LIBRARY wiring: the gallery is the landing view when saved decks
// exist, "New" opens the builder, a built deck exposes its name field + the
// Library link, and that link returns to the gallery. The build itself is faked
// (the real one needs the Kokoro model); IndexedDB is absent in jsdom, so this
// exercises the chrome-index + in-memory-state paths, not the IDB persistence
// (that logic lives in the pure store helpers, covered in presentationStore.test).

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
});

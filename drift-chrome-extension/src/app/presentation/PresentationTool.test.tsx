import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { installChromeMock } from '../../test/chromeMock';
import type { TimedSlide } from '../../core/slideRender';

// Every earlier UI test stopped BEFORE a deck existed, because building one
// needs the Kokoro model. That left the entire post-build studio — including
// the export actions the user reported missing — completely uncovered. Here the
// build is faked so the studio actually mounts and can be asserted on.

const slide = (index: number): TimedSlide => ({
  index,
  sectionIndex: index,
  title: `Slide ${index + 1}`,
  headline: 'A headline.',
  bullets: ['One point.', 'Two points.'],
  iconKeywords: ['shield'],
  layout: 'feature-grid',
  headingPath: ['Section'],
  sourceText: '## Section\n',
  fromBrain: true,
  overrides: {},
  start: index * 10,
  end: (index + 1) * 10,
  duration: 10,
  segmentIndices: [index],
  narrated: true,
});

const fakeBuild = {
  slides: [slide(0), slide(1), slide(2)],
  sections: [],
  audio: new Blob(['x'], { type: 'audio/mpeg' }),
  audioBytes: 1024,
  durationSeconds: 30,
  transcript: [],
  voice: 'af_heart',
  icons: new Map(),
  speechSource: 'text',
};

vi.mock('../../core/buildPresentation', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  buildPresentation: vi.fn(async () => fakeBuild),
}));
vi.mock('../../core/ttsStore', () => ({ isTtsAvailable: async () => true, downloadTts: async () => {} }));
vi.mock('../../core/ttsEngine', () => ({ getSharedTtsProvider: () => ({ id: 'fake', label: 'fake' }) }));
vi.mock('../../core/brainStore', () => ({ isBrainAvailable: async () => false }));
vi.mock('../../core/brainEngine', () => ({ getSharedBrain: async () => null }));

/** Get the tool into its built (studio) state. */
async function buildDeck() {
  const { PresentationTool } = await import('./PresentationTool');
  render(<PresentationTool />);
  fireEvent.change(screen.getByPlaceholderText(/headings become slides/i), {
    target: { value: '# Title\n\nSome body text here.' },
  });
  fireEvent.click(await screen.findByRole('button', { name: /Build presentation/i }));
  await screen.findByText(/Deck ready/i, undefined, { timeout: 5000 });
}

describe('PresentationTool — the built studio', () => {
  beforeEach(() => {
    installChromeMock();
    // jsdom has no object-URL support; the stage needs one for its <audio>.
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:fake');
    globalThis.URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => cleanup());

  it('shows the deck summary once built', async () => {
    await buildDeck();
    expect(screen.getByText(/3 slides/)).toBeTruthy();
  });

  it('renders EVERY export action, not just the video button', async () => {
    await buildDeck();

    expect(screen.getByRole('button', { name: /Export narrated video/i })).toBeTruthy();
    // The four the user reported missing.
    expect(screen.getByRole('button', { name: /⬇ MP3/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /⬇ Transcript/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /⬇ Deck JSON/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /⬇ Full slides JSON/ })).toBeTruthy();
  });

  it('places the export actions ABOVE the content editor in the DOM', async () => {
    await buildDeck();
    const mp3 = screen.getByRole('button', { name: /⬇ MP3/ });
    const content = screen.getByText('Content');
    // Node.compareDocumentPosition: 4 === "content follows mp3".
    expect(mp3.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opens the design modal from the studio', async () => {
    await buildDeck();
    fireEvent.click(screen.getByRole('button', { name: /Design —/i }));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('no longer mounts an oversized recording canvas in the panel', async () => {
    await buildDeck();
    for (const c of Array.from(document.querySelectorAll('canvas'))) {
      expect(c.width).toBeLessThanOrEqual(1280);
      expect(c.className).not.toContain('pv-export-canvas');
    }
  });
});

describe('PresentationTool — the panel hands itself over to the studio', () => {
  beforeEach(() => {
    installChromeMock();
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:fake');
    globalThis.URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => cleanup());

  it('collapses the build form once a deck exists', async () => {
    await buildDeck();
    // The ~400px setup form is gone; a one-line summary stands in for it.
    expect(screen.queryByPlaceholderText(/headings become slides/i)).toBeNull();
    expect(screen.getByRole('button', { name: /Change ▾/ })).toBeTruthy();
  });

  it('summarises what the deck was built from', async () => {
    await buildDeck();
    const summary = screen.getByRole('button', { name: /Change ▾/ });
    expect(summary.textContent).toContain('Pasted text');
    expect(summary.textContent).toContain('af_heart');
  });

  it('reopens the form on demand without losing the deck', async () => {
    await buildDeck();
    fireEvent.click(screen.getByRole('button', { name: /Change ▾/ }));

    expect(screen.getByPlaceholderText(/headings become slides/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Rebuild presentation/i })).toBeTruthy();
    // The studio is still there underneath.
    expect(screen.getByRole('button', { name: /⬇ Full slides JSON/ })).toBeTruthy();
  });
});

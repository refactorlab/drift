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

  // Export and the slide editor used to STACK, which put the export row below a
  // full editor's worth of inputs. They are tabs now, so the guarantee is
  // stronger than "above in the DOM": the editor isn't on screen at all until
  // asked for, and export is what you land on.
  it('opens on the Export panel, with the content editor not mounted', async () => {
    await buildDeck();
    expect(screen.getByRole('button', { name: /⬇ MP3/ })).toBeTruthy();
    expect(screen.queryByText('Content')).toBeNull();
  });

  it('swaps to the slide editor without scrolling past the export actions', async () => {
    await buildDeck();
    fireEvent.click(screen.getByRole('tab', { name: /Slide/ }));

    expect(screen.getByText('Content')).toBeTruthy();
    // …and the export row is unmounted rather than pushed below the fold.
    expect(screen.queryByRole('button', { name: /⬇ MP3/ })).toBeNull();

    // The way back is always one click — the switcher never scrolls away.
    fireEvent.click(screen.getByRole('tab', { name: /Export/ }));
    expect(screen.getByRole('button', { name: /⬇ MP3/ })).toBeTruthy();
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

  // Reopening used to be a one-way door: nothing closed the form again short of
  // a full rebuild, so "change the voice" cost you the studio for the session.
  it('closes the reopened form again without rebuilding', async () => {
    await buildDeck();
    fireEvent.click(screen.getByRole('button', { name: /Change ▾/ }));
    expect(screen.getByPlaceholderText(/headings become slides/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Done$/ }));

    expect(screen.queryByPlaceholderText(/headings become slides/i)).toBeNull();
    expect(screen.getByRole('button', { name: /Change ▾/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /⬇ Full slides JSON/ })).toBeTruthy();
  });
});

describe('PresentationTool — advanced settings stay visible while folded', () => {
  beforeEach(() => {
    installChromeMock();
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:fake');
    globalThis.URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => cleanup());

  it('folds narration batching away but still shows which mode is set', async () => {
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    const disclosure = screen.getByRole('button', { name: /Advanced · narration batching/i });

    // Folded: the segments are gone, but the current value is still on screen —
    // hiding a control must not hide what the build is going to do.
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    expect(disclosure.textContent).toMatch(/Smart · sentences/);
    expect(screen.queryByRole('radio', { name: /Fast · chars/ })).toBeNull();

    fireEvent.click(disclosure);
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('radio', { name: /Fast · chars/ })).toBeTruthy();
  });
});

describe('PresentationTool — overheating guard controls', () => {
  beforeEach(() => {
    installChromeMock();
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:fake');
    globalThis.URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => cleanup());

  it('shows the cooldown fields defaulting to 45s every 50 slides', async () => {
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    const spin = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    const values = spin.map((i) => i.value);
    expect(values).toContain('45');
    expect(values).toContain('50');
  });

  it('lets the interval be edited (0 turns the automatic cooldown off in the copy)', async () => {
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    // The "every N slides" field is the one defaulting to 50.
    const every = (screen.getAllByRole('spinbutton') as HTMLInputElement[]).find((i) => i.value === '50')!;
    fireEvent.change(every, { target: { value: '0' } });
    expect(screen.getByText(/Automatic cooldown off/i)).toBeTruthy();
  });

  it('describes the schedule when the guard is on', async () => {
    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    expect(screen.getByText(/Cools 45s after every 50 slides/i)).toBeTruthy();
  });
});

describe('PresentationTool — Pause/Resume during a build', () => {
  beforeEach(() => {
    installChromeMock();
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:fake');
    globalThis.URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => cleanup());

  it('shows a Pause button while building and toggles it to Resume', async () => {
    // Hold the build open so status stays 'building' long enough to assert on.
    const { buildPresentation } = await import('../../core/buildPresentation');
    (buildPresentation as unknown as { mockImplementationOnce: (f: () => Promise<unknown>) => void }).mockImplementationOnce(
      () => new Promise(() => {}), // never resolves — the build is "in progress"
    );

    const { PresentationTool } = await import('./PresentationTool');
    render(<PresentationTool />);
    fireEvent.change(screen.getByPlaceholderText(/headings become slides/i), {
      target: { value: '# Title\n\nBody text.' },
    });
    fireEvent.click(await screen.findByRole('button', { name: /Build presentation/i }));

    // The build is now pending → Pause is offered.
    const pause = await screen.findByRole('button', { name: /⏸ Pause/ });
    fireEvent.click(pause);
    // The governor emitted 'paused' → the button flips to Resume.
    expect(await screen.findByRole('button', { name: /▶ Resume/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /▶ Resume/ }));
    expect(await screen.findByRole('button', { name: /⏸ Pause/ })).toBeTruthy();
    // Cancel is always available alongside Pause.
    expect(screen.getByRole('button', { name: /^Cancel$/ })).toBeTruthy();
  });
});

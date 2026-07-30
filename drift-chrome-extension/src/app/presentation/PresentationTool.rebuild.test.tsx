import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { installChromeMock } from '../../test/chromeMock';
import { splitMarkdownSections } from '../../core/markdownSections';
import { deterministicSlide } from '../../core/presentation';
import type { TimedSlide } from '../../core/slideRender';

// The UI half of the incremental rebuild: does the panel DESCRIBE what a rebuild
// will do before it runs, and does pressing it take the incremental path with the
// deck the user is actually looking at? The diffing and the reuse themselves are
// covered by rebuildPlan.test.ts / rebuildPresentation.test.ts — mocked here so
// this suite is about wiring, not about synthesis.

// The document the fake deck is "built" from. Two `##` sections at the balanced
// granularity, so a one-section edit is a real one-of-two diff.
const DOC = [
  '## Scope\n\nThe audit covers retail storage and transport logs for the quarter.\n\n',
  '## Controls\n\nBadge access, cameras and nightly reconciliation are all required.\n\n',
].join('');

const SECTIONS = splitMarkdownSections(DOC, { maxTokens: 250, hardBreakLevel: 2 });

const slides: TimedSlide[] = SECTIONS.map((s, i) => ({
  ...deterministicSlide(s, i),
  start: i * 10,
  end: (i + 1) * 10,
  duration: 10,
  segmentIndices: [i],
  narrated: true,
}));

const sectionAudio = (text: string) => ({
  text,
  pcm: new Int16Array(0),
  sampleRate: 24000,
  batches: [{ text, raw: text, samples: 240 }],
  silentRaw: '',
});

const fakeBuild = {
  slides,
  sections: SECTIONS,
  audio: new Blob(['x'], { type: 'audio/mpeg' }),
  audioBytes: 1024,
  durationSeconds: 20,
  transcript: SECTIONS.map((s, i) => ({ index: i + 1, start: i * 10, end: (i + 1) * 10, text: s.text, raw: s.text })),
  voice: 'af_heart',
  icons: new Map(),
  speechSource: SECTIONS.map((s) => s.text).join(''),
  perSection: SECTIONS.map((s) => sectionAudio(s.text)),
  alignment: { exact: true, driftChars: 0, divergesAt: -1, silentSections: [], issues: [] },
};

vi.mock('../../core/buildPresentation', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  buildPresentation: vi.fn(async () => fakeBuild),
}));
vi.mock('../../core/rebuildPresentation', () => ({
  rebuildPresentation: vi.fn(async () => ({
    ...fakeBuild,
    plan: {
      entries: [],
      dropped: [],
      counts: { total: 2, reused: 2, rewritten: 0, resynthesized: 1, added: 0, removed: 0, moved: 0 },
      noop: false,
      policy: 'changes',
      audioReusable: true,
    },
  })),
}));
vi.mock('../../core/ttsStore', () => ({ isTtsAvailable: async () => true, downloadTts: async () => {} }));
vi.mock('../../core/ttsEngine', () => ({ getSharedTtsProvider: () => ({ id: 'fake', label: 'fake' }) }));
vi.mock('../../core/brainStore', () => ({ isBrainAvailable: async () => false }));
vi.mock('../../core/brainEngine', () => ({ getSharedBrain: async () => null }));

async function buildThenReopenSetup() {
  const { PresentationTool } = await import('./PresentationTool');
  render(<PresentationTool />);
  fireEvent.change(screen.getByPlaceholderText(/headings become slides/i), { target: { value: DOC } });
  fireEvent.click(await screen.findByRole('button', { name: /Build presentation/i }));
  await screen.findByText(/Deck ready/i, undefined, { timeout: 5000 });
  // The form collapses to a summary once a deck exists; reopen it to edit the text.
  fireEvent.click(screen.getByText(/Change/).closest('button')!);
  return screen.getByPlaceholderText(/headings become slides/i) as HTMLTextAreaElement;
}

/** Edit ONE line of the second section's script — the case the whole feature is for. */
const EDITED = DOC.replace('nightly reconciliation', 'nightly reconciliation and a second count');

describe('PresentationTool — rebuilding without rebuilding everything', () => {
  beforeEach(() => {
    installChromeMock();
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:fake');
    globalThis.URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => cleanup());

  it('says the deck is up to date when nothing has been edited', async () => {
    await buildThenReopenSetup();
    expect(await screen.findByText(/Nothing has changed/i)).toBeTruthy();
  });

  it('describes the plan BEFORE the rebuild runs: what is kept, what is re-voiced', async () => {
    const area = await buildThenReopenSetup();
    fireEvent.change(area, { target: { value: EDITED } });

    // Both slides keep their design; only the edited one is re-recorded.
    const plan = await screen.findByText(/2 slides kept/i);
    expect(plan.textContent).toMatch(/2 slides kept/);
    expect(plan.textContent).toMatch(/1 re-voiced/);
    expect(screen.getByText(/Only 1 of 2 slides needs new audio/i)).toBeTruthy();
  });

  it('takes the incremental path, handing it the EDITED deck and the chosen scope', async () => {
    const { rebuildPresentation } = await import('../../core/rebuildPresentation');
    const { buildPresentation } = await import('../../core/buildPresentation');
    const mock = rebuildPresentation as unknown as { mock: { calls: unknown[][] }; mockClear: () => void };

    const area = await buildThenReopenSetup();
    // Cleared AFTER the initial build, so what remains is what the REBUILD did.
    mock.mockClear();
    (buildPresentation as unknown as { mockClear: () => void }).mockClear();
    fireEvent.change(area, { target: { value: EDITED } });
    fireEvent.click(screen.getByRole('button', { name: /Rebuild presentation/i }));
    await screen.findByText(/Deck ready|Deck updated/i, undefined, { timeout: 5000 });

    expect(mock.mock.calls).toHaveLength(1);
    const arg = mock.mock.calls[0][0] as {
      markdown: string;
      policy: string;
      renarrate: boolean;
      prior: { slides: TimedSlide[]; sections: unknown[]; perSection: unknown[] };
    };
    expect(arg.policy).toBe('changes');
    expect(arg.markdown).toBe(EDITED);
    expect(arg.renarrate).toBe(false);
    // The PRIOR deck is the one on screen, with its retained audio.
    expect(arg.prior.slides).toHaveLength(2);
    expect(arg.prior.sections).toHaveLength(2);
    expect(arg.prior.perSection).toHaveLength(2);
    // And the from-scratch build was NOT run a second time.
    expect((buildPresentation as unknown as { mock: { calls: unknown[][] } }).mock.calls).toHaveLength(0);
  });

  it('"Everything" goes back to the from-scratch build', async () => {
    const { rebuildPresentation } = await import('../../core/rebuildPresentation');
    const { buildPresentation } = await import('../../core/buildPresentation');
    const area = await buildThenReopenSetup();
    (rebuildPresentation as unknown as { mockClear: () => void }).mockClear();
    (buildPresentation as unknown as { mockClear: () => void }).mockClear();
    fireEvent.change(area, { target: { value: EDITED } });
    // The scope control is a radio group (Segmented), not a row of buttons.
    fireEvent.click(screen.getByRole('radio', { name: 'Everything' }));
    fireEvent.click(screen.getByRole('button', { name: /Rebuild presentation/i }));
    await screen.findByText(/Deck ready/i, undefined, { timeout: 5000 });

    expect((rebuildPresentation as unknown as { mock: { calls: unknown[][] } }).mock.calls).toHaveLength(0);
    expect((buildPresentation as unknown as { mock: { calls: unknown[][] } }).mock.calls.length).toBeGreaterThan(0);
  });

  it('re-records the whole narration when the VOICE settings changed', async () => {
    const { rebuildPresentation } = await import('../../core/rebuildPresentation');
    const mock = rebuildPresentation as unknown as { mock: { calls: unknown[][] }; mockClear: () => void };

    await buildThenReopenSetup();
    mock.mockClear();
    // Move the sentence pause — a pacing change that every section's audio carries.
    const label = screen.getByText(/Sentence pause/i).closest('label')!;
    fireEvent.change(label.querySelector('input[type="range"]') as HTMLInputElement, { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: /Rebuild presentation/i }));
    await screen.findByText(/Deck ready|Deck updated/i, undefined, { timeout: 5000 });

    const arg = mock.mock.calls[0][0] as { renarrate: boolean; ttsOptions: { sentencePauseMs: number } };
    expect(arg.renarrate).toBe(true);
    expect(arg.ttsOptions.sentencePauseMs).toBe(400);
  });
});

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { installChromeMock } from '../test/chromeMock';
import { Playground } from './Playground';

// Switching Playground tools is exactly the kind of wiring a pure-logic suite
// misses: every module can be individually correct while the tab still does
// nothing. These tests mount the real components (the engines are lazy — nothing
// here touches a model), so a broken tab shows up as a failure, not a support
// ticket.
describe('Playground — tool tabs', () => {
  beforeEach(() => installChromeMock());
  afterEach(() => cleanup());

  it('opens on Text to Speech', () => {
    render(<Playground onBack={() => {}} />);
    expect(screen.getByPlaceholderText(/text you want spoken/i)).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Text to Speech/i }).getAttribute('aria-selected')).toBe('true');
  });

  it('mounts the presentation tool when its tab is clicked', async () => {
    render(<Playground onBack={() => {}} />);

    fireEvent.click(screen.getByRole('tab', { name: /Generate Presentation/i }));

    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /Generate Presentation/i }).getAttribute('aria-selected')).toBe('true'),
    );
    // The tool really mounted — not just the tab highlighting.
    expect(screen.getByPlaceholderText(/headings become slides/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Build presentation/i })).toBeTruthy();
    // …and the old tool is gone.
    expect(screen.queryByPlaceholderText(/text you want spoken/i)).toBeNull();
  });

  it('switches back to Text to Speech', async () => {
    render(<Playground onBack={() => {}} />);
    fireEvent.click(screen.getByRole('tab', { name: /Generate Presentation/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Build presentation/i })).toBeTruthy());

    fireEvent.click(screen.getByRole('tab', { name: /Text to Speech/i }));
    expect(screen.getByPlaceholderText(/text you want spoken/i)).toBeTruthy();
  });

  // Batching lives behind the Advanced disclosure now — it has a right default
  // and the other modes are for people who know why they want them.
  async function openAdvancedBatching() {
    fireEvent.click(screen.getByRole('tab', { name: /Generate Presentation/i }));
    await screen.findByRole('button', { name: /Build presentation/i });
    fireEvent.click(screen.getByRole('button', { name: /Advanced · narration batching/i }));
  }

  it('defaults narration batching to Smart · sentences', async () => {
    render(<Playground onBack={() => {}} />);
    await openAdvancedBatching();

    // Sentence boundaries are what the slide timeline gets cut on — and what
    // every other entry point defaults to (the TTS tool, ttsBatch itself).
    expect(screen.getByRole('radio', { name: /Smart · sentences/i }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: /Fast · chars/i }).getAttribute('aria-checked')).toBe('false');
  });

  it('lets the batching mode be changed', async () => {
    render(<Playground onBack={() => {}} />);
    await openAdvancedBatching();

    fireEvent.click(screen.getByRole('radio', { name: /Precise · tokens/i }));
    expect(screen.getByRole('radio', { name: /Precise · tokens/i }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: /Smart · sentences/i }).getAttribute('aria-checked')).toBe('false');
  });

  // The Text to Speech tool used to default to 'char' while the presentation
  // tool defaulted to 'sentence' — same control, same words, different result
  // depending on which tab you were standing in.
  it('defaults the Text to Speech tool to Smart · sentences too', () => {
    render(<Playground onBack={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /Advanced · batching/i }));

    expect(screen.getByRole('radio', { name: /Smart · sentences/i }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: /Fast · chars/i }).getAttribute('aria-checked')).toBe('false');
  });

  it('keeps Build disabled until there is a document', async () => {
    render(<Playground onBack={() => {}} />);
    fireEvent.click(screen.getByRole('tab', { name: /Generate Presentation/i }));

    const build = await screen.findByRole('button', { name: /Build presentation/i });
    expect((build as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByPlaceholderText(/headings become slides/i), {
      target: { value: '# Title\n\nSome body text.' },
    });
    await waitFor(() => expect((screen.getByRole('button', { name: /Build presentation/i }) as HTMLButtonElement).disabled).toBe(false));
  });
});

describe('Playground — design studio modal', () => {
  beforeEach(() => installChromeMock());
  afterEach(() => cleanup());

  it('is not shown until the deck is built', async () => {
    render(<Playground onBack={() => {}} />);
    fireEvent.click(screen.getByRole('tab', { name: /Generate Presentation/i }));
    await screen.findByRole('button', { name: /Build presentation/i });
    // No deck yet → no Design entry point, and no dialog.
    expect(screen.queryByRole('button', { name: /Design —/i })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

// The export panel's contract with the user.
//
// Worth testing rather than eyeballing because two of its behaviours are easy to
// regress invisibly: the options that must switch themselves OFF when the deck
// cannot support them (a deck whose PCM was evicted has no stems; a deck with no
// narration has no video to render), and the caveat about Illustrator not playing
// audio, which is the one piece of text that stops the feature being misread.

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { IllustratorExportPanel, type IllustratorExportPanelProps } from './IllustratorExportPanel';
import { DEFAULT_THEME } from '../../core/slideTheme';
import type { TimedSlide } from '../../core/slideRender';

function slide(): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    headingPath: [],
    sourceText: '',
    title: 'T',
    headline: 'H',
    bullets: [],
    iconKeywords: [],
    layout: 'bullet-list',
    overrides: {},
    start: 0,
    end: 5,
    duration: 5,
  } as unknown as TimedSlide;
}

function props(over: Partial<IllustratorExportPanelProps> = {}): IllustratorExportPanelProps {
  return {
    slides: [slide()],
    theme: DEFAULT_THEME,
    assets: { theme: DEFAULT_THEME, icons: new Map(), logo: null },
    transcript: [],
    audio: new Blob([new Uint8Array(4)], { type: 'audio/mpeg' }),
    pcm: null,
    durationSeconds: 5,
    baseName: 'deck',
    title: 'Deck',
    getExportCanvas: () => document.createElement('canvas'),
    busy: false,
    onBusyChange: vi.fn(),
    ...over,
  };
}

/** Reveal the folded options — the panel deliberately opens without them. */
function openOptions() {
  fireEvent.click(screen.getByRole('button', { name: /Export options/i }));
}

describe('IllustratorExportPanel', () => {
  it('offers the export', () => {
    render(<IllustratorExportPanel {...props()} />);
    expect(screen.getByRole('button', { name: /Export for Illustrator/i })).toBeTruthy();
  });

  // The panel must read as one action, not a configuration form. Everything
  // optional stays behind the disclosure until asked for.
  it('opens with the options folded away', () => {
    render(<IllustratorExportPanel {...props()} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByRole('button', { name: /Export options/i })).toBeTruthy();
  });

  // Folding options away must not hide STATE — the collapsed row still says what
  // will happen.
  it('summarises the current settings while collapsed', () => {
    render(<IllustratorExportPanel {...props()} />);
    const row = screen.getByRole('button', { name: /Export options/i });
    expect(row.textContent).toContain('Folder (.zip)');
    expect(row.textContent).toContain('notes');
  });

  it('reveals the format choice and every option on request', () => {
    render(<IllustratorExportPanel {...props()} />);
    openOptions();
    expect(screen.getByRole('radio', { name: /Folder/i })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Single file/i })).toBeTruthy();
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);
  });

  it('states up front that Illustrator cannot play the media', () => {
    render(<IllustratorExportPanel {...props()} />);
    // Visible without opening anything: it changes what someone does next.
    expect(screen.getByText(/can’t play media/i)).toBeTruthy();
  });

  it('disables the button while another export is running', () => {
    render(<IllustratorExportPanel {...props({ busy: true })} />);
    expect(screen.getByRole('button', { name: /Export for Illustrator/i })).toHaveProperty('disabled', true);
  });

  it('disables the button for a deck with no slides', () => {
    render(<IllustratorExportPanel {...props({ slides: [] })} />);
    expect(screen.getByRole('button', { name: /Export for Illustrator/i })).toHaveProperty('disabled', true);
  });

  it('disables stems and says why when the deck PCM is gone', () => {
    render(<IllustratorExportPanel {...props({ pcm: null })} />);
    openOptions();
    expect(screen.getByText(/raw audio is no longer in the library/i)).toBeTruthy();
  });

  it('enables stems when the PCM is retained', () => {
    const pcm = [{ text: 't', pcm: new Int16Array(8), sampleRate: 24000, batches: [], silentRaw: '' }];
    render(<IllustratorExportPanel {...props({ pcm })} />);
    openOptions();
    expect(screen.getByText(/cut sample-exact for re-editing/i)).toBeTruthy();
  });

  it('disables the video option for a deck with no narration to render against', () => {
    render(<IllustratorExportPanel {...props({ audio: null })} />);
    openOptions();
    expect(screen.getByText(/no narration audio to render against/i)).toBeTruthy();
  });

  it('warns that including the video is slow, so nobody enables it by accident', () => {
    render(<IllustratorExportPanel {...props()} />);
    openOptions();
    expect(screen.getByText(/minutes, not seconds/i)).toBeTruthy();
  });

  it('leaves the video off by default and the artwork options on', () => {
    render(<IllustratorExportPanel {...props()} />);
    openOptions();
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    const [narration, timeline, , video] = boxes;
    expect(narration.checked).toBe(true);
    expect(timeline.checked).toBe(true);
    expect(video.checked).toBe(false);
  });
});

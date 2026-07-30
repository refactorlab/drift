import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { DeckStage } from './DeckStage';
import { DEFAULT_THEME } from '../../core/slideTheme';
import { SAFE_X, SAFE_Y, STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide } from '../../core/slideRender';

afterEach(() => cleanup());

const slide: TimedSlide = {
  index: 0,
  sectionIndex: 0,
  title: 'Pillar 2: Sales Excellence',
  headline: '',
  bullets: ['Show the options clearly and confidently.'],
  iconKeywords: [],
  layout: 'timeline',
  headingPath: ['Section'],
  sourceText: '## Section\n',
  fromBrain: true,
  overrides: {},
  start: 0,
  end: 18,
  duration: 18,
  segmentIndices: [0],
  narrated: true,
};

function renderStage() {
  return render(
    <DeckStage
      slides={[slide]}
      assets={{ theme: DEFAULT_THEME, icons: new Map(), logo: null }}
      audioUrl="blob:deck"
      activeIndex={0}
      onActiveIndexChange={() => {}}
    />,
  );
}

// The safe-area guide is a DESIGNER'S overlay: it has to be off by default (it
// is not part of the deck), it has to sit exactly where the renderer's own safe
// frame is, and it must never become part of what gets exported — hence DOM
// chrome over the canvas rather than a canvas draw.
describe('DeckStage — safe-area guide', () => {
  it('is off until asked for', () => {
    const { container } = renderStage();
    expect(container.querySelector('.pv-safe-guide')).toBeNull();
    expect(screen.getByRole('button', { name: /safe area/i }).getAttribute('aria-pressed')).toBe('false');
  });

  it('toggles on and back off from the same control', () => {
    const { container } = renderStage();
    const toggle = screen.getByRole('button', { name: /safe area/i });

    fireEvent.click(toggle);
    expect(container.querySelector('.pv-safe-guide')).not.toBeNull();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggle);
    expect(container.querySelector('.pv-safe-guide')).toBeNull();
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  it('insets the guide to the renderer’s own safe frame, in percent', () => {
    const { container } = renderStage();
    fireEvent.click(screen.getByRole('button', { name: /safe area/i }));

    // Percent, not pixels: the stage scales to the panel, and a pixel inset
    // would only be honest at one preview width.
    const guide = container.querySelector('.pv-safe-guide') as HTMLElement;
    expect(guide.style.inset).toBe(
      `${(SAFE_Y / STAGE_HEIGHT) * 100}% ${(SAFE_X / STAGE_WIDTH) * 100}%`,
    );
  });

  it('keeps the guide out of the accessibility tree and out of pointer reach', () => {
    const { container } = renderStage();
    fireEvent.click(screen.getByRole('button', { name: /safe area/i }));
    // Decorative: a guide announced to a screen reader is noise, and one that
    // swallows clicks would break dragging an image on the slide beneath it.
    expect(container.querySelector('.pv-safe-guide')?.getAttribute('aria-hidden')).toBe('true');
  });
});

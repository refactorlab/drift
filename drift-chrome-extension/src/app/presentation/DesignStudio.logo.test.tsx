import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { DesignStudio } from './DesignStudio';
import { DEFAULT_THEME } from '../../core/slideTheme';
import type { TimedSlide } from '../../core/slideRender';

// THE LOGO IS PER-SLIDE, AND THE PANEL ROUTES BY SCOPE.
//
// The Media tab used to say "Logo & background are deck-wide — switch to Whole
// deck to change them", which was a real ceiling rather than a UI choice: a title
// slide wants the lockup large and centred, a partner slide wants the partner's
// mark, a full-bleed photo slide wants none, and one deck-wide setting expresses
// none of those.
//
// The controls are now scope-agnostic — they read the slide's pin (else the
// deck's) and write back through one setter, the same shape Colours and Motion
// use — so what these tests pin is the ROUTING, which is invisible in the render:
// the same slider must land in `theme` at deck scope and in `overrides` at slide
// scope, and "Follow deck" must CLEAR the pin rather than copy the deck's current
// value (copying would silently un-link the slide from future theme changes).

const slide: TimedSlide = {
  index: 2,
  sectionIndex: 2,
  title: 'Access Control',
  headline: 'Credentials expire on a schedule.',
  bullets: ['Rotate keys every 90 days.'],
  iconKeywords: ['shield'],
  layout: 'feature-grid',
  headingPath: ['Security'],
  sourceText: '## Access Control\n',
  fromBrain: true,
  overrides: {},
  start: 10,
  end: 20,
  duration: 10,
  segmentIndices: [3],
  narrated: true,
};

const DECK = { ...DEFAULT_THEME, logoText: 'ACME INC', logoPosition: 'top-right' as const };

function mount(over: Partial<React.ComponentProps<typeof DesignStudio>> = {}) {
  const onApply = vi.fn();
  render(
    <DesignStudio
      slide={slide}
      theme={DECK}
      icons={new Map()}
      logo={null}
      onApply={onApply}
      onClose={vi.fn()}
      {...over}
    />,
  );
  return { onApply };
}

const toDeck = () => fireEvent.click(screen.getByRole('tab', { name: /Whole deck/i }));
const toMedia = () => fireEvent.click(screen.getByRole('tab', { name: /Media/i }));
const apply = () => fireEvent.click(screen.getByRole('button', { name: /^Apply( changes)?$/ }));
const textLogo = () => screen.getByLabelText(/Text logo/i) as HTMLInputElement;
const sizeSlider = () => screen.getByLabelText(/Logo size/i) as HTMLInputElement;

describe('DesignStudio — the logo is editable per slide', () => {
  afterEach(() => cleanup());

  // The regression this whole feature is: at slide scope the tab was a dead end.
  it('no longer tells you the logo is deck-only at slide scope', () => {
    mount();
    toMedia();
    expect(screen.queryByText(/Logo & background are deck-wide/i)).toBeNull();
    expect(textLogo()).toBeTruthy();
  });

  it('shows the DECK’s mark at slide scope until the slide pins one', () => {
    mount();
    toMedia();
    expect(textLogo().value).toBe('ACME INC');
    expect(screen.getByText(/follows the deck’s logo/i)).toBeTruthy();
  });

  it('editing the text logo at slide scope pins THAT slide, leaving the deck alone', () => {
    const { onApply } = mount();
    toMedia();
    fireEvent.change(textLogo(), { target: { value: 'PARTNER CO' } });
    apply();

    const [theme, overrides] = onApply.mock.calls[0];
    expect(overrides.logoText).toBe('PARTNER CO');
    expect(theme.logoText).toBe('ACME INC'); // deck untouched
  });

  it('the SAME control writes to the deck at deck scope', () => {
    const { onApply } = mount();
    toDeck();
    toMedia();
    fireEvent.change(textLogo(), { target: { value: 'GLOBEX' } });
    apply();

    const [theme, overrides] = onApply.mock.calls[0];
    expect(theme.logoText).toBe('GLOBEX');
    expect(overrides.logoText).toBeUndefined(); // slide untouched
  });

  it('a slide can move and resize its own mark independently of the deck', () => {
    const { onApply } = mount();
    toMedia();
    fireEvent.click(screen.getByRole('button', { name: /Bottom left/i }));
    fireEvent.change(sizeSlider(), { target: { value: '2' } });
    apply();

    const [theme, overrides] = onApply.mock.calls[0];
    expect(overrides.logoPosition).toBe('bottom-left');
    expect(overrides.logoScale).toBe(2);
    expect(theme.logoPosition).toBe('top-right');
    expect(theme.logoScale).toBe(DECK.logoScale);
  });

  // The one state precedence cannot express: `undefined` already means "follow the
  // deck", so "no logo here" needs its own flag.
  it('a slide can suppress the logo entirely', () => {
    const { onApply } = mount();
    toMedia();
    fireEvent.click(screen.getByLabelText(/No logo on this slide/i));
    apply();
    expect(onApply.mock.calls[0][1].logoHidden).toBe(true);
  });

  it('“Follow deck” CLEARS the pins rather than copying the deck’s values', () => {
    const pinned = {
      ...slide,
      overrides: { logoText: 'PARTNER CO', logoPosition: 'bottom-left' as const, logoScale: 2, logoHidden: true },
    };
    const { onApply } = mount({ slide: pinned });
    toMedia();
    expect(screen.getByText(/This slide has its own logo/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Follow the deck’s logo/i }));
    apply();

    const overrides = onApply.mock.calls[0][1];
    // Cleared, NOT set to the deck's current values — so a later theme change
    // still moves this slide.
    expect(overrides.logoText).toBeUndefined();
    expect(overrides.logoPosition).toBeUndefined();
    expect(overrides.logoScale).toBeUndefined();
    expect(overrides.logoHidden).toBeUndefined();
  });

  it('the readout and background image stay deck-wide, and say so', () => {
    mount();
    toMedia();
    expect(screen.getByText(/readout and the background image are deck-wide/i)).toBeTruthy();
    expect(screen.queryByLabelText(/Show slide number/i)).toBeNull();
    expect(screen.queryByText(/^Background image$/i)).toBeNull();

    toDeck();
    expect(screen.getByLabelText(/Show slide number/i)).toBeTruthy();
    expect(screen.getByText(/^Background image$/i)).toBeTruthy();
  });
});

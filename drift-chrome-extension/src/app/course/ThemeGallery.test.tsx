// @vitest-environment jsdom
//
// THE PICKER, from the author's side.
//
// Three things it has to get right, and each of them is a way a theme picker goes wrong:
//
//  1. IT MUST NOT LIE. A tile is highlighted only while the course still looks like that
//     theme, and the swatch is painted with the runtime's own tokens rather than a
//     hand-picked pair — so what you click is what you get.
//  2. IT MUST NOT DESTROY ANYTHING. Trying a theme is meant to be free. If picking one
//     wipes an uploaded logo, an author tries exactly one and then leaves the picker
//     alone for good.
//  3. IT MUST BE OPERABLE FROM THE KEYBOARD, as one control and not twenty-five Tab
//     stops between the tabs and the colour pickers below.

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ThemeGallery, tokenStyle } from './ThemeGallery';
import { applyQuizPreset, findPreset, QUIZ_THEME_PRESETS, THEME_FAMILIES } from '../../core/quizThemes';
import { DEFAULT_THEME, type CourseTheme } from '../../core/quizCourse';
import { themeTokens } from '../../core/quizStyles';

const tiles = () => screen.getAllByRole('radio');
const tile = (name: string) => screen.getByRole('radio', { name: new RegExp(`^${name}\\.`) });

describe('the grid', () => {
  it('offers every theme, grouped by family', () => {
    render(<ThemeGallery theme={DEFAULT_THEME} onPick={vi.fn()} />);
    expect(tiles()).toHaveLength(QUIZ_THEME_PRESETS.length);
    for (const family of THEME_FAMILIES) {
      const group = screen.getByRole('radiogroup', { name: `${family.name} themes` });
      const inGroup = QUIZ_THEME_PRESETS.filter((p) => p.family === family.id).length;
      expect(within(group).getAllByRole('radio'), family.id).toHaveLength(inGroup);
    }
  });

  it('describes each theme, so the choice is not twenty-five nouns', () => {
    render(<ThemeGallery theme={DEFAULT_THEME} onPick={vi.fn()} />);
    for (const preset of QUIZ_THEME_PRESETS) {
      // The blurb is in the accessible name — a screen-reader user gets the same help a
      // sighted user gets from the picture.
      expect(tile(preset.name).getAttribute('aria-label'), preset.id).toContain(preset.blurb);
    }
  });

  it('marks exactly the current theme as chosen', () => {
    render(<ThemeGallery theme={applyQuizPreset(DEFAULT_THEME, 'harbour')} onPick={vi.fn()} />);
    expect(tile('Harbour').getAttribute('aria-checked')).toBe('true');
    expect(tiles().filter((t) => t.getAttribute('aria-checked') === 'true')).toHaveLength(1);
  });

  it('reports the theme it hands back', () => {
    const onPick = vi.fn();
    render(<ThemeGallery theme={DEFAULT_THEME} onPick={onPick} />);
    fireEvent.click(tile('Obsidian'));
    expect(onPick).toHaveBeenCalledWith('obsidian');
  });
});

describe('when the author has tuned the colours by hand', () => {
  const tuned: CourseTheme = { ...applyQuizPreset(DEFAULT_THEME, 'harbour'), brand: '#FF00AA' };

  it('stops claiming the theme is still selected', () => {
    // The lie that costs an author their bearings: Harbour stays lit while the screen is
    // no longer Harbour, and there is then nothing that says "you are off the preset".
    render(<ThemeGallery theme={tuned} onPick={vi.fn()} />);
    expect(tiles().some((t) => t.getAttribute('aria-checked') === 'true')).toBe(false);
    expect(screen.getByText(/Custom/)).toBeTruthy();
  });

  it('says plainly what picking a new one will and will not touch', () => {
    const { container } = render(<ThemeGallery theme={tuned} onPick={vi.fn()} />);
    const note = container.querySelector('.cq-theme-custom')?.textContent ?? '';
    expect(note).toMatch(/logo/i);
    expect(note).toMatch(/background/i);
  });

  it('keeps the note away when the course is on a preset', () => {
    render(<ThemeGallery theme={DEFAULT_THEME} onPick={vi.fn()} />);
    expect(screen.queryByText(/^Custom/)).toBeNull();
  });
});

describe('the keyboard', () => {
  it('is one Tab stop, not twenty-five', () => {
    render(<ThemeGallery theme={applyQuizPreset(DEFAULT_THEME, 'harbour')} onPick={vi.fn()} />);
    const focusable = tiles().filter((t) => t.getAttribute('tabindex') === '0');
    // One per family group — the selected tile in its own group, the first tile in the
    // others, which is the roving-tabindex pattern.
    expect(focusable.length).toBeLessThanOrEqual(THEME_FAMILIES.length);
    expect(tile('Harbour').getAttribute('tabindex')).toBe('0');
  });

  it('moves along the row with the arrow keys', () => {
    render(<ThemeGallery theme={DEFAULT_THEME} onPick={vi.fn()} />);
    const bright = screen.getByRole('radiogroup', { name: 'Bright themes' });
    const inBright = within(bright).getAllByRole('radio');
    inBright[0].focus();
    fireEvent.keyDown(inBright[0], { key: 'ArrowRight' });
    expect(document.activeElement).toBe(inBright[1]);
    fireEvent.keyDown(inBright[1], { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(inBright[0]);
    fireEvent.keyDown(inBright[0], { key: 'End' });
    expect(document.activeElement).toBe(inBright[inBright.length - 1]);
    fireEvent.keyDown(inBright[inBright.length - 1], { key: 'Home' });
    expect(document.activeElement).toBe(inBright[0]);
  });

  it('stops at the ends rather than wrapping into another family', () => {
    render(<ThemeGallery theme={DEFAULT_THEME} onPick={vi.fn()} />);
    const bright = within(screen.getByRole('radiogroup', { name: 'Bright themes' })).getAllByRole('radio');
    bright[0].focus();
    fireEvent.keyDown(bright[0], { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(bright[0]);
  });

  it('leaves keys it does not own alone, so Tab still leaves the grid', () => {
    render(<ThemeGallery theme={DEFAULT_THEME} onPick={vi.fn()} />);
    const first = tiles()[0];
    first.focus();
    const evt = fireEvent.keyDown(first, { key: 'Tab' });
    expect(evt).toBe(true); // not preventDefault-ed
  });
});

describe('the swatch', () => {
  it('is painted with the runtime’s own tokens', () => {
    // The guarantee that the picture cannot flatter the theme: these are the same values
    // `mountCourse` writes onto its root.
    const midnight = applyQuizPreset(DEFAULT_THEME, 'midnight');
    const style = tokenStyle(midnight) as Record<string, string>;
    const real = themeTokens(midnight);
    for (const key of ['--qz-backdrop', '--qz-card', '--qz-ink', '--qz-brand', '--qz-radius', '--qz-font']) {
      expect(style[key], key).toBe(real[key]);
    }
  });

  it('leaves out the container-relative sizes, which mean nothing in a 104px tile', () => {
    const style = tokenStyle(DEFAULT_THEME) as Record<string, string>;
    for (const key of Object.keys(style)) expect(style[key], key).not.toContain('cqw');
  });

  it('previews the theme applied to THIS course', () => {
    // Not to a blank one: an author with a dark theme and a light logo is choosing between
    // how each preset looks with their own settings.
    const { container } = render(<ThemeGallery theme={{ ...DEFAULT_THEME, typeScale: 1.3 }} onPick={vi.fn()} />);
    const art = container.querySelector('.cq-theme-art') as HTMLElement;
    const lagoon = applyQuizPreset({ ...DEFAULT_THEME, typeScale: 1.3 }, 'flamingo');
    expect(art.style.getPropertyValue('--qz-backdrop')).toBe(themeTokens(lagoon)['--qz-backdrop']);
  });

  it('hides the decoration from assistive tech', () => {
    const { container } = render(<ThemeGallery theme={DEFAULT_THEME} onPick={vi.fn()} />);
    // The miniature is a picture of a colour scheme; its parts are not content.
    expect(container.querySelector('.cq-theme-art')?.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('picking a theme', () => {
  it('keeps everything a preset does not own', () => {
    // Asserted here as well as in the model tests because THIS is the promise the note
    // under the grid makes to the author.
    const authored: CourseTheme = {
      ...DEFAULT_THEME,
      logo: { image: 'data:image/png;base64,AAA', text: 'ACME', scale: 1.4 },
      backgroundImage: 'data:image/jpeg;base64,BBB',
      typeScale: 1.15,
    };
    const next = applyQuizPreset(authored, 'crimson-noir');
    expect(next.logo).toEqual(authored.logo);
    expect(next.backgroundImage).toBe(authored.backgroundImage);
    expect(next.typeScale).toBe(1.15);
    expect(next.brand).toBe(findPreset('crimson-noir')!.look.brand);
  });
});

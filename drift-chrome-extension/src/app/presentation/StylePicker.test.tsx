import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { StylePicker, SAMPLE_SLIDE } from './StylePicker';
import { DEFAULT_THEME, applyVisualStyle, type DeckTheme } from '../../core/slideTheme';
import { VISUAL_STYLES, AUTO_STYLE_ID, getVisualStyle } from '../../core/slideStyles';

afterEach(() => cleanup());

const theme: DeckTheme = { ...DEFAULT_THEME, styleId: 'classic' };

describe('StylePicker', () => {
  it('offers Auto plus every style in the catalogue', () => {
    render(<StylePicker theme={theme} onChange={() => {}} />);
    expect(screen.getByRole('radio', { name: /Auto-select/ })).toBeTruthy();
    for (const s of VISUAL_STYLES) {
      expect(screen.getByRole('button', { name: new RegExp(s.name, 'i') }), s.id).toBeTruthy();
    }
  });

  it('marks exactly one card as chosen', () => {
    // Via applyVisualStyle, because that is the only legitimate way a theme
    // acquires a styleId — setting the id WITHOUT the palette is the
    // inconsistent state the Custom card exists to reveal (covered below).
    render(<StylePicker theme={applyVisualStyle(theme, getVisualStyle('whiteboard'))} onChange={() => {}} />);
    expect(screen.getByRole('button', { name: /Whiteboard/i }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /Classic/i }).getAttribute('aria-pressed')).toBe('false');
  });

  it('hands back a theme carrying the style, not just its id', () => {
    // The palette has to come with it, or picking Whiteboard would leave the
    // deck on a midnight background and look broken.
    const onChange = vi.fn();
    render(<StylePicker theme={theme} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Whiteboard/i }));

    const next = onChange.mock.calls[0][0] as DeckTheme;
    const whiteboard = getVisualStyle('whiteboard');
    expect(next.styleId).toBe('whiteboard');
    expect(next.background).toBe(whiteboard.background);
    expect(next.accent).toBe(whiteboard.accent);
  });

  it('shows Auto as chosen when the theme is auto, and no concrete style with it', () => {
    render(<StylePicker theme={{ ...theme, styleId: AUTO_STYLE_ID }} onChange={() => {}} />);
    expect(screen.getByRole('radio', { name: /Auto-select/ }).getAttribute('aria-checked')).toBe('true');
    // Auto must not ALSO light up whichever style it happens to resolve to —
    // two selected cards would read as a bug.
    for (const s of VISUAL_STYLES) {
      expect(screen.getByRole('button', { name: new RegExp(s.name, 'i') }).getAttribute('aria-pressed'), s.id).toBe(
        'false',
      );
    }
  });

  it('names what Auto would pick, rather than leaving it a mystery', () => {
    render(<StylePicker theme={theme} onChange={() => {}} autoPick={getVisualStyle('terminal')} />);
    expect(screen.getByRole('radio', { name: /Suggests Terminal/ })).toBeTruthy();
  });

  it('routes the Auto card through its own handler, not onChange', () => {
    // Auto has to stay marked auto so a rebuild re-picks; going through
    // onChange would freeze it to one concrete style.
    const onChange = vi.fn();
    const onChooseAuto = vi.fn();
    render(<StylePicker theme={theme} onChange={onChange} onChooseAuto={onChooseAuto} />);
    fireEvent.click(screen.getByRole('radio', { name: /Auto-select/ }));

    expect(onChooseAuto).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('previews a sample slide that gives every layout something to draw', () => {
    // The pre-build picker has no real deck yet; if the sample were empty the
    // cards would all render as blank rectangles and compare nothing.
    expect(SAMPLE_SLIDE.title.length).toBeGreaterThan(0);
    expect(SAMPLE_SLIDE.bullets.length).toBeGreaterThan(1);
    expect(SAMPLE_SLIDE.iconKeywords.length).toBeGreaterThan(0);
    expect(SAMPLE_SLIDE.end).toBeGreaterThan(SAMPLE_SLIDE.start);
  });

  it('shows Custom once the palette is edited away from its style', () => {
    // Leaving Whiteboard lit after the accent has been changed would be a small
    // lie that compounds: switch away and back, and the edit vanishes silently.
    const edited = { ...applyVisualStyle(theme, getVisualStyle('whiteboard')), accent: '#ff0000' };
    render(<StylePicker theme={edited} onChange={() => {}} onChooseCustom={() => {}} />);

    expect(screen.getByRole('radio', { name: /Custom/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('button', { name: /Whiteboard/i }).getAttribute('aria-pressed')).toBe('false');
  });

  it('hides Custom where there is nowhere to send the user', () => {
    // The build form has no colour controls yet, so offering the card there
    // would be a button that does nothing.
    render(<StylePicker theme={theme} onChange={() => {}} />);
    expect(screen.queryByRole('radio', { name: /Custom/ })).toBeNull();
  });
});

describe('StylePicker — Auto-select honesty about the AI', () => {
  it('promises the deterministic suggestion when there is no brain', () => {
    render(<StylePicker theme={theme} onChange={() => {}} autoPick={getVisualStyle('terminal')} autoUsesBrain={false} />);
    expect(screen.getByRole('radio', { name: /Suggests Terminal/ })).toBeTruthy();
  });

  it('says the AI decides at build when a brain is installed', () => {
    // With a brain, what it picks may differ from the keyword/hash preview, so
    // naming a specific style would be a promise the build could break.
    render(<StylePicker theme={theme} onChange={() => {}} autoPick={getVisualStyle('terminal')} autoUsesBrain />);
    expect(screen.getByRole('radio', { name: /AI picks when you build/i })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /Suggests Terminal/ })).toBeNull();
  });
});
